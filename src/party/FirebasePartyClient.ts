import { t } from '@/src/i18n';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  PARTY_LOBBY_CONTENT,
  PARTY_MAX_MEMBERS,
  PARTY_URI_MAX,
  roomKeyFromPassword,
  roomNameError,
  roomPasswordError,
  type ClientMessage,
  type PartyClientKind,
  type PartyClock,
  type PartyContent,
  type PartyMember,
  type PartyRoom,
  type PartySource,
  type PartySubtitles,
  type ServerMessage,
} from '@/src/party/protocol';

/**
 * Watch-party client backed by a Firebase Realtime Database over its REST
 * API (no Firebase SDK, no native module, no server to host).
 *
 * The database replaces the old WebSocket party server:
 *   /parties/<KEY>/meta         { createdAt, name, passwordHash, hostKeyHash }
 *   /parties/<KEY>/hostId       host member id
 *   /parties/<KEY>/content      PartyContent (title identity + season/episode)
 *   /parties/<KEY>/clock        { positionSeconds, paused, updatedAt }
 *   /parties/<KEY>/members/<id> { displayName, kind, role, canControl,
 *                                 buffering, joinedAt, lastSeen }
 *   /parties/<KEY>/source | subtitles | browsing
 *   /parties/<KEY>/chat/<pushId>     { from, name, text? | emoji?, at }
 *   /parties/<KEY>/control           guest → host control request
 *
 * <KEY> is derived from the room's PASSWORD (`roomKeyFromPassword`) — the
 * password IS the room code; guests join with just their name + the
 * password, never the room's display name. Rooms are EPHEMERAL sessions:
 * when the host leaves they either hand the room to a member (`transfer`)
 * or end it for everyone (`end` / the node is deleted).
 *
 * Rooms are kept tiny (chat trimmed) so the 1s state poll stays a
 * few KB. The DB rules must allow public read/write — REST queries are
 * avoided on purpose (they need `.indexOn` rules); everything is a plain
 * GET/PATCH/PUT/DELETE of the room node.
 */

export type PartyListener = (msg: ServerMessage) => void;

const POLL_INTERVAL_MS = 1000;
const PRESENCE_INTERVAL_MS = 8000;
/** v4.7.0 — the orphan sweeper waits this long after connect: it
 * downloads the WHOLE /parties tree, which on a slow network competed
 * with room create/join and the player's first segments. */
const SWEEP_DELAY_MS = 30_000;
/** Membership liveness — how long a member entry stays listed after going
 *  silent (members whose app went to the background drop off the list). */
const PRESENCE_TIMEOUT_MS = 30000;
/** Host grace — how long guests keep waiting for a silent host (app in the
 *  background, dropped connection) before the room is declared over. Much
 *  longer than presence: a host whose phone briefly backgrounds the app
 *  must NOT end the session for everyone. */
const HOST_GRACE_MS = 3 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 9000;
const CHAT_KEEP = 60;
/** The sweeper only touches rooms at least this old (grace for new ones). */
const SWEEP_GRACE_MS = 5 * 60 * 1000;

interface MemberEntry {
  displayName: string;
  kind: PartyClientKind;
  role?: 'host' | 'guest';
  /** Host-granted playback control (host is implicitly true). */
  canControl?: boolean;
  buffering?: boolean;
  joinedAt?: number;
  lastSeen?: number;
}

interface ChatEntry {
  from: string;
  name?: string;
  text?: string;
  emoji?: string;
  at: number;
}

interface ControlEntry {
  from: string;
  action: 'play' | 'pause' | 'seek';
  positionSeconds?: number;
  at: number;
}

interface RoomSnapshot {
  meta?: {
    createdAt?: number;
    /** Host-chosen display name for the room. */
    name?: string;
    passwordHash?: string;
    hostKeyHash?: string;
  };
  hostId?: string;
  content?: PartyContent;
  clock?: PartyClock;
  members?: Record<string, MemberEntry>;
  source?: PartySource | null;
  subtitles?: PartySubtitles | null;
  browsing?: boolean;
  chat?: Record<string, ChatEntry>;
  control?: ControlEntry | null;
}

const randomBytesHex = (bytes = 8): string => {
  let out = '';
  for (let i = 0; i < bytes * 2; i++) {
    out += Math.floor(Math.random() * 16).toString(16);
  }
  return out;
};

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

const hashSecret = (code: string, secret: string): string =>
  toHex(sha256(new TextEncoder().encode(`${code}:${secret}`)));

const withTimeout = async <T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<T> => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await run(ctrl.signal);
  } finally {
    clearTimeout(timer);
  }
};

const sameJson = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** An HTTP-level failure from the database — already localized for the
 * UI; the catch paths below rethrow it verbatim instead of re-wrapping
 * it as a generic connection error (v4.7.1). */
class PartyHttpError extends Error {}

export class FirebasePartyClient {
  private listeners = new Set<PartyListener>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private presenceTimer: ReturnType<typeof setInterval> | null = null;
  /** v4.7.0 — the postponed sweeper's timer. */
  private sweepTimer: ReturnType<typeof setTimeout> | null = null;
  private pollBusy = false;
  private stopped = true;

  /** v4.7.0 — ETag of the last full room GET. The 1 Hz poll sends it as
   * `If-None-Match`; Firebase answers 304 with an EMPTY body while
   * nothing changed, so an idle room's polling costs ~100 bytes/second
   * instead of re-downloading the whole node (chat included — tens of
   * KB) every second on every member's device. */
  private roomEtag: string | null = null;

  /** v4.7.0 — measured SERVER-clock skew (serverNow − localNow, ms),
   * EMA-smoothed from my own presence echoes. Room clocks are written
   * with server timestamps now; callers convert device time via
   * `Date.now() + getServerSkewMs()` so two phones with different clocks
   * stay in sync (the «هل التزامن مضبوط بصدق؟» question — answered by
   * making the shared timeline the SERVER's, not the host's handset). */
  private serverSkewMs = 0;
  private skewConfident = false;
  /** Local wall-clock at the last presence write (the skew sample pair). */
  private lastPresenceWriteAt = 0;

  private dbUrl: string;
  private code: string | null = null;
  private memberId: string | null = null;
  /** My display name, so chat lines can be attributed without a lookup. */
  private displayName = '';
  private isHost = false;
  private lastSnapshot: RoomSnapshot | null = null;
  private lastChatAt = 0;
  private lastControlAt = 0;
  private lastClockWrite: PartyClock | null = null;
  /** v4.7.2 — device time of the last 'episode'/'content' clock park.
   * Host heartbeats within the 2.5 s window after a park belong to the
   * OUTGOING player (its beats keep firing until the content echo
   * unmounts it) and are dropped — see case 'heartbeat'. */
  private clockParkedAt = 0;
  /** Last time the host's MOUNTED player reported its state (heartbeat,
   *  play/pause/seek). When it goes quiet — the host left the room screen
   *  or the app went to the background — the client extrapolates the clock
   *  itself so guests never see the stream stall. */
  private lastPlayerSignalAt = 0;
  /** My last known control permission (host grants/revokes) — used to
   *  emit `granted` only on changes. */
  private lastMyControl: boolean | null = null;

  constructor(dbUrl: string) {
    this.dbUrl = dbUrl.replace(/\/+$/, '');
  }

  get connected(): boolean {
    return !this.stopped && this.code != null;
  }

  /** v4.7.0 — the measured server-clock skew (ms); 0 until the first
   * presence echo answers. Callers predicting the room clock use
   * `Date.now() + getServerSkewMs()` as "now". */
  getServerSkewMs(): number {
    return this.serverSkewMs;
  }

  subscribe(listener: PartyListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Verifies the database is reachable (no persistent connection needed).
   * Also schedules the orphan sweeper — dead rooms left behind by crashed
   * hosts get deleted so the database doesn't accumulate abandoned nodes. */
  async connect(): Promise<void> {
    try {
      await withTimeout(async (signal) => {
        const res = await fetch(`${this.dbUrl}/.json?shallow=true`, {
          signal,
        });
        if (!res.ok) {
          throw new PartyHttpError(
            t('party.err.database', { status: String(res.status) }),
          );
        }
      });
    } catch (e) {
      // v4.7.1 — airplane mode / dead Wi-Fi used to surface the raw
      // English "Network request failed" TypeError straight into the
      // create/join modals. Everything this client throws at the UI is
      // Arabic-first; connection failures are no exception.
      if (e instanceof PartyHttpError) throw e;
      throw new Error(t('party.err.network'));
    }
    this.scheduleSweep();
  }

  /** v4.7.0 — the sweeper is POSTPONED (see SWEEP_DELAY_MS): its
   * full-tree GET is exactly the kind of burst a slow network should
   * never run against a fresh create/join. */
  private scheduleSweep(): void {
    if (this.sweepTimer) clearTimeout(this.sweepTimer);
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null;
      void this.sweepDeadRooms();
    }, SWEEP_DELAY_MS);
  }

  /**
   * Best-effort janitor: deletes room nodes whose every member went silent
   * long ago (host crashed / app was killed without a graceful leave), so
   * orphaned rooms don't accumulate in the database. Rooms younger than
   * `SWEEP_GRACE_MS` are never touched (grace for brand-new rooms whose
   * member timestamps may still be settling).
   */
  private async sweepDeadRooms(): Promise<void> {
    try {
      // v4.7.0 — cheap shallow probe first: if no room node exists at all,
      // the deep full-tree fetch (every room, every chat line) would be
      // pure bandwidth for nothing. An empty database answers in ~1 RTT.
      const shallow = await this.rtdb<Record<string, unknown> | null>(
        'GET',
        'parties?shallow=true',
      );
      if (!shallow || !Object.keys(shallow).length) return;
      const tree = await this.rtdb<Record<string, RoomSnapshot> | null>(
        'GET',
        'parties',
      );
      if (!tree) return;
      const now = Date.now();
      await Promise.all(
        Object.entries(tree).map(async ([key, snap]) => {
          if (!snap) return;
          const createdAt = FirebasePartyClient.asTime(
            snap.meta?.createdAt,
            0,
          );
          if (createdAt >= now - SWEEP_GRACE_MS) return;
          const alive = Object.values(snap.members ?? {}).some(
            (m) =>
              FirebasePartyClient.asTime(m.lastSeen ?? 0, now) >=
              now - HOST_GRACE_MS,
          );
          if (alive) return;
          await this.rtdb('DELETE', `parties/${key}`).catch(() => {});
        }),
      );
    } catch {
      // Best effort — a busy database must never break connecting.
    }
  }

  disconnect(): void {
    this.stopTimers();
    if (this.sweepTimer) clearTimeout(this.sweepTimer);
    this.sweepTimer = null;
    this.stopped = true;
    this.code = null;
    this.memberId = null;
    this.isHost = false;
    this.lastSnapshot = null;
    this.lastChatAt = 0;
    this.lastControlAt = 0;
    this.lastClockWrite = null;
    this.roomEtag = null;
    this.lastPresenceWriteAt = 0;
  }

  private emit(msg: ServerMessage): void {
    for (const listener of this.listeners) listener(msg);
  }

  private stopTimers(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.presenceTimer) clearInterval(this.presenceTimer);
    this.pollTimer = null;
    this.presenceTimer = null;
  }

  // ---------------------------------------------------------------- REST

  private async rtdb<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<T> {
    try {
      return await withTimeout(async (signal) => {
        // v4.7.0 — paths with a query string keep their .json BEFORE the ?
        // (Firebase's REST query syntax: /parties.json?shallow=true).
        const url = path.includes('?')
          ? `${this.dbUrl}/${path.replace('?', '.json?')}`
          : `${this.dbUrl}/${path}.json`;
        const res = await fetch(url, {
          method,
          signal,
          headers: body !== undefined
            ? { 'Content-Type': 'application/json' }
            : undefined,
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        if (!res.ok) {
          throw new PartyHttpError(
            t('party.err.database', { status: String(res.status) }),
          );
        }
        const text = await res.text();
        if (!text || text === 'null') return null as T;
        return JSON.parse(text) as T;
      });
    } catch (e) {
      // v4.7.1 — Arabic-first connection errors (see connect()): a
      // network-level failure (TypeError) or an aborted timeout surfaces
      // as the honest «تحقّق من اتصالك» message instead of raw engine
      // English. HTTP errors keep their status code.
      if (e instanceof PartyHttpError) throw e;
      throw new Error(t('party.err.network'));
    }
  }

  private roomPath(child = ''): string {
    return `parties/${this.code}${child ? `/${child}` : ''}`;
  }

  private async patchRoom(update: Record<string, unknown>): Promise<void> {
    // Never write without a room identity — a null code used to silently
    // land member writes under a bogus `parties/null` node (members then
    // existed in the real room presence-only, without names/roles).
    if (!this.code) {
      throw new Error('Not connected to a room.');
    }
    await this.rtdb('PATCH', this.roomPath(), update);
  }

  // ------------------------------------------------------ room assembly

  /**
   * RTDB server timestamps arrive as `{'.sv': 'timestamp'}` objects until
   * the write completes, so anything that isn't a number is treated as
   * "just happened" (now).
   */
  private static asTime(value: unknown, now: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : now;
  }

  /** The wire form of a clock: SERVER time for `updatedAt` (v4.7.0 — the
   * shared timeline is the database's clock; each device converts via its
   * measured skew), while the caller keeps the LOCAL clock as the mirror
   * for bigMove math and the away-host extrapolation. */
  private static serverClock(clock: PartyClock): PartyClock {
    return {
      positionSeconds: clock.positionSeconds,
      paused: clock.paused,
      updatedAt: { '.sv': 'timestamp' } as unknown as number,
    };
  }

  private buildRoom(snap: RoomSnapshot, now: number): PartyRoom {
    const hostId = snap.hostId ?? '';
    const members: PartyMember[] = Object.entries(snap.members ?? {})
      .map(([id, m]) => ({
        id,
        m,
        lastSeen: FirebasePartyClient.asTime(m.lastSeen, now),
        joinedAt: FirebasePartyClient.asTime(m.joinedAt, now),
      }))
      .filter((entry) => entry.lastSeen >= now - PRESENCE_TIMEOUT_MS)
      .sort((a, b) => {
        if (a.joinedAt !== b.joinedAt) {
          return a.joinedAt - b.joinedAt;
        }
        return a.id < b.id ? -1 : 1;
      })
      .map((entry) => ({
        id: entry.id,
        displayName: entry.m.displayName,
        kind: entry.m.kind,
        role:
          entry.id === hostId || entry.m.role === 'host'
            ? ('host' as const)
            : ('guest' as const),
        buffering: !!entry.m.buffering,
        canControl:
          entry.id === hostId ||
          entry.m.role === 'host' ||
          entry.m.canControl === true,
      }));
    return {
      code: this.code ?? '',
      name: snap.meta?.name ?? this.code ?? '',
      hostId,
      content: snap.content ?? PARTY_LOBBY_CONTENT,
      clock: snap.clock
        ? {
            ...snap.clock,
            // v4.7.0 — tolerate an unresolved `{'.sv':…}` (a freshly PUT
            // room whose server timestamp hasn't resolved yet) and any
            // non-numeric legacy value: "now" is the only honest fallback.
            updatedAt:
              typeof snap.clock.updatedAt === 'number' &&
                Number.isFinite(snap.clock.updatedAt)
                ? snap.clock.updatedAt
                : now,
          }
        : {
            positionSeconds: 0,
            paused: true,
            updatedAt: 0,
          },
      members,
      source: snap.source ?? null,
      subtitles: snap.subtitles ?? null,
      locked: !!snap.meta?.passwordHash,
      browsing: !!snap.browsing,
    };
  }

  private contentIdentityKey(c?: PartyContent): string {
    if (!c) return '';
    // v4.5.0 — YouTube uploads all carry tmdbId 0; the videoId
    // distinguishes them (same rationale as `roomContentKey`).
    // v4.6.0 — live channels follow the same law (their channelId).
    return `${c.tmdbId}:${c.mediaType}:${c.title}${
      c.youtube?.videoId ? `:yt:${c.youtube.videoId}` : ''
    }${c.channel?.channelId ? `:ch:${c.channel.channelId}` : ''}`;
  }

  // ------------------------------------------------------ create / join

  /**
   * Creates a room identified by its PASSWORD (the key is derived from
   * it — the password IS the room code). Fails with an Arabic message if
   * the password is already taken by a LIVE room; a stale room is
   * silently overwritten.
   */
  async create(
    name: string,
    displayName: string,
    content: PartyContent = PARTY_LOBBY_CONTENT,
    kind: PartyClientKind = 'player',
    clock?: PartyClock,
    password?: string,
  ): Promise<Extract<ServerMessage, { type: 'created' }>> {
    this.disconnect();
    const invalidName = roomNameError(name);
    if (invalidName) throw new Error(invalidName);
    // The password is the room's identity — every room has one.
    const invalidPassword = roomPasswordError(password ?? '');
    if (invalidPassword) throw new Error(invalidPassword);
    const key = roomKeyFromPassword(password as string);
    const memberId = randomBytesHex(6);
    const hostKey = randomBytesHex(16);
    const now = Date.now();

    const existing = await this.rtdb<RoomSnapshot | null>('GET', `parties/${key}`);
    if (existing != null) {
      const host = existing.hostId ? existing.members?.[existing.hostId] : null;
      const hostSeen = FirebasePartyClient.asTime(host?.lastSeen ?? 0, now);
      if (host && hostSeen >= now - HOST_GRACE_MS) {
        throw new Error(t('party.err.passTaken'));
      }
      // Dead room with the same password — take the key over.
      await this.rtdb('DELETE', `parties/${key}`);
    }

    const room: RoomSnapshot = {
      meta: {
        createdAt: now,
        name: name.trim(),
        passwordHash: hashSecret(key, password as string),
        hostKeyHash: hashSecret(key, hostKey),
      },
      hostId: memberId,
      content,
      // v4.7.0 — the clock rides the SERVER's timestamp on the wire; the
      // local mirror below keeps the caller's device time for extrapolation.
      clock: FirebasePartyClient.serverClock(
        clock ?? { positionSeconds: 0, paused: true, updatedAt: now },
      ),
      members: {
        [memberId]: {
          displayName,
          kind,
          role: 'host',
          canControl: true,
          buffering: false,
          joinedAt: { '.sv': 'timestamp' } as unknown as number,
          lastSeen: { '.sv': 'timestamp' } as unknown as number,
        },
      },
    };
    await this.rtdb('PUT', `parties/${key}`, room);
    this.code = key;
    this.memberId = memberId;
    this.displayName = displayName;
    this.isHost = true;
    this.lastSnapshot = null;
    this.roomEtag = null;
    this.lastPresenceWriteAt = now;
    this.lastClockWrite = clock ?? null;
    this.stopped = false;
    this.startTimers();
    const built = this.buildRoom(room, now);
    return { type: 'created', memberId, room: built, hostKey };
  }

  /**
   * Joins a room by PASSWORD — the password identifies the room, so the
   * guest never types the room's display name. `hostKey` reclaims the
   * host seat (e.g. after a crash or an app restart).
   */
  async join(
    displayName: string,
    kind: PartyClientKind = 'player',
    hostKey?: string,
    password?: string,
  ): Promise<Extract<ServerMessage, { type: 'joined' }>> {
    this.disconnect();
    const invalidPassword = roomPasswordError(password ?? '');
    if (invalidPassword) throw new Error(invalidPassword);
    const normalized = roomKeyFromPassword(password as string);
    const snap = await this.rtdb<RoomSnapshot | null>(
      'GET',
      `parties/${normalized}`,
    );
    const now = Date.now();
    if (snap == null || snap.hostId == null) {
      throw new Error(t('party.err.roomNotFound'));
    }

    // The host may just be backgrounded (app switch) — within the grace
    // window the room stays joinable instead of being torn down.
    const hostEntry = snap.members?.[snap.hostId];
    const hostAlive =
      !!hostEntry &&
      FirebasePartyClient.asTime(hostEntry.lastSeen, now) >=
        now - HOST_GRACE_MS;
    if (!hostAlive) {
      // Truly dead host (crashed / killed) — orphan node, clean it up.
      await this.rtdb('DELETE', `parties/${normalized}`).catch(() => {});
      throw new Error(t('party.err.roomNotFound'));
    }

    const live = Object.entries(snap.members ?? {}).filter(
      ([, m]) =>
        FirebasePartyClient.asTime(m.lastSeen, now) >=
        now - PRESENCE_TIMEOUT_MS,
    );

    /** Room snapshot with my own member entry merged in (server timestamps
     * for my write are still pending, so patch it in client-side). */
    const withMe = (
      id: string,
      role: 'host' | 'guest',
    ): RoomSnapshot => ({
      ...snap,
      members: {
        ...(snap.members ?? {}),
        [id]: {
          displayName,
          kind,
          role,
          ...(role === 'host' ? { canControl: true } : {}),
          buffering: false,
          joinedAt: now,
          lastSeen: now,
        },
      },
    });

    // Host reclaiming their own room (e.g. after a crash or app restart).
    const hostKeyOk =
      hostKey &&
      snap.meta?.hostKeyHash === hashSecret(normalized, hostKey);
    if (hostKeyOk) {
      const hostId = snap.hostId;
      // Set the room identity BEFORE writing — patchRoom targets
      // `this.code`, which is still null here (and the member entry would
      // silently land under a bogus `parties/null` node, leaving this
      // device presence-only in the real room — no name, no role).
      this.code = normalized;
      this.memberId = hostId;
      await this.patchRoom({
        [`members/${hostId}`]: {
          displayName,
          kind,
          role: 'host',
          canControl: true,
          buffering: false,
          joinedAt: { '.sv': 'timestamp' },
          lastSeen: { '.sv': 'timestamp' },
        },
      });
      this.displayName = displayName;
      this.isHost = true;
      this.lastClockWrite = snap.clock ?? null;
      this.lastSnapshot = null;
      this.stopped = false;
      this.startTimers();
      return {
        type: 'joined',
        memberId: hostId,
        room: this.buildRoom(withMe(hostId, 'host'), now),
      };
    }

    // The password IS the entry key — it must match the room's.
    if (snap.meta?.passwordHash) {
      const ok = password
        ? hashSecret(normalized, password) === snap.meta.passwordHash
        : false;
      if (!ok) throw new Error(t('party.err.passWrong'));
    }
    if (live.length >= PARTY_MAX_MEMBERS) {
      throw new Error(t('party.err.full'));
    }

    const memberId = randomBytesHex(6);
    // Set the room identity BEFORE writing — see the reclaim branch above.
    this.code = normalized;
    this.memberId = memberId;
    await this.patchRoom({
      [`members/${memberId}`]: {
        displayName,
        kind,
        role: 'guest',
        // Guests start WITHOUT control — the host grants it per member.
        canControl: false,
        buffering: false,
        joinedAt: { '.sv': 'timestamp' },
        lastSeen: { '.sv': 'timestamp' },
      },
    });
    this.displayName = displayName;
    this.isHost = false;
    this.lastSnapshot = null;
    this.stopped = false;
    this.startTimers();
    return {
      type: 'joined',
      memberId,
      room: this.buildRoom(withMe(memberId, 'guest'), now),
    };
  }

  /**
   * Checks whether a room exists and is alive WITHOUT joining it — used
   * by the "return to your active room" banner after the app restarted.
   */
  async peek(
    password: string,
  ): Promise<{ name: string; members: number } | null> {
    const invalid = roomPasswordError(password);
    if (invalid) return null;
    const key = roomKeyFromPassword(password);
    try {
      const snap = await this.rtdb<RoomSnapshot | null>(
        'GET',
        `parties/${key}`,
      );
      if (snap == null || snap.hostId == null) return null;
      const now = Date.now();
      const hostEntry = snap.members?.[snap.hostId];
      const hostAlive =
        !!hostEntry &&
        FirebasePartyClient.asTime(hostEntry.lastSeen, now) >=
          now - HOST_GRACE_MS;
      if (!hostAlive) return null;
      const live = Object.values(snap.members ?? {}).filter(
        (m) =>
          FirebasePartyClient.asTime(m.lastSeen, now) >=
          now - PRESENCE_TIMEOUT_MS,
      );
      return {
        name: snap.meta?.name ?? '',
        members: live.length,
      };
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------ send()

  send(msg: ClientMessage): void {
    void this.handleSend(msg).catch(() => {
      // Transient REST failure — surface it so the UI can react.
      this.emit({ type: 'error', message: t('party.err.hiccup') });
    });
  }

  private async handleSend(msg: ClientMessage): Promise<void> {
    if (this.code == null || this.memberId == null) return;
    const me = this.memberId;

    switch (msg.type) {
      case 'play':
      case 'pause': {
        if (!this.isHost) return;
        this.lastPlayerSignalAt = Date.now();
        const positionSeconds =
          msg.positionSeconds ?? this.lastClockWrite?.positionSeconds ?? 0;
        await this.writeClock({
          positionSeconds,
          paused: msg.type === 'pause',
          updatedAt: Date.now(),
        });
        return;
      }
      case 'seek': {
        if (!this.isHost) return;
        this.lastPlayerSignalAt = Date.now();
        await this.writeClock({
          positionSeconds: Math.max(0, msg.positionSeconds),
          paused: this.lastClockWrite?.paused ?? false,
          updatedAt: Date.now(),
        });
        return;
      }
      case 'heartbeat': {
        if (!this.isHost) return;
        // v4.7.2 — THE ZOMBIE-BEAT MUZZLE (the «حلقة جديدة تبدأ من حيث
        // توقفت السابقة» + «بيوصل الفيديو لكن ما بيبدأ» reports). An
        // 'episode'/'content' switch parks the clock at 0, but the
        // OUTGOING player stays mounted until the content echo comes back
        // (poll latency + network) — and its 2 s heartbeats keep writing
        // the OLD episode's position OVER the parked clock. The next
        // PlayerCore mount then inherits the stale number: the new
        // episode starts where the old one was, or past its end entirely
        // (the video loads but never starts). For a short window after a
        // park, host heartbeats are the outgoing player's zombie beats —
        // drop them. The new player's own first beat lands after the
        // muzzle expires.
        if (Date.now() - this.clockParkedAt < 2_500) return;
        this.lastPlayerSignalAt = Date.now();
        const next: PartyClock = {
          positionSeconds: msg.positionSeconds,
          paused: msg.paused,
          updatedAt: Date.now(),
        };
        const last = this.lastClockWrite;
        const bigMove =
          !last ||
          Math.abs(last.positionSeconds - next.positionSeconds) >= 2 ||
          last.paused !== next.paused ||
          next.updatedAt - last.updatedAt >= 10000;
        if (bigMove) await this.writeClock(next);
        return;
      }
      case 'buffering': {
        await this.patchRoom({ [`members/${me}/buffering`]: msg.buffering });
        return;
      }
      case 'episode': {
        if (!this.isHost) return;
        await this.patchRoom({
          [`content/season`]: msg.season,
          [`content/episode`]: msg.episode,
          source: null,
          subtitles: null,
          browsing: null,
          // New episode → stale clock; park it at 0 until the host starts
          // playing and their first heartbeat writes real values.
          clock: FirebasePartyClient.serverClock({
            positionSeconds: 0,
            paused: true,
            updatedAt: Date.now(),
          }),
        });
        // v4.7.2 — park the LOCAL mirror too: `lastClockWrite` still held
        // the old episode's playing clock, so the away-host extrapolation
        // (which reads it and requires !paused) would resurrect the old
        // position over this park during the resolution window. A parked
        // clock is paused by definition — nothing extrapolates from it.
        this.lastClockWrite = {
          positionSeconds: 0,
          paused: true,
          updatedAt: Date.now(),
        };
        this.clockParkedAt = Date.now();
        return;
      }
      case 'browse': {
        if (!this.isHost) return;
        await this.patchRoom({
          source: null,
          subtitles: null,
          browsing: true,
        });
        return;
      }
      case 'content': {
        if (!this.isHost) return;
        await this.patchRoom({
          content: msg.content,
          source: null,
          subtitles: null,
          browsing: null,
          // New title → same stale-clock reset as an episode switch.
          clock: FirebasePartyClient.serverClock({
            positionSeconds: 0,
            paused: true,
            updatedAt: Date.now(),
          }),
        });
        // v4.7.2 — same local-mirror park + zombie-beat muzzle as the
        // episode switch (see case 'heartbeat').
        this.lastClockWrite = {
          positionSeconds: 0,
          paused: true,
          updatedAt: Date.now(),
        };
        this.clockParkedAt = Date.now();
        return;
      }
      case 'source': {
        if (!this.isHost) return;
        await this.patchRoom({
          source: {
            uri: msg.uri.slice(0, PARTY_URI_MAX),
            kind: msg.kind,
            ...(msg.referer
              ? { referer: msg.referer.slice(0, PARTY_URI_MAX) }
              : {}),
            ...(msg.origin
              ? { origin: msg.origin.slice(0, PARTY_URI_MAX) }
              : {}),
            ...(msg.sourceId ? { sourceId: msg.sourceId.slice(0, 80) } : {}),
          },
        });
        return;
      }
      case 'subtitles': {
        if (!this.isHost) return;
        await this.patchRoom({ subtitles: msg.subtitles ?? null });
        return;
      }
      case 'control': {
        if (this.isHost) return;
        // Only members the host granted control may send requests; the
        // host ALSO enforces this when consuming the request (below).
        const mine = this.lastSnapshot?.members?.[me];
        if (mine?.canControl !== true && mine?.role !== 'host') return;
        await this.patchRoom({
          control: {
            from: me,
            action: msg.action,
            ...(msg.positionSeconds != null
              ? { positionSeconds: msg.positionSeconds }
              : {}),
            at: { '.sv': 'timestamp' },
          },
        });
        return;
      }
      case 'grant': {
        if (!this.isHost) return;
        await this.patchRoom({
          [`members/${msg.memberId}/canControl`]: msg.canControl,
        });
        return;
      }
      case 'transfer': {
        if (!this.isHost) return;
        // Hand the host seat to a member and leave: the room survives
        // under the new host (the old host's member entry is removed).
        await this.patchRoom({
          hostId: msg.memberId,
          [`members/${msg.memberId}/role`]: 'host',
          [`members/${msg.memberId}/canControl`]: true,
          [`members/${me}`]: null,
        });
        this.stopTimers();
        this.stopped = true;
        this.code = null;
        this.memberId = null;
        this.isHost = false;
        return;
      }
      case 'end': {
        if (!this.isHost) return;
        // End the session for EVERYONE — the node is really deleted.
        await this.endRoom();
        return;
      }
      case 'chat':
      case 'reaction': {
        await this.rtdb('POST', this.roomPath('chat'), {
          from: me,
          // Snapshotted so the line stays attributed even after the
          // sender leaves (members lookup would miss them).
          name: this.displayName,
          ...(msg.type === 'chat' ? { text: msg.text } : { emoji: msg.emoji }),
          at: { '.sv': 'timestamp' },
        });
        await this.trimChat();
        return;
      }
      case 'leave': {
        await this.leaveRoom();
        return;
      }
      default:
        return;
    }
  }

  private async writeClock(clock: PartyClock): Promise<void> {
    if (this.code == null) return;
    // v4.7.0 — the LOCAL clock stays the mirror (bigMove + the away-host
    // extrapolation read it with this device's own wall clock); the WIRE
    // value carries the server timestamp so every READER converts through
    // one shared timeline instead of trusting the host's handset clock.
    this.lastClockWrite = clock;
    await this.patchRoom({ clock: FirebasePartyClient.serverClock(clock) });
  }

  /** Public, awaitable leave — used by `useWatchParty.leaveRoom` so the UI
   *  can navigate only after the host hand-off / node delete settled. */
  async leave(): Promise<void> {
    await this.leaveRoom();
  }

  /** Public, awaitable end — used by `useWatchParty.endRoom`. */
  async end(): Promise<void> {
    await this.endRoom();
  }

  private async leaveRoom(): Promise<void> {
    if (this.code == null || this.memberId == null) return;
    const code = this.code;
    const me = this.memberId;
    this.stopTimers();
    this.stopped = true;
    this.code = null;
    this.memberId = null;
    try {
      if (this.isHost) {
        // Host leaving WITHOUT explicitly ending: hand the room to the
        // longest-standing live member so the session survives; if nobody
        // else is there the room ends (node deleted).
        const snap = await this.rtdb<RoomSnapshot | null>(
          'GET',
          `parties/${code}`,
        );
        const now = Date.now();
        const candidates = Object.entries(snap?.members ?? {})
          .filter(
            ([id, m]) =>
              id !== me &&
              FirebasePartyClient.asTime(m.lastSeen, now) >=
                now - PRESENCE_TIMEOUT_MS,
          )
          .sort(
            (a, b) =>
              FirebasePartyClient.asTime(a[1].joinedAt, now) -
              FirebasePartyClient.asTime(b[1].joinedAt, now),
          );
        const heir = candidates[0];
        if (heir) {
          await this.rtdb('PATCH', `parties/${code}`, {
            hostId: heir[0],
            [`members/${heir[0]}/role`]: 'host',
            [`members/${heir[0]}/canControl`]: true,
            [`members/${me}`]: null,
          });
        } else {
          // Last one out — the room dies with me: the node is deleted and
          // `ended` is emitted so this device's history trace dies too.
          await this.rtdb('DELETE', `parties/${code}`).catch(() => {});
          this.emit({ type: 'ended', reason: 'The room has ended.', code });
        }
      } else {
        await this.rtdb('PATCH', `parties/${code}`, {
          [`members/${me}`]: null,
        });
      }
    } catch {
      // Best effort.
    } finally {
      this.isHost = false;
    }
  }

  /**
   * Host-only: end the session for everyone — REALLY deletes the room
   * node. Members' next poll sees the room gone and reports `ended`.
   */
  async endRoom(): Promise<void> {
    const code = this.code;
    this.stopTimers();
    this.stopped = true;
    this.code = null;
    this.memberId = null;
    this.isHost = false;
    if (code) {
      await this.rtdb('DELETE', `parties/${code}`).catch(() => {});
      // The node is gone — announce the death so every listener (this
      // device included) erases its local history trace immediately: a
      // dead ephemeral room must leave no trace at all.
      this.emit({ type: 'ended', reason: 'The room has ended.', code });
    }
  }

  /**
   * REALLY deletes a room node from the database — used by the history
   * list's per-room and bulk delete. `asHost` (this device created the
   * room) deletes unconditionally, even if the room is still live; a
   * guest may only remove rooms whose host has gone silent (beyond the
   * host grace window), so clearing one's own history can never kill
   * someone else's live room. The room is identified by its PASSWORD.
   * Returns whether the node existed.
   */
  async deleteRoom(password: string, asHost: boolean): Promise<boolean> {
    const invalid = roomPasswordError(password);
    if (invalid) return false;
    const key = roomKeyFromPassword(password);
    try {
      const snap = await this.rtdb<RoomSnapshot | null>('GET', `parties/${key}`);
      if (snap == null) return false;
      if (!asHost) {
        const now = Date.now();
        const host = snap.hostId ? snap.members?.[snap.hostId] : null;
        const hostAlive =
          !!host &&
          FirebasePartyClient.asTime(host.lastSeen ?? 0, now) >=
            now - HOST_GRACE_MS;
        if (hostAlive) return false;
      }
      await this.rtdb('DELETE', `parties/${key}`);
      return true;
    } catch {
      return false;
    }
  }

  /** Keeps the chat node small so the state poll stays a few KB. */
  private async trimChat(): Promise<void> {
    const snap = this.lastSnapshot;
    const chat = snap?.chat;
    if (!chat || this.code == null) return;
    const keys = Object.keys(chat);
    if (keys.length <= CHAT_KEEP) return;
    const sorted = keys
      .map((key) => ({ key, at: chat[key]?.at ?? 0 }))
      .sort((a, b) => a.at - b.at);
    const excess = sorted.slice(0, sorted.length - CHAT_KEEP);
    if (excess.length === 0) return;
    const nulls: Record<string, null> = {};
    for (const { key } of excess) nulls[key] = null;
    await this.rtdb('PATCH', this.roomPath('chat'), nulls);
  }

  // -------------------------------------------------------------- loops

  private startTimers(): void {
    this.stopTimers();
    this.pollTimer = setInterval(() => {
      void this.poll();
    }, POLL_INTERVAL_MS);
    this.presenceTimer = setInterval(() => {
      void this.heartbeatPresence();
    }, PRESENCE_INTERVAL_MS);
    // Run one immediate cycle so join/create UIs update instantly.
    void this.poll();
  }

  /**
   * Refreshes presence RIGHT NOW (lastSeen + host-clock extrapolation).
   * Called when the app returns to the foreground — JS timers may have
   * been frozen in the background, and refreshing immediately keeps the
   * room alive for the members waiting on it.
   */
  refreshPresence(): void {
    if (this.stopped || this.code == null) return;
    void this.heartbeatPresence();
    void this.poll();
  }

  private async heartbeatPresence(): Promise<void> {
    if (this.code == null || this.memberId == null) return;
    try {
      // v4.7.0 — remember the LOCAL write instant: the next poll's snapshot
      // carries this write's SERVER-resolved lastSeen, and the pair measures
      // this device's clock skew against the database (the room's shared
      // timeline — see `serverSkewMs`).
      this.lastPresenceWriteAt = Date.now();
      await this.patchRoom({
        [`members/${this.memberId}/lastSeen`]: { '.sv': 'timestamp' },
      });
    } catch {
      // Transient; the next tick retries.
    }
    // Host's player went quiet — the host left the room screen (picking
    // new content) or the OS froze the backgrounded app's JS timers.
    // Keep the room clock advancing from the last known state so the
    // guests' stream never stalls: no pause while the host is away, no
    // catch-up jump when they return.
    if (
      this.isHost &&
      this.lastClockWrite &&
      !this.lastClockWrite.paused &&
      Date.now() - this.lastPlayerSignalAt > 12000
    ) {
      const now = Date.now();
      const elapsed = (now - this.lastClockWrite.updatedAt) / 1000;
      if (elapsed > 2) {
        await this.writeClock({
          positionSeconds: this.lastClockWrite.positionSeconds + elapsed,
          paused: false,
          updatedAt: now,
        }).catch(() => {});
      }
    }
  }

  /** v4.7.0 — THE ETAG POLL. The room node (chat included) can be tens
   * of KB; re-downloading it every second on every member was real
   * bandwidth on a slow network — bandwidth that competed with the video
   * itself. A conditional GET answers 304 with an EMPTY body while
   * nothing changed, so an idle room's poll costs one tiny round trip. */
  private async fetchRoomSnapshot(): Promise<RoomSnapshot | null> {
    const headers: Record<string, string> = { 'X-Firebase-ETag': 'true' };
    if (this.roomEtag) headers['If-None-Match'] = this.roomEtag;
    const res = await withTimeout(async (signal) =>
      fetch(`${this.dbUrl}/${this.roomPath()}.json`, { signal, headers }),
    );
    const etag =
      typeof res.headers?.get === 'function' ? res.headers.get('etag') : null;
    if (res.status === 304) {
      // Unchanged since the last full read — nothing to do.
      return this.lastSnapshot;
    }
    if (!res.ok) {
      throw new PartyHttpError(
        t('party.err.database', { status: String(res.status) }),
      );
    }
    const text = await res.text();
    if (etag) this.roomEtag = etag;
    if (!text || text === 'null') return null;
    return JSON.parse(text) as RoomSnapshot;
  }

  private async poll(): Promise<void> {
    if (this.pollBusy || this.code == null) return;
    this.pollBusy = true;
    try {
      const snap = await this.fetchRoomSnapshot();
      this.handleSnapshot(snap);
    } catch {
      // Network hiccup — the next tick retries.
    } finally {
      this.pollBusy = false;
    }
  }

  private handleSnapshot(snap: RoomSnapshot | null): void {
    if (this.stopped || this.code == null) return;
    const now = Date.now();

    // v4.7.0 — SERVER-CLOCK SKEW MEASUREMENT: my own member entry's
    // `lastSeen` is the server-resolved timestamp of the presence write I
    // stamped at `lastPresenceWriteAt` (device time). The difference is
    // my clock's offset against the database — the offset every room
    // reader needs now that clocks ride server time (see `serverClock`).
    const mine = this.memberId ? snap?.members?.[this.memberId] : undefined;
    if (mine && typeof mine.lastSeen === 'number' && this.lastPresenceWriteAt) {
      const sample = mine.lastSeen - this.lastPresenceWriteAt;
      if (Math.abs(sample) < 120_000) {
        this.serverSkewMs = this.skewConfident
          ? Math.round(this.serverSkewMs * 0.7 + sample * 0.3)
          : Math.round(sample);
        if (Math.abs(this.serverSkewMs) > 300_000) {
          this.serverSkewMs = this.serverSkewMs > 0 ? 300_000 : -300_000;
        }
        this.skewConfident = true;
      }
    }

    if (snap == null) {
      this.stopTimers();
      this.stopped = true;
      const deadKey = this.code;
      this.code = null;
      this.emit({
        type: 'ended',
        reason: 'The room has ended.',
        code: deadKey ?? undefined,
      });
      return;
    }

    const hostEntry = snap.hostId
      ? snap.members?.[snap.hostId]
      : undefined;
    // v4.7.1 — asTime, like every other lastSeen read: a missing or
    // non-numeric stamp (an unresolved {'.sv'} echo, a legacy node) must
    // read as "just now", NOT 0 — 0 declared a LIVE host dead on the very
    // next poll, which deleted the room out from under the members who
    // were still inside it (the room→null flip that crashed the room
    // screen pre-v4.7.1 and still tears sessions down today).
    const hostAlive =
      !!hostEntry &&
      FirebasePartyClient.asTime(hostEntry.lastSeen ?? 0, now) >=
        now - HOST_GRACE_MS;
    if (!hostAlive) {
      this.stopTimers();
      this.stopped = true;
      // The host went silent well beyond the grace window (app killed /
      // PiP closed without a graceful leave) — delete the orphaned room
      // node so nothing accumulates in the database. Guests kept watching
      // (the extrapolated clock) until now.
      const deadKey = this.code;
      this.code = null;
      if (deadKey) {
        void this.rtdb('DELETE', `parties/${deadKey}`).catch(() => {});
      }
      this.emit({
        type: 'ended',
        reason: t('party.err.expired'),
        code: deadKey ?? undefined,
      });
      return;
    }

    // The host seat can move (transfer) — track MY role changes.
    const iAmHost = snap.hostId === this.memberId;
    if (iAmHost !== this.isHost) {
      this.isHost = iAmHost;
      if (iAmHost) {
        // Seed the clock from the snapshot so heartbeats and the
        // extrapolation continue from where the old host left off.
        this.lastClockWrite = snap.clock ?? this.lastClockWrite ?? null;
      }
      this.emit({ type: 'role', role: iAmHost ? 'host' : 'guest' });
    }
    // And MY control permission (host grants/revokes).
    const myEntry = this.memberId
      ? snap.members?.[this.memberId]
      : undefined;
    const myControl = myEntry?.canControl === true || iAmHost;
    if (this.lastMyControl == null) {
      this.lastMyControl = myControl;
    } else if (this.lastMyControl !== myControl) {
      this.lastMyControl = myControl;
      this.emit({ type: 'granted', canControl: myControl });
    }

    const prev = this.lastSnapshot;
    if (prev == null) {
      this.lastSnapshot = snap;
      this.lastChatAt = this.maxChatAt(snap);
      this.lastControlAt = snap.control?.at ?? 0;
      this.emit({ type: 'state', room: this.buildRoom(snap, now) });
      return;
    }

    // ---- content identity -------------------------------------------
    const prevContent = prev.content;
    const nextContent = snap.content;
    if (!sameJson(prevContent, nextContent) && nextContent) {
      if (
        this.contentIdentityKey(prevContent) !==
        this.contentIdentityKey(nextContent)
      ) {
        this.emit({ type: 'content', content: nextContent });
      } else if (
        prevContent?.season !== nextContent.season ||
        prevContent?.episode !== nextContent.episode
      ) {
        this.emit({
          type: 'episode',
          season: nextContent.season ?? 0,
          episode: nextContent.episode ?? 0,
        });
      }
    }

    // ---- host clock --------------------------------------------------
    if (!sameJson(prev.clock, snap.clock) && snap.clock) {
      this.emit({ type: 'clock', clock: snap.clock });
    }

    // ---- host shell state --------------------------------------------
    if (!prev.browsing && snap.browsing) {
      this.emit({ type: 'browse' });
    }
    if (!sameJson(prev.source, snap.source)) {
      this.emit({
        type: 'source',
        source: snap.source ?? null,
      });
    }
    if (!sameJson(prev.subtitles, snap.subtitles)) {
      this.emit({ type: 'subtitles', subtitles: snap.subtitles ?? null });
    }

    // ---- members -----------------------------------------------------
    if (
      !sameJson(prev.members, snap.members) ||
      !sameJson(prev.meta?.passwordHash, snap.meta?.passwordHash)
    ) {
      this.emit({ type: 'state', room: this.buildRoom(snap, now) });
    }

    // ---- chat / reactions ---------------------------------------------
    this.emitNewChat(snap);

    // ---- guest control requests (host consumes) -----------------------
    const control = snap.control;
    if (
      control &&
      control.at > this.lastControlAt &&
      control.from !== this.memberId
    ) {
      this.lastControlAt = control.at;
      if (this.isHost) {
        // Only requests from members the host GRANTED control apply;
        // anything else is discarded (always clear the node).
        const sender = control.from
          ? snap.members?.[control.from]
          : undefined;
        if (sender?.canControl === true) {
          this.emit({
            type: 'control',
            action: control.action,
            ...(control.positionSeconds != null
              ? { positionSeconds: control.positionSeconds }
              : {}),
          });
        }
        void this.patchRoom({ control: null }).catch(() => {});
      }
    }

    this.lastSnapshot = snap;
  }

  private maxChatAt(snap: RoomSnapshot): number {
    let max = 0;
    for (const entry of Object.values(snap.chat ?? {})) {
      if ((entry.at ?? 0) > max) max = entry.at ?? 0;
    }
    return max;
  }

  private emitNewChat(snap: RoomSnapshot): void {
    const chat = snap.chat;
    if (!chat) {
      // Chat node reset (trim) — nothing to do; old lines already shown.
      return;
    }
    // NOTE: own messages are NOT filtered out. A line posted locally comes
    // back through this poll — that's the only path that renders the
    // sender's own messages (there is no optimistic local append).
    const entries = Object.entries(chat)
      .filter(([, entry]) => (entry.at ?? 0) > this.lastChatAt)
      .sort((a, b) => (a[1].at ?? 0) - (b[1].at ?? 0));
    for (const [, entry] of entries) {
      // Prefer the name snapshotted at send time; fall back to the live
      // member list, then the raw member id (very old entries).
      const who =
        entry.name ??
        snap.members?.[entry.from]?.displayName ??
        entry.from;
      if (entry.text != null) {
        this.emit({
          type: 'chat',
          from: who,
          text: entry.text,
          at: entry.at ?? 0,
        });
      } else if (entry.emoji != null) {
        this.emit({
          type: 'reaction',
          from: who,
          emoji: entry.emoji,
          at: entry.at ?? 0,
        });
      }
    }
    const newMax = this.maxChatAt(snap);
    if (newMax > this.lastChatAt) this.lastChatAt = newMax;
  }
}

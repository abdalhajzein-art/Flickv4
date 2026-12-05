import { sha256 } from '@noble/hashes/sha2.js';
import {
  PARTY_CODE_LENGTH,
  PARTY_MAX_MEMBERS,
  PARTY_URI_MAX,
  type ClientMessage,
  type PartyClientKind,
  type PartyClock,
  type PartyContent,
  type PartyMember,
  type PartyRoom,
  type PartyRtcSignalPayload,
  type PartySource,
  type PartySubtitles,
  type PublicRoomSummary,
  type ServerMessage,
} from '@/src/party/protocol';

/**
 * Watch-party client backed by a Firebase Realtime Database over its REST
 * API (no Firebase SDK, no native module, no server to host).
 *
 * The database replaces the old WebSocket party server:
 *   /parties/<CODE>/meta         { createdAt, passwordHash?, hostKeyHash? }
 *   /parties/<CODE>/hostId       host member id
 *   /parties/<CODE>/content      PartyContent (title identity + season/episode)
 *   /parties/<CODE>/clock        { positionSeconds, paused, updatedAt }
 *   /parties/<CODE>/members/<id> { displayName, kind, role, buffering,
 *                                 joinedAt, lastSeen }
 *   /parties/<CODE>/source | embedUrl | subtitles | browsing
 *   /parties/<CODE>/rtcMembers/<id>  camera-grid membership
 *   /parties/<CODE>/chat/<pushId>     { from, text? | emoji?, at }
 *   /parties/<CODE>/signals/<pushId> { from, to, payload, at }
 *   /parties/<CODE>/control           guest → host control request
 *
 * Rooms are kept tiny (chat/signals trimmed) so the 1s state poll stays a
 * few KB. The DB rules must allow public read/write — REST queries are
 * avoided on purpose (they need `.indexOn` rules); everything is a plain
 * GET/PATCH/PUT/DELETE of the room node.
 */

export type PartyListener = (msg: ServerMessage) => void;

const POLL_INTERVAL_MS = 1000;
const PRESENCE_INTERVAL_MS = 8000;
const PRESENCE_TIMEOUT_MS = 30000;
const REQUEST_TIMEOUT_MS = 9000;
const CHAT_KEEP = 60;
const SIGNAL_MAX_AGE_MS = 20000;
const CREATE_ATTEMPTS = 6;

// Unambiguous uppercase alphabet (no 0/O, 1/I/L).
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

interface MemberEntry {
  displayName: string;
  kind: PartyClientKind;
  role?: 'host' | 'guest';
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

interface SignalEntry {
  from: string;
  to: string;
  payload: PartyRtcSignalPayload;
  at: number;
}

interface ControlEntry {
  from: string;
  action: 'play' | 'pause' | 'seek';
  positionSeconds?: number;
  at: number;
}

interface RoomSnapshot {
  meta?: { createdAt?: number; passwordHash?: string; hostKeyHash?: string };
  hostId?: string;
  content?: PartyContent;
  clock?: PartyClock;
  members?: Record<string, MemberEntry>;
  source?: PartySource | null;
  embedUrl?: string | null;
  subtitles?: PartySubtitles | null;
  browsing?: boolean;
  rtcMembers?: Record<string, boolean>;
  chat?: Record<string, ChatEntry>;
  signals?: Record<string, SignalEntry>;
  control?: ControlEntry | null;
}

const randomBytesHex = (bytes = 8): string => {
  let out = '';
  for (let i = 0; i < bytes * 2; i++) {
    out += Math.floor(Math.random() * 16).toString(16);
  }
  return out;
};

const randomCode = (): string =>
  Array.from(
    { length: PARTY_CODE_LENGTH },
    () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)],
  ).join('');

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

export class FirebasePartyClient {
  private listeners = new Set<PartyListener>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private presenceTimer: ReturnType<typeof setInterval> | null = null;
  private pollBusy = false;
  private stopped = true;

  private dbUrl: string;
  private code: string | null = null;
  private memberId: string | null = null;
  private isHost = false;
  private lastSnapshot: RoomSnapshot | null = null;
  private lastChatAt = 0;
  private lastControlAt = 0;
  private consumedSignalIds = new Set<string>();
  private lastClockWrite: PartyClock | null = null;

  constructor(dbUrl: string) {
    this.dbUrl = dbUrl.replace(/\/+$/, '');
  }

  get connected(): boolean {
    return !this.stopped && this.code != null;
  }

  subscribe(listener: PartyListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Verifies the database is reachable (no persistent connection needed). */
  async connect(): Promise<void> {
    await withTimeout(async (signal) => {
      const res = await fetch(`${this.dbUrl}/.json?shallow=true`, {
        signal,
      });
      if (!res.ok) {
        throw new Error('Could not reach the watch party database.');
      }
    });
  }

  disconnect(): void {
    this.stopTimers();
    this.stopped = true;
    this.code = null;
    this.memberId = null;
    this.isHost = false;
    this.lastSnapshot = null;
    this.lastChatAt = 0;
    this.lastControlAt = 0;
    this.consumedSignalIds.clear();
    this.lastClockWrite = null;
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
    return withTimeout(async (signal) => {
      const res = await fetch(`${this.dbUrl}/${path}.json`, {
        method,
        signal,
        headers: body !== undefined
          ? { 'Content-Type': 'application/json' }
          : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) {
        throw new Error(`Watch party database error (HTTP ${res.status}).`);
      }
      const text = await res.text();
      if (!text || text === 'null') return null as T;
      return JSON.parse(text) as T;
    });
  }

  private roomPath(child = ''): string {
    return `parties/${this.code}${child ? `/${child}` : ''}`;
  }

  private async patchRoom(update: Record<string, unknown>): Promise<void> {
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
      }));
    return {
      code: this.code ?? '',
      hostId,
      content: snap.content ?? {
        tmdbId: 0,
        mediaType: 'movie',
        title: '',
        posterPath: null,
      },
      clock: snap.clock ?? {
        positionSeconds: 0,
        paused: true,
        updatedAt: 0,
      },
      members,
      source: snap.source ?? null,
      embedUrl: snap.embedUrl ?? null,
      subtitles: snap.subtitles ?? null,
      locked: !!snap.meta?.passwordHash,
      browsing: !!snap.browsing,
      rtcMemberIds: Object.keys(snap.rtcMembers ?? {}),
    };
  }

  private contentIdentityKey(c?: PartyContent): string {
    if (!c) return '';
    return `${c.tmdbId}:${c.mediaType}:${c.title}`;
  }

  // ------------------------------------------------------ create / join

  async create(
    displayName: string,
    content: PartyContent,
    kind: PartyClientKind = 'player',
    clock?: PartyClock,
    password?: string,
  ): Promise<Extract<ServerMessage, { type: 'created' }>> {
    this.disconnect();
    const memberId = randomBytesHex(6);
    const hostKey = randomBytesHex(16);
    const now = Date.now();

    for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt++) {
      const code = randomCode();
      const existing = await this.rtdb<RoomSnapshot | null>(
        'GET',
        `parties/${code}`,
      );
      if (existing != null) continue;

      const room: RoomSnapshot = {
        meta: {
          createdAt: now,
          ...(password
            ? { passwordHash: hashSecret(code, password) }
            : {}),
          hostKeyHash: hashSecret(code, hostKey),
        },
        hostId: memberId,
        content,
        clock:
          clock ??
          { positionSeconds: 0, paused: true, updatedAt: now },
        members: {
          [memberId]: {
            displayName,
            kind,
            role: 'host',
            buffering: false,
            joinedAt: { '.sv': 'timestamp' } as unknown as number,
            lastSeen: { '.sv': 'timestamp' } as unknown as number,
          },
        },
      };
      await this.rtdb('PUT', `parties/${code}`, room);
      this.code = code;
      this.memberId = memberId;
      this.isHost = true;
      this.lastSnapshot = null;
      this.lastClockWrite = room.clock ?? null;
      this.stopped = false;
      this.startTimers();
      const built = this.buildRoom(room, now);
      return { type: 'created', memberId, room: built, hostKey };
    }
    throw new Error('Could not pick a free room code. Try again.');
  }

  async join(
    code: string,
    displayName: string,
    kind: PartyClientKind = 'player',
    hostKey?: string,
    password?: string,
  ): Promise<Extract<ServerMessage, { type: 'joined' }>> {
    this.disconnect();
    const normalized = code.trim().toUpperCase();
    const snap = await this.rtdb<RoomSnapshot | null>(
      'GET',
      `parties/${normalized}`,
    );
    if (snap == null || snap.hostId == null) {
      throw new Error('Room not found. Check the code and try again.');
    }

    const now = Date.now();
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
      await this.patchRoom({
        [`members/${hostId}`]: {
          displayName,
          kind,
          role: 'host',
          buffering: false,
          joinedAt: { '.sv': 'timestamp' },
          lastSeen: { '.sv': 'timestamp' },
        },
      });
      this.code = normalized;
      this.memberId = hostId;
      this.isHost = true;
      this.lastSnapshot = null;
      this.stopped = false;
      this.startTimers();
      return {
        type: 'joined',
        memberId: hostId,
        room: this.buildRoom(withMe(hostId, 'host'), now),
      };
    }

    if (snap.meta?.passwordHash) {
      const ok = password
        ? hashSecret(normalized, password) === snap.meta.passwordHash
        : false;
      if (!ok) throw new Error('Wrong password.');
    }
    if (live.length >= PARTY_MAX_MEMBERS) {
      throw new Error('Room is full.');
    }

    const memberId = randomBytesHex(6);
    await this.patchRoom({
      [`members/${memberId}`]: {
        displayName,
        kind,
        role: 'guest',
        buffering: false,
        joinedAt: { '.sv': 'timestamp' },
        lastSeen: { '.sv': 'timestamp' },
      },
    });
    this.code = normalized;
    this.memberId = memberId;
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

  // ------------------------------------------------------------ send()

  send(msg: ClientMessage): void {
    void this.handleSend(msg).catch(() => {
      // Transient REST failure — surface it so the UI can react.
      this.emit({ type: 'error', message: 'Watch party connection hiccup.' });
    });
  }

  private async handleSend(msg: ClientMessage): Promise<void> {
    if (this.code == null || this.memberId == null) return;
    const me = this.memberId;

    switch (msg.type) {
      case 'play':
      case 'pause': {
        if (!this.isHost) return;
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
        await this.writeClock({
          positionSeconds: Math.max(0, msg.positionSeconds),
          paused: this.lastClockWrite?.paused ?? false,
          updatedAt: Date.now(),
        });
        return;
      }
      case 'heartbeat': {
        if (!this.isHost) return;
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
          embedUrl: null,
          subtitles: null,
          browsing: null,
        });
        return;
      }
      case 'browse': {
        if (!this.isHost) return;
        await this.patchRoom({
          source: null,
          embedUrl: null,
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
          embedUrl: null,
          subtitles: null,
          browsing: null,
        });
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
          embedUrl: msg.embedUrl ?? null,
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
      case 'chat':
      case 'reaction': {
        await this.rtdb('POST', this.roomPath('chat'), {
          from: me,
          ...(msg.type === 'chat' ? { text: msg.text } : { emoji: msg.emoji }),
          at: { '.sv': 'timestamp' },
        });
        await this.trimChat();
        return;
      }
      case 'rtc-join': {
        await this.patchRoom({ [`rtcMembers/${me}`]: true });
        return;
      }
      case 'rtc-leave': {
        await this.rtdb(
          'PATCH',
          this.roomPath(),
          { [`rtcMembers/${me}`]: null },
        );
        return;
      }
      case 'rtc-signal': {
        await this.rtdb('POST', this.roomPath('signals'), {
          from: me,
          to: msg.to,
          payload: msg.payload,
          at: { '.sv': 'timestamp' },
        });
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
    this.lastClockWrite = clock;
    await this.patchRoom({ clock });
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
        // Host leaving ends the room for everyone.
        await this.rtdb('DELETE', `parties/${code}`);
      } else {
        await this.rtdb('PATCH', `parties/${code}`, {
          [`members/${me}`]: null,
          [`rtcMembers/${me}`]: null,
        });
      }
    } catch {
      // Best effort.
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

  private async heartbeatPresence(): Promise<void> {
    if (this.code == null || this.memberId == null) return;
    try {
      await this.patchRoom({
        [`members/${this.memberId}/lastSeen`]: { '.sv': 'timestamp' },
      });
    } catch {
      // Transient; the next tick retries.
    }
  }

  private async poll(): Promise<void> {
    if (this.pollBusy || this.code == null) return;
    this.pollBusy = true;
    try {
      const snap = await this.rtdb<RoomSnapshot | null>(
        'GET',
        this.roomPath(),
      );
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

    if (snap == null) {
      this.stopTimers();
      this.stopped = true;
      this.code = null;
      this.emit({ type: 'ended', reason: 'The room has ended.' });
      return;
    }

    const hostEntry = snap.hostId
      ? snap.members?.[snap.hostId]
      : undefined;
    const hostAlive =
      !!hostEntry &&
      (hostEntry.lastSeen ?? 0) >= now - PRESENCE_TIMEOUT_MS;
    if (!hostAlive) {
      this.stopTimers();
      this.stopped = true;
      this.code = null;
      this.emit({ type: 'ended', reason: 'Host left the room.' });
      return;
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
    if (!sameJson(prev.source, snap.source) || prev.embedUrl !== snap.embedUrl) {
      this.emit({
        type: 'source',
        source: snap.source ?? null,
        embedUrl: snap.embedUrl ?? null,
      });
    }
    if (!sameJson(prev.subtitles, snap.subtitles)) {
      this.emit({ type: 'subtitles', subtitles: snap.subtitles ?? null });
    }

    // ---- members / camera grid ---------------------------------------
    if (
      !sameJson(prev.members, snap.members) ||
      !sameJson(prev.meta?.passwordHash, snap.meta?.passwordHash)
    ) {
      this.emit({ type: 'state', room: this.buildRoom(snap, now) });
    }
    if (!sameJson(prev.rtcMembers, snap.rtcMembers)) {
      this.emit({
        type: 'rtc-peers',
        ids: Object.keys(snap.rtcMembers ?? {}),
      });
    }

    // ---- chat / reactions ---------------------------------------------
    this.emitNewChat(snap);

    // ---- WebRTC signaling --------------------------------------------
    this.emitNewSignals(snap, now);

    // ---- guest control requests (host consumes) -----------------------
    const control = snap.control;
    if (
      control &&
      control.at > this.lastControlAt &&
      control.from !== this.memberId
    ) {
      this.lastControlAt = control.at;
      if (this.isHost) {
        this.emit({
          type: 'control',
          action: control.action,
          ...(control.positionSeconds != null
            ? { positionSeconds: control.positionSeconds }
            : {}),
        });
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
    const entries = Object.entries(chat)
      .filter(
        ([, entry]) =>
          (entry.at ?? 0) > this.lastChatAt &&
          entry.from !== this.memberId,
      )
      .sort((a, b) => (a[1].at ?? 0) - (b[1].at ?? 0));
    for (const [, entry] of entries) {
      if (entry.text != null) {
        this.emit({
          type: 'chat',
          from: entry.from,
          text: entry.text,
          at: entry.at ?? 0,
        });
      } else if (entry.emoji != null) {
        this.emit({
          type: 'reaction',
          from: entry.from,
          emoji: entry.emoji,
          at: entry.at ?? 0,
        });
      }
    }
    const newMax = this.maxChatAt(snap);
    if (newMax > this.lastChatAt) this.lastChatAt = newMax;
  }

  private emitNewSignals(snap: RoomSnapshot, now: number): void {
    const signals = snap.signals;
    if (!signals || this.memberId == null) return;
    const mine: { key: string; entry: SignalEntry }[] = [];
    for (const [key, entry] of Object.entries(signals)) {
      if (
        entry.to === this.memberId &&
        !this.consumedSignalIds.has(key) &&
        now - (entry.at ?? 0) <= SIGNAL_MAX_AGE_MS
      ) {
        mine.push({ key, entry });
      }
    }
    for (const { entry } of mine) {
      this.emit({
        type: 'rtc-signal',
        from: entry.from,
        payload: entry.payload,
      });
    }
    if (mine.length > 0) {
      const nulls: Record<string, null> = {};
      for (const { key } of mine) {
        nulls[key] = null;
        this.consumedSignalIds.add(key);
      }
      void this.rtdb('PATCH', this.roomPath('signals'), nulls).catch(
        () => {},
      );
    }
  }
}

/** Lists live public rooms for the Join screen. */
export const fetchPublicRooms = async (
  dbUrl: string,
): Promise<PublicRoomSummary[]> => {
  try {
    const base = dbUrl.replace(/\/+$/, '');
    const rooms = await withTimeout(
      async (signal) => {
        const res = await fetch(`${base}/parties.json`, { signal });
        if (!res.ok) return null;
        const text = await res.text();
        if (!text || text === 'null') return null;
        return JSON.parse(text) as Record<string, RoomSnapshot>;
      },
    );
    if (!rooms) return [];
    const now = Date.now();
    return Object.entries(rooms)
      .map(([code, snap]) => {
        const members = Object.entries(snap.members ?? {}).filter(
          ([, m]) => (m.lastSeen ?? 0) >= now - PRESENCE_TIMEOUT_MS,
        );
        const hostAlive = snap.hostId
          ? (snap.members?.[snap.hostId]?.lastSeen ?? 0) >=
            now - PRESENCE_TIMEOUT_MS
          : false;
        return { code, snap, members, hostAlive };
      })
      .filter(
        ({ snap, hostAlive }) =>
          hostAlive && !snap.meta?.passwordHash,
      )
      .sort(
        (a, b) =>
          (b.snap.meta?.createdAt ?? 0) - (a.snap.meta?.createdAt ?? 0),
      )
      .slice(0, 30)
      .map(({ code, snap, members }) => ({
        code,
        title: snap.content?.title ?? '',
        posterPath: snap.content?.posterPath ?? null,
        mediaType: snap.content?.mediaType ?? 'movie',
        season: snap.content?.season ?? null,
        episode: snap.content?.episode ?? null,
        memberCount: members.length,
        locked: false,
        paused: snap.clock?.paused ?? true,
      }));
  } catch {
    return [];
  }
};

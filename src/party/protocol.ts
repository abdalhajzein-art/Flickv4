/**
 * Watch-party wire protocol. Keep in sync with the Firebase client in
 * `src/party/FirebasePartyClient.ts`.
 * Rooms carry content identity, a host clock, and optional host-published
 * stream/subtitle URLs.
 */

/** Stream URLs (signed m3u8s) are often far longer than a typical page link. */
export const PARTY_URI_MAX = 8192;

const STREAM_URI_RE = /\.(m3u8|mp4|webm|mkv)(\?|#|$)/i;

export const isPartyStreamUri = (uri: string): boolean =>
  /^https?:\/\//i.test(uri) && STREAM_URI_RE.test(uri);

export const partySourceKind = (uri: string): 'hls' | 'file' =>
  /\.m3u8(\?|#|$)/i.test(uri) ? 'hls' : 'file';

export const PARTY_MAX_MEMBERS = 8;
export const PARTY_SCHEME = 'flick';

/**
 * Rooms are identified by a user-chosen NAME (plus optional password) —
 * no more random codes. The name is normalized into the room key so that
 * "Movie Night" and "movie  night" land in the same room.
 */
export const ROOM_NAME_MAX = 32;
export const ROOM_NAME_MIN = 2;

const ROOM_KEY_FORBIDDEN = /[.$#[\]/\\\u0000-\u001f\u007f]/g;

/** Normalizes a user-typed room name to the Firebase room key. */
export const normalizeRoomKey = (raw: string): string =>
  raw
    .normalize('NFKC')
    .replace(ROOM_KEY_FORBIDDEN, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .slice(0, ROOM_NAME_MAX);

/** Validates a display room name; returns an Arabic error or null. */
export const roomNameError = (raw: string): string | null => {
  const name = raw.trim();
  if (name.length < ROOM_NAME_MIN) return 'الاسم قصير جداً — حرفان على الأقل.';
  if (name.length > ROOM_NAME_MAX) return `الاسم طويل — الحد ${ROOM_NAME_MAX} حرفاً.`;
  return null;
};

export const PARTY_REACTIONS = [
  '👍',
  '👎',
  '❤️',
  '😂',
  '😮',
  '👏',
  '🎉',
  '🔥',
  '😢',
] as const;
export type PartyReactionEmoji = (typeof PARTY_REACTIONS)[number];
export const isPartyReaction = (
  emoji: string,
): emoji is PartyReactionEmoji =>
  (PARTY_REACTIONS as readonly string[]).includes(emoji);

export type PartyClientKind = 'player' | 'companion';
export type PartyRole = 'host' | 'guest';

export interface PartyContent {
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  title: string;
  posterPath?: string | null;
  season?: number;
  episode?: number;
  imdbId?: string | null;
  year?: string;
}

/**
 * Content of a freshly-created room: no title picked yet. Hosts replace it
 * with a real title via the `content` message once they pick something from
 * inside the room.
 */
export const PARTY_LOBBY_CONTENT: PartyContent = {
  tmdbId: 0,
  mediaType: 'movie',
  title: '',
  posterPath: null,
};

export const isLobbyContent = (content?: PartyContent | null): boolean =>
  !content || content.tmdbId === 0;

export interface PartyChatLine {
  from: string;
  text: string;
  at?: number;
}

export interface PartyClock {
  positionSeconds: number;
  paused: boolean;
  updatedAt: number;
}

export interface PartyMember {
  id: string;
  displayName: string;
  kind: PartyClientKind;
  role: PartyRole;
  buffering: boolean;
}

export interface PartySource {
  uri: string;
  kind: 'hls' | 'file';
  /** Playback-server Referer the native player sends (web proxy only). */
  referer?: string;
  /** Playback-server Origin the native player sends (web proxy only). */
  origin?: string;
  /** Streamflix extractor row the host is playing (e.g. `vidrock-orion`). */
  sourceId?: string;
}

export interface PartySubtitles {
  url: string;
  language: string;
  display: string;
  offsetSeconds: number;
}

export interface PartyRoom {
  /** Normalized room key (lower-cased name) — the Firebase path. */
  code: string;
  /** The host's display name for the room, e.g. "سينما الجمعة". */
  name: string;
  hostId: string;
  content: PartyContent;
  clock: PartyClock;
  members: PartyMember[];
  source?: PartySource | null;
  embedUrl?: string | null;
  subtitles?: PartySubtitles | null;
  locked?: boolean;
  /** Host left the player and is picking another title. */
  browsing?: boolean;
}

export type ClientMessage =
  | {
      type: 'create';
      displayName: string;
      kind: PartyClientKind;
      /** User-chosen room name (the room's identity). */
      name: string;
      content: PartyContent;
      clock?: PartyClock;
      password?: string;
    }
  | {
      type: 'join';
      displayName: string;
      kind: PartyClientKind;
      name: string;
      hostKey?: string;
      password?: string;
    }
  | { type: 'play'; positionSeconds?: number }
  | { type: 'pause'; positionSeconds?: number }
  | { type: 'seek'; positionSeconds: number }
  | { type: 'episode'; season: number; episode: number }
  | { type: 'browse' }
  | { type: 'content'; content: PartyContent }
  | { type: 'heartbeat'; positionSeconds: number; paused: boolean }
  | { type: 'buffering'; buffering: boolean }
  | {
      type: 'source';
      uri: string;
      kind: 'hls' | 'file';
      embedUrl?: string;
      referer?: string;
      origin?: string;
      sourceId?: string;
    }
  | { type: 'subtitles'; subtitles: PartySubtitles | null }
  | { type: 'control'; action: 'play' | 'pause' | 'seek'; positionSeconds?: number }
  | { type: 'chat'; text: string }
  | { type: 'reaction'; emoji: string }
  | { type: 'leave' };

export type ServerMessage =
  | { type: 'created'; memberId: string; room: PartyRoom; hostKey: string }
  | { type: 'joined'; memberId: string; room: PartyRoom }
  | { type: 'state'; room: PartyRoom }
  | { type: 'clock'; clock: PartyClock }
  | { type: 'episode'; season: number; episode: number }
  | { type: 'browse' }
  | { type: 'content'; content: PartyContent }
  | { type: 'source'; source: PartySource | null; embedUrl?: string | null }
  | { type: 'subtitles'; subtitles: PartySubtitles | null }
  | { type: 'control'; action: 'play' | 'pause' | 'seek'; positionSeconds?: number }
  | { type: 'chat'; from: string; text: string; at: number }
  | { type: 'reaction'; from: string; emoji: string; at: number }
  | { type: 'error'; message: string }
  | { type: 'ended'; reason: string };

export const predictedHostTime = (clock: PartyClock, now = Date.now()): number => {
  if (clock.paused) return clock.positionSeconds;
  const elapsed = Math.max(0, (now - clock.updatedAt) / 1000);
  return clock.positionSeconds + elapsed;
};

/** Extracts the (URL-encoded) room NAME from a `flick://party/<name>` link. */
export const parsePartyRoomNameFromUrl = (url: string): string | null => {
  const decode = (part: string): string | null => {
    let decoded = part;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      // Not percent-encoded (or broken) — use as-is.
    }
    const trimmed = decoded.trim();
    return trimmed ? trimmed : null;
  };
  const quick = url.match(/(?:party|p)\/([^?#]+)/i);
  if (quick?.[1]) return decode(quick[1]);
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() === 'party') {
      const first = parsed.pathname.replace(/^\//, '').split('/')[0];
      return first ? decode(first) : null;
    }
  } catch {
    // ignore
  }
  return null;
};

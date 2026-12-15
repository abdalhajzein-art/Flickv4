/**
 * Watch-party wire protocol. Keep in sync with the Firebase client in
 * `src/party/FirebasePartyClient.ts`.
 * Rooms carry content identity, a host clock, and optional host-published
 * stream/subtitle URLs.
 */

import { t } from '@/src/i18n';
import { sha256 } from '@noble/hashes/sha2.js';
import { isYoutubeIdentityUri } from '@/src/utils/youtubeVideoId';
import { isLiveIdentityUri } from '@/src/utils/liveChannelId';

/** Stream URLs (signed m3u8s) are often far longer than a typical page link. */
export const PARTY_URI_MAX = 8192;

/** A media URI, as identified by the v2.7.0 strategy: extensioned media
 * files OR the extensionless playlists/proxies embed players hand out
 * (VidLink's proxied masters, ScreenScape's video.js sources — verified
 * live: those URLs serve real manifests but carry no .m3u8 suffix, and
 * the old extension-only regex silently dropped them from the room's
 * source snapshot + the resolved-source cache). */
const STREAM_URI_RE =
  /\.(m3u8|mp4|webm|mkv)(\?|#|$)|(mpegurl|\/playlist|\/manifest|\/hls)(\/|\?|#|$)/i;

export const isPartyStreamUri = (uri: string): boolean =>
  // v4.3.0 — a YouTube video identity is a legitimate room source: it is
  // tiny, IP-independent and guarantees every member plays the SAME upload
  // while resolving their own direct URL. `kind` stays 'file' on the wire.
  // v4.6.0 — a live-channel identity joins the same family: every member
  // resolves the channel's OWN feeds from the shared index, so a rotating
  // CDN URL never strands the room.
  isYoutubeIdentityUri(uri) ||
  isLiveIdentityUri(uri) ||
  (/^https?:\/\//i.test(uri) && STREAM_URI_RE.test(uri));

export const partySourceKind = (uri: string): 'hls' | 'file' =>
  // v4.6.0 — a live channel plays as HLS (its feeds are m3u8 manifests).
  isLiveIdentityUri(uri) ||
  /(\.m3u8(\?|#|$)|mpegurl|\/playlist|\/manifest|\/hls)(\/|\?|#|$)/i.test(uri)
    ? 'hls'
    : 'file';

export const PARTY_MAX_MEMBERS = 8;
export const PARTY_SCHEME = 'flick';

/**
 * Rooms are EPHEMERAL sessions identified by the host-chosen PASSWORD —
 * the password IS the room code. The display NAME is just a label; the
 * Firebase key is derived from the password, so guests never have to type
 * the room's name — only their own name and the password.
 */
export const ROOM_NAME_MAX = 32;
export const ROOM_NAME_MIN = 2;
export const ROOM_PASSWORD_MIN = 4;
export const ROOM_PASSWORD_MAX = 64;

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

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * The room's Firebase key, derived from its password — two rooms with the
 * same password are the same room, so an identical password on a live room
 * is rejected at creation. Hex output is always a legal RTDB key.
 */
export const roomKeyFromPassword = (password: string): string => {
  const normalized = password.normalize('NFKC').trim();
  return toHex(sha256(new TextEncoder().encode(`flick-room:${normalized}`))).slice(0, 24);
};

/** Validates a display room name; returns an Arabic error or null. */
export const roomNameError = (raw: string): string | null => {
  const name = raw.trim();
  if (name.length < ROOM_NAME_MIN) return t('party.err.nameShort');
  if (name.length > ROOM_NAME_MAX) return t('party.err.nameLong', { max: ROOM_NAME_MAX });
  return null;
};

/** Validates a room password (the room's identity); Arabic error or null. */
export const roomPasswordError = (raw: string): string | null => {
  const password = raw.trim();
  if (password.length < ROOM_PASSWORD_MIN) {
    return t('party.err.passShort', { min: ROOM_PASSWORD_MIN });
  }
  if (password.length > ROOM_PASSWORD_MAX) {
    return t('party.err.passLong', { max: ROOM_PASSWORD_MAX });
  }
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

/**
 * v4.5.0 — a YouTube upload as room CONTENT (not just a room source).
 * The tab's «شاهد مع صديق» and the in-room picker's YouTube mode both
 * publish this: `tmdbId` stays 0 (no TMDB identity exists), and the
 * optional `youtube` payload carries the video. Wire-compatible with
 * older clients: unknown fields are ignored by Firebase JSON, and
 * `isLobbyContent` below still keys off BOTH markers.
 */
export interface PartyYoutubeMeta {
  videoId: string;
  channel?: string | null;
  durationSec?: number;
}

/**
 * v4.6.0 — a live TV channel as room CONTENT. Same wire-compatibility
 * law as the YouTube payload: unknown fields are ignored by Firebase
 * JSON and older clients.
 */
export interface PartyChannelMeta {
  /** Stable index id (iptv-org tvg-id or the name-hash fallback). */
  channelId: string;
  /** Playlist country code the channel was picked from (resolution lane). */
  country: string;
  /** Channel logo URL (absolute) — renders verbatim as the room poster. */
  logo?: string | null;
}

export interface PartyContent {
  tmdbId: number;
  mediaType: 'movie' | 'tv' | 'youtube' | 'channel';
  title: string;
  posterPath?: string | null;
  season?: number;
  episode?: number;
  imdbId?: string | null;
  year?: string;
  /** Present only when mediaType === 'youtube'. */
  youtube?: PartyYoutubeMeta;
  /** Present only when mediaType === 'channel'. */
  channel?: PartyChannelMeta;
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
  !content ||
  (content.tmdbId === 0 &&
    !content.youtube?.videoId &&
    !content.channel?.channelId);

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
  /** Whether the host let this member control playback. Host is always true. */
  canControl: boolean;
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
  /** Password-derived Firebase path key (see `roomKeyFromPassword`). */
  code: string;
  /** The host's display name for the room, e.g. "سينما الجمعة". */
  name: string;
  hostId: string;
  content: PartyContent;
  clock: PartyClock;
  members: PartyMember[];
  source?: PartySource | null;
  subtitles?: PartySubtitles | null;
  /** Password is always required — kept for deep-link prefills. */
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
      hostKey?: string;
      /** The room's password — the room's identity. No room name needed. */
      password: string;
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
      referer?: string;
      origin?: string;
      sourceId?: string;
    }
  | { type: 'subtitles'; subtitles: PartySubtitles | null }
  | { type: 'control'; action: 'play' | 'pause' | 'seek'; positionSeconds?: number }
  | { type: 'chat'; text: string }
  | { type: 'reaction'; emoji: string }
  | {
      /** Host only: let a member control playback (or take it away). */
      type: 'grant';
      memberId: string;
      canControl: boolean;
    }
  | {
      /** Host only: hand the host role to a member and leave the room. */
      type: 'transfer';
      memberId: string;
    }
  | { type: 'end' }
  | { type: 'leave' };

export type ServerMessage =
  | { type: 'created'; memberId: string; room: PartyRoom; hostKey: string }
  | { type: 'joined'; memberId: string; room: PartyRoom }
  | { type: 'state'; room: PartyRoom }
  | { type: 'clock'; clock: PartyClock }
  | { type: 'episode'; season: number; episode: number }
  | { type: 'browse' }
  | { type: 'content'; content: PartyContent }
  | { type: 'source'; source: PartySource | null }
  | { type: 'subtitles'; subtitles: PartySubtitles | null }
  | { type: 'control'; action: 'play' | 'pause' | 'seek'; positionSeconds?: number }
  | { type: 'chat'; from: string; text: string; at: number }
  | { type: 'reaction'; from: string; emoji: string; at: number }
  /** My membership role changed (e.g. the host handed the room to me). */
  | { type: 'role'; role: PartyRole }
  /** The host granted (or revoked) my playback control. */
  | { type: 'granted'; canControl: boolean }
  | { type: 'error'; message: string }
  /** The room died (host ended it / last member out / node gone).
   *  `code` lets every listener erase its local history trace — a dead
   *  ephemeral room must leave no trace, not even in the Rooms list. */
  | { type: 'ended'; reason: string; code?: string };

export const predictedHostTime = (clock: PartyClock, now = Date.now()): number => {
  if (clock.paused) return clock.positionSeconds;
  const elapsed = Math.max(0, (now - clock.updatedAt) / 1000);
  return clock.positionSeconds + elapsed;
};

/** A parsed `flick://party/...` invite: the room's display name and its
 *  password (the actual room identity — guests only need this + their name). */
export interface PartyInvite {
  name: string | null;
  password: string | null;
}

const decodePart = (part: string): string => {
  let decoded = part;
  try {
    decoded = decodeURIComponent(part);
  } catch {
    // Not percent-encoded (or broken) — use as-is.
  }
  return decoded.trim();
};

/** Extracts the room name + password from a `flick://party/<name>?p=<pw>` link. */
export const parsePartyInviteFromUrl = (url: string): PartyInvite => {
  const invite: PartyInvite = { name: null, password: null };
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() === 'party') {
      const first = parsed.pathname.replace(/^\//, '').split('/')[0];
      invite.name = first ? decodePart(first) || null : null;
      const pw = parsed.searchParams.get('p') ?? parsed.searchParams.get('password');
      if (pw) invite.password = decodePart(pw) || null;
      return invite;
    }
  } catch {
    // Not a URL — try the quick path form below.
  }
  const quick = url.match(/(?:party|p)\/([^?#]+)/i);
  if (quick?.[1]) {
    invite.name = decodePart(quick[1]) || null;
    const pwMatch = url.match(/[?&](?:p|password)=([^&#]+)/i);
    if (pwMatch?.[1]) invite.password = decodePart(pwMatch[1]) || null;
  }
  return invite;
};

/** Extracts the (URL-encoded) room NAME from a `flick://party/<name>` link. */
export const parsePartyRoomNameFromUrl = (url: string): string | null =>
  parsePartyInviteFromUrl(url).name;

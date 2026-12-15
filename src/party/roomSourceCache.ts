import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactVideoSource } from 'react-native-video';
import type { PartyContent } from '@/src/party/protocol';
import { isYoutubeIdentityUri } from '@/src/utils/youtubeVideoId';
import { isLiveIdentityUri } from '@/src/utils/liveChannelId';

/**
 * Resolved-source cache for the watch-party room.
 *
 * THE PROBLEM IT FIXES: a member who backed out of the Room screen
 * (temporary exit — the room itself stays joined in the background) and
 * came back used to land on "Finding stream…" ALL OVER AGAIN: the screen
 * remounts, its resolution state resets, and the whole scrape/REST
 * resolution cycle re-runs. For a GUEST that meant re-buffering from zero
 * to catch up with everyone; for a HOST it was worse — their fresh
 * `PlayerCore` mount re-resolved and re-published a NEW source to the
 * room, briefly tearing down every guest's playback mid-scene.
 *
 * THE FIX: RoomScreen caches the resolved source (plus the content
 * identity and playhead it was resolved for) the moment `finish()` lands.
 * On remount, if the room's current content matches the cached entry, the
 * cached source is reused INSTANTLY — no resolver run, no host re-publish,
 * no guest stall. Cache entries expire after RESOLVED_SOURCE_TTL_MS or
 * when the content identity changes, so a stale CDN link from yesterday
 * never plays.
 *
 * Sources are cached WITHOUT headers on purpose: playback headers are
 * derived from the ACTIVE SERVER at play time (they can differ from the
 * server that resolved the URL — e.g. after a manual server switch — and
 * `playbackHeadersFor` at replay time is the freshest truth).
 */

const STORAGE_KEY = 'flick.room.resolvedSource.v1';

interface CachedResolvedSource {
  /** Content identity this source was resolved for. */
  contentKey: string;
  /** Server id the resolution ran against (diagnostics / eviction). */
  serverId: string;
  /** The resolved media URI. */
  uri: string;
  /** 'hls' | 'file' — mirrors PartySource['kind']. */
  kind: 'hls' | 'file';
  /** When this entry was written (ms epoch). */
  savedAt: number;
  /** Playback headers the provider link required (Referer/UA…) — kept so a
   *  cached replay works without re-resolving (provider links carry their
   *  own headers; there is no active-server fallback anymore). */
  headers?: Record<string, string>;
}

/** 6 hours — CDN links from scraped hosts rarely live longer. */
const RESOLVED_SOURCE_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * v2.8.0 — WATCH-PARTY-SAFE TTL. Two link families are BOUND TO THE
 * MINTING DEVICE'S IDENTITY and expire far faster than six hours:
 *
 *  • Dailymotion manifests (`…m3u8?sec=…`) — the `sec` token is signed
 *    for the REQUESTING IP and lapses within ~1h: replaying yesterday's
 *    "instant resume" entry would feed every re-entering member a 403.
 *  • googlevideo URLs (`…pot=…` / the /pot/ path segment) — bound to the
 *    PO token's content + IP, same class of expiry.
 *
 * A cached entry whose URI is token-bound (or whose host is one of the
 * tokenized CDNs) therefore lives SHORT (45 min — inside the observed
 * token windows) and the room falls back to a fresh per-device resolve
 * after that, which is exactly the watch-party law: every device mints
 * its own links. Tokenless direct files (arabseed's cdn.makeup) keep
 * the long TTL — they are guest-safe by construction.
 */
const TOKENIZED_SOURCE_TTL_MS = 45 * 60 * 1000;
const TOKENIZED_URI_RE =
  /[?&](sec|pot|sig|signature|token|exp|expires)=|(?:^|\/)pot\/|googlevideo\.com|dailymotion\.com\/cdn|link\.cddn\.space/i;

const ttlForUri = (uri: string): number =>
  // v4.3.0 — a video identity carries NO signed CDN token. Even if an
  // encoded title happens to contain `&exp=`, it is not IP-bound and
  // must keep the long room cache lifetime.
  // v4.6.0 — the live-channel identity joins the same family: it is a
  // stable index key, never a signed CDN URL.
  isYoutubeIdentityUri(uri) || isLiveIdentityUri(uri)
    ? RESOLVED_SOURCE_TTL_MS
    : TOKENIZED_URI_RE.test(uri)
      ? TOKENIZED_SOURCE_TTL_MS
      : RESOLVED_SOURCE_TTL_MS;

const isValidCache = (
  entry: Partial<CachedResolvedSource> | null,
): entry is CachedResolvedSource =>
  !!entry &&
  typeof entry.contentKey === 'string' &&
  entry.contentKey.length > 0 &&
  typeof entry.serverId === 'string' &&
  typeof entry.uri === 'string' &&
  entry.uri.length > 0 &&
  (entry.kind === 'hls' || entry.kind === 'file') &&
  typeof entry.savedAt === 'number' &&
  Number.isFinite(entry.savedAt);

export const roomContentKey = (content: PartyContent): string =>
  // v4.5.0 — YouTube content carries tmdbId 0 for EVERY upload, so the
  // videoId must be part of the identity or every YouTube video would
  // collide onto one cache entry (instant re-entry would adopt the
  // PREVIOUS video's stream). v4.6.0 — channel ids follow the same law.
  `${content.mediaType}:${content.tmdbId}:${content.season ?? ''}:${
    content.episode ?? ''
  }${content.youtube?.videoId ? `:yt:${content.youtube.videoId}` : ''}${
    content.channel?.channelId ? `:ch:${content.channel.channelId}` : ''
  }`;

/** Persist a resolved source for the given content + server. */
export const saveResolvedSource = async (
  content: PartyContent,
  serverId: string,
  source: Pick<CachedResolvedSource, 'uri' | 'kind'> & {
    headers?: Record<string, string>;
  },
): Promise<void> => {
  try {
    const entry: CachedResolvedSource = {
      contentKey: roomContentKey(content),
      serverId,
      uri: source.uri,
      kind: source.kind,
      savedAt: Date.now(),
      ...(source.headers && Object.keys(source.headers).length
        ? { headers: source.headers }
        : {}),
    };
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
  } catch {
    // Storage full/unavailable — the cache is best-effort only.
  }
};

/**
 * Fetch a fresh cached source for the content, or null. "Fresh" = the
 * content identity matches AND the entry is within its TTL. Mismatched or
 * expired entries are dropped on read.
 */
export const loadResolvedSource = async (
  content: PartyContent,
): Promise<{
  uri: string;
  kind: 'hls' | 'file';
  serverId: string;
  headers?: Record<string, string>;
} | null> => {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedResolvedSource> | null;
    if (!isValidCache(parsed)) {
      void AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
      return null;
    }
    if (parsed.contentKey !== roomContentKey(content)) return null;
    const ttl = ttlForUri(parsed.uri);
    if (Date.now() - parsed.savedAt > ttl) {
      void AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
      return null;
    }
    return {
      uri: parsed.uri,
      kind: parsed.kind,
      serverId: parsed.serverId,
      ...(parsed.headers ? { headers: parsed.headers } : {}),
    };
  } catch {
    return null;
  }
};

/** Turn a cached entry into a `PlayerCore` source. Headers come from the
 *  cache when present (provider-engine links carry their own); the
 *  fallback argument covers legacy entries saved without them. */
export const cachedSourceToVideoSource = (
  cached: { uri: string; kind: 'hls' | 'file'; headers?: Record<string, string> },
  headers?: Record<string, string>,
): ReactVideoSource => ({
  uri: cached.uri,
  type: cached.kind === 'hls' || cached.uri.includes('.m3u8') ? 'm3u8' : undefined,
  headers: cached.headers ?? headers ?? {},
});

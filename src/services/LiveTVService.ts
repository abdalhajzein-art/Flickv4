/**
 * Live TV service (v4.6.0) — the TV tab's and the player's one gateway to
 * the public iptv-org index (https://iptv-org.github.io).
 *
 * DESIGN LAWS (each mirrors a YouTube-tab law from v4.5.0):
 *
 *  • ONE fetch per country, cached twice: an in-memory map for instant
 *    tab switches + AsyncStorage (12 h TTL) for instant cold opens. The
 *    index refreshes daily; a day-old channel list is exactly as useful
 *    as a fresh one, and a user flipping Syria→Lebanon→Syria must never
 *    pay three downloads.
 *  • The room NEVER publishes a raw feed URL. It publishes the tiny
 *    `flick-live://channel/<id>` identity; every device resolves its own
 *    feeds from its own (cached) index — a host's CDN URL can be dead on
 *    the guest's side of the world while the identity still resolves.
 *  • Failover is per-feed: iptv-org often lists several feeds for one
 *    channel; the player walks them before giving up.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ExtractorLink } from '@/src/providers/types';
import {
  LIVE_IDENTITY_PREFIX,
  isLiveIdentityUri,
  liveChannelField,
  liveChannelIdOf,
  liveChannelUri,
} from '@/src/utils/liveChannelId';
import {
  parseIptvPlaylist,
  type LiveChannel,
  type LiveFeed,
} from '@/src/services/livePlaylist';

const COUNTRY_URL = (code: string) =>
  `https://iptv-org.github.io/iptv/countries/${code.toLowerCase()}.m3u`;

/** Playlist requests carry a plain mobile-browser UA (the index's CDN
 *  rejects empty UAs sporadically). */
const INDEX_UA =
  'Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36';

const PLAYLIST_TIMEOUT_MS = 12_000;
const PLAYLIST_ATTEMPTS = 2;
/** One day — the index refreshes daily; nothing older is worth replaying. */
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_KEY = (code: string) => `flick.live.country.${code}.v1`;
const FAVORITES_KEY = 'flick.live.favorites.v1';
const MAX_FAVORITES = 60;

// ------------------------------------------------------------- mem caches

const memoryCache = new Map<string, { at: number; channels: LiveChannel[] }>();
/** A country whose fetch is already in flight — parallel callers await
 *  the SAME promise (two tabs opening simultaneously share one fetch). */
const inflight = new Map<string, Promise<LiveChannel[]>>();

const isFresh = (at: number): boolean => Date.now() - at < CACHE_TTL_MS;

const fetchPlaylist = async (code: string): Promise<string> => {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < PLAYLIST_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PLAYLIST_TIMEOUT_MS);
    try {
      const res = await fetch(COUNTRY_URL(code), {
        signal: controller.signal,
        headers: { 'User-Agent': INDEX_UA, Accept: '*/*' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (!text.includes('#EXTINF')) throw new Error('not a playlist');
      return text;
    } catch (e) {
      lastError = e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('playlist fetch failed');
};

/** Every channel of a country — memory cache, then AsyncStorage, then the
 *  network (which refills both). Never rejects: network failure with an
 *  expired disk cache falls back to the stale list rather than nothing. */
export const loadCountryChannels = async (code: string): Promise<LiveChannel[]> => {
  const country = code.trim().toLowerCase();
  const memo = memoryCache.get(country);
  if (memo && isFresh(memo.at)) return memo.channels;

  const pending = inflight.get(country);
  if (pending) return pending;

  const load = (async () => {
    // Expired disk copy — keep it as the network's fallback.
    let staleFallback: LiveChannel[] | null = null;
    try {
      const raw = await AsyncStorage.getItem(CACHE_KEY(country));
      if (raw) {
        const parsed = JSON.parse(raw) as { at: number; channels: LiveChannel[] };
        if (Array.isArray(parsed?.channels)) {
          if (isFresh(parsed.at)) {
            memoryCache.set(country, { at: parsed.at, channels: parsed.channels });
            return parsed.channels;
          }
          staleFallback = parsed.channels;
        }
      }
    } catch {
      // Corrupt cache — refetch.
    }

    try {
      const text = await fetchPlaylist(country);
      const channels = parseIptvPlaylist(text, country);
      const at = Date.now();
      memoryCache.set(country, { at, channels });
      void AsyncStorage.setItem(
        CACHE_KEY(country),
        JSON.stringify({ at, channels }),
      ).catch(() => {});
      return channels;
    } catch (e) {
      if (staleFallback?.length) {
        // The index is unreachable but yesterday's list still mostly
        // works — the feeds are independent of the index's host.
        return staleFallback;
      }
      throw e;
    }
  })();

  inflight.set(country, load);
  try {
    return await load;
  } finally {
    inflight.delete(country);
  }
};

/**
 * Drop a country's caches (pull-to-refresh on the TV tab). Returns once
 * BOTH the memory entry and the disk entry are gone — an immediate
 * reload can never race back onto the stale copy.
 */
export const clearCountryCache = async (code: string): Promise<void> => {
  const country = code.trim().toLowerCase();
  memoryCache.delete(country);
  await AsyncStorage.removeItem(CACHE_KEY(country)).catch(() => {});
};

/**
 * The feeds behind a channel identity — what PlayerCore's live lane
 * mounts. Ensures the country index is loaded (identity carries the
 * playlist code) and returns the channel's feeds in failover order.
 * Returns null when the channel no longer exists in the index (dead
 * row, rotated playlist).
 */
export const resolveLiveChannel = async (
  channelId: string,
  country: string,
): Promise<LiveChannel | null> => {
  const channels = await loadCountryChannels(country);
  return channels.find((ch) => ch.id === channelId) ?? null;
};

// -------------------------------------------------------------- favorites

/** Persisted favorite channels (bounded, newest first). */
export const loadLiveFavorites = async (): Promise<LiveChannel[]> => {
  try {
    const raw = await AsyncStorage.getItem(FAVORITES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as LiveChannel[];
    return Array.isArray(parsed)
      ? parsed.filter((ch) => ch && typeof ch.id === 'string' && Array.isArray(ch.feeds))
      : [];
  } catch {
    return [];
  }
};

export const saveLiveFavorites = async (channels: LiveChannel[]): Promise<void> => {
  try {
    await AsyncStorage.setItem(
      FAVORITES_KEY,
      JSON.stringify(channels.slice(0, MAX_FAVORITES)),
    );
  } catch {
    // Best-effort only.
  }
};

export const isLiveFavorite = (
  favorites: readonly LiveChannel[],
  channelId: string,
): boolean => favorites.some((ch) => ch.id === channelId);

/** Add (to the top) or remove a channel; returns the new list. */
export const toggleLiveFavorite = (
  favorites: readonly LiveChannel[],
  channel: LiveChannel,
): LiveChannel[] => {
  if (favorites.some((ch) => ch.id === channel.id)) {
    return favorites.filter((ch) => ch.id !== channel.id);
  }
  return [channel, ...favorites].slice(0, MAX_FAVORITES);
};

// ------------------------------------------------------- the engine link

/**
 * Rebuild a first-class engine link from a `flick-live://channel/<id>`
 * identity — the exact twin of `youtubeNativeLinkFromUri`. The room's
 * applyContent puts this link through the same playEngineLink path a
 * scraped link takes, so quality chips, failover contracts and the
 * host's source publish all behave identically. PlayerCore resolves
 * the identity itself; `linkHeaders` must NOT stamp playback headers
 * on it (type 'live' — see providers/types.ts).
 */
export const liveNativeLinkFromUri = (uri: string): ExtractorLink | null => {
  if (!isLiveIdentityUri(uri)) return null;
  const id = liveChannelIdOf(uri);
  if (!id) return null;
  const title = liveChannelField(uri, 'title') ?? `Live ${id}`;
  return {
    source: 'live',
    name: `Live · ${title}`.slice(0, 60),
    url: uri,
    type: 'live',
    quality: 0,
    language: 'ar',
    sourceName: 'تلفزيون',
  };
};

/** Identity builder for the player/picker paths. */
export const liveChannelIdentityUri = (channel: {
  id: string;
  name: string;
  country: string;
  logo?: string | null;
}): string => {
  try {
    return liveChannelUri({
      channelId: channel.id,
      title: channel.name,
      country: channel.country,
      logo: channel.logo ?? null,
    });
  } catch {
    return `${LIVE_IDENTITY_PREFIX}${encodeURIComponent(channel.id)}`;
  }
};

/** True when a feed looks like HLS (player type routing). */
export const isLiveFeedHls = (feed: Pick<LiveFeed, 'url' | 'hls'>): boolean =>
  feed.hls || feed.url.includes('.m3u8');

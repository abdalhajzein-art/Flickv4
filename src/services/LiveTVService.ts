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
  parseGlobalPlaylist,
  parseIptvPlaylist,
  type LiveChannel,
  type LiveFeed,
} from '@/src/services/livePlaylist';

const COUNTRY_URL = (code: string) =>
  `https://iptv-org.github.io/iptv/countries/${code.toLowerCase()}.m3u`;

/** v4.6.1 — the GLOBAL index: the superset the filtered country playlists
 *  are cut from (famous channels like MBC 1 live here even when no country
 *  playlist lists them). ~2.6 MB of M3U text, ~11.5k channels. */
const GLOBAL_URL = 'https://iptv-org.github.io/iptv/index.m3u';

/** Playlist requests carry a plain mobile-browser UA (the index's CDN
 *  rejects empty UAs sporadically). */
const INDEX_UA =
  'Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36';

const PLAYLIST_TIMEOUT_MS = 12_000;
const PLAYLIST_ATTEMPTS = 2;
/** The global index is ~6× a country playlist — a slower phone on a slow
 *  network deserves a longer budget before the stale disk copy answers. */
const GLOBAL_PLAYLIST_TIMEOUT_MS = 25_000;
/** One day — the index refreshes daily; nothing older is worth replaying. */
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/**
 * v4.7.0 — STALE-WHILE-REVALIDATE grace (the «بطء جلب تبويب التلفزيون»
 * report). An EXPIRED disk copy used to be held hostage behind a full
 * network refetch — on a slow network the tab waited the whole timeout
 * (country: 2×12 s; global: 2×25 s) before showing channels it ALREADY
 * had. A list up to three days old is served instantly while the
 * refresh continues in the background; beyond that the honest
 * network-first path applies (yesterday's list may be a graveyard).
 */
const STALE_SERVE_MS = 3 * 24 * 60 * 60 * 1000;
const CACHE_KEY = (code: string) => `flick.live.country.${code}.v1`;
const FAVORITES_KEY = 'flick.live.favorites.v1';
const MAX_FAVORITES = 60;

/** v4.6.1 — the global index's raw M3U is ~2.6 MB; AsyncStorage rejects
 *  entries over ~2 MB on Android, so the TEXT is cached in ~1 MB chunks
 *  (rejoined + re-parsed on a cold open — cheaper than a multi-MB JSON of
 *  11k channel objects). Meta row: `{ at, chunks }`. */
const GLOBAL_CACHE_META_KEY = 'flick.live.global.meta.v1';
const GLOBAL_CACHE_CHUNK_KEY = (i: number) => `flick.live.global.chunk.${i}.v1`;
const GLOBAL_CACHE_CHUNK_SIZE = 1_000_000;

/** v4.6.1 — dead-feed memory. When a feed URL fails to PLAY on this
 *  device (funnel exhaustion, start-timeout, terminal stall) it is
 *  remembered for two days and ordered LAST on every resolve — the
 *  player stops walking corpses first (the «بيعمل بحث بلا جدوى» report). */
const DEAD_FEEDS_KEY = 'flick.live.deadfeeds.v1';
const DEAD_FEED_TTL_MS = 48 * 60 * 60 * 1000;
const MAX_DEAD_FEEDS = 400;
const deadFeeds = new Map<string, number>();
let deadFeedsLoaded = false;

const loadDeadFeeds = async (): Promise<void> => {
  if (deadFeedsLoaded) return;
  deadFeedsLoaded = true;
  try {
    const raw = await AsyncStorage.getItem(DEAD_FEEDS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, number>;
    const now = Date.now();
    for (const [url, at] of Object.entries(parsed)) {
      if (typeof at === 'number' && now - at < DEAD_FEED_TTL_MS) {
        deadFeeds.set(url, at);
      }
    }
  } catch {
    // Corrupt cache — start fresh.
  }
};

/** Remember that THIS device could not play a feed URL (bounded, TTL'd). */
export const reportLiveFeedFailure = (url: string): void => {
  if (!url) return;
  deadFeeds.set(url, Date.now());
  // FIFO trim: oldest entries go first.
  while (deadFeeds.size > MAX_DEAD_FEEDS) {
    const oldest = deadFeeds.keys().next().value;
    if (oldest == null) break;
    deadFeeds.delete(oldest);
  }
  const flush = () => {
    try {
      return AsyncStorage.setItem(DEAD_FEEDS_KEY, JSON.stringify(deadFeeds));
    } catch {
      return Promise.resolve();
    }
  };
  flush().catch(() => {});
};

export const isDeadLiveFeed = (url: string): boolean => {
  const at = deadFeeds.get(url);
  return at != null && Date.now() - at < DEAD_FEED_TTL_MS;
};

/** Failover order with this device's known-dead feeds LAST (stable). */
export const orderLiveFeeds = <T extends { url: string }>(feeds: readonly T[]): T[] => {
  return [...feeds].sort(
    (a, b) => Number(isDeadLiveFeed(a.url)) - Number(isDeadLiveFeed(b.url)),
  );
};

// ------------------------------------------------------------- mem caches

const memoryCache = new Map<string, { at: number; channels: LiveChannel[] }>();
/** A country whose fetch is already in flight — parallel callers await
 *  the SAME promise (two tabs opening simultaneously share one fetch). */
const inflight = new Map<string, Promise<LiveChannel[]>>();

const isFresh = (at: number): boolean => Date.now() - at < CACHE_TTL_MS;

const fetchText = async (
  url: string,
  timeoutMs: number,
  attempts: number,
): Promise<string> => {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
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

const fetchPlaylist = (code: string): Promise<string> =>
  fetchText(COUNTRY_URL(code), PLAYLIST_TIMEOUT_MS, PLAYLIST_ATTEMPTS);

/** Countries whose background SWR refresh is already running. */
const countryRefreshes = new Set<string>();

/** v4.7.0 — the background half of stale-while-revalidate: refill both
 *  caches from the network without making anyone wait. */
const refreshCountryInBackground = async (country: string): Promise<void> => {
  if (countryRefreshes.has(country)) return;
  countryRefreshes.add(country);
  try {
    const text = await fetchPlaylist(country);
    const channels = parseIptvPlaylist(text, country);
    const at = Date.now();
    memoryCache.set(country, { at, channels });
    void AsyncStorage.setItem(
      CACHE_KEY(country),
      JSON.stringify({ at, channels }),
    ).catch(() => {});
  } catch {
    // Keep serving the stale copy; the next open retries the refresh.
  } finally {
    countryRefreshes.delete(country);
  }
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
    let staleAt = 0;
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
          staleAt = parsed.at;
        }
      }
    } catch {
      // Corrupt cache — refetch.
    }

    // v4.7.0 — STALE-WHILE-REVALIDATE: a recent-enough expired list serves
    // RIGHT NOW (the tab paints instantly) while the network refresh
    // continues in the background. The feeds live on CDNs unrelated to
    // the index host, so a days-old list is still overwhelmingly alive.
    if (
      staleFallback &&
      staleFallback.length &&
      staleAt &&
      Date.now() - staleAt < STALE_SERVE_MS
    ) {
      void refreshCountryInBackground(country);
      return staleFallback;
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

const globalInflight: { current: Promise<LiveChannel[]> | null } = { current: null };

/** The global index's own background SWR guard. */
let globalRefreshing = false;

/** v4.7.0 — the global twin of `refreshCountryInBackground`. */
const refreshGlobalInBackground = async (): Promise<void> => {
  if (globalRefreshing) return;
  globalRefreshing = true;
  try {
    const text = await fetchText(
      GLOBAL_URL,
      GLOBAL_PLAYLIST_TIMEOUT_MS,
      PLAYLIST_ATTEMPTS,
    );
    const channels = parseGlobalPlaylist(text);
    const at = Date.now();
    memoryCache.set('global', { at, channels });
    void writeGlobalDiskCache(at, text);
  } catch {
    // Keep serving the stale copy; the next open retries the refresh.
  } finally {
    globalRefreshing = false;
  }
};

const readGlobalDiskCache = async (): Promise<{
  at: number;
  text: string;
} | null> => {
  try {
    const metaRaw = await AsyncStorage.getItem(GLOBAL_CACHE_META_KEY);
    if (!metaRaw) return null;
    const meta = JSON.parse(metaRaw) as { at: number; chunks: number };
    if (!meta || typeof meta.at !== 'number' || typeof meta.chunks !== 'number') {
      return null;
    }
    const parts: string[] = [];
    for (let i = 0; i < meta.chunks; i++) {
      const chunk = await AsyncStorage.getItem(GLOBAL_CACHE_CHUNK_KEY(i));
      if (chunk == null) return null; // a missing piece spoils the text
      parts.push(chunk);
    }
    const text = parts.join('');
    return text.includes('#EXTINF') ? { at: meta.at, text } : null;
  } catch {
    return null;
  }
};

const writeGlobalDiskCache = (at: number, text: string): Promise<void> => {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += GLOBAL_CACHE_CHUNK_SIZE) {
    chunks.push(text.slice(i, i + GLOBAL_CACHE_CHUNK_SIZE));
  }
  const writes: Promise<void>[] = [
    AsyncStorage.setItem(
      GLOBAL_CACHE_META_KEY,
      JSON.stringify({ at, chunks: chunks.length }),
    ).then(
      () => undefined,
      () => undefined,
    ),
  ];
  chunks.forEach((chunk, i) => {
    writes.push(
      AsyncStorage.setItem(GLOBAL_CACHE_CHUNK_KEY(i), chunk).then(
        () => undefined,
        () => undefined,
      ),
    );
  });
  return Promise.all(writes).then(() => undefined);
};

const clearGlobalDiskCache = async (): Promise<void> => {
  try {
    const metaRaw = await AsyncStorage.getItem(GLOBAL_CACHE_META_KEY);
    const removes: Promise<void>[] = [
      AsyncStorage.removeItem(GLOBAL_CACHE_META_KEY).then(
        () => undefined,
        () => undefined,
      ),
    ];
    let count = 0;
    if (metaRaw) {
      try {
        count = (JSON.parse(metaRaw) as { chunks: number }).chunks ?? 0;
      } catch {
        count = 0;
      }
    }
    for (let i = 0; i < Math.max(count, 6); i++) {
      removes.push(
        AsyncStorage.removeItem(GLOBAL_CACHE_CHUNK_KEY(i)).then(
          () => undefined,
          () => undefined,
        ),
      );
    }
    await Promise.all(removes);
  } catch {
    // Best-effort.
  }
};

/**
 * v4.6.1 — EVERY channel (the global index): the «الكل» row and the
 * resolver's fallback. Same caching laws as a country load — memory,
 * then chunked disk text, then the network — plus the inflight share so
 * the tab and a room opening simultaneously pay one download. A network
 * failure with an expired disk copy falls back to the stale text.
 */
export const loadGlobalChannels = async (): Promise<LiveChannel[]> => {
  const memo = memoryCache.get('global');
  if (memo && isFresh(memo.at)) return memo.channels;
  if (globalInflight.current) return globalInflight.current;

  const load = (async () => {
    await loadDeadFeeds();
    let staleText: string | null = null;
    let staleAt = 0;
    try {
      const disk = await readGlobalDiskCache();
      if (disk) {
        if (isFresh(disk.at)) {
          const channels = parseGlobalPlaylist(disk.text);
          memoryCache.set('global', { at: disk.at, channels });
          return channels;
        }
        staleText = disk.text;
        staleAt = disk.at;
      }
    } catch {
      // Corrupt cache — refetch.
    }

    // v4.7.0 — STALE-WHILE-REVALIDATE (same law as the country lane): a
    // recent-enough expired index serves instantly — the ~2.6 MB download
    // on a slow network never holds the «الكل» grid hostage again — while
    // the background refresh refills both caches for the next open.
    if (staleText && staleAt && Date.now() - staleAt < STALE_SERVE_MS) {
      void refreshGlobalInBackground();
      return parseGlobalPlaylist(staleText);
    }

    try {
      const text = await fetchText(
        GLOBAL_URL,
        GLOBAL_PLAYLIST_TIMEOUT_MS,
        PLAYLIST_ATTEMPTS,
      );
      const channels = parseGlobalPlaylist(text);
      const at = Date.now();
      memoryCache.set('global', { at, channels });
      void writeGlobalDiskCache(at, text);
      return channels;
    } catch (e) {
      if (staleText) {
        // The index is unreachable but yesterday's text still parses —
        // the feeds live on CDNs unrelated to the index host.
        return parseGlobalPlaylist(staleText);
      }
      throw e;
    }
  })();

  globalInflight.current = load;
  try {
    return await load;
  } finally {
    globalInflight.current = null;
  }
};

/** Drop the global index's caches (pull-to-refresh / the live retry). */
export const clearGlobalCache = async (): Promise<void> => {
  memoryCache.delete('global');
  await clearGlobalDiskCache();
};

/**
 * Drop a country's caches (pull-to-refresh on the TV tab). Returns once
 * BOTH the memory entry and the disk entry are gone — an immediate
 * reload can never race back onto the stale copy.
 */
export const clearCountryCache = async (code: string): Promise<void> => {
  const country = code.trim().toLowerCase();
  if (country === 'global' || country === 'all') return;
  memoryCache.delete(country);
  await AsyncStorage.removeItem(CACHE_KEY(country)).catch(() => {});
};

/**
 * v4.6.3 — SATELLITES ARE GONE. The v4.6.2 bouquets merged 20+
 * country playlists per satellite row (the tab sat stuck while they
 * fetched, and hash-id rows duplicated across countries — the user's
 * «الأقمار أربكت التطبيق» report). The TV tab is countries + the global
 * index again; this file keeps the plain per-country lane only.
 */

/**
 * The feeds behind a channel identity — what PlayerCore's live lane
 * mounts. The country playlist answers first (small, usually cached),
 * then — v4.6.1 — the GLOBAL index: the famous channels are not listed
 * under every country (MBC 1 lives in the AE playlist, MBC Max only in
 * the global index), and channels with no valid country code live here
 * alone. Feeds come back in failover order with this device's known-dead
 * feeds last. Returns null when the channel exists in neither list.
 */
export const resolveLiveChannel = async (
  channelId: string,
  country: string | null | undefined,
): Promise<LiveChannel | null> => {
  await loadDeadFeeds();
  const code = (country ?? '').trim().toLowerCase();
  if (/^[a-z]{2}$/.test(code)) {
    try {
      const local = await loadCountryChannels(code);
      const byId = local.find((ch) => ch.id === channelId);
      if (byId) return { ...byId, feeds: orderLiveFeeds(byId.feeds) };
    } catch {
      // Country playlist unreachable — the global index may still answer.
    }
  }
  const global = await loadGlobalChannels().catch(() => [] as LiveChannel[]);
  const found = global.find((ch) => ch.id === channelId);
  return found ? { ...found, feeds: orderLiveFeeds(found.feeds) } : null;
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

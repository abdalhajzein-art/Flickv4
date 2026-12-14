/**
 * v4.5.0 — YouTube DISCOVERY: the tab's search box, its trending
 * suggestions, and a video's related rows.
 *
 * Same lane philosophy as `youtubeNative.ts` (the playback engine), applied
 * to browsing — NewPipeExtractor FIRST, HTTP fallbacks after:
 *
 *   1. NEWPIPEEXTRACTOR (`NewPipeStream` native module): `search(query)` /
 *      `trending()` / `related(videoId)` run in the library's own Java
 *      stack on the viewer's own IP — the same core the NewPipe app's
 *      browse screens use. No third-party proxy at all.
 *   2. Innertube WEB endpoints (`youtubei/v1/search` + `/browse` FEtrending)
 *      — the proven two-lane search already powering the episode rescue,
 *      plus a browse call for the trending feed.
 *   3. The classic HTML pages (`/results`, `/feed/trending`, `/watch`) with
 *      the same balanced-JSON `ytInitialData` parser the rescue lane uses.
 *
 * Rows are normalized to `YoutubeVideoSummary` — the compact shape the
 * YouTube tab's grid and the in-room picker's YouTube mode render. Every
 * row carries the raw `videoId` that feeds `partyContentFromYoutube` and
 * the `flick-youtube://watch/<id>` playback identity, so a discovered row
 * is one tap away from BOTH solo play and a synced room.
 */

import { http, httpGet } from '../http';
import {
  collectVideos,
  parseInitialData,
  searchYouTube,
} from './youtube';

/** One browsable YouTube row — search, trending or related. */
export interface YoutubeVideoSummary {
  videoId: string;
  title: string;
  channel: string;
  durationSec: number;
  thumbnailUrl: string;
  /** Present when the NewPipe lane answered (its rows carry counts). */
  viewCount?: number;
  live?: boolean;
}

/** Stable thumbnail for any videoId (works even when rows came from HTML). */
export const youtubeVideoThumb = (videoId: string): string =>
  `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

const isVideoId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w-]{6,20}$/.test(value);

// ------------------------------------------------------ native module lane

interface NewPipeVideoRow {
  videoId?: string;
  title?: string;
  channel?: string;
  durationSec?: number;
  thumbnailUrl?: string;
  viewCount?: number;
  live?: boolean;
}

interface NewPipeDiscoveryModule {
  search?: (query: string) => Promise<unknown[]>;
  trending?: () => Promise<unknown[]>;
  related?: (videoId: string) => Promise<unknown[]>;
}

declare const require: (id: string) => Record<string, unknown>;

let nativeModuleCache: NewPipeDiscoveryModule | null | undefined;
const nativeDiscoveryModule = (): NewPipeDiscoveryModule | null => {
  if (nativeModuleCache !== undefined) return nativeModuleCache;
  nativeModuleCache = null;
  try {
    const rn = require('react-native');
    const np = (rn?.NativeModules as Record<string, unknown> | undefined)?.[
      'NewPipeStream'
    ] as Partial<NewPipeDiscoveryModule> | undefined;
    if (np && typeof np.search === 'function' && typeof np.trending === 'function') {
      nativeModuleCache = np as NewPipeDiscoveryModule;
    }
  } catch {
    // Node harnesses / platforms without the module — HTTP lanes own it.
  }
  return nativeModuleCache;
};

/** The native module's row → the unified summary (invalid rows dropped). */
export const nativeRowToSummary = (
  row: unknown,
): YoutubeVideoSummary | null => {
  if (!row || typeof row !== 'object') return null;
  const r = row as NewPipeVideoRow;
  if (!isVideoId(r.videoId)) return null;
  const durationSec =
    typeof r.durationSec === 'number' && r.durationSec > 0
      ? Math.round(r.durationSec)
      : 0;
  return {
    videoId: r.videoId,
    title: typeof r.title === 'string' && r.title ? r.title : `YouTube ${r.videoId}`,
    channel: typeof r.channel === 'string' && r.channel ? r.channel : 'YouTube',
    durationSec,
    thumbnailUrl:
      typeof r.thumbnailUrl === 'string' && r.thumbnailUrl
        ? r.thumbnailUrl
        : youtubeVideoThumb(r.videoId),
    ...(typeof r.viewCount === 'number' && r.viewCount >= 0
      ? { viewCount: r.viewCount }
      : {}),
    ...(r.live ? { live: true } : {}),
  };
};

/** Bound an async lane so one slow page cannot hold the tab hostage. */
const withDeadline = async <T>(
  work: Promise<T>,
  timeoutMs: number,
  fallback: T,
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), timeoutMs);
  });
  return Promise.race([work.catch(() => fallback), timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
};

const dedupe = (rows: YoutubeVideoSummary[]): YoutubeVideoSummary[] => {
  const seen = new Set<string>();
  const out: YoutubeVideoSummary[] = [];
  for (const row of rows) {
    if (seen.has(row.videoId)) continue;
    seen.add(row.videoId);
    out.push(row);
  }
  return out;
};

// --------------------------------------------------------- HTTP lane glue

/** YtVideo (the resolver lane's minimal shape) → the tab's summary. */
const ytVideoToSummary = (
  video: { videoId: string; title: string; channel: string; durationSec: number },
): YoutubeVideoSummary => ({
  videoId: video.videoId,
  title: video.title,
  channel: video.channel || 'YouTube',
  durationSec: video.durationSec || 0,
  thumbnailUrl: youtubeVideoThumb(video.videoId),
});

const SEARCH_API_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
const WEB_CLIENT_VERSION = '2.20260817.01.00';
const BROWSE_ENDPOINT = 'https://www.youtube.com/youtubei/v1/browse';

const ytHeaders = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  'Accept-Language': 'ar,en;q=0.8',
  Cookie: 'SOCS=CAI',
};

/** Innertube WEB browse (trending feed) → video rows. */
const trendingViaBrowse = async (timeoutMs: number): Promise<YoutubeVideoSummary[]> => {
  const res = await http(
    `${BROWSE_ENDPOINT}?key=${SEARCH_API_KEY}&prettyPrint=false`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': ytHeaders['User-Agent'],
        'Accept-Language': ytHeaders['Accept-Language'],
      },
      body: JSON.stringify({
        browseId: 'FEtrending',
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: WEB_CLIENT_VERSION,
            hl: 'ar',
            gl: 'SA',
          },
        },
      }),
      timeoutMs,
    },
  ).catch(() => null);
  if (!res?.ok) return [];
  try {
    const out: { videoId: string; title: string; channel: string; durationSec: number }[] = [];
    collectVideos(JSON.parse(res.text), out);
    return out.map(ytVideoToSummary);
  } catch {
    return [];
  }
};

/** The trending HTML page → video rows (same parser as the rescue lane). */
const trendingViaHtml = async (timeoutMs: number): Promise<YoutubeVideoSummary[]> => {
  const res = await httpGet(
    'https://www.youtube.com/feed/trending?hl=ar&gl=SA',
    { headers: ytHeaders, timeoutMs },
  ).catch(() => null);
  if (!res?.ok) return [];
  const data = parseInitialData(res.text);
  if (!data) return [];
  const out: { videoId: string; title: string; channel: string; durationSec: number }[] = [];
  collectVideos(data, out);
  return out.map(ytVideoToSummary);
};

/** The watch page's own recommendations → video rows. */
const relatedViaHtml = async (
  videoId: string,
  timeoutMs: number,
): Promise<YoutubeVideoSummary[]> => {
  const res = await httpGet(
    `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=ar`,
    { headers: ytHeaders, timeoutMs },
  ).catch(() => null);
  if (!res?.ok) return [];
  const data = parseInitialData(res.text);
  if (!data) return [];
  const out: { videoId: string; title: string; channel: string; durationSec: number }[] = [];
  collectVideos(data, out);
  // The watched video itself is also a row on the page — never suggest it.
  return out.filter((row) => row.videoId !== videoId).map(ytVideoToSummary);
};

// --------------------------------------------------------------- caches

const TRENDING_TTL_MS = 10 * 60 * 1000;
const SEARCH_TTL_MS = 5 * 60 * 1000;
const RELATED_TTL_MS = 5 * 60 * 1000;
let trendingCache: { rows: YoutubeVideoSummary[]; at: number } | null = null;
const searchCache = new Map<
  string,
  { rows: YoutubeVideoSummary[]; at: number }
>();
const relatedCache = new Map<
  string,
  { rows: YoutubeVideoSummary[]; at: number }
>();

const rememberSearch = (query: string, rows: YoutubeVideoSummary[]): void => {
  if (searchCache.size > 24) {
    // Drop the oldest third — a Map iterates in insertion order.
    const drop = Math.ceil(searchCache.size / 3);
    for (const key of Array.from(searchCache.keys()).slice(0, drop)) {
      searchCache.delete(key);
    }
  }
  searchCache.set(query, { rows, at: Date.now() });
};

// ------------------------------------------------------------- public API

/**
 * Search YouTube for the tab / the in-room picker. NewPipeExtractor native
 * lane first (richest rows: view counts, live flags), then the proven
 * Innertube+HTML pair. Results are deduped and capped for a tidy grid.
 */
export const searchYoutubeVideos = async (
  query: string,
  timeoutMs = 8_000,
  limit = 30,
): Promise<YoutubeVideoSummary[]> => {
  const q = query.trim();
  if (q.length < 2) return [];
  const cached = searchCache.get(q);
  if (cached && Date.now() - cached.at < SEARCH_TTL_MS) return cached.rows;

  const mod = nativeDiscoveryModule();
  const [native, httpResults] = await Promise.all([
    mod?.search
      ? withDeadline(
          (async () => {
            const rows = await mod.search!(q);
            return (Array.isArray(rows) ? rows : [])
              .map(nativeRowToSummary)
              .filter((r): r is YoutubeVideoSummary => !!r);
          })(),
          timeoutMs,
          [] as YoutubeVideoSummary[],
        )
      : Promise.resolve([] as YoutubeVideoSummary[]),
    searchYouTube(q, timeoutMs + 4_000)
      .then((rows) => rows.map(ytVideoToSummary))
      .catch(() => [] as YoutubeVideoSummary[]),
  ]);

  // Native rows lead; HTTP rows fill any gaps the native lane didn't cover.
  const merged = dedupe([...native, ...httpResults]).slice(0, limit);
  if (merged.length) rememberSearch(q, merged);
  return merged;
};

/**
 * The tab's default suggestions: YouTube's trending feed (SA region,
 * Arabic UI). Cached for 10 minutes so tab switches are instant.
 */
export const youtubeTrending = async (
  timeoutMs = 8_000,
  limit = 30,
): Promise<YoutubeVideoSummary[]> => {
  if (trendingCache && Date.now() - trendingCache.at < TRENDING_TTL_MS) {
    return trendingCache.rows;
  }
  const mod = nativeDiscoveryModule();
  const native = mod?.trending
    ? await withDeadline(
        (async () => {
          const rows = await mod.trending!();
          return (Array.isArray(rows) ? rows : [])
            .map(nativeRowToSummary)
            .filter((r): r is YoutubeVideoSummary => !!r);
        })(),
        timeoutMs,
        [] as YoutubeVideoSummary[],
      )
    : [];
  let rows = native;
  if (!rows.length) {
    const [browse, html] = await Promise.all([
      trendingViaBrowse(timeoutMs).catch(() => [] as YoutubeVideoSummary[]),
      trendingViaHtml(timeoutMs + 2_000).catch(
        () => [] as YoutubeVideoSummary[],
      ),
    ]);
    rows = dedupe([...browse, ...html]);
  }
  const capped = rows.slice(0, limit);
  if (capped.length) trendingCache = { rows: capped, at: Date.now() };
  return capped;
};

/** A video's recommendations — the picker's "بعد هذا الفيديو" lane. */
export const youtubeRelated = async (
  videoId: string,
  timeoutMs = 8_000,
  limit = 20,
): Promise<YoutubeVideoSummary[]> => {
  if (!isVideoId(videoId)) return [];
  const cached = relatedCache.get(videoId);
  if (cached && Date.now() - cached.at < RELATED_TTL_MS) return cached.rows;
  const mod = nativeDiscoveryModule();
  let rows: YoutubeVideoSummary[] = [];
  if (mod?.related) {
    rows = await withDeadline(
      (async () => {
        const raw = await mod.related!(videoId);
        return (Array.isArray(raw) ? raw : [])
          .map(nativeRowToSummary)
          .filter((r): r is YoutubeVideoSummary => !!r);
      })(),
      timeoutMs,
      [] as YoutubeVideoSummary[],
    );
  }
  if (!rows.length) {
    rows = await relatedViaHtml(videoId, timeoutMs).catch(
      () => [] as YoutubeVideoSummary[],
    );
  }
  const capped = dedupe(rows).slice(0, limit);
  if (capped.length) relatedCache.set(videoId, { rows: capped, at: Date.now() });
  return capped;
};

/** Test/diagnostic hook: wipe every discovery cache. */
export const clearYoutubeDiscoveryCaches = (): void => {
  trendingCache = null;
  searchCache.clear();
  relatedCache.clear();
};

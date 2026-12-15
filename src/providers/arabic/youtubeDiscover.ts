/**
 * v4.5.0 — YouTube DISCOVERY: the tab's search box, its suggestion
 * feed, and a video's related rows.
 *
 * Same lane philosophy as `youtubeNative.ts` (the playback engine), applied
 * to browsing — NewPipeExtractor FIRST, working fallbacks after:
 *
 *   1. NEWPIPEEXTRACTOR (`NewPipeStream` native module): `search(query)` /
 *      `trending()` / `related(videoId)` run in the library's own Java
 *      stack on the viewer's own IP — the same core the NewPipe app's
 *      browse screens use. No third-party proxy at all.
 *   2. Innertube WEB `/search` + the HTML pages — the proven two-lane
 *      search already powering the episode rescue, reused for both the
 *      query box and the suggestion feed below.
 *
 * v4.5.1 — YouTube (late 2026) gates every anonymous TRENDING feed:
 * `youtubei/v1/browse` `FEtrending` answers 400 INVALID_ARGUMENT for
 * WEB and ANDROID clients alike, and `/feed/trending` serves a
 * personalized EMPTY shell (a "search for content to get started"
 * nudge, zero video nodes) to signed-out visitors. So the tab's
 * default feed is SUGGESTIONS now: the native trending kiosk is still
 * attempted first (it heals itself the day YouTube reopens it), and
 * while it is blocked the feed is built from the PROVEN search engine
 * over a rotating set of interest queries — the user still gets a
 * rich, fresh, varied grid to browse before typing anything.
 *
 * Rows are normalized to `YoutubeVideoSummary` — the compact shape the
 * YouTube tab's grid and the in-room picker's YouTube mode render. Every
 * row carries the raw `videoId` that feeds `partyContentFromYoutube` and
 * the `flick-youtube://watch/<id>` playback identity, so a discovered row
 * is one tap away from BOTH solo play and a synced room.
 */

import { httpGet } from '../http';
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

const ytHeaders = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  'Accept-Language': 'ar,en;q=0.8',
  Cookie: 'SOCS=CAI',
};

// ------------------------------------------------------------- suggestions

/**
 * Interest axes for the suggestion feed (v4.5.1). Each refresh samples a
 * FEW of these and runs them through the same search engine the query
 * box uses — the engine that never stopped working. Arabic-first to
 * match the app's audience; every query clears the >= 2 chars floor.
 */
export const SUGGESTION_QUERIES = [
  'أغاني عربية جديدة',
  'أحدث الموسيقى',
  'مباريات اليوم',
  'أهداف',
  'مسلسلات',
  'كوميديا',
  'أفلام كرتون',
  'وثائقي',
  'طبخات سهلة',
  'تمارين منزلية',
  'تقنية ومراجعات',
  'كارتون أطفال',
  'أناشيد',
  'مقاطع مضحكة',
] as const;

/**
 * Build the suggestion feed from the working search lanes: sample two
 * interest queries, run them in parallel through `searchYoutubeVideos`
 * (native NewPipe lane first, the proven HTTP pair behind it) and
 * INTERLEAVE the rows so the grid feels like one varied feed rather
 * than two search dumps stacked. The interleave is deterministic, so a
 * cached feed never reshuffles between tab switches.
 */
const suggestionsFromSearch = async (
  timeoutMs: number,
  limit: number,
): Promise<YoutubeVideoSummary[]> => {
  // Two queries per refresh: variety without doubling the wire time.
  const pool: string[] = [...SUGGESTION_QUERIES];
  const picked: string[] = [];
  while (picked.length < 2 && pool.length) {
    picked.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  }
  const lanes = await Promise.all(
    picked.map((q) =>
      searchYoutubeVideos(
        q,
        timeoutMs,
        Math.max(12, Math.ceil(limit / 2)),
      ).catch(() => [] as YoutubeVideoSummary[]),
    ),
  );
  const interleaved: YoutubeVideoSummary[] = [];
  const seen = new Set<string>();
  for (let i = 0; interleaved.length < limit; i++) {
    let placed = false;
    for (const lane of lanes) {
      if (i >= lane.length) continue;
      const row = lane[i];
      if (!row || seen.has(row.videoId)) continue;
      seen.add(row.videoId);
      interleaved.push(row);
      placed = true;
    }
    if (!placed) break;
  }
  return interleaved;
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
/**
 * v4.7.0 — KIOSK COOLDOWN (the «بطء جلب محتويات تبويب يوتيوب» report).
 * YouTube (late 2026) gates the anonymous trending feed; every fresh
 * tab open still paid the kiosk attempt (up to 5 s on a slow network)
 * before the suggestions engine even STARTED. A failed kiosk now
 * poisons the attempt for 30 minutes: the tab paints directly from the
 * never-blocked search engine, and the kiosk heals itself the day its
 * feed reopens.
 */
const KIOSK_COOLDOWN_MS = 30 * 60 * 1000;
let kioskGatedUntil = 0;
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
 * The tab's default suggestions feed (v4.5.1). The native trending
 * kiosk is attempted first with a SHORT leash — it heals itself the day
 * YouTube reopens the anonymous trending feed; while it is gated, the
 * feed is built from the never-blocked search engine over rotating
 * interest queries. Cached for 10 minutes so tab switches are instant.
 */
export const youtubeTrending = async (
  timeoutMs = 8_000,
  limit = 30,
): Promise<YoutubeVideoSummary[]> => {
  if (trendingCache && Date.now() - trendingCache.at < TRENDING_TTL_MS) {
    return trendingCache.rows;
  }
  const mod = nativeDiscoveryModule();
  let native: YoutubeVideoSummary[] = [];
  // v4.7.0 — skip the gated kiosk for the cooldown window after a
  // failure (see KIOSK_COOLDOWN_MS): serial 5-second waits on every tab
  // open were the single biggest chunk of the tab's perceived slowness.
  if (mod?.trending && Date.now() >= kioskGatedUntil) {
    native = await withDeadline(
      (async () => {
        const rows = await mod.trending!();
        return (Array.isArray(rows) ? rows : [])
          .map(nativeRowToSummary)
          .filter((r): r is YoutubeVideoSummary => !!r);
      })(),
      // Short leash: a gated kiosk rejects in well under a second; a
      // healthy one answers in ~1-2s. Never stall the tab for it.
      Math.min(timeoutMs, 2_500),
      [] as YoutubeVideoSummary[],
    );
    if (!native.length) kioskGatedUntil = Date.now() + KIOSK_COOLDOWN_MS;
  }
  const rows = native.length ? native : await suggestionsFromSearch(timeoutMs, limit);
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

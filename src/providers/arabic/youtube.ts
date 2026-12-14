/**
 * YouTube provider — SEARCH + MATCH + NATIVE STREAM (v4.3.0).
 *
 * THE ROOT CAUSE, from the user's own field reports:
 *
 *   results=180 matched=99 extracted=0/12
 *   watch: no-muxed-formats · mint: eval-null/timeout
 *   tokenless: ok-no-streams@ANDROID | ... | LOGIN_REQUIRED@ANDROID_VR
 *   verdict: youtube demands sign-in for this video (bot check)
 *
 * Searching and matching were ALWAYS healthy. The failure was the attempt
 * to turn a YouTube watch page into a private `googlevideo.com` media URL
 * from the device. The v4.2.0 answer — an IFrame/WebView inside the main
 * player — was REJECTED: it broke the individual player and cannot carry
 * the host/guest room clock.
 *
 * THE v4.3.0/v4.4.0 FIX: a gate-approved upload is emitted as a stable
 * `flick-youtube://watch/<videoId>` identity. At playback time the ONE
 * native <Video> surface resolves that identity to a real HTTP(S)
 * HLS/muxed-MP4 URL — v4.4.0 through NewPipeExtractor itself (the
 * `NewPipeStream` native module, the user's chosen engine), then healthy
 * Invidious/Piped APIs, an optional self-hosted PO-token server, a
 * tokenless ANDROID/IOS/ANDROID_VR battery, and a bounded on-device mint
 * deep tier (see `youtubeNative.ts`). No WebView is mounted in the
 * player hierarchy. The same `ExtractorLink` pipeline, source picker,
 * play/pause/seek controls, PiP and watch-party clock drive it.
 *
 * Rooms publish the tiny video identity, so every member is guaranteed
 * to be on the SAME upload while each device mints its own playable URL
 * and follows the host's clock. The old on-device extraction chain is
 * preserved, DORMANT, in `ytLegacy.ts` for historical diagnostics only.
 */

import { http, httpGet } from '../http';
import {
  episodeOrdinalAr,
  fallbackTitleMatches,
  fetchTmdbTitles,
  mergeScriptAwareTitles,
  nameCandidates,
  parseTitleHints,
  seasonDigitAfterName,
} from '../tmdbBridge';
import type {
  ExtractorLink,
  TmdbDirectProvider,
  TmdbMeta,
} from '../types';
import {
  isYoutubeIdentityUri,
  youtubeIdentityField,
  youtubeIdentityUri,
  youtubeVideoIdOf,
} from '../../utils/youtubeVideoId';
import { yearConflicts } from './gates';

const SEARCH_ENDPOINT = 'https://www.youtube.com/youtubei/v1/search';
/** YouTube's own web-app public API key (hardcoded in every page load). */
const SEARCH_API_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
/** One upload is normally enough; a second is a same-episode fallback. */
const MAX_EMITTED = 2;
/** Search-only lane: a whole resolution must fit in the provider's 20s. */
const SEARCH_TIMEOUT_MS = 7_000;
const SEARCH_BUDGET_MS = 16_000;
const ARABIC_INDIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const toArabicIndicDigits = (n: number): string =>
  String(n)
    .split('')
    .map((d) => ARABIC_INDIC_DIGITS[Number(d)] ?? d)
    .join('');

const MIN_EPISODE_SEC = 600;
const MAX_EPISODE_SEC = 7200;
const MIN_MOVIE_SEC = 2400;
const MAX_MOVIE_SEC = 12600;

interface YtVideo {
  videoId: string;
  title: string;
  channel: string;
  durationSec: number;
}

/** Collect videoRenderer rows from either Innertube JSON or ytInitialData.
 *  v4.5.0: shared with the discovery layer (`youtubeDiscover.ts`). */
export const collectVideos = (node: unknown, out: YtVideo[]): void => {
  if (!node || typeof node !== 'object' || out.length >= 40) return;
  if (Array.isArray(node)) {
    for (const child of node) collectVideos(child, out);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (typeof obj.videoRenderer === 'object' && obj.videoRenderer) {
    const v = obj.videoRenderer as Record<string, unknown>;
    const videoId = typeof v.videoId === 'string' ? v.videoId : null;
    const titleNode =
      (v.title as Record<string, unknown> | undefined)?.simpleText ??
      ((v.title as { runs?: { text?: string }[] } | undefined)?.runs ?? [])
        .map((r) => r.text ?? '')
        .join('');
    const channelNode =
      (v.ownerText as { runs?: { text?: string }[] } | undefined)?.runs?.[0]
        ?.text ??
      (v.longBylineText as { runs?: { text?: string }[] } | undefined)?.runs?.[0]
        ?.text ??
      '';
    const lengthNode = (v.lengthText as Record<string, unknown> | undefined)
      ?.simpleText as string | undefined;
    if (videoId && titleNode && lengthNode) {
      const parts = String(lengthNode)
        .split(':')
        .map((n) => Number(n) || 0);
      const durationSec =
        parts.length === 3
          ? parts[0] * 3600 + parts[1] * 60 + parts[2]
          : parts.length === 2
            ? parts[0] * 60 + parts[1]
            : 0;
      out.push({
        videoId,
        title: String(titleNode),
        channel: String(channelNode || 'YouTube'),
        durationSec,
      });
    }
  }
  for (const value of Object.values(obj)) collectVideos(value, out);
};

/** Extract and parse a balanced ytInitialData JSON blob. v4.5.0: shared
 *  with the discovery layer (trending/related HTML pages). */
export const parseInitialData = (html: string): unknown => {
  const marker = 'ytInitialData';
  let idx = html.indexOf(marker);
  while (idx !== -1) {
    const braceStart = html.indexOf('{', idx);
    if (braceStart === -1) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = braceStart; i < html.length; i++) {
      const ch = html[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') inString = !inString;
      if (inString) continue;
      if (ch === '{') depth++;
      if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(html.slice(braceStart, i + 1));
          } catch {
            break;
          }
        }
      }
    }
    idx = html.indexOf(marker, idx + 1);
  }
  return null;
};

const ytHeaders = {
  // SOCS=CAI skips the EU consent interstitial; a desktop UA gets the
  // full ytInitialData payload.
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  'Accept-Language': 'ar,en;q=0.8',
  Cookie: 'SOCS=CAI',
};

/**
 * A search lane can still outlive its `http` timeout when the shared
 * client takes a Cloudflare/WebView detour. Cap the WHOLE lane so the
 * 20s provider budget is a real ceiling, not just a rejected promise
 * whose underlying work keeps running.
 */
const withSearchTimeout = async <T,>(
  work: () => Promise<T>,
  ms: number,
  fallback: T,
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([
      Promise.resolve().then(work).catch(() => fallback),
      timeout,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/**
 * Two NATIVE search lanes, one attempt each. These are public search
 * endpoints — NOT `/player` — and are the only network calls this provider
 * makes. `budgetMs` is the time left in the whole wave: a walled search
 * falls through to the next query/HTML lane instead of consuming the
 * whole 20s provider budget (or overrunning it with late `onLink`s).
 */
export const searchYouTube = async (
  query: string,
  budgetMs: number = SEARCH_BUDGET_MS,
): Promise<YtVideo[]> => {
  const startedAt = Date.now();
  const firstMs = Math.max(
    1_500,
    Math.min(SEARCH_TIMEOUT_MS, Math.floor(budgetMs / 2)),
  );
  const viaInnertube = await withSearchTimeout(
    () => searchYouTubeInnertube(query, firstMs),
    firstMs,
    [] as YtVideo[],
  );
  if (viaInnertube.length) return viaInnertube;
  const remaining = budgetMs - (Date.now() - startedAt);
  if (remaining < 1_000) return [];
  const secondMs = Math.min(SEARCH_TIMEOUT_MS, remaining);
  return withSearchTimeout(
    () => searchYouTubeHtml(query, secondMs),
    secondMs,
    [] as YtVideo[],
  );
};

export const searchYouTubeInnertube = async (
  query: string,
  timeoutMs: number = SEARCH_TIMEOUT_MS,
): Promise<YtVideo[]> => {
  const res = await http(
    `${SEARCH_ENDPOINT}?key=${SEARCH_API_KEY}&prettyPrint=false`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        'Accept-Language': 'ar,en;q=0.8',
      },
      body: JSON.stringify({
        query,
        params: 'EgIQAQ==', // videos-only filter
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20260817.01.00',
            hl: 'ar',
            gl: 'US',
          },
        },
      }),
      timeoutMs,
    },
  ).catch(() => null);
  if (!res?.ok) return [];
  let data: unknown;
  try {
    data = JSON.parse(res.text);
  } catch {
    return [];
  }
  const out: YtVideo[] = [];
  collectVideos(data, out);
  return out;
};

export const searchYouTubeHtml = async (
  query: string,
  timeoutMs: number = SEARCH_TIMEOUT_MS,
): Promise<YtVideo[]> => {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(
    query,
  )}&hl=ar&sp=EgIQAQ%3D%3D`;
  const res = await httpGet(url, {
    headers: ytHeaders,
    timeoutMs,
  }).catch(() => null);
  if (!res?.ok) return [];
  const data = parseInitialData(res.text);
  if (!data) return [];
  const out: YtVideo[] = [];
  collectVideos(data, out);
  return out;
};

/** Titles that mean "clip/song/promo", not a full episode. */
const CLIP_NOISE =
  /شارة|أغنيه|اغنيه|أغنية|استعراض|مقتطف|لقطات|تقرير|مقابلة|بودكاست|رأي|تحليل/i;
/** Engagement-bait hashtag soup — real topical hashtags stay allowed. */
const BAIT_HASHTAG =
  /^#(?:viral|shorts|shortvideo|short|fyp|foryou|trending|explore|vlog|اشتراك|اشترك|متابعة|متابعه|يوتيوب|ريلز)/i;
const SPAM_HASHTAGS = (title: string): boolean =>
  (title.match(/#[^\s#]+/g) ?? []).filter((h) => BAIT_HASHTAG.test(h)).length >= 2;

export interface YoutubeTrace {
  at: number;
  /** v4.3.0 — the lane resolves a native HTTP stream, never a WebView. */
  mode: 'native-stream';
  names: string[];
  queries: string[];
  results: number;
  /** Candidates that passed ALL identity/duration/episode/season gates. */
  matched: number;
  /** Video identities handed to the native resolver. */
  embeds: number;
  /** Legacy counters kept for report compatibility; mirror `embeds`. */
  extractTried: number;
  extractOk: number;
  watch: string | null;
  tokenless: string | null;
  mint?: string | null;
  potServer?: string | null;
  nsig?: string | null;
}

let lastYoutubeTrace: YoutubeTrace | null = null;
export const getYoutubeTrace = (): YoutubeTrace | null => lastYoutubeTrace;

const isArabicName = (value: string): boolean => /[\u0600-\u06FF]/.test(value);

/** Heal a Latin-only name list with TMDB's Arabic title (v3.7.7 law). */
const healedNameCandidates = async (meta: TmdbMeta): Promise<string[]> => {
  const names = nameCandidates(meta);
  if (names.some(isArabicName) || !meta.tmdbId) return names;
  const titles = await fetchTmdbTitles(meta).catch(() => null);
  if (!titles) return names;
  const healed = nameCandidates(mergeScriptAwareTitles(meta, titles));
  return healed.length ? healed : names;
};

/** Build one engine link from a gate-approved YouTube upload. */
const identityLinkFor = (video: YtVideo): ExtractorLink => ({
  source: 'youtube',
  name: `YouTube · ${video.channel}`.slice(0, 60),
  url: youtubeIdentityUri(video.videoId, {
    title: video.title,
    channel: video.channel,
    durationSec: video.durationSec,
  }),
  type: 'youtube',
  // The native resolver picks the best muxed/ladder URL per device.
  quality: 0,
  language: 'ar',
  parentUrl: `https://www.youtube.com/watch?v=${video.videoId}`,
  sourceName: 'YouTube',
});

/**
 * Rebuild a first-class engine link from the tiny URI a room host published.
 * Guests use it to lock onto the EXACT same upload instead of re-ranking a
 * fresh search result on a different device/network.
 */
export const youtubeNativeLinkFromUri = (
  uri: string,
): ExtractorLink | null => {
  if (!isYoutubeIdentityUri(uri)) return null;
  const videoId = youtubeVideoIdOf(uri);
  if (!videoId) return null;
  const title = youtubeIdentityField(uri, 'title') ?? `YouTube ${videoId}`;
  const channel = youtubeIdentityField(uri, 'channel') ?? 'YouTube';
  const durationSec = Number(youtubeIdentityField(uri, 'duration') ?? 0) || 0;
  return identityLinkFor({ videoId, title, channel, durationSec });
};

/** v4.2.0 alias — same identity, now played by the native resolver. */
export const youtubeEmbedLinkFromUri = youtubeNativeLinkFromUri;

export const youtubeProvider: TmdbDirectProvider = {
  id: 'youtube',
  name: 'YouTube',
  lang: 'ar',
  mainUrl: 'https://www.youtube.com',
  priority: 1,
  // Wave 3 / absolute last resort behind عرب سيد and Dailymotion. Its
  // budget stays 20s because this provider SEARCHES ONLY; the native
  // stream resolver has its own bounded playback-time budget.

  async search() {
    return [];
  },
  async load() {
    return null;
  },
  async loadLinks() {
    // TMDB-direct provider; the registry calls resolveTmdb instead.
  },

  async resolveTmdb(meta: TmdbMeta, onLink) {
    const names = await healedNameCandidates(meta);
    if (!names.length) return;
    const showName = names[0];
    const trace: YoutubeTrace = {
      at: Date.now(),
      mode: 'native-stream',
      names,
      queries: [],
      results: 0,
      matched: 0,
      embeds: 0,
      extractTried: 0,
      extractOk: 0,
      watch: null,
      tokenless: null,
      mint: null,
      potServer: null,
      nsig: null,
    };
    lastYoutubeTrace = trace;

    const isTv =
      meta.mediaType === 'tv' &&
      meta.season != null &&
      meta.episode != null;
    const queries: string[] = [];
    if (isTv) {
      const { season, episode } = meta;
      if (season != null && season > 1) {
        queries.push(`مسلسل ${showName} الموسم ${season} الحلقة ${episode}`);
      }
      queries.push(`مسلسل ${showName} الحلقة ${episode}`);
      queries.push(`${showName} الحلقة ${episode}`);
      queries.push(`${showName} حلقة ${episode}`);
      if (episode != null) {
        const indic = toArabicIndicDigits(episode);
        queries.push(`مسلسل ${showName} الحلقة ${indic}`);
        queries.push(`${showName} الحلقة ${indic}`);
      }
      // Only a genuinely Latin English title gets an English query; an
      // Arabic original must never be searched through a Latin translation.
      if (meta.englishTitle && !/[\u0600-\u06FF]/.test(meta.englishTitle)) {
        queries.push(`${meta.englishTitle} episode ${episode}`);
      }
      const ordinal = episode != null ? episodeOrdinalAr(episode) : null;
      if (ordinal) queries.push(`مسلسل ${showName} الحلقة ${ordinal}`);
      for (const alias of names.slice(1, 3)) {
        queries.push(`مسلسل ${alias} الحلقة ${episode}`);
      }
    } else if (meta.mediaType === 'movie') {
      queries.push(`فيلم ${showName} كامل`);
      queries.push(`${showName} فيلم كامل`);
      if (meta.englishTitle && !/[\u0600-\u06FF]/.test(meta.englishTitle)) {
        queries.push(`${meta.englishTitle} full movie`);
      }
      for (const alias of names.slice(1, 3)) {
        queries.push(`فيلم ${alias} كامل`);
      }
    } else {
      return;
    }

    trace.queries = [...queries];
    const minSec = isTv ? MIN_EPISODE_SEC : MIN_MOVIE_SEC;
    const maxSec = isTv ? MAX_EPISODE_SEC : MAX_MOVIE_SEC;
    const searchStartedAt = Date.now();

    for (let qi = 0; qi < queries.length; qi++) {
      // Every query shares ONE wall-clock budget. Late queries can never
      // emit an identity after the 20s provider wave has already timed out.
      const remainingMs =
        SEARCH_BUDGET_MS - (Date.now() - searchStartedAt);
      if (remainingMs < 1_000) break;
      let videos: YtVideo[];
      try {
        videos = await searchYouTube(queries[qi], remainingMs);
      } catch {
        continue;
      }
      trace.results += videos.length;
      if (!videos.length) continue;

      const emitted: ExtractorLink[] = [];
      const seen = new Set<string>();
      for (const video of videos) {
        if (emitted.length >= MAX_EMITTED) break;
        if (seen.has(video.videoId)) continue;
        seen.add(video.videoId);
        if (video.durationSec < minSec || video.durationSec > maxSec) continue;
        if (CLIP_NOISE.test(video.title)) continue;
        if (SPAM_HASHTAGS(video.title)) continue;

        const matchedName = names.find((candidateName) =>
          fallbackTitleMatches(video.title, candidateName, {
            mediaType: isTv ? 'tv' : 'movie',
            season: meta.season,
          }),
        );
        if (!matchedName) continue;
        if (yearConflicts(video.title, meta)) continue;

        if (isTv) {
          const hints = parseTitleHints(video.title);
          if (hints.episode == null || hints.episode !== meta.episode) continue;
          const digitSeason = seasonDigitAfterName(video.title, matchedName);
          const digitPinsSeason =
            digitSeason != null &&
            meta.season != null &&
            digitSeason === meta.season;
          if (
            hints.season != null &&
            meta.season != null &&
            hints.season !== meta.season &&
            !digitPinsSeason
          ) {
            continue;
          }
        }
        emitted.push(identityLinkFor(video));
      }

      if (emitted.length) {
        trace.matched += emitted.length;
        trace.embeds += emitted.length;
        // Legacy report fields: an identity is not an "extraction", but
        // these counters keep old diagnostics/tests from reading undefined.
        trace.extractTried += emitted.length;
        trace.extractOk += emitted.length;
        emitted.forEach(onLink);
        return; // first query that yields the right episode wins
      }
    }
  },
};

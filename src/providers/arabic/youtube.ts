/**
 * YouTube classics provider — TMDB-direct, NATIVE playback.
 *
 * Why this exists: the Arab pirate sites (mycima/akwam/shahid4u/myseed…)
 * only carry RECENT Arabic drama plus a handful of evergreen classics
 * (باب الحارة). The golden-age Syrian series the user browses on TMDB —
 * عائلتي وأنا، بطل من هذا الزمان، عصي الدمع، ليالي الصالحية، خان الحرير… —
 * are simply absent from every one of them (verified with a 25-title
 * batch scan). The content DOES exist, officially uploaded by the
 * production companies themselves to YouTube ("المستقبل للإنتاج" etc.),
 * full episodes in HD with millions of views.
 *
 * v2.6.35 played those through a WebView iframe player; the user rejected
 * the split experience, so the native path extracts DIRECT stream URLs
 * instead.
 *
 * v2.6.36 — the extraction is reborn on the PO-Token architecture: the
 * tokenless innertube clients died in late 2026 (every /player call
 * answers LOGIN_REQUIRED / "Precondition check failed" — see
 * ./youtubePot.ts). The engine now mints real BotGuard PO tokens on-device
 * (inside the same hidden WebView cluster that solves Cloudflare — never
 * rendered, never a playback surface) and issues the player call through
 * that page, so the request carries the page's own cookies, TLS stack and
 * IP. Links stay ordinary googlevideo m3u8/mp4 URLs and the app's OWN
 * native player (ExoPlayer) plays them — same chrome, same quality
 * drawer, same rooms, same PiP as every other source. No WebView
 * playback anywhere; the WebView is only used, invisibly, to compute the
 * attestation — exactly how it is already used for Cloudflare.
 *
 * v2.7.4 — NATIVE-ONLY PLAYBACK (the field verdict on v2.7.3's embed
 * lane: a WebView playback surface breaks watch-party sync and splits
 * the experience — rejected). When the stream mint is refused the
 * candidate is skipped EXACTLY like a dead site link: the next candidate
 * gets its chance, and if none mints the engine behaves like any dead
 * site — failover, then the honest no-source screen. Robustness now
 * comes from the MINT itself (youtubePot.ts retries once on a fresh
 * page), never from a different playback surface. The engine's
 * playable-tier gate (registry.ts) keeps the walk alive past tiers
 * whose only links are dead (the under-سابع أرض root), so a healthy
 * YouTube upload is no longer gated behind a corpse tier.
 */

import { http, httpGet } from '../http';
import {
  getNsigDiagnostic,
  solveStreamNChallenges,
} from './ytNsig';
import {
  getYouTubeMintDiagnostic,
  inPageSearchStats,
  isYouTubeMintInCooldown,
  resolveYouTubeStreamOnDevice,
  resolveYouTubeStreamViaPotServer,
  searchYouTubeInPage,
  warmYoutubeWebView,
} from './youtubePot';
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
  TmdbMeta,
  TmdbDirectProvider,
} from '../types';
import { yearConflicts } from './gates';

const MAX_EMITTED = 2;
/** A real episode of a classic drama: ≥10 min, ≤2 h. */
const MIN_EPISODE_SEC = 600;
const MAX_EPISODE_SEC = 7200;
/** A real (old) movie: ≥40 min, ≤3.5 h. */
const MIN_MOVIE_SEC = 2400;
const MAX_MOVIE_SEC = 12600;

interface YtVideo {
  videoId: string;
  title: string;
  channel: string;
  durationSec: number;
}

/**
 * Walk the parsed ytInitialData JSON and collect videoRenderer entries.
 * Recursion (not a fixed path) because YouTube shuffles renderer layouts.
 */
const collectVideos = (node: unknown, out: YtVideo[]): void => {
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
      (
        (v.title as { runs?: { text?: string }[] } | undefined)?.runs ?? []
      ).map((r) => r.text ?? '').join('');
    const channelNode =
      (v.ownerText as { runs?: { text?: string }[] } | undefined)?.runs?.[0]
        ?.text ??
      (
        v.longBylineText as { runs?: { text?: string }[] } | undefined
      )?.runs?.[0]?.text ??
      '';
    const lengthNode = (v.lengthText as Record<string, unknown> | undefined)
      ?.simpleText as string | undefined;
    if (videoId && titleNode && lengthNode) {
      const parts = String(lengthNode)
        .split(':')
        .map((n) => Number(n) || 0);
      // h:m:s / m:s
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

/** Extract and parse the ytInitialData JSON blob from a results page. */
const parseInitialData = (html: string): unknown => {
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
 * v2.6.44 — search runs through the STRUCTURED innertube /search API
 * first (the NewPipe lane): the HTML results scrape the provider shipped
 * returns ZERO results intermittently and randomly (field-diagnosed:
 * the same query answered 20 videos on one attempt and an empty page on
 * the next — the reported "أحياناً الحلقة بتشتغل وأحياناً لا" for زوج
 * الست / أهل الغرام / ليل, all shows whose uploads provably exist). The
 * innertube JSON endpoint answered 20/20 in three consecutive rounds for
 * every one of those queries. The HTML scrape stays as the fallback lane
 * for the rare case innertube is the one that refuses.
 *
 * Both lanes parse into the same videoRenderer shape, so the matching
 * gates downstream are unchanged.
 */
export const searchYouTube = async (
  query: string,
  opts: { allowWebView?: boolean; warmWebView?: boolean } = {},
): Promise<YtVideo[]> => {
  const viaInnertube = await searchYouTubeInnertube(query);
  if (viaInnertube.length) return viaInnertube;
  const viaHtml = await searchYouTubeHtml(query);
  if (viaHtml.length) return viaHtml;
  // v3.4.0 — the in-page lane: when the native client's searches came
  // back empty, ask the same page that will mint the PO token.
  if (!opts.allowWebView) return [];
  // The page may never have been loaded (a blocked search means no
  // candidate ever reaches the mint, so nothing warms it). `warmWebView`
  // is set by the caller exactly once per resolution, with its own
  // bounded budget; a failed warm just leaves the lane returning [].
  if (opts.warmWebView) {
    await warmYoutubeWebView();
  }
  return searchYouTubeInPage(query);
};

/** The innertube /search lane. Public API key + WEB client constants
 * are the values hardcoded in YouTube's own web app.
 * (Exported for the sandbox diagnostic scripts, so field reports can be
 * traced lane-by-lane — the same precedent as extractYouTubeStream.) */
export const searchYouTubeInnertube = async (query: string): Promise<YtVideo[]> => {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 600 * attempt));
    }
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
          params: 'EgIQAQ==', // videos-only filter (the sp= param, base64)
          context: {
            client: {
              clientName: 'WEB',
              clientVersion: '2.20260817.01.00',
              hl: 'ar',
              gl: 'US',
            },
          },
        }),
        timeoutMs: 15_000,
      },
    ).catch(() => null);
    if (!res?.ok) continue;
    let data: unknown;
    try {
      data = JSON.parse(res.text);
    } catch {
      continue;
    }
    const out: YtVideo[] = [];
    collectVideos(data, out);
    if (out.length) return out;
  }
  return [];
};

/** The legacy HTML results-page scrape (now the fallback lane). Exported
 * for the sandbox diagnostic scripts (see searchYouTubeInnertube). */
export const searchYouTubeHtml = async (query: string): Promise<YtVideo[]> => {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(
    query,
  )}&hl=ar&sp=EgIQAQ%3D%3D`;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 700 * attempt));
    }
    const res = await httpGet(url, {
      headers: ytHeaders,
      timeoutMs: 15_000,
    });
    if (res.ok) {
      const data = parseInitialData(res.text);
      if (data) {
        const out: YtVideo[] = [];
        collectVideos(data, out);
        if (out.length) return out;
      }
    }
  }
  return [];
};


// ------------------------------------------------------ innertube (NewPipe)

const PLAYER_ENDPOINT = 'https://www.youtube.com/youtubei/v1/player';
const SEARCH_ENDPOINT = 'https://www.youtube.com/youtubei/v1/search';
/** YouTube's own web-app public API key (hardcoded in every page load). */
const SEARCH_API_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';

/**
 * v4.0.0 — THE TRADITIONAL FETCH (the field directive, verbatim:
 * «نجلب من يوتيوب جلب طبيعي تقليدي بدون تعقيدات وبدون ويب فيو»).
 *
 * The tokenless lane below is rebuilt as the honest signed-out browser
 * pipeline, nothing else: ONE homepage GET through the app's own cookie
 * jar (its Set-Cookie — VISITOR_INFO1_LIVE, consent state — persists
 * and rides every later /player call automatically), the page's OWN
 * ytcfg for today's clientVersion + visitorData, then the /player call
 * with the visitor header a browser sends. No PO token, no WebView, no
 * mirror instances — exactly what a NewPipe-class client does, and what
 * a lenient network answers with direct streamingData.
 *
 * The client ladder is refreshed to the 2026-12 state of the art
 * (yt-dlp 2026.12.12's own list): the EMBEDDED family — the app's FIRST
 * two clients until v3.9.1 — is dead since late 2026 (every /player call
 * answers ERROR «لم يعد YouTube متاحًا في هذا التطبيق»; live-verified
 * 2026-12-14 sandbox-side AND in the field trace), and each one burned
 * 8s of budget before dying. WEB now leads — the HLS-friendly client
 * whose own PO-token policy leaves the hlsManifestUrl UNGATED (token
 * required only for HTTPS/DASH; HLS is «recommended», not required) —
 * then the app-family ladder NewPipe/yt-dlp still ship.
 */
interface YtBrowserSession {
  clientVersion: string | null;
  visitorData: string | null;
  at: number;
}
let ytBrowserSession: YtBrowserSession | null = null;
const YT_SESSION_TTL_MS = 10 * 60 * 1000;

/** Prime the signed-out browser session the traditional lane speaks. */
const primeYoutubeSession = async (): Promise<YtBrowserSession | null> => {
  if (
    ytBrowserSession &&
    Date.now() - ytBrowserSession.at < YT_SESSION_TTL_MS
  ) {
    return ytBrowserSession;
  }
  try {
    // http() persists the response's Set-Cookie into the app's cookie
    // jar, and SOCS=CAI (in ytHeaders) clears the EU consent wall on the
    // way in — the jar then feeds every later same-host request.
    const res = await httpGet('https://www.youtube.com/', {
      headers: ytHeaders,
      timeoutMs: 12_000,
    });
    if (!res.ok || !res.text) return null;
    const clientVersion =
      /"INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)"/.exec(res.text)?.[1] ??
      null;
    const visitorData =
      /"visitorData":"([^"]+)"/.exec(res.text)?.[1]?.replace(
        /\\u0026/g,
        '&',
      ) ?? null;
    ytBrowserSession = { clientVersion, visitorData, at: Date.now() };
    return ytBrowserSession;
  } catch {
    return null;
  }
};

const INNERTUBE_CLIENTS: {
  name: string;
  key: string;
  headers: Record<string, string>;
  client: Record<string, unknown>;
  /** The WEB family — speaks through the primed browser session. */
  web?: boolean;
}[] = [
  {
    name: 'WEB',
    web: true,
    key: 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8',
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      'Content-Type': 'application/json',
      Origin: 'https://www.youtube.com',
    },
    client: {
      clientName: 'WEB',
      clientVersion: '2.20260817.01.00',
      hl: 'ar',
    },
  },
  {
    name: 'ANDROID_VR',
    key: 'AIzaSyA8eiZmM1FaDVjRy-df2KTyQ_vz_yYM39w',
    headers: {
      'User-Agent':
        'com.google.android.apps.youtube.vr.oculus/1.62.64 (Linux; U; Android 14; eureka-user) gzip',
      'Content-Type': 'application/json',
    },
    client: {
      clientName: 'ANDROID_VR',
      clientVersion: '1.62.64',
      deviceMake: 'META',
      deviceModel: 'Quest 3',
      androidSdkVersion: 34,
      osName: 'Android',
      osVersion: '14',
      hl: 'ar',
    },
  },
  {
    name: 'ANDROID',
    key: 'AIzaSyA8eiZmM1FaDVjRy-df2KTyQ_vz_yYM39w',
    headers: {
      'User-Agent':
        'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip',
      'Content-Type': 'application/json',
    },
    client: {
      clientName: 'ANDROID',
      clientVersion: '20.10.38',
      androidSdkVersion: 34,
      osName: 'Android',
      osVersion: '14',
      hl: 'ar',
    },
  },
  {
    name: 'IOS',
    key: 'AIzaSyB-63vPrdThhKuerbB2N_l7Kwwcxj6yUAc',
    headers: {
      'User-Agent':
        'com.google.ios.youtube/20.10.3 (iPhone17,3; U; CPU iOS 18_3_2 like Mac OS X)',
      'Content-Type': 'application/json',
    },
    client: {
      clientName: 'IOS',
      clientVersion: '20.10.3',
      deviceMake: 'APPLE',
      deviceModel: 'iPhone17,3',
      osName: 'iPhone',
      osVersion: '18.3.2.22D86',
      hl: 'ar',
    },
  },
  {
    name: 'TVHTML5',
    key: 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8',
    headers: {
      // yt-dlp's cobalt UA — the TV app's own stack.
      'User-Agent':
        'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/25.lts.30.1034943-gold (unlike Gecko), Unknown_TV_Unknown_0/Unknown (Unknown, Unknown)',
      'Content-Type': 'application/json',
    },
    client: {
      clientName: 'TVHTML5',
      clientVersion: '7.20260707.07.00',
      hl: 'ar',
    },
  },
  {
    name: 'MWEB',
    key: 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8',
    headers: {
      'User-Agent':
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      'Content-Type': 'application/json',
      Origin: 'https://www.youtube.com',
    },
    client: {
      clientName: 'MWEB',
      clientVersion: '2.20241202.07.00',
      hl: 'ar',
    },
  },
];

interface YtFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  qualityLabel?: string;
}

/** One extracted playable source for a videoId. */
export interface YtStream {
  /** Adaptive master manifest — plays with every quality, best fit. */
  hlsUrl?: string;
  /** Best muxed progressive mp4 fallback. */
  mp4Url?: string;
  /** Vertical resolution of the mp4 (drives sorting + the drawer). */
  mp4Quality: number;
  /**
   * v4.0.0 — EVERY muxed rung the lane answered, quality ascending.
   * Each becomes its own engine link downstream, so the start-low law,
   * the drawer's per-quality rows and the position-preserving quality
   * swap all work on YouTube MP4s exactly like the Arab sites' separate
   * 480/720/1080 files (the «يجب البدء بالمنخفضة» directive end-to-end).
   */
  formats?: YtFormatRung[];
}

/** One muxed mp4 rung, labeled by its own vertical resolution. */
export interface YtFormatRung {
  url: string;
  itag?: number;
  mimeType?: string;
  qualityLabel?: string;
  /** Parsed height («720p» → 720; 360 when the label is missing). */
  quality: number;
}

/** Parse a rung's height from its label («720p» → 720). */
const labelQuality = (label?: string): number => {
  const m = /(\d{3,4})/.exec(label ?? '');
  return m ? Number(m[1]) : 0;
};

/**
 * v4.0.0 — build the stream from a streamingData answer: the HLS master
 * when present, plus EVERY muxed mp4 as its own rung (quality ascending,
 * the best rung kept as the classic mp4Url/mp4Quality pair for callers
 * that still read those). Exported for the sandbox test suite
 * (test-v340.ts) — the same export precedent as attachPotToStream.
 */
export const formatsToYtStream = (
  hlsUrl: string | undefined,
  muxed: { url: string; itag?: number; mimeType?: string; qualityLabel?: string }[],
): YtStream => {
  const formats: YtFormatRung[] = muxed
    .filter((f) => f.url)
    .map((f) => ({
      url: f.url as string,
      itag: f.itag,
      mimeType: f.mimeType,
      qualityLabel: f.qualityLabel,
      quality: labelQuality(f.qualityLabel) || 360,
    }))
    .sort((a, b) => a.quality - b.quality);
  const best = formats[formats.length - 1];
  return {
    hlsUrl,
    mp4Url: best?.url,
    mp4Quality: best?.quality ?? 360,
    formats,
  };
};

/**
 * v2.6.44 — attach the minted PO token to the googlevideo URLs.
 *
 * The player call is made with `serviceIntegrityDimensions.poToken`
 * (WEB client), and YouTube's GVS enforcement expects that SAME token
 * presented on every googlevideo request: progressive formats as the
 * `pot` QUERY param, the HLS manifest as a `/pot/<token>` PATH segment
 * inserted before the trailing `/file/index.m3u8` (or
 * `/playlist/index.m3u8`) suffix. This is the exact contract yt-dlp
 * implements (`update_url_query(fmt_url, {'pot': po_token})` and
 * `manifest_path + f'/pot/{po_token}'`); without it the URLs answer
 * 403 — the field-reported "الرابط موجود على المشغل لكن لا يمشي".
 */
export const attachPotToStream = (
  pot: { hls: string | null; formats: { url: string; itag?: number; mimeType?: string; qualityLabel?: string }[] },
  poToken: string,
): { hls: string | null; formats: { url: string; itag?: number; mimeType?: string; qualityLabel?: string }[] } => {
  const formats = pot.formats.map((f) => {
    try {
      const u = new URL(f.url);
      if (!u.searchParams.has('pot')) u.searchParams.set('pot', poToken);
      return { ...f, url: u.toString() };
    } catch {
      return f;
    }
  });
  let hls: string | null = null;
  if (pot.hls) {
    // Insert /pot/<token> into the PATH right before the manifest suffix
    // (exactly yt-dlp's `update_url(hls_manifest_url, path=…)`: the query
    // string stays untouched, and every relative segment URI inside the
    // manifest inherits the /pot/ segment on resolution). When the path
    // doesn't carry the known suffix (layout drift), fall back to the
    // `pot` query param.
    try {
      const u = new URL(pot.hls);
      const m = /^(.*?)(\/(?:file|playlist)\/index\.m3u8)$/.exec(u.pathname);
      if (m) {
        u.pathname = `${m[1].replace(/\/+$/, '')}/pot/${poToken}${m[2]}`;
      } else if (!u.searchParams.has('pot')) {
        u.searchParams.set('pot', poToken);
      }
      hls = u.toString();
    } catch {
      hls = pot.hls;
    }
  }
  return { hls, formats };
};

/** Map a PO-token streamingData onto the provider's YtStream shape. */
const potToYtStream = (
  pot: {
    hls: string | null;
    formats: { url: string; itag?: number; mimeType?: string; qualityLabel?: string }[];
  },
  poToken?: string | null,
): YtStream | null => {
  const armed = poToken ? attachPotToStream(pot, poToken) : pot;
  const muxed = armed.formats.filter((f) => (f.mimeType ?? '').startsWith('video/mp4'));
  if (armed.hls || muxed.length) {
    // v4.0.0 — every muxed rung becomes an engine link (see YtStream).
    return formatsToYtStream(armed.hls ?? undefined, muxed);
  }
  return null;
};

/**
 * v2.8.0 — the per-resolution LANE BUDGET. YouTube's extraction lanes
 * have wildly different costs, and the old single-flight order (mint →
 * pot server → tokenless) had two field-fatal flaws, both live-audited:
 *
 *  • COST ORDER: the BotGuard mint (WebView solve + eval + a fresh-page
 *    retry — 25-100s) ran FIRST for every candidate video, so cheap
 *    lanes that answer in seconds never got a turn before the provider's
 *    wall-clock budget died. On this network the mint could not finish
 *    inside the fleet's 45s cap at all: the provider errored out and
 *    the episode dead-ended at "No qualities available" even though the
 *    correct upload was matched and sitting right there.
 *  • RE-BURN: with MAX_EMITTED=2 candidates, a failed lane chain ran
 *    AGAIN (same 25-100s) for the second candidate — pure waste: the
 *    mint's outcome is session-constant (same WebView, same page, same
 *    network), not per-video luck.
 *
 * The budget object is created ONCE per resolveTmdb call and shared by
 * every candidate: a lane that failed flips its flag and is never
 * re-burned within the same resolution. Lanes run CHEAP FIRST:
 * tokenless innertube (seconds, and it still answers OK on lenient
 * networks/content) → the optional pot server (fast when configured,
 * instant null when not) → the on-device mint (the heavy but definitive
 * BotGuard attestation, once per resolution, bounded by its own
 * session-health cooldown).
 */
export interface YtLaneBudget {
  allowTokenless: boolean;
  allowPotServer: boolean;
  /**
   * v3.5.0 — the mint is attempted for up to TWO candidates, not one.
   * A refusal can be content-scoped (age/region flags on one upload) while
   * the next upload of the same episode is fine; the old one-shot budget
   * abandoned the whole lane after a single `null` (the field trace's
   * 0/14 with 115 matches).
   */
  mintAttempts: number;
}
export const newYtLaneBudget = (): YtLaneBudget => ({
  allowTokenless: true,
  allowPotServer: true,
  mintAttempts: 2,
});

/**
 * Fetch direct stream URLs for one videoId through the lane chain.
 * `lanes` is the shared per-resolution budget (see YtLaneBudget) —
 * pass the object returned by newYtLaneBudget() and keep the reference
 * across the candidate loop; failed lanes disable themselves inside it.
 *
 * v4.0.0 — the MIRROR lane is GONE. Every public Piped/Invidious
 * instance answered 403/dead on the live sweep (2026-12-14, and the
 * same verdict from the user's device in the field report), so the lane
 * was pure dead weight: two instance fetches per candidate, zero
 * rescues ever. TWO lanes remain, in the order the user directed —
 * the traditional native fetch first, the attestation last.
 */
export const extractYouTubeStream = async (
  videoId: string,
  lanes: YtLaneBudget = newYtLaneBudget(),
): Promise<YtStream | null> => {
  // Lane 1 — THE TRADITIONAL FETCH (v4.0.0): the primed, browser-faithful
  // tokenless call — no token, no WebView, no mirror. On a lenient
  // network this alone answers; on a gated one it fails fast (≤8s per
  // client, hard verdicts in ~1s) and hands the wall clock to the lanes
  // that CAN clear a wall.
  if (lanes.allowTokenless) {
    const tokenless = await extractYouTubeStreamTokenless(videoId);
    // v3.9.1 — solve the n-challenges on whatever URLs this lane answered
    // with (web-family client URLs carry them even on OK playability):
    // an unsolved n throttles the very playback the link promises. No
    // WebView page live → the solver no-ops and the URLs pass as-is.
    const solvedTokenless = tokenless
      ? await solveStreamNChallenges(tokenless)
      : null;
    if (solvedTokenless) return solvedTokenless;
    lanes.allowTokenless = false;
  }
  // Lane 2 — the self-hosted bgutil pot server (instant null when
  // unconfigured; fast + reliable when the user runs one).
  if (lanes.allowPotServer) {
    // v3.7.1 — the pot server is the ONE lane that fixes YouTube natively
    // (same media URL, same player, same room sync) and it is a server the
    // user can run in one Docker command. Reporting `unconfigured` turns a
    // silent null into an actionable sentence in the field report.
    potServerDiagnostic = 'unconfigured';
    try {
      const pot = await resolveYouTubeStreamViaPotServer(videoId);
      const mapped = pot ? potToYtStream(pot, pot.poToken) : null;
      if (mapped) {
        potServerDiagnostic = 'ok';
        // v3.9.1 — the server-minted token arms the player call, but the
        // returned URLs still carry n-challenges: solve them through the
        // same WebView machinery when a page is live.
        return await solveStreamNChallenges(mapped);
      }
      potServerDiagnostic = pot ? 'no-stream' : 'unconfigured';
    } catch {
      potServerDiagnostic = 'net';
    }
    lanes.allowPotServer = false;
  }
  // Lane 3 — the on-device BotGuard mint (expensive, definitive). ONE
  // full attempt per resolution; its own session-health state (see
  // youtubePot.ts) skips it entirely after consecutive total failures.
  if (lanes.mintAttempts > 0) {
    lanes.mintAttempts -= 1;
    try {
      const pot = await resolveYouTubeStreamOnDevice(videoId);
      const mapped = pot ? potToYtStream(pot, pot.poToken) : null;
      // v3.9.1 — THE ROOT FIX: the mint's URLs carry n-challenges the
      // pre-fix engine never solved, so playback throttled/403'd even
      // with a perfect PO token («المشغل يحاول تشغيله لكنه يفشل»).
      // The mint's WebView page is live by construction here, so the
      // solver always has its engine.
      const solvedMint = mapped
        ? await solveStreamNChallenges(mapped)
        : null;
      if (solvedMint) return solvedMint;
    } catch {
      // fall through
    }
  }
  return null;
};

/**
 * v4.0.0 — THE TRADITIONAL FETCH itself. Each client's verdict is
 * APPENDED to a list (the v3.x single-string register kept only the LAST
 * client's verdict — the ورود report hid five refusals behind MWEB's
 * alone). The WEB client speaks through the primed session: today's
 * clientVersion, the page's visitorData in the context AND the
 * X-Goog-Visitor-Id header, and the cookie jar's cookies (the homepage
 * GET persisted them — http() attaches them on same-host requests
 * automatically). That is the full signed-out browser contract.
 */
let tokenlessDiagnostic: string | null = null;
const tokenlessVerdicts: string[] = [];
/** v3.7.1 — `unconfigured` | `ok` | `no-stream` | `net`. */
let potServerDiagnostic: string | null = null;

export const getPotServerDiagnostic = (): string | null => potServerDiagnostic;

const extractYouTubeStreamTokenless = async (
  videoId: string,
): Promise<YtStream | null> => {
  tokenlessVerdicts.length = 0;
  tokenlessDiagnostic = null;
  const session = await primeYoutubeSession();
  for (const c of INNERTUBE_CLIENTS) {
    try {
      const client = { ...c.client };
      const headers = { ...c.headers };
      if (c.web && session) {
        // The primed session: today's clientVersion from the page's own
        // ytcfg, its visitorData riding both the context and the header
        // (the exact pair a signed-out browser sends).
        if (session.clientVersion) client.clientVersion = session.clientVersion;
        if (session.visitorData) {
          client.visitorData = session.visitorData;
          headers['X-Goog-Visitor-Id'] = session.visitorData;
        }
      }
      const res = await http(
        `${PLAYER_ENDPOINT}?key=${c.key}&prettyPrint=false`,
        {
          method: 'POST',
          headers,
          referer: `https://www.youtube.com/watch?v=${videoId}`,
          body: JSON.stringify({
            videoId,
            contentCheckOk: true,
            racyCheckOk: true,
            context: { client },
          }),
          // v2.8.0 — 8s per client (was 12): the lane's job is to be
          // CHEAP; a hard answer (LOGIN_REQUIRED/ERROR) arrives in
          // ~1s, and a hung client must not eat the mint's budget.
          timeoutMs: 8_000,
        },
      );
      if (!res.ok) {
        tokenlessVerdicts.push(`http=${res.status}@${c.name}`);
        continue;
      }
      const data = JSON.parse(res.text) as {
        playabilityStatus?: { status?: string };
        streamingData?: {
          hlsManifestUrl?: string;
          formats?: YtFormat[];
        };
      };
      if (data.playabilityStatus?.status !== 'OK') {
        tokenlessVerdicts.push(
          `playability=${data.playabilityStatus?.status ?? 'none'}@${c.name}`,
        );
        continue;
      }
      const hlsUrl = data.streamingData?.hlsManifestUrl || undefined;
      // Muxed (audio+video) progressive formats only — adaptiveFormats
      // are video-only streams react-native-video cannot play alone.
      const muxed = (data.streamingData?.formats ?? []).filter(
        (f) => f.url && (f.mimeType ?? '').startsWith('video/mp4'),
      );
      // The HLS manifest alone is a valid answer: YouTube's own PO-token
      // policy gates HTTPS/DASH but leaves HLS merely «recommended» —
      // and the hlsManifestUrl carries the whole adaptive ladder.
      if (hlsUrl || muxed.length) {
        tokenlessDiagnostic = `ok@${c.name}`;
        return formatsToYtStream(
          hlsUrl,
          muxed as { url: string; itag?: number; mimeType?: string; qualityLabel?: string }[],
        );
      }
      tokenlessVerdicts.push(`ok-no-streams@${c.name}`);
    } catch {
      tokenlessVerdicts.push(`net@${c.name}`);
    }
  }
  tokenlessDiagnostic =
    tokenlessVerdicts.join('|').slice(0, 240) || 'no-client-answered';
  return null;
};

// ------------------------------------------------------------ link emission
/** Titles that mean "this is a clip/song/promo", not a full episode. */
const CLIP_NOISE =
  /شارة|أغنيه|اغنيه|أغنية|استعراض|مقتطف|لقطات|تقرير|مقابلة|بودكاست|رأي|تحليل/i;
/**
 * v2.6.44 — engagement-bait spam titles. Personal channels re-upload
 * episodes padded with hashtag soup ("#viral#shortvideo#اشتراك") to game
 * search ranking; the duration+episode gates let one through (Mr Bob's
 * الخروج إلى البئر E1 reupload). v2.6.48: only BAIT hashtags count —
 * topic hashtags ("#مسلسل #أهل_الراية") decorate legitimate production
 * uploads, and the old any-two-hashtags rule killed ALL of FLARE's
 * أهل الراية full-episode uploads (the أهل الراية zero-link report).
 */
const BAIT_HASHTAG =
  /^#(?:viral|shorts|shortvideo|short|fyp|foryou|trending|explore|vlog|اشتراك|اشترك|متابعة|متابعه|يوتيوب|ريلز)/i;
const SPAM_HASHTAGS = (title: string): boolean => {
  const tags = title.match(/#[^\s#]+/g) ?? [];
  return tags.filter((h) => BAIT_HASHTAG.test(h)).length >= 2;
};

/**
 * v3.4.1 — the LAST resolution's trace, for the no-source screen.
 *
 * Twice now a field report ("this show is on YouTube, the app says no
 * qualities") could not be acted on without knowing WHICH gate refused:
 * a blocked search, an unmatched title, or a refused PO-token mint all
 * end in the same empty list. The counters below are cheap (no I/O) and
 * the player renders them as one muted line, so the next report carries
 * the answer with it.
 */
export interface YoutubeTrace {
  at: number;
  names: string[];
  queries: string[];
  /** Videos returned by the search lanes for all queries combined. */
  results: number;
  /** Candidates that passed the title/episode/season gates. */
  matched: number;
  /** Stream extractions attempted (candidates that passed the gates). */
  extractTried: number;
  /** Extractions that produced a playable URL. */
  extractOk: number;
  /** In-page search lane outcomes (v3.4.0 lane). */
  inPageSearches: number;
  inPageResults: number;
  /** v3.5.0 — why extraction failed (null when it never ran). */
  mint: string | null;
  tokenless: string | null;
  /**
   * v3.6.0 — the diagnostic that CAUSED the cooldown. The user's reports
   * said «YouTube fell asleep» while the trace only said `cooldown`;
   * without the reason the next report answers nothing.
   */
  mintLast?: string | null;
  /** v3.7.1 — the self-hosted PO-token server verdict. */
  potServer?: string | null;
  /**
   * v3.9.1 — the N-CHALLENGE solver verdict (`ok:n=2`, `no-page`,
   * `no-player-url`, `error:…`). An unsolved n on a googlevideo URL is
   * the «المشغل يحاول تشغيله لكنه يفشل» class: the link exists, the
   * player opens it, and YouTube throttles/403s the transfer because the
   * n-transform was never computed. Without this line a field report
   * cannot tell a solved-and-playing URL from a throttled one.
   */
  nsig?: string | null;
}

let lastYoutubeTrace: YoutubeTrace | null = null;

/** Read the last resolution's trace (debug UI). Never null mid-session. */
export const getYoutubeTrace = (): YoutubeTrace | null => lastYoutubeTrace;

/** Arabic-script present in the string (a real Arabic name). */
const isArabicName = (value: string): boolean => /[\u0600-\u06FF]/.test(value);

/**
 * v3.7.7 — HEAL the Latin-only name list before the ladder runs.
 *
 * The «Roses in salty soil» report: the YouTube lane searched and
 * matched entirely in Latin («results=77 matched=0»), because the meta
 * reached the last-resort wave with NO Arabic-script name at all — the
 * enrichment blipped (or the caller had stuffed the English display
 * title into arabicTitle and the old `??` merge kept it). The uploads
 * ARE on YouTube, titled «ورود في تربة مالحة — الحلقة 1».
 *
 * This is the lane that NEEDS the Arabic name most (Arabic-script
 * uploads are its whole catalogue), so it re-derives the name list
 * itself: one `fetchTmdbTitles` call — session-cached (free when the
 * registry enrichment already landed) and NEVER cached when fully
 * dead, so a wave-2 retry lands on a recovered network. The Arabic
 * name comes from the original title or the translations lane; when
 * nothing Arabic exists the ladder runs exactly as before.
 */
const healedNameCandidates = async (meta: TmdbMeta): Promise<string[]> => {
  const names = nameCandidates(meta);
  if (names.some(isArabicName) || !meta.tmdbId) return names;
  const titles = await fetchTmdbTitles(meta).catch(() => null);
  if (!titles) return names;
  const healed = nameCandidates(mergeScriptAwareTitles(meta, titles));
  return healed.length ? healed : names;
};

export const youtubeProvider: TmdbDirectProvider = {
  id: 'youtube',
  name: 'YouTube',
  lang: 'ar',
  mainUrl: 'https://www.youtube.com',
  priority: 1,
  // v2.8.0 — WAVE 2, the ABSOLUTE last resort: it only runs when the
  // wall-free wave (arabseed + Dailymotion + mycima / the external
  // servers) settled with zero HEALTHY links, so a YouTube link is only
  // ever emitted when NO other source has the item — exactly the
  // golden-age/official class it exists for. Routing + its dedicated
  // 105s budget live in strategy.ts.

  async search() {
    return []; // TMDB-keyed — no catalog search.
  },
  async load() {
    return null;
  },
  async loadLinks() {
    // TMDB-direct provider; the registry calls resolveTmdb instead.
  },

  async resolveTmdb(meta: TmdbMeta, onLink) {
    // v3.4.1 — the NAMES the show is actually uploaded under, not one
    // string. Arabic-script spellings lead (that is what YouTube titles
    // carry); the display/original title is the last resort. `names[0]`
    // drives the query ladder, the rest are tried as extra queries and
    // accepted by the matcher.
    // v3.7.7 — the list is HEALED first (see healedNameCandidates): a
    // Latin-only list is the «77 results, 0 matched» failure mode.
    const names = await healedNameCandidates(meta);
    if (!names.length) return;
    // A mint cooldown no longer skips the LANE, only the MINT — the
    // traditional tokenless lane still runs on every walled network.
    const mintCoolingDown = isYouTubeMintInCooldown();
    const showName = names[0];
    const trace: YoutubeTrace = {
      at: Date.now(),
      names,
      queries: [],
      results: 0,
      matched: 0,
      extractTried: 0,
      extractOk: 0,
      inPageSearches: 0,
      inPageResults: 0,
      mint: null,
      tokenless: null,
    };
    lastYoutubeTrace = trace;
    const isTv =
      meta.mediaType === 'tv' &&
      meta.season != null &&
      meta.episode != null;

    // v2.8.0 — ONE lane budget for the whole resolution: a failed lane
    // disables itself for every later candidate (the mint's outcome is
    // session-constant — re-burning 25-100s per candidate was pure waste).
    const lanes = newYtLaneBudget();
    if (mintCoolingDown) lanes.mintAttempts = 0;

    // Queries: most specific first; old Syrian classics are uploaded as
    // "مسلسل X الحلقة N كاملة" by the production channels.
    //
    // v3.4.0 — the variant ladder, field-driven: the old list only ever
    // asked «مسلسل X الحلقة N», so an upload titled «X | حلقة 1 | كاملة»
    // (no «مسلسل», no «الحلقة») never entered the result window — and
    // YouTube ranks queries by the exact words they carry. The list now
    // walks from most-specific to most-plain, and each entry costs a
    // search ONLY while every earlier one produced nothing.
    const queries: string[] = [];
    if (isTv) {
      const { season, episode } = meta;
      if (season != null && season > 1) {
        queries.push(`مسلسل ${showName} الموسم ${season} الحلقة ${episode}`);
      }
      queries.push(`مسلسل ${showName} الحلقة ${episode}`);
      // The show name alone (no «مسلسل»): some rights channels title
      // uploads bare ("ورود في تربة مالحة الحلقة 1").
      queries.push(`${showName} الحلقة ${episode}`);
      // The «حلقة N» wording without the article.
      queries.push(`${showName} حلقة ${episode}`);
      // Some channels title uploads with the English name.
      if (meta.englishTitle && !/[\u0600-\u06FF]/.test(meta.englishTitle)) {
        queries.push(`${meta.englishTitle} episode ${episode}`);
      }
      // v2.6.37 — the ordinal-word safety net ("مسلسل X الحلقة الأولى")
      // for uploads whose titles carry only the ordinal word, or whose
      // digit query ranks them poorly. Costs one extra search ONLY when
      // every earlier query emitted nothing (the loop returns at the
      // first emitting query).
      const ordinal = episode != null ? episodeOrdinalAr(episode) : null;
      if (ordinal) {
        queries.push(`مسلسل ${showName} الحلقة ${ordinal}`);
      }
      // v3.4.1 — the ALIAS ladder: a second Arabic spelling of the show
      // (TMDB alternative titles) is a different query on YouTube, and
      // uploads often use that older/regional spelling.
      for (const alias of names.slice(1, 4)) {
        queries.push(`مسلسل ${alias} الحلقة ${episode}`);
        queries.push(`${alias} الحلقة ${episode}`);
      }
    } else if (meta.mediaType === 'movie') {
      queries.push(`فيلم ${showName} كامل`);
      queries.push(`${showName} فيلم كامل`);
      if (meta.englishTitle && !/[\u0600-\u06FF]/.test(meta.englishTitle)) {
        queries.push(`${meta.englishTitle} full movie`);
      }
      for (const alias of names.slice(1, 4)) {
        queries.push(`فيلم ${alias} كامل`);
      }
    } else {
      return;
    }

    trace.queries = [...queries];
    const minSec = isTv ? MIN_EPISODE_SEC : MIN_MOVIE_SEC;
    const maxSec = isTv ? MAX_EPISODE_SEC : MAX_MOVIE_SEC;

    // The resolution's honest wall clock: the provider is capped at 120s
    // (strategy.ts). Searching is cheap in the happy path but a walled
    // network can burn 15s per search attempt — the ladder must yield to
    // the extraction/mint lane instead of starving it.
    const searchStartedAt = Date.now();
    const SEARCH_BUDGET_MS = 45_000;

    for (let qi = 0; qi < queries.length; qi++) {
      // A walled network must not spend the whole lane on searches: after
      // the budget the walk stops even though variants remain.
      if (qi > 0 && Date.now() - searchStartedAt > SEARCH_BUDGET_MS) break;
      const query = queries[qi];
      let videos: YtVideo[];
      try {
        // The in-page lane only runs when a mint is still possible (it
        // shares that page's warm-up, so it adds no cost of its own).
        const allowWebView =
          lanes.mintAttempts > 0 && Date.now() - searchStartedAt < SEARCH_BUDGET_MS;
        videos = await searchYouTube(query, {
          allowWebView,
          // Warm the page ONCE per resolution (the first query whose native
          // searches came back empty): a blocked search otherwise never
          // loads the page, so the in-page lane could not rescue it.
          warmWebView: allowWebView && qi === 0,
        });
      } catch {
        continue;
      }
      const laneStats = inPageSearchStats();
      trace.inPageSearches = laneStats.searches;
      trace.inPageResults = laneStats.results;
      trace.results += videos.length;
      if (!videos.length) continue;

      const emitted: ExtractorLink[] = [];
      for (const video of videos) {
        if (emitted.length >= MAX_EMITTED) break;
        if (video.durationSec < minSec || video.durationSec > maxSec) continue;
        if (CLIP_NOISE.test(video.title)) continue;
        if (SPAM_HASHTAGS(video.title)) continue;
        // v2.6.38 — STRICT containment (fallbackTitleMatches): a
        // DIFFERENT show whose name merely CONTAINS ours must never
        // match (the "ليل البنفسج" class of wrong content).
        // v3.4.1 — accept the candidate when it matches ANY known
        // spelling; the matched spelling is the one the season gate must
        // reason about (a sequel digit sits after THAT name).
        const matchedName = names.find((candidateName) =>
          fallbackTitleMatches(video.title, candidateName, {
            mediaType: isTv ? 'tv' : 'movie',
            season: meta.season,
          }),
        );
        if (!matchedName) continue;
        // v3.8.0 — the YEAR gate, the same law Dailymotion's lane already
        // runs (gates.ts yearConflicts): a title carrying a 19xx/20xx year
        // that conflicts with TMDB's year is a different-era upload of a
        // same-named show — the «يل is actually titled differently» field
        // correction: the matched pair on the ليل report was another show's
        // upload, and an era-declaring year in its title is one of the few
        // tells that can separate same-named works on YouTube.
        if (yearConflicts(video.title, meta)) continue;
        trace.matched += 1;
        if (isTv) {
          // Episode number must agree ("الحلقة 12" / "Episode 12" /
          // Arabic ordinals) — promos and reviews never carry it.
          const hints = parseTitleHints(video.title);
          if (hints.episode == null || hints.episode !== meta.episode) continue;
          // v2.6.49 — the NAME-ADJACENT sequel digit is the stronger
          // season signal and may OVERRIDE a conflicting word hint:
          // «مسلسل أهل الغرام 3 ـ خماسية الغرام المستحيل ج1 ـ الحلقة 1»
          // is the REAL S3E1, but the channel-internal ج1 numbering
          // parsed as season 1 and the old gate blocked it. The digit
          // itself was already validated against the wanted season by
          // fallbackTitleMatches (a mismatching digit rejects the
          // candidate outright), so agreement here PINS the season.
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
        // NewPipe pass: turn the candidate into DIRECT stream URLs so
        // the app's own native player plays it. A candidate whose
        // extraction is refused (attestation/bot wall) is skipped like
        // any dead site link — the next candidate gets its chance (with
        // the shared lane budget: only not-yet-failed lanes re-run).
        trace.extractTried += 1;
        const stream = await extractYouTubeStream(video.videoId, lanes);
        // v4.0.0 — the trace keeps the lanes' HONEST verdicts, never
        // overwritten: the v3.x hardGateStreak law replaced the mint's
        // real diagnostic with the inferred 'sign-in-wall' label after two
        // failed candidates, so the ورود report showed a wall nobody
        // proved while the mint's actual verdict vanished. The per-client
        // tokenless list (v4.0.0) and the mint's own diagnostic are what
        // the next report carries now.
        trace.mint = mintCoolingDown
          ? trace.mint ?? 'cooldown'
          : getYouTubeMintDiagnostic();
        trace.tokenless = tokenlessDiagnostic;
        trace.potServer = potServerDiagnostic;
        // v3.9.1 — the n-solve verdict rides the trace (the solver no-ops
        // silently when no page is live; this is the line that says so).
        trace.nsig = getNsigDiagnostic();
        if (mintCoolingDown && trace.mint === 'cooldown') {
          trace.mintLast = getYouTubeMintDiagnostic();
        }
        if (!stream) {
          // v2.7.4 — the v2.7.3 embed fallback is REVERSED: the field
          // verdict is that a WebView playback surface is rejected
          // outright (it desyncs watch-party rooms and splits the player
          // experience), so a refused mint stays a dead link. The gates
          // above keep the candidate VALIDATED though — the next episode
          // retry re-runs the whole chain, and the mint retry inside
          // youtubePot (fresh page) maximises the odds it lands.
          //
          // v4.0.0 — the streak BREAK is gone: it abandoned the third
          // matched candidate after two refusals, but a refusal CAN be
          // content-scoped (v3.5.0's own finding — the very reason
          // mintAttempts is TWO). The wall clock (the provider's 120s
          // budget) is the only walk-stopper now, and the lane budget
          // already disables failed lanes for later candidates.
          continue;
        }
        trace.extractOk += 1;
        // v4.0.0 — ONE LINK PER RUNG: every muxed format the extraction
        // answered becomes its own engine link (its quality drives the
        // drawer row AND the start-low probe ladder — «يجب البدء
        // بالمنخفضة» end-to-end on YouTube too), the HLS master leads when
        // the lane answered one, and the engine's quality swap preserves
        // the playhead (v3.9.1), so switching rungs never restarts the
        // episode.
        const name = `YouTube · ${video.channel}`.slice(0, 60);
        const emit = (url: string, type: 'hls' | 'mp4', quality: number) => {
          emitted.push({
            source: 'youtube',
            name,
            url,
            type,
            quality,
            language: 'ar',
            parentUrl: 'https://www.youtube.com',
          });
        };
        if (stream.hlsUrl) {
          emit(stream.hlsUrl, 'hls', stream.mp4Quality);
        }
        for (const rung of stream.formats ?? []) {
          if (rung.url) emit(rung.url, 'mp4', rung.quality);
        }
        if (!stream.hlsUrl && !(stream.formats ?? []).length && stream.mp4Url) {
          emit(stream.mp4Url, 'mp4', stream.mp4Quality);
        }
      }
      if (emitted.length) {
        emitted.forEach(onLink);
        return; // First query variant that yields results wins.
      }
    }
  },
};

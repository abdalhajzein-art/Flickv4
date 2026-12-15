/**
 * v4.4.0 — NATIVE YouTube stream resolver, NewPipeExtractor-first.
 *
 * The user rejected the v4.2.0 IFrame surface: playback MUST stay in the
 * app's ONE native <Video> player (solo AND watch-party), not inside a
 * WebView. The user then chose the engine explicitly:
 * «اذا كنا نستطيع الاكتفاء بالنسبة ليوتيوب بمكتبة نيو بايب فلنفعلها» —
 * NewPipeExtractor is the primary lane.
 *
 * SIX LANES, raced with a bounded budget — none renders a playback
 * WebView:
 *
 *   1. NEWPIPEEXTRACTOR (GPL-3.0, `NewPipeStream` native module): the
 *      library's own Java solver stack turns the videoId into direct
 *      muxed MP4 rungs / an HLS master, from the viewer's own IP. No
 *      proxy, no cipher work of ours — the same core the NewPipe app
 *      ships to millions of installs.
 *   2. Invidious `/api/v1/videos/<id>?local=true` on the currently
 *      healthy public instances (two independent registries raced in
 *      parallel; `local=true` makes the instance PROXY the media so the
 *      signed URL stays valid from the viewer's own IP).
 *   3. Piped `/streams/<videoId>` (official registry + static fleet).
 *   4. An OPTIONAL self-hosted bgutil PO-token server (the existing
 *      `potServer` entry in the remote providers config), replayed through
 *      live Innertube clients.
 *   5. A minimal tokenless ANDROID/IOS/ANDROID_VR `/player` battery for
 *      unflagged uploads.
 *   6. Deep tier (only when 1–5 all refuse): the app's own hidden-mint
 *      PO-token lane (youtubePot.ts) for bot-walled official uploads —
 *      a background attestation solve, never a playback surface.
 *
 * The compact `flick-youtube://watch/<videoId>` identity REMAINS the
 * engine/room source. Every device resolves its OWN direct URL from that
 * same videoId; the room clock stays the only continuously synced state.
 * That is exactly how عرب سيد / Dailymotion already work in a party.
 */

import { PROVIDER_UA, http, httpGet } from '../http';
import {
  resolveYouTubeStreamOnDevice,
  resolveYouTubeStreamViaPotServer,
} from './youtubePot';

export type NativeYoutubeVia =
  | 'newpipe'
  | 'invidious'
  | 'piped'
  | 'pot-server'
  | 'innertube'
  | 'on-device-mint';

export interface NativeYoutubeStream {
  /** Direct media URL — HLS master or progressive muxed MP4. */
  url: string;
  type: 'hls' | 'mp4';
  /** Video height in pixels; 0 for an HLS master (Auto). */
  quality: number;
  via: NativeYoutubeVia;
  headers?: Record<string, string>;
}

/**
 * Hourly healthy-instance feed. This is NOT an instruction from a third
 * party — it is a public data file the app may read to avoid dead APIs.
 * A cached copy is kept for 30 min; the static list below is the fallback.
 */
const INVIDIOUS_WATCH_FEED =
  'https://raw.githubusercontent.com/train233kei/invidious-watch/main/instances.json';
/** Second, independent registry (the official Invidious instance list). */
const INVIDIOUS_REGISTRY_FEED = 'https://api.invidious.io/instances.json';
/**
 * v4.4.0 refreshed static fleet (live-audited 2026-12-14). The old trio
 * was dead from datacenter AND phone networks; public front-ends rot, so
 * every base is only ever one candidate in a race, never a hard dep.
 */
const INVIDIOUS_APIS = [
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
  'https://yewtu.be',
  'https://iv.ggtyler.dev',
  'https://invidious.jing.rocks',
  'https://invidious.f5.si',
  'https://inv.tux.pizza',
  'https://invidious.ducks.party',
  'https://yt.chocolatemoo53.com',
  'https://invidious.darkness.services',
] as const;

/** The official Piped instances registry (independent of Invidious'). */
const PIPED_REGISTRY_FEED = 'https://piped-instances.kavin.rocks/';
const PIPED_APIS = [
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.leptons.xyz',
  'https://pipedapi.ducks.party',
  'https://api.piped.private.coffee',
  'https://pipedapi.nosebs.ru',
  'https://pipedapi.drgns.space',
  'https://piapi.ggtyler.dev',
] as const;

/** Cap on how many bases one lane races in parallel. */
const LANE_RACE_LIMIT = 8;
/** How long a lane's winning base stays preferred. */
const STICKY_BASE_TTL_MS = 30 * 60 * 1000;
let stickyInvidious: { base: string; at: number } | null = null;
let stickyPiped: { base: string; at: number } | null = null;

const rememberSticky = (
  slot: 'invidious' | 'piped',
  base: string,
): void => {
  if (slot === 'invidious') stickyInvidious = { base, at: Date.now() };
  else stickyPiped = { base, at: Date.now() };
};
const stickyOf = (slot: 'invidious' | 'piped'): string | null => {
  const entry = slot === 'invidious' ? stickyInvidious : stickyPiped;
  return entry && Date.now() - entry.at < STICKY_BASE_TTL_MS ? entry.base : null;
};

const YT_ANDROID_UA =
  'com.google.android.youtube/21.38.35 (Linux; U; Android 16) gzip';
const YT_IOS_UA =
  'com.google.ios.youtube/21.38.3 (iPhone17,3; U; CPU iOS 26_2 like Mac OS X)';

const envApi = (...names: string[]): string | null => {
  for (const name of names) {
    const raw = process.env[name]?.trim();
    if (raw && /^https?:\/\//i.test(raw)) return raw.replace(/\/+$/, '');
  }
  return null;
};

const configuredInvidiousApi = (): string | null =>
  envApi('EXPO_PUBLIC_YOUTUBE_INVIDIOUS_API', 'EXPO_PUBLIC_INVIDIOUS_API');
const configuredPipedApi = (): string | null =>
  envApi('EXPO_PUBLIC_YOUTUBE_PIPED_API', 'EXPO_PUBLIC_PIPED_API');

const qualityOf = (value: unknown): number => {
  const match = /(\d{3,4})/.exec(String(value ?? ''));
  return match ? Number(match[1]) : 0;
};

const isHttpUrl = (value: unknown): value is string =>
  typeof value === 'string' && /^https?:\/\//i.test(value);

const absoluteUrl = (value: unknown, base: string): string | null => {
  if (!isHttpUrl(value)) return null;
  return value;
};

/** Pick a NATIVE-playable URL from Piped's /streams response. */
export const pipedStreamFromResponse = (
  data: unknown,
  base = '',
): Omit<NativeYoutubeStream, 'via'> | null => {
  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  // Livestreams / some backends expose one HLS master with every rung.
  const hls = absoluteUrl(obj.hls, base);
  if (hls) return { url: hls, type: 'hls', quality: 0 };
  const streams = Array.isArray(obj.videoStreams) ? obj.videoStreams : [];
  const muxed = streams
    .filter(
      (s): s is Record<string, unknown> =>
        !!s &&
        typeof s === 'object' &&
        (s as Record<string, unknown>).videoOnly !== true,
    )
    .map((s) => ({
      url: absoluteUrl(s.url, base),
      quality: qualityOf(s.quality ?? s.height ?? s.qualityLabel),
    }))
    .filter(
      (s): s is { url: string; quality: number } => s.url != null,
    )
    .map((s) => ({ url: s.url, type: 'mp4' as const, quality: s.quality }))
    // A 360p/720p muxed file is a safer native default than a 4K
    // progressive download through a public proxy.
    .sort((a, b) => b.quality - a.quality);
  if (muxed.length) return muxed[0];
  return null;
};

/**
 * Pick a NATIVE-playable URL from Invidious' `/api/v1/videos` response.
 * `formatStreams` are muxed (audio + video); `adaptiveFormats` are
 * video-only and are deliberately NOT offered as a single source.
 */
export const invidiousStreamFromResponse = (
  data: unknown,
  base: string,
): Omit<NativeYoutubeStream, 'via'> | null => {
  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  const hls = absoluteUrl(obj.hlsUrl, base);
  if (hls) return { url: hls, type: 'hls', quality: 0 };
  const formats = Array.isArray(obj.formatStreams) ? obj.formatStreams : [];
  const muxed = formats
    .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object')
    .map((f) => ({
      url: absoluteUrl(f.url, base),
      quality: qualityOf(f.qualityLabel ?? f.quality ?? f.resolution ?? f.size),
      itag: String(f.itag ?? ''),
    }))
    .filter((f): f is { url: string; quality: number; itag: string } => !!f.url)
    // Prefer the proven itag-18 muxed MP4, then the highest sane rung.
    .sort((a, b) => {
      if (a.itag === '18' && b.itag !== '18') return -1;
      if (b.itag === '18' && a.itag !== '18') return 1;
      const aq = a.quality > 0 && a.quality <= 720 ? a.quality : 0;
      const bq = b.quality > 0 && b.quality <= 720 ? b.quality : 0;
      return bq - aq;
    })
    .map((f) => ({ url: f.url, type: 'mp4' as const, quality: f.quality }));
  return muxed[0] ?? null;
};

const tryPiped = async (
  videoId: string,
  base: string,
  timeoutMs: number,
): Promise<NativeYoutubeStream | null> => {
  const res = await httpGet(`${base}/streams/${encodeURIComponent(videoId)}`, {
    headers: { Accept: 'application/json' },
    timeoutMs,
  }).catch(() => null);
  if (!res?.ok) return null;
  try {
    const parsed = pipedStreamFromResponse(JSON.parse(res.text), base);
    if (parsed) rememberSticky('piped', base);
    return parsed ? { ...parsed, via: 'piped' } : null;
  } catch {
    return null;
  }
};

const tryInvidious = async (
  videoId: string,
  base: string,
  timeoutMs: number,
): Promise<NativeYoutubeStream | null> => {
  const res = await httpGet(
    `${base}/api/v1/videos/${encodeURIComponent(videoId)}?local=true`,
    { headers: { Accept: 'application/json' }, timeoutMs },
  ).catch(() => null);
  if (!res?.ok) return null;
  try {
    const parsed = invidiousStreamFromResponse(JSON.parse(res.text), base);
    if (parsed) rememberSticky('invidious', base);
    return parsed
      ? {
          ...parsed,
          via: 'invidious',
          // The proxy URL is the media host; no watch-page Referer is
          // needed, but keep the same UA the resolver used so the proxy
          // sees one coherent client.
          headers: { 'User-Agent': PROVIDER_UA },
        }
      : null;
  } catch {
    return null;
  }
};

/** Resolve on the FIRST healthy instance; no instance is trusted blindly. */
const firstSuccessful = async <T,>(
  attempts: Promise<T | null>[],
): Promise<T | null> =>
  new Promise<T | null>((resolve) => {
    let done = false;
    let settled = 0;
    for (const attempt of attempts) {
      attempt
        .then((value) => {
          if (value && !done) {
            done = true;
            resolve(value);
          }
        })
        .catch(() => {})
        .finally(() => {
          settled += 1;
          if (!done && settled === attempts.length) resolve(null);
        });
    }
    if (!attempts.length) resolve(null);
  });

/** Bound an async lane so one slow fallback cannot hold up the player. */
const withDeadline = <T,>(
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

let healthyInvidiousCache: { bases: string[]; at: number } | null = null;

/** Parse the official registry's `[name, {type, api, monitor}]` rows. */
const invidiousRegistryBases = (data: unknown): string[] => {
  if (!Array.isArray(data)) return [];
  const bases: string[] = [];
  for (const row of data) {
    if (!Array.isArray(row) || typeof row[0] !== 'string') continue;
    const meta = (row[1] ?? {}) as Record<string, unknown>;
    if (meta.type !== 'https') continue;
    if (meta.api === false) continue;
    const monitor = meta.monitor as Record<string, unknown> | null | undefined;
    if (monitor && monitor.uptime === 0) continue;
    bases.push(`https://${row[0]}`);
  }
  return bases;
};

const invidiousBases = async (timeoutMs: number): Promise<string[]> => {
  const preferred = configuredInvidiousApi();
  const sticky = stickyOf('invidious');
  if (
    healthyInvidiousCache &&
    Date.now() - healthyInvidiousCache.at < 30 * 60 * 1000
  ) {
    return [
      ...(sticky && sticky !== preferred ? [sticky] : []),
      ...(preferred ? [preferred] : []),
      ...healthyInvidiousCache.bases.filter(
        (b) => b !== preferred && b !== sticky,
      ),
    ];
  }
  const feedBudget = Math.min(3_500, timeoutMs);
  const [watchFeed, registryFeed] = await Promise.all([
    httpGet(INVIDIOUS_WATCH_FEED, {
      headers: { Accept: 'application/json' },
      timeoutMs: feedBudget,
    }).catch(() => null),
    httpGet(INVIDIOUS_REGISTRY_FEED, {
      headers: { Accept: 'application/json' },
      timeoutMs: feedBudget,
    }).catch(() => null),
  ]);
  let dynamic: string[] = [];
  if (watchFeed?.ok) {
    try {
      const data = JSON.parse(watchFeed.text) as {
        endpoints?: { video?: { working_instances?: unknown } };
      };
      const list = data?.endpoints?.video?.working_instances;
      if (Array.isArray(list)) {
        dynamic = dynamic.concat(
          list.filter(
            (b): b is string => typeof b === 'string' && /^https?:\/\//i.test(b),
          ),
        );
      }
    } catch {
      // Static fallbacks below still apply.
    }
  }
  if (registryFeed?.ok) {
    try {
      dynamic = dynamic.concat(
        invidiousRegistryBases(JSON.parse(registryFeed.text)),
      );
    } catch {
      // Static fallbacks below still apply.
    }
  }
  const bases = [
    ...(sticky && sticky !== preferred ? [sticky] : []),
    ...(preferred ? [preferred] : []),
    ...dynamic,
    ...INVIDIOUS_APIS,
  ].filter((base, i, arr) => arr.indexOf(base) === i);
  if (dynamic.length) healthyInvidiousCache = { bases, at: Date.now() };
  return bases;
};

const resolveViaInvidious = async (
  videoId: string,
  timeoutMs: number,
): Promise<NativeYoutubeStream | null> =>
  withDeadline(
    (async () => {
      const bases = await invidiousBases(timeoutMs);
      // v4.4.0 — race the WHOLE healthy fleet, not the first three: the
      // live audit (2026-12-14) found the first three dead while the
      // fourth answered, and dead bases fail fast anyway.
      return firstSuccessful(
        bases
          .slice(0, LANE_RACE_LIMIT)
          .map((base) => tryInvidious(videoId, base, timeoutMs)),
      );
    })(),
    timeoutMs + 2_000,
    null,
  );

const pipedBases = async (timeoutMs: number): Promise<string[]> => {
  const preferred = configuredPipedApi();
  const sticky = stickyOf('piped');
  const registry = await httpGet(PIPED_REGISTRY_FEED, {
    headers: { Accept: 'application/json' },
    timeoutMs: Math.min(3_500, timeoutMs),
  }).catch(() => null);
  let dynamic: string[] = [];
  if (registry?.ok) {
    try {
      const rows = JSON.parse(registry.text) as { api_url?: unknown }[];
      if (Array.isArray(rows)) {
        dynamic = rows
          .map((r) => (typeof r.api_url === 'string' ? r.api_url : null))
          .filter((b): b is string => !!b && /^https?:\/\//i.test(b))
          .map((b) => b.replace(/\/+$/, ''));
      }
    } catch {
      // Static fallbacks below still apply.
    }
  }
  return [
    ...(sticky && sticky !== preferred ? [sticky] : []),
    ...(preferred ? [preferred] : []),
    ...dynamic,
    ...PIPED_APIS,
  ].filter((base, i, arr) => arr.indexOf(base) === i);
};

const resolveViaPiped = async (
  videoId: string,
  timeoutMs: number,
): Promise<NativeYoutubeStream | null> =>
  withDeadline(
    (async () => {
      const bases = await pipedBases(timeoutMs);
      return firstSuccessful(
        bases.slice(0, LANE_RACE_LIMIT).map((base) => tryPiped(videoId, base, timeoutMs)),
      );
    })(),
    timeoutMs + 2_000,
    null,
  );

/** Optional self-hosted PO-token server → live Innertube clients. */
const resolveViaPotServer = async (
  videoId: string,
): Promise<NativeYoutubeStream | null> => {
  try {
    const pot = await resolveYouTubeStreamViaPotServer(videoId);
    if (!pot) return null;
    if (pot.hls) {
      return {
        url: pot.hls,
        type: 'hls',
        quality: 0,
        via: 'pot-server',
        headers: { 'User-Agent': YT_IOS_UA, Referer: 'https://www.youtube.com/' },
      };
    }
    const best = [...(pot.formats ?? [])].sort(
      (a, b) => qualityOf(b.qualityLabel) - qualityOf(a.qualityLabel),
    )[0];
    return best
      ? {
          url: best.url,
          type: 'mp4',
          quality: qualityOf(best.qualityLabel),
          via: 'pot-server',
          headers: {
            'User-Agent': YT_ANDROID_UA,
            Referer: 'https://www.youtube.com/',
          },
        }
      : null;
  } catch {
    return null;
  }
};

/**
 * Last resort: a TINY tokenless battery. ANDROID answers a plain muxed
 * itag-18 MP4, IOS answers the HLS master, ANDROID_VR answers a plain
 * muxed MP4 (verified live 2026-12-14 in the v4.1.0 audit). No WEB/MWEB/TV
 * clients (dead), no cipher solver, no on-device BotGuard WebView.
 */
const INNERTUBE_CLIENTS = [
  {
    key: 'AIzaSyA8eiZmM1FaDVjRy-df2KTyQ_vz_yYM39w',
    headers: {
      'User-Agent': YT_ANDROID_UA,
      'Content-Type': 'application/json',
    },
    client: {
      clientName: 'ANDROID',
      clientVersion: '21.38.35',
      androidSdkVersion: 36,
      osName: 'Android',
      osVersion: '16',
      hl: 'ar',
    },
  },
  {
    key: 'AIzaSyB-63vPrdThhKuerbB2N_l7Kwwcxj6yUAc',
    headers: {
      'User-Agent': YT_IOS_UA,
      'Content-Type': 'application/json',
    },
    client: {
      clientName: 'IOS',
      clientVersion: '21.38.3',
      deviceMake: 'APPLE',
      deviceModel: 'iPhone17,3',
      osName: 'iPhone',
      osVersion: '26.2.23C64',
      hl: 'ar',
    },
  },
  {
    key: 'AIzaSyA8eiZmM1FaDVjRy-df2KTyQ_vz_yYM39w',
    headers: {
      'User-Agent':
        'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
      'Content-Type': 'application/json',
    },
    client: {
      clientName: 'ANDROID_VR',
      clientVersion: '1.60.19',
      androidSdkVersion: 32,
      osName: 'Android',
      osVersion: '12L',
      hl: 'ar',
    },
  },
] as const;

const resolveViaInnertube = async (
  videoId: string,
  timeoutMs: number,
): Promise<NativeYoutubeStream | null> =>
  withDeadline(
    (async () => {
      const perClient = Math.max(2_500, Math.floor(timeoutMs / 3));
      for (const c of INNERTUBE_CLIENTS) {
        const res = await http(
          `https://www.youtube.com/youtubei/v1/player?key=${c.key}&prettyPrint=false`,
          {
            method: 'POST',
            headers: { ...c.headers },
            referer: `https://www.youtube.com/watch?v=${videoId}`,
            body: JSON.stringify({
              videoId,
              contentCheckOk: true,
              racyCheckOk: true,
              context: { client: { ...c.client } },
            }),
            timeoutMs: perClient,
          },
        ).catch(() => null);
        if (!res?.ok) continue;
        let data: {
          playabilityStatus?: { status?: string };
          streamingData?: {
            hlsManifestUrl?: string;
            formats?: { url?: string; mimeType?: string; qualityLabel?: string }[];
          };
        };
        try {
          data = JSON.parse(res.text);
        } catch {
          continue;
        }
        if (data.playabilityStatus?.status !== 'OK') continue;
        const sd = data.streamingData;
        if (isHttpUrl(sd?.hlsManifestUrl)) {
          return {
            url: sd.hlsManifestUrl,
            type: 'hls',
            quality: 0,
            via: 'innertube',
            headers: {
              'User-Agent': c.headers['User-Agent'],
              Referer: 'https://www.youtube.com/',
            },
          } satisfies NativeYoutubeStream;
        }
        const muxed = (sd?.formats ?? [])
          .filter(
            (f): f is { url: string; mimeType?: string; qualityLabel?: string } =>
              isHttpUrl(f.url) && String(f.mimeType ?? '').startsWith('video/mp4'),
          )
          .map((f) => ({
            url: f.url,
            type: 'mp4' as const,
            quality: qualityOf(f.qualityLabel),
          }))
          .sort((a, b) => b.quality - a.quality);
        if (muxed.length) {
          return {
            ...muxed[0],
            via: 'innertube',
            headers: {
              'User-Agent': c.headers['User-Agent'],
              Referer: 'https://www.youtube.com/',
            },
          } satisfies NativeYoutubeStream;
        }
      }
      return null;
    })(),
    timeoutMs + 1_000,
    null,
  );

const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map<string, { streams: NativeYoutubeStream[]; at: number }>();

// ------------------------------------------------------------- NewPipe lane
//
// v4.4.0 — THE PRIMARY LANE, per the user's own direction: «اذا كنا
// نستطيع الاكتفاء بالنسبة ليوتيوب بمكتبة نيو بايب فلنفعلها، المكتبة
// قوية». NewPipeExtractor (GPL-3.0, the NewPipe app's own core, wired as
// the `NewPipeStream` native module) resolves a videoId into direct
// muxed/HLS URLs inside its Java solver stack — on the device, with no
// playback WebView and no public proxy. This bridge is deliberately LAZY
// and shape-checked: in Node regression harnesses (and on any platform
// without the native module) it reports "absent" and the HTTP lanes below
// carry the resolution, so the offline suites stay hermetic.

/** The native module's promise payload (built by NewPipeStreamModule.kt). */
interface NewPipeNativeResult {
  streamType?: string;
  name?: string;
  uploader?: string;
  durationSec?: number;
  /** The client User-Agent the extractor used on its player call. */
  ua?: string;
  /** HLS master URL when the upload is live / the library surfaced one. */
  hls?: string;
  streams?: { url: string; kind: string; quality: string }[];
}

interface NewPipeModule {
  extractStreams: (videoId: string) => Promise<NewPipeNativeResult>;
}

/**
 * Metro statically transforms `require('react-native')`, and Node harnesses
 * that never stub it get a throw — both paths land inside this guard, so
 * the lane is only ever attempted when the module is genuinely present.
 */
declare const require: (id: string) => Record<string, unknown>;

let newPipeModuleCache: NewPipeModule | null | undefined;
const newPipeModule = (): NewPipeModule | null => {
  if (newPipeModuleCache !== undefined) return newPipeModuleCache;
  newPipeModuleCache = null;
  try {
    const rn = require('react-native');
    const mod = rn?.NativeModules as Record<string, unknown> | undefined;
    const np = mod?.['NewPipeStream'] as Partial<NewPipeModule> | undefined;
    if (np && typeof np.extractStreams === 'function') {
      newPipeModuleCache = np as NewPipeModule;
    }
  } catch {
    // No react-native in this runtime — the HTTP lanes own resolution.
  }
  return newPipeModuleCache;
};

/** Order a NewPipe answer: HLS master first, then sane muxed rungs. */
export const newPipeStreamsFromResult = (
  result: NewPipeNativeResult | null,
): NativeYoutubeStream[] => {
  if (!result || typeof result !== 'object') return [];
  const headers: Record<string, string> = {};
  if (result.ua) headers['User-Agent'] = result.ua;
  const out: NativeYoutubeStream[] = [];
  if (isHttpUrl(result.hls)) {
    out.push({
      url: result.hls,
      type: 'hls',
      quality: 0,
      via: 'newpipe',
      ...(Object.keys(headers).length ? { headers } : {}),
    });
  }
  const muxed = (result.streams ?? [])
    .filter(
      (s): s is { url: string; kind: string; quality: string } =>
        !!s &&
        isHttpUrl(s.url) &&
        // The module labels every muxed rung "mp4"; "video…" stays
        // accepted for any future richer labeling.
        /^(video|mp4)/i.test(String(s.kind ?? '')),
    )
    .map((s) => ({
      url: s.url,
      quality: qualityOf(s.quality),
    }))
    .sort((a, b) => {
      // Same native-safety philosophy as the Invidious picker: a
      // 360p/720p muxed file is a safer default than a 4K progressive.
      const sane = (q: number): number => (q > 0 && q <= 720 ? q : 0);
      return sane(b.quality) - sane(a.quality);
    });
  for (const s of muxed) {
    out.push({
      url: s.url,
      type: 'mp4',
      quality: s.quality,
      via: 'newpipe',
      ...(Object.keys(headers).length ? { headers } : {}),
    });
  }
  return out;
};

const resolveViaNewPipe = async (
  videoId: string,
  timeoutMs: number,
): Promise<NativeYoutubeStream[]> => {
  const mod = newPipeModule();
  if (!mod) return [];
  try {
    const result = await withDeadline<NewPipeNativeResult | null>(
      mod.extractStreams(videoId),
      timeoutMs + 2_000,
      null,
    );
    return newPipeStreamsFromResult(result);
  } catch {
    return [];
  }
};

export const clearYoutubeNativeCache = (): void => cache.clear();

/**
 * Drop a URL that ExoPlayer just rejected and return the next candidate
 * for the SAME videoId. This keeps a dead public proxy from forcing the
 * whole app to walk to another upload before another lane was tried.
 */
export const reportYoutubeNativeStreamFailure = (
  videoId: string,
  failedUrl: string,
): NativeYoutubeStream | null => {
  const cached = cache.get(videoId);
  if (!cached) return null;
  const streams = cached.streams.filter((s) => s.url !== failedUrl);
  if (!streams.length) {
    cache.delete(videoId);
    return null;
  }
  cache.set(videoId, { streams, at: Date.now() });
  return streams[0] ?? null;
};

/** One lane's verdict for the diagnostic trace. */
export interface YoutubeNativeTrace {
  at: number;
  videoId: string;
  lanes: Partial<Record<NativeYoutubeVia, string>>;
  best: NativeYoutubeVia | null;
}
let lastTrace: YoutubeNativeTrace | null = null;
export const getYoutubeNativeTrace = (): YoutubeNativeTrace | null =>
  lastTrace ? { ...lastTrace, lanes: { ...lastTrace.lanes } } : null;

/**
 * v4.7.0 — priority-ordered, de-duplicated merge of every lane's answer.
 * Exported for the offline regression gate: the early-resolution law
 * below depends on this exact ordering (newpipe first, then the fleet).
 */
export const mergeNativeStreams = (
  lists: (
    | NativeYoutubeStream
    | null
    | (NativeYoutubeStream | null)[]
    | NativeYoutubeStream[]
  )[],
): NativeYoutubeStream[] => {
  const out: NativeYoutubeStream[] = [];
  const seen = new Set<string>();
  for (const item of lists) {
    if (!item) continue;
    if (Array.isArray(item)) {
      for (const stream of item) {
        if (!stream || seen.has(stream.url) || !isHttpUrl(stream.url)) {
          continue;
        }
        seen.add(stream.url);
        out.push(stream);
      }
    } else {
      if (seen.has(item.url) || !isHttpUrl(item.url)) continue;
      seen.add(item.url);
      out.push(item);
    }
  }
  return out;
};

/**
 * v4.7.0 — how long a non-primary lane's early answer waits before it is
 * allowed to start playback (the PRIMARY NewPipe lane may be only
 * milliseconds from landing a richer ladder). Long enough to preserve
 * lane priority on a healthy network, short enough that a slow network
 * never sits on a resolved URL.
 */
const EARLY_GRACE_MS = 600;

/**
 * Resolve ONE videoId into a priority-ordered list of real media URLs.
 * v4.4.0 lane order — NewPipeExtractor native first (the user's chosen
 * engine), then the public API fleet, then the tokenless battery:
 * newpipe → invidious → piped → pot-server → innertube.
 * The list is cached briefly so a quality drawer / room re-entry does not
 * re-race the public resolvers for the same upload.
 *
 * v4.7.0 — PROGRESSIVE RESOLUTION (the slow-network start latency + the
 * «انتهت صلاحية رابط البث» room report): the old Promise.all waited for
 * the SLOWEST lane before playing ANYTHING — a fleet of dead public
 * proxies meant the player sat on the spinner for the whole budget even
 * when NewPipe had answered in ~1.5 s. The race now resolves as soon as
 * a lane yields a usable answer (the primary lane's answer wins
 * outright, a fleet lane's answer waits out the short EARLY_GRACE_MS
 * window for the primary), while the remaining lanes keep running in
 * the background and deepen the module cache with the full failover
 * list (failover chips + reportYoutubeNativeStreamFailure read it).
 */
export const resolveYoutubeNativeStreams = async (
  videoId: string,
  timeoutMs = 8_000,
): Promise<NativeYoutubeStream[]> => {
  const id = videoId.trim();
  if (!/^[\w-]{6,20}$/.test(id)) return [];
  const cached = cache.get(id);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.streams;

  const trace: YoutubeNativeTrace = { at: Date.now(), videoId: id, lanes: {}, best: null };
  const newpipeP = resolveViaNewPipe(id, timeoutMs);
  const invidiousP = resolveViaInvidious(id, timeoutMs);
  const pipedP = resolveViaPiped(id, timeoutMs);
  const potServerP = withDeadline(resolveViaPotServer(id), timeoutMs, null);
  const innertubeP = resolveViaInnertube(id, timeoutMs);

  const streams = await new Promise<NativeYoutubeStream[]>((resolve) => {
    let settled = false;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    let earlyWinner: NativeYoutubeStream[] | null = null;
    const finish = (list: NativeYoutubeStream[]) => {
      if (settled) return;
      settled = true;
      if (graceTimer) clearTimeout(graceTimer);
      resolve(list);
    };
    // THE PRIMARY LANE settles first-class: whatever it yields IS the
    // answer — lane priority is never sacrificed to arrival order.
    newpipeP
      .then((list) => {
        if (list.length) finish(list);
      })
      .catch(() => {});
    // The fleet lanes arm an early winner behind a short grace window
    // (see EARLY_GRACE_MS) — the primary still wins inside it.
    const early = (list: NativeYoutubeStream[]) => {
      if (settled || !list.length || earlyWinner) return;
      earlyWinner = list;
      graceTimer = setTimeout(
        () => finish(earlyWinner as NativeYoutubeStream[]),
        EARLY_GRACE_MS,
      );
    };
    invidiousP.then((s) => early(s ? [s] : [])).catch(() => {});
    pipedP.then((s) => early(s ? [s] : [])).catch(() => {});
    potServerP.then((s) => early(s ? [s] : [])).catch(() => {});
    innertubeP.then((s) => early(s ? [s] : [])).catch(() => {});

    // The deep merge settles the race when nothing yielded early, fills
    // the trace, and replaces the cache with the FULL failover list.
    Promise.all([newpipeP, invidiousP, pipedP, potServerP, innertubeP])
      .then(([newpipe, invidious, piped, potServer, innertube]) => {
        trace.lanes.newpipe = newpipe.length
          ? `ok+${newpipe.length}`
          : 'absent-or-empty';
        trace.lanes.invidious = invidious ? 'ok' : 'refused';
        trace.lanes.piped = piped ? 'ok' : 'refused';
        trace.lanes['pot-server'] = potServer ? 'ok' : 'refused';
        trace.lanes.innertube = innertube ? 'ok' : 'refused';
        const merged = mergeNativeStreams([
          newpipe,
          invidious,
          piped,
          potServer,
          innertube,
        ]);
        if (merged.length) {
          cache.set(id, { streams: merged, at: Date.now() });
          trace.best = merged[0].via;
        }
        lastTrace = trace;
        finish(merged);
      })
      .catch(() => {
        finish([]);
      });
  });

  if (streams.length) {
    // The early winner is instantly playable AND cached; the background
    // merge above replaces this entry with the deep list when it lands.
    cache.set(id, { streams, at: Date.now() });
    if (!lastTrace || lastTrace.videoId !== id) {
      lastTrace = { ...trace, best: streams[0]?.via ?? null };
    }
  }
  return streams;
};

/**
 * v4.4.0 — the DEEP tier for bot-walled official uploads: the app's own
 * hidden-mint machinery (youtubePot.ts — the same accepted solve lane as
 * the Cloudflare sites, NEVER a playback surface) mints a PO token and
 * replays the player call natively. It runs only when every cheap lane
 * (NewPipe included) came back empty, is bounded hard, and its result
 * plays on the same single native player.
 */
const resolveViaOnDeviceMint = async (
  videoId: string,
): Promise<NativeYoutubeStream[]> => {
  try {
    const pot = await resolveYouTubeStreamOnDevice(videoId);
    if (!pot) return [];
    const out: NativeYoutubeStream[] = [];
    if (isHttpUrl(pot.hls)) {
      out.push({
        url: pot.hls,
        type: 'hls',
        quality: 0,
        via: 'on-device-mint',
        headers: {
          'User-Agent': YT_IOS_UA,
          Referer: 'https://www.youtube.com/',
        },
      });
    }
    const muxed = (pot.formats ?? [])
      .filter(
        (f): f is { url: string; mimeType?: string; qualityLabel?: string } =>
          isHttpUrl(f.url) && String(f.mimeType ?? '').startsWith('video/'),
      )
      .sort((a, b) => qualityOf(b.qualityLabel) - qualityOf(a.qualityLabel));
    for (const f of muxed) {
      out.push({
        url: f.url,
        type: 'mp4',
        quality: qualityOf(f.qualityLabel),
        via: 'on-device-mint',
        headers: {
          'User-Agent': YT_ANDROID_UA,
          Referer: 'https://www.youtube.com/',
        },
      });
    }
    return out;
  } catch {
    return [];
  }
};

/**
 * PlayerCore entry point: the cheap lanes first, then — only when they
 * all refused — the on-device mint tier once, bounded. The mint's
 * per-video potCache makes a retry of the same episode instant.
 */
export const resolveYoutubeNativeStreamsWithMint = async (
  videoId: string,
  timeoutMs = 8_000,
  mintBudgetMs = 50_000,
): Promise<NativeYoutubeStream[]> => {
  const cheap = await resolveYoutubeNativeStreams(videoId, timeoutMs);
  if (cheap.length) return cheap;
  const id = videoId.trim();
  if (!/^[\w-]{6,20}$/.test(id)) return [];
  const minted = await withDeadline(
    resolveViaOnDeviceMint(id),
    mintBudgetMs,
    [] as NativeYoutubeStream[],
  );
  if (!minted.length) {
    if (lastTrace && lastTrace.videoId === id) {
      lastTrace = {
        ...lastTrace,
        lanes: { ...lastTrace.lanes, 'on-device-mint': 'refused' },
      };
    }
    return [];
  }
  const streams = minted.filter((s) => isHttpUrl(s.url));
  if (streams.length) {
    cache.set(id, { streams, at: Date.now() });
    if (lastTrace && lastTrace.videoId === id) {
      lastTrace = {
        ...lastTrace,
        lanes: { ...lastTrace.lanes, 'on-device-mint': 'ok' },
        best: lastTrace.best ?? 'on-device-mint',
      };
    }
  }
  return streams;
};

/** Convenience for callers that only need the best candidate. */
export const resolveYoutubeNativeStream = async (
  videoId: string,
  timeoutMs = 8_000,
): Promise<NativeYoutubeStream | null> =>
  (await resolveYoutubeNativeStreams(videoId, timeoutMs))[0] ?? null;

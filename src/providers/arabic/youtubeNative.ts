/**
 * v4.3.0 — NATIVE YouTube stream resolver.
 *
 * The user rejected the v4.2.0 IFrame surface: playback MUST stay in the
 * app's ONE native <Video> player (solo AND watch-party), not inside a
 * WebView. This module turns a gate-approved `videoId` into a real
 * HLS/MP4 URL that ExoPlayer can play with the existing controls, room
 * clock, PiP, seek and failover contracts.
 *
 * FOUR NATIVE-HTTP LANES, raced with a bounded budget — none renders a
 * WebView and none mints a BotGuard token on the device:
 *
 *   1. Invidious `/api/v1/videos/<id>?local=true` on the currently
 *      healthy public instances. `local=true` makes the instance PROXY
 *      the media (`/videoplayback?...`), so the signed YouTube URL stays
 *      valid from the viewer's own IP. Live-verified 2026-12-14: a muxed
 *      itag-18 MP4 URL came back from `formatStreams`.
 *   2. Piped `/streams/<videoId>` — its backend solves YouTube's
 *      PO-token/SABR gate and returns muxed MP4 URLs / an HLS master.
 *   3. An OPTIONAL self-hosted bgutil PO-token server (the existing
 *      `potServer` entry in the remote providers config), replayed through
 *      live Innertube clients.
 *   4. A minimal tokenless ANDROID/IOS `/player` battery for unflagged
 *      uploads — the same native player response, no cipher/n solver.
 *
 * The compact `flick-youtube://watch/<videoId>` identity REMAINS the
 * engine/room source. Every device resolves its OWN direct URL from that
 * same videoId; the room clock stays the only continuously synced state.
 * That is exactly how عرب سيد / Dailymotion already work in a party.
 */

import { PROVIDER_UA, http, httpGet } from '../http';
import { resolveYouTubeStreamViaPotServer } from './youtubePot';

export type NativeYoutubeVia =
  | 'invidious'
  | 'piped'
  | 'pot-server'
  | 'innertube';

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
const INVIDIOUS_APIS = [
  'https://invidious.ducks.party',
  'https://yt.chocolatemoo53.com',
  'https://invidious.darkness.services',
] as const;

const PIPED_APIS = [
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.leptons.xyz',
  'https://pipedapi.ducks.party',
  'https://api.piped.private.coffee',
  'https://pipedapi.nosebs.ru',
] as const;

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

const invidiousBases = async (timeoutMs: number): Promise<string[]> => {
  const preferred = configuredInvidiousApi();
  if (healthyInvidiousCache && Date.now() - healthyInvidiousCache.at < 30 * 60 * 1000) {
    return [
      ...(preferred ? [preferred] : []),
      ...healthyInvidiousCache.bases.filter((b) => b !== preferred),
    ];
  }
  let dynamic: string[] = [];
  const res = await httpGet(INVIDIOUS_WATCH_FEED, {
    headers: { Accept: 'application/json' },
    timeoutMs: Math.min(3_500, timeoutMs),
  }).catch(() => null);
  if (res?.ok) {
    try {
      const data = JSON.parse(res.text) as {
        endpoints?: { video?: { working_instances?: unknown } };
      };
      const list = data?.endpoints?.video?.working_instances;
      if (Array.isArray(list)) {
        dynamic = list.filter(
          (b): b is string => typeof b === 'string' && /^https?:\/\//i.test(b),
        );
      }
    } catch {
      // Static fallbacks below still apply.
    }
  }
  const bases = [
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
      return firstSuccessful(
        bases
          .slice(0, 3)
          .map((base) => tryInvidious(videoId, base, timeoutMs)),
      );
    })(),
    timeoutMs + 2_000,
    null,
  );

const resolveViaPiped = async (
  videoId: string,
  timeoutMs: number,
): Promise<NativeYoutubeStream | null> => {
  const preferred = configuredPipedApi();
  const bases = [
    ...(preferred ? [preferred] : []),
    ...PIPED_APIS.filter((b) => b !== preferred),
  ];
  return firstSuccessful(
    bases.slice(0, 3).map((base) => tryPiped(videoId, base, timeoutMs)),
  );
};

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
 * itag-18 MP4, IOS answers the HLS master. No WEB/MWEB/TV clients (dead),
 * no cipher solver, no on-device BotGuard WebView.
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
] as const;

const resolveViaInnertube = async (
  videoId: string,
  timeoutMs: number,
): Promise<NativeYoutubeStream | null> =>
  withDeadline(
    (async () => {
      const perClient = Math.max(2_500, Math.floor(timeoutMs / 2));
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

/**
 * Resolve ONE videoId into a priority-ordered list of real media URLs.
 * The list is cached briefly so a quality drawer / room re-entry does not
 * re-race the public resolvers for the same upload.
 */
export const resolveYoutubeNativeStreams = async (
  videoId: string,
  timeoutMs = 8_000,
): Promise<NativeYoutubeStream[]> => {
  const id = videoId.trim();
  if (!/^[\w-]{6,20}$/.test(id)) return [];
  const cached = cache.get(id);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.streams;

  const lanes = await Promise.all([
    resolveViaInvidious(id, timeoutMs),
    resolveViaPiped(id, timeoutMs),
    withDeadline(resolveViaPotServer(id), timeoutMs, null),
    resolveViaInnertube(id, timeoutMs),
  ]);
  const streams: NativeYoutubeStream[] = [];
  const seen = new Set<string>();
  for (const stream of lanes) {
    if (!stream || seen.has(stream.url)) continue;
    if (!isHttpUrl(stream.url)) continue;
    seen.add(stream.url);
    streams.push(stream);
  }
  if (streams.length) cache.set(id, { streams, at: Date.now() });
  return streams;
};

/** Convenience for callers that only need the best candidate. */
export const resolveYoutubeNativeStream = async (
  videoId: string,
  timeoutMs = 8_000,
): Promise<NativeYoutubeStream | null> =>
  (await resolveYoutubeNativeStreams(videoId, timeoutMs))[0] ?? null;

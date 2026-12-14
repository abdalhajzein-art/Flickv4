/**
 * DORMANT LEGACY — direct googlevideo extraction (v4.1.0 and earlier).
 *
 * This module is NOT imported by the app's runtime provider. Flick v4.3.0
 * resolves YouTube identities through healthy Invidious/Piped APIs and a
 * bounded native fallback in `youtubeNative.ts`, not through this on-device
 * BotGuard mint / cipher / player-response chain. The code is kept ONLY
 * so historical field-diagnostic scripts and stream-shape regressions can
 * still exercise the old lane; nothing in `youtube.ts`, `registry.ts`,
 * `PlayerCore` or a release bundle reaches it.
 *
 * Do not re-enable it as the default extraction strategy: the exact failure
 * in the ورود في تربة مالحة / أهل الراية reports was
 * `matched=99 extracted=0` + `LOGIN_REQUIRED` on the /player endpoint.
 */

import { http } from '../http';
import { getNsigDiagnostic, solveStreamNChallenges } from './ytNsig';
import {
  getYouTubeMintDiagnostic,
  resolveYouTubeStreamOnDevice,
  resolveYouTubeStreamViaPotServer,
} from './youtubePot';
import { getWatchDiagnostic, resolveYouTubeViaWatchPage } from './ytWatch';

const PLAYER_ENDPOINT = 'https://www.youtube.com/youtubei/v1/player';

/**
 * v4.1.0 — THE CLIENT LADDER, RE-AUDITED LIVE (2026-12-14, sandbox probe
 * against /youtubei/v1/player on an unrestricted video):
 *
 *   • ANDROID  — OK + a PLAIN muxed itag-18 mp4 (no cipher, no PO token;
 *     Range-probe HTTP 206). Current-era version 21.38.35 accepted.
 *   • IOS      — OK + the hlsManifestUrl master (the whole adaptive
 *     ladder; manifest 200 #EXTM3U, segments 206).
 *   • ANDROID_VR — OK + a plain muxed itag-18 mp4 (206).
 *   • WEB / MWEB / TVHTML5 — UNPLAYABLE «يجب إعادة تحميل الصفحة»: dead for
 *     tokenless player calls.
 *   • TVHTML5_SIMPLY_EMBEDDED_PLAYER / WEB_EMBEDDED_PLAYER — ERROR «لم
 *     يعُد YouTube متاحًا في هذا التطبيق»: dead entirely.
 *
 * The old ladder spent its first eight seconds on WEB (login wall) and its
 * last on dead embedded clients — the «فيها تعقيد غير ضروري» the user
 * felt. The battery below is the three clients that still answer, in
 * one pass, collecting the HLS master AND the muxed rungs together.
 */

/**
 * v4.1.0 — THE LIVE BATTERY. Three clients, each ~1s, no priming needed
 * (the WEB-family session dance served the now-dead WEB client only):
 *
 *   ANDROID first — the plainest answer: a muxed itag-18 mp4 URL with no
 *   cipher and no PO token, playable by the app's player as-is.
 *   IOS second — the hlsManifestUrl master carrying the whole adaptive
 *   ladder (the best single link: every quality in one manifest).
 *   ANDROID_VR third — a second plain-muxed chance.
 *
 * The battery walks all of them (stopping early only once BOTH an HLS
 * master and a muxed rung are in hand) so one lane's refusal never costs
 * the other's streams.
 */
const INNERTUBE_CLIENTS: {
  name: string;
  key: string;
  headers: Record<string, string>;
  client: Record<string, unknown>;
}[] = [
  {
    name: 'ANDROID',
    key: 'AIzaSyA8eiZmM1FaDVjRy-df2KTyQ_vz_yYM39w',
    headers: {
      'User-Agent':
        'com.google.android.youtube/21.38.35 (Linux; U; Android 16) gzip',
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
    name: 'IOS',
    key: 'AIzaSyB-63vPrdThhKuerbB2N_l7Kwwcxj6yUAc',
    headers: {
      'User-Agent':
        'com.google.ios.youtube/21.38.3 (iPhone17,3; U; CPU iOS 26_2 like Mac OS X)',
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
 * have wildly different costs, and a failed lane re-burning its budget
 * for every candidate video is pure waste: the budget object is created
 * ONCE per resolveTmdb call and shared by every candidate, and a lane
 * that failed flips its flag and is never re-burned within the same
 * resolution.
 *
 * v4.1.0 — FOUR lanes, CHEAP-FIRST (the re-audited order):
 *   1. the NATIVE BATTERY (ANDROID → IOS → ANDROID_VR, ~1s per client,
 *      plain URLs, no cipher, no token) — the happy path for every
 *      unflagged upload;
 *   2. the TRADITIONAL WATCH PAGE (cipher + n solved natively —
 *      ./ytWatch.ts, proven end-to-end with HTTP 206 googlevideo bytes);
 *   3. the ON-DEVICE PO-TOKEN MINT (revived + fixed — ./youtubePot.ts:
 *      mint in the hidden WebView, replay natively through the live
 *      clients). This is the lane for the GVS-flagged class — official
 *      full-episode uploads that answer OK-but-no-streams to every
 *      tokenless call (the ورود/أهل الراية field reports);
 *   4. the self-hosted pot server (instant null when unconfigured).
 */
export interface YtLaneBudget {
  /** v4.1.0 — the fast native ANDROID/IOS/ANDROID_VR battery. */
  allowNative: boolean;
  /** v4.0.1 — the traditional watch-page lane. */
  allowWatch: boolean;
  /** v4.1.0 — the revived on-device BotGuard mint + native replay. */
  allowMint: boolean;
  allowPotServer: boolean;
}
export const newYtLaneBudget = (): YtLaneBudget => ({
  allowNative: true,
  allowWatch: true,
  allowMint: true,
  allowPotServer: true,
});

/**
 * Fetch direct stream URLs for one videoId through the lane chain.
 * `lanes` is the shared per-resolution budget (see YtLaneBudget) —
 * pass the object returned by newYtLaneBudget() and keep the reference
 * across the candidate loop; failed lanes disable themselves inside it.
 */
export const extractYouTubeStream = async (
  videoId: string,
  lanes: YtLaneBudget = newYtLaneBudget(),
): Promise<YtStream | null> => {
  // Lane 1 (v4.1.0) — THE NATIVE BATTERY: ANDROID → IOS → ANDROID_VR,
  // one fast pass that collects the HLS master AND the muxed rungs. On
  // a clean network this is the whole story (~2s, no cipher, no token).
  if (lanes.allowNative) {
    const native = await extractYouTubeStreamNativeBattery(videoId);
    if (native) {
      // v3.9.1 — solve any n-challenges the answered URLs carry (the
      // android-family URLs usually carry none; the solver no-ops).
      return await solveStreamNChallenges(native);
    }
    lanes.allowNative = false;
  }
  // Lane 2 (v4.0.1) — THE TRADITIONAL WATCH PAGE: one browser-shaped
  // GET, the page's own ytInitialPlayerResponse, cipher + n solved
  // natively (./ytWatch.ts).
  if (lanes.allowWatch) {
    const watchStreams = await resolveYouTubeViaWatchPage(videoId);
    if (watchStreams?.length) {
      return formatsToYtStream(
        undefined,
        watchStreams.map((s) => ({
          url: s.url,
          itag: s.itag,
          qualityLabel: `${s.quality}p`,
        })),
      );
    }
    lanes.allowWatch = false;
  }
  // Lane 3 (v4.1.0) — THE ON-DEVICE MINT: BotGuard attestation in the
  // hidden youtube.com WebView, then the token replayed NATIVALLY
  // through the live clients (IOS → ANDROID → ANDROID_VR). This is the
  // lane that answers the GVS-flagged official uploads — the exact
  // content class the user's field reports are about.
  if (lanes.allowMint) {
    const minted = await resolveYouTubeStreamOnDevice(videoId);
    if (minted) {
      const mapped = potToYtStream(minted);
      if (mapped) return mapped;
    }
    lanes.allowMint = false;
  }
  // Lane 4 — the self-hosted bgutil pot server (instant null when
  // unconfigured; fast + reliable when the user runs one).
  if (lanes.allowPotServer) {
    // v3.7.1 — the pot server is the ONE lane that fixes YouTube natively
    // (same media URL, same player, same room sync) and it is a server the
    // user can run in one Docker command. Reporting `unconfigured` turns a
    // silent null into an actionable sentence in the field report.
    potServerDiagnostic = 'unconfigured';
    try {
      const pot = await resolveYouTubeStreamViaPotServer(videoId);
      const mapped = pot ? potToYtStream(pot) : null;
      if (mapped) {
        potServerDiagnostic = 'ok';
        return await solveStreamNChallenges(mapped);
      }
      potServerDiagnostic = pot ? 'no-stream' : 'unconfigured';
    } catch {
      potServerDiagnostic = 'net';
    }
    lanes.allowPotServer = false;
  }
  return null;
};

/**
 * v4.1.0 — THE NATIVE BATTERY (the old tokenless ladder, rebuilt on the
 * live clients). Each client's verdict is APPENDED to a list so a field
 * report sees every refusal, never just the last one. The battery
 * COLLECTS across clients instead of returning the first answer: ANDROID
 * hands the muxed rungs, IOS hands the HLS master, and the stream the
 * caller receives carries both (the quality drawer lists the rungs, the
 * player auto-ladders the HLS). It stops early only once BOTH shapes are
 * in hand.
 */
let tokenlessDiagnostic: string | null = null;
const tokenlessVerdicts: string[] = [];
/** v3.7.1 — `unconfigured` | `ok` | `no-stream` | `net`. */
let potServerDiagnostic: string | null = null;

export const getPotServerDiagnostic = (): string | null => potServerDiagnostic;

/**
 * v4.1.0 — every lane's latest verdict in one object, for the sandbox
 * regression scripts (scripts/test-youtube-v401.ts) and any future field
 * report: the trace object proper is only written by resolveTmdb, so a
 * direct extractYouTubeStream call needs this reader.
 */
export const getYoutubeLaneDiagnostics = (): {
  battery: string | null;
  watch: string | null;
  mint: string | null;
  potServer: string | null;
} => ({
  battery: tokenlessDiagnostic,
  watch: getWatchDiagnostic(),
  mint: getYouTubeMintDiagnostic(),
  potServer: potServerDiagnostic,
});

const extractYouTubeStreamNativeBattery = async (
  videoId: string,
): Promise<YtStream | null> => {
  tokenlessVerdicts.length = 0;
  tokenlessDiagnostic = null;
  let hlsUrl: string | undefined;
  const muxed: { url: string; itag?: number; mimeType?: string; qualityLabel?: string }[] = [];
  for (const c of INNERTUBE_CLIENTS) {
    try {
      const res = await http(
        `${PLAYER_ENDPOINT}?key=${c.key}&prettyPrint=false`,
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
          // v2.8.0 — 8s per client: the lane's job is to be CHEAP; a hard
          // answer (LOGIN_REQUIRED/ERROR) arrives in ~1s, and a hung
          // client must not eat the mint lane's budget.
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
      if (!hlsUrl && data.streamingData?.hlsManifestUrl) {
        hlsUrl = data.streamingData.hlsManifestUrl;
        tokenlessVerdicts.push(`hls@${c.name}`);
      }
      // Muxed (audio+video) progressive formats only — adaptiveFormats
      // are video-only streams react-native-video cannot play alone.
      for (const f of data.streamingData?.formats ?? []) {
        if (
          f.url &&
          (f.mimeType ?? '').startsWith('video/mp4') &&
          !muxed.some((m) => m.itag === f.itag)
        ) {
          muxed.push({
            url: f.url,
            itag: f.itag,
            mimeType: f.mimeType,
            qualityLabel: f.qualityLabel,
          });
        }
      }
      if (hlsUrl && muxed.length) break; // both shapes in hand — done
      if (!hlsUrl && !muxed.length) {
        tokenlessVerdicts.push(`ok-no-streams@${c.name}`);
      }
    } catch {
      tokenlessVerdicts.push(`net@${c.name}`);
    }
  }
  if (hlsUrl || muxed.length) {
    tokenlessDiagnostic = `ok@${
      hlsUrl && muxed.length ? 'hls+muxed' : hlsUrl ? 'hls' : 'muxed'
    }`;
    return formatsToYtStream(hlsUrl, muxed);
  }
  tokenlessDiagnostic =
    tokenlessVerdicts.join('|').slice(0, 240) || 'no-client-answered';
  return null;
};

/**
 * v3.9.2 — THE TRADITIONAL WATCH-PAGE LANE («الجلب الطبيعي التقليدي»).
 *
 * The user's directive after the field report's `extracted=0/5` on every
 * engine lane (mint cooldown · mirror dead · pot server unconfigured ·
 * tokenless UNPLAYABLE/LOGIN_REQUIRED on all clients):
 *
 *   «يبدو لازم نجلب من يوتيوب جلب طبيعي تقليدي بدون تعقيدان و بدون ويب فيو»
 *
 * This is that lane — the classic downloader pipeline that has worked since
 * long before PO tokens existed, and the one the sandbox regression proved
 * live end-to-end (watch page → cipher decipher → n-solve → HTTP 206 real
 * googlevideo bytes):
 *
 *   1. `GET /watch?v=<id>&hl=ar` with a desktop browser's headers and the
 *      `SOCS=CAI` consent cookie — the page YouTube serves a plain browser.
 *   2. `ytInitialPlayerResponse` out of the HTML (brace-matched, not
 *      regexed across newlines).
 *   3. playabilityStatus must be `OK` — anything else is an honest,
 *      traceable refusal (`login-required` on a bot-checked IP).
 *   4. MUXED mp4 formats only: video+audio in one file, which the app's
 *      own player plays directly. Ciphered formats are deciphered with the
 *      native EJS solver (sig challenge), plain-URL ones pass through.
 *   5. Every URL's `n` param is unthrottled (n challenge) in the same
 *      solver call — an unsolved n is the «المشغل يحاول تشغيله لكنه يفشل»
 *      class of failure, so it is solved BEFORE the link is ever emitted.
 *   6. Streams return quality-ASCENDING so the start-low probe law meets
 *      the lowest rung first, and the drawer offers the rungs above it.
 *
 * No innertube client, no mirror, no PO token, no WebView, no BotGuard —
 * one page GET, one player-bundle GET (cached per build), one solve.
 */

import { httpGet } from '../http';
import { solvePlayerChallenges } from './ytEjs';

const WATCH_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const WATCH_HEADERS = {
  // SOCS=CAI skips the EU consent interstitial; a desktop UA receives the
  // full ytInitialPlayerResponse payload in the HTML.
  'User-Agent': WATCH_UA,
  'Accept-Language': 'ar,en;q=0.8',
  Cookie: 'SOCS=CAI',
};

/** A muxed mp4 stream the app's player can play as-is. */
export interface WatchPageStream {
  url: string;
  /** Vertical resolution (the quality drawer's currency). */
  quality: number;
  itag: number;
}

interface WatchFormat {
  itag?: number;
  url?: string;
  signatureCipher?: string;
  mimeType?: string;
  qualityLabel?: string;
}

interface PlayerResponse {
  playabilityStatus?: { status?: string; reason?: string };
  streamingData?: { formats?: WatchFormat[]; adaptiveFormats?: WatchFormat[] };
}

/**
 * Extract the `ytInitialPlayerResponse` JSON blob from a watch page. The
 * brace-matching scanner is the same one the search lane uses for
 * ytInitialData — a regex over the minified page breaks on the first
 * nested brace inside a string.
 */
export const parsePlayerResponse = (html: string): PlayerResponse | null => {
  for (const marker of ['ytInitialPlayerResponse = ', 'ytInitialPlayerResponse={']) {
    let idx = html.indexOf(marker);
    while (idx !== -1) {
      const braceStart = html.indexOf('{', idx + marker.length - 1);
      if (braceStart === -1) break;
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
              return JSON.parse(html.slice(braceStart, i + 1)) as PlayerResponse;
            } catch {
              break;
            }
          }
        }
      }
      idx = html.indexOf(marker, idx + 1);
    }
  }
  return null;
};

/** The page's own player bundle URL (`ytcfg` PLAYER_JS_URL). */
export const playerJsUrlOf = (html: string): string | null => {
  const raw = /"PLAYER_JS_URL"\s*:\s*"([^"]+)"/.exec(html)?.[1];
  if (!raw) return null;
  if (raw.startsWith('//')) return `https:${raw}`;
  if (raw.startsWith('/')) return `https://www.youtube.com${raw}`;
  return raw;
};

/** Parse a signatureCipher into its percent-encoded parts. */
const parseCipher = (sc: string): { url: string; s: string; sp: string } | null => {
  const parts: Record<string, string> = {};
  for (const kv of sc.split('&')) {
    const eq = kv.indexOf('=');
    if (eq > 0) parts[kv.slice(0, eq)] = kv.slice(eq + 1);
  }
  if (!parts.url || !parts.s) return null;
  const dec = (v: string): string => {
    try {
      return decodeURIComponent(v);
    } catch {
      return v;
    }
  };
  return { url: dec(parts.url), s: dec(parts.s), sp: dec(parts.sp || 'sig') };
};

/** The `n` challenge value of a plain googlevideo URL. */
const nOf = (url: string): string | null => {
  const m = /[?&]n=([^&]+)/.exec(url);
  return m?.[1] ?? null;
};

let watchDiagnostic: string | null = null;
/** One-line verdict for the trace / the source report. */
export const getWatchDiagnostic = (): string | null => watchDiagnostic;

/**
 * The traditional fetch. Returns the muxed streams of the watch page,
 * quality-ascending, both challenges solved; null (with the diagnostic set)
 * whenever the page refuses.
 */
export const resolveYouTubeViaWatchPage = async (
  videoId: string,
): Promise<WatchPageStream[] | null> => {
  watchDiagnostic = 'net';
  // bpctr/has_verified: the classic age-gate softeners; harmless on clean
  // pages, and one less reason for a `LOGIN_REQUIRED` verdict.
  const res = await httpGet(
    `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=ar&bpctr=9999999999&has_verified=1`,
    { headers: WATCH_HEADERS, timeoutMs: 20_000 },
  ).catch(() => null);
  if (!res?.ok || !res.text) {
    watchDiagnostic = res ? `http=${res.status}` : 'net';
    return null;
  }
  const html = res.text;
  const pr = parsePlayerResponse(html);
  if (!pr) {
    watchDiagnostic = 'no-player-response';
    return null;
  }
  const status = pr.playabilityStatus?.status ?? 'none';
  if (status !== 'OK') {
    // `LOGIN_REQUIRED` (the bot-wall) is the one a field report must see
    // verbatim: it names the device's IP reputation, not a code bug.
    watchDiagnostic =
      status === 'LOGIN_REQUIRED'
        ? 'login-required'
        : `playability=${status}`;
    return null;
  }
  // MUXED formats only — adaptiveFormats are video-only/audio-only files
  // the player cannot pair; the muxed ladder (itag 18 = 360p, sometimes
  // 22 = 720p) is the playable one.
  const muxed = (pr.streamingData?.formats ?? []).filter(
    (f) =>
      String(f.mimeType ?? '').startsWith('video/mp4') &&
      (f.url || f.signatureCipher) &&
      typeof f.itag === 'number',
  );
  if (!muxed.length) {
    watchDiagnostic = 'no-muxed-formats';
    return null;
  }

  // Collect both challenge sets across every muxed format in ONE solve.
  // Per-format: either a plain `url` or a deciphered `signatureCipher`.
  const cipherOf = new Map<number, { url: string; s: string; sp: string }>();
  for (const f of muxed) {
    if (f.signatureCipher) {
      const c = parseCipher(f.signatureCipher);
      if (c) cipherOf.set(f.itag as number, c);
    }
  }
  const sigChallenges = [...cipherOf.values()].map((c) => c.s);
  const nChallenges: string[] = [];
  const pushN = (url: string): void => {
    const n = nOf(url);
    if (n && !nChallenges.includes(n)) nChallenges.push(n);
  };
  for (const c of cipherOf.values()) pushN(c.url);
  for (const f of muxed) {
    if (f.url && !f.signatureCipher) pushN(f.url);
  }
  const playerUrl = playerJsUrlOf(html);
  const needsSolve = sigChallenges.length > 0 || nChallenges.length > 0;
  if (needsSolve && !playerUrl) {
    watchDiagnostic = 'no-player-url';
    return null;
  }
  const solved = needsSolve && playerUrl
    ? await solvePlayerChallenges(playerUrl, {
        sig: sigChallenges,
        n: nChallenges,
      })
    : null;
  if (needsSolve && !solved) {
    // A stream whose challenges could not be solved must not be emitted:
    // an unsolved n is the «المشغل يحاول تشغيله لكنه يفشل» failure mode.
    watchDiagnostic = 'unsolved-challenges';
    return null;
  }

  const streams: WatchPageStream[] = [];
  for (const f of muxed) {
    const itag = f.itag as number;
    let finalUrl: string | null = null;
    const cipher = cipherOf.get(itag);
    if (cipher) {
      const deciphered = solved?.sig[cipher.s];
      if (!deciphered) continue;
      finalUrl = `${cipher.url}&${cipher.sp}=${encodeURIComponent(deciphered)}`;
    } else if (f.url) {
      finalUrl = f.url;
    }
    if (!finalUrl) continue;
    const n = nOf(finalUrl);
    if (n) {
      const unthrottled = solved?.n[n];
      if (!unthrottled) continue;
      finalUrl = finalUrl.replace(`n=${n}`, `n=${encodeURIComponent(unthrottled)}`);
    }
    const quality = f.qualityLabel ? parseInt(f.qualityLabel, 10) || 360 : 360;
    streams.push({ url: finalUrl, quality, itag });
  }
  if (!streams.length) {
    watchDiagnostic = 'no-deciphered-streams';
    return null;
  }
  // ASCENDING: the start-low probe law meets the lowest rung first, and
  // the quality drawer lists the rungs above it.
  streams.sort((a, b) => a.quality - b.quality || a.itag - b.itag);
  watchDiagnostic = `ok:${streams.map((s) => s.quality + 'p').join('+')}`;
  return streams;
};

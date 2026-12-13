/**
 * v3.9.1 — THE N-CHALLENGE SOLVER for YouTube's googlevideo URLs.
 *
 * THE FIELD REPORT: «يوتيوب يفشل، مع أن المشغل يحاول تشغيله لكنه يفشل».
 * The mint mints the PO token, the /player call answers streamingData,
 * a link lands in the player — and playback dies anyway. The missing half
 * is the N-TRANSFORM: YouTube signs every googlevideo URL (the HLS
 * manifest's `/n/<challenge>/` path segment, the progressive formats'
 * `n` query param) with a challenge that must be computed by the
 * player bundle's obfuscated function. Serve the URL unsolved and
 * YouTube throttles the transfer to ~40-50 KiB/s or 403s it: the
 * manifest opens, the segments trickle, ExoPlayer rebuffers forever —
 * exactly «يحاول التشغيل لكنه يفشل». yt-dlp refuses to emit an HLS
 * manifest it could not n-solve (`elif solved_n or not n_challenge:`)
 * for this exact reason.
 *
 * The solver is the vendored EJS engine (see ./ytEjsSolver.ts) running
 * INSIDE the hidden youtube.com WebView — the same page the BotGuard
 * mint already uses. The page fetches its own player bundle
 * same-origin, the AST-based extractor finds the n-function in the
 * current build (regex ports kept breaking; this is the machinery
 * yt-dlp itself ships), and the solved values are substituted back
 * into the URLs BEFORE the PO token is attached:
 *
 *   https://manifest.googlevideo.com/…/n/<challenge>/…/file/index.m3u8
 *                                   →  /n/<solved>/…
 *   https://rr---.googlevideo.com/videoplayback?…&n=<challenge>
 *                                   →  &n=<solved>
 *
 * Failure semantics: unsolvable → the URL is returned UNSOLVED (the
 * pre-fix behavior, never worse) and the trace says why
 * (`nsig=ok:n=2` · `no-page` · `no-player-url` · `error:…`) so the
 * next field report carries the verdict with it.
 */

import { webviewEval } from '../cloudflare';
import {
  EJS_SOLVER_CORE_JS,
  EJS_SOLVER_LIB_JS,
} from './ytEjsSolver';

const YT_HOME = 'https://www.youtube.com/';

/**
 * The n-challenge of an HLS manifest URL: the `/n/<challenge>/` PATH
 * segment (yt-dlp's exact reader — `r'/n/([^/]+)/'` on the path).
 */
export const manifestNChallenge = (url: string): string | null => {
  try {
    const path = new URL(url).pathname;
    return /\/n\/([^/]+)\//.exec(path)?.[1] ?? null;
  } catch {
    return null;
  }
};

/** The n-challenge of a progressive format URL: the `n` QUERY param. */
export const formatNChallenge = (url: string): string | null => {
  try {
    return new URL(url).searchParams.get('n');
  } catch {
    return null;
  }
};

/** Substitute a solved value into a manifest URL's `/n/<c>/` segment. */
export const applySolvedManifestN = (
  url: string,
  challenge: string,
  solved: string,
): string => {
  try {
    const u = new URL(url);
    u.pathname = u.pathname.replace(
      `/n/${challenge}/`,
      `/n/${solved}/`,
    );
    return u.toString();
  } catch {
    return url;
  }
};

/** Substitute a solved value into a format URL's `n` query param. */
export const applySolvedFormatN = (
  url: string,
  solved: string,
): string => {
  try {
    const u = new URL(url);
    u.searchParams.set('n', solved);
    return u.toString();
  } catch {
    return url;
  }
};

/** One-line verdict for the trace / the source report. */
let nsigDiagnostic: string | null = null;
export const getNsigDiagnostic = (): string | null => nsigDiagnostic;

/** Every challenge a stream's URLs carry (deduped, order-stable). */
export const streamNChallenges = (
  stream: { hlsUrl?: string; mp4Url?: string },
): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (c: string | null): void => {
    if (c && !seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  };
  push(stream.hlsUrl ? manifestNChallenge(stream.hlsUrl) : null);
  if (stream.mp4Url) push(formatNChallenge(stream.mp4Url));
  return out;
};

/**
 * The in-page solve snippet: installs the vendored solver once per page
 * (indirect eval → `window.lib` / `window.jsc`), fetches the page's own
 * player bundle, solves the challenges, and caches BOTH the solved map
 * and the preprocessed player on `window.__flickEjsCache` so later
 * episodes solve in ~milliseconds (no re-parse of the ~3 MB bundle).
 *
 * The cache key is the player URL: a new player build invalidates it.
 *
 * (Exported for the sandbox diagnostic scripts — the same precedent as
 * searchYouTubeInnertube: a Node harness that stands up a fake `window`
 * exercises this exact snippet against the live player bundle.)
 */
export const buildEjsSolveJs = (challenges: string[]): string => `
(async function () {
  var CH = ${JSON.stringify(challenges)};
  try {
    var cache = window.__flickEjsCache;
    if (cache && cache.solved) {
      var missing = CH.filter(function (c) { return !cache.solved[c]; });
      if (!missing.length) {
        var fast = {};
        CH.forEach(function (c) { fast[c] = cache.solved[c]; });
        return { solved: fast, playerUrl: cache.playerUrl, cached: true };
      }
    }
    var playerUrl = null;
    try {
      if (window.ytcfg && window.ytcfg.get) {
        playerUrl = window.ytcfg.get('PLAYER_JS_URL');
      }
    } catch (e) {}
    if (!playerUrl) {
      var html = await fetch('/', { credentials: 'include' })
        .then(function (r) { return r.text(); });
      var m = html.match(/"PLAYER_JS_URL"\\s*:\\s*"([^"]+)"/);
      if (m) playerUrl = m[1];
    }
    if (!playerUrl) return { error: 'no-player-url' };
    if (window.__flickEjsSolve) {
      if (cache && cache.playerUrl !== playerUrl) cache = null;
    } else {
      if (!window.__flickEjsLibDone) {
        (0, eval)(${JSON.stringify(EJS_SOLVER_LIB_JS)});
        window.__flickEjsLibDone = true;
      }
      if (typeof window.require !== 'function') {
        window.require = function (name) {
          var l = window.lib || {};
          var mods = l.lib ? l.lib : l;
          var mod = mods[name];
          if (!mod) throw new Error('missing library: ' + name);
          return mod;
        };
      }
      (0, eval)(${JSON.stringify(EJS_SOLVER_CORE_JS)});
      if (!window.jsc) return { error: 'solver-install-failed' };
      window.__flickEjsSolve = function (input) {
        return window.jsc.default(input);
      };
    }
    var usePre = cache && cache.playerUrl === playerUrl && cache.preprocessed;
    var playerSrc = null;
    if (!usePre) {
      var purl = playerUrl.indexOf('//') === 0
        ? 'https:' + playerUrl
        : playerUrl;
      playerSrc = await fetch(purl).then(function (r) { return r.text(); });
      if (!playerSrc) return { error: 'player-fetch-failed' };
    }
    var input = usePre
      ? { type: 'preprocessed', preprocessed_player: cache.preprocessed,
          requests: [{ type: 'n', challenges: CH }] }
      : { type: 'player', player: playerSrc,
          requests: [{ type: 'n', challenges: CH }],
          output_preprocessed: true };
    var out = window.__flickEjsSolve(input);
    if (!out || out.type === 'error') {
      return { error: out ? out.error : 'solver-null' };
    }
    var solved = {};
    var errors = [];
    (out.responses || []).forEach(function (r) {
      if (r && r.type === 'result' && r.data) {
        Object.keys(r.data).forEach(function (k) { solved[k] = r.data[k]; });
      } else if (r && r.type === 'error') {
        errors.push(String(r.error || 'solve-failed'));
      }
    });
    window.__flickEjsCache = {
      playerUrl: playerUrl,
      preprocessed: out.preprocessed_player
        || (cache && cache.preprocessed)
        || null,
      solved: Object.assign({}, (cache && cache.solved) || {}, solved),
    };
    return {
      solved: solved,
      playerUrl: playerUrl,
      preprocessed: !!out.preprocessed_player,
      errors: errors.length ? errors : null,
    };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
})()
`;

/** A stream whose URLs may carry n-challenges (the YtStream shape). */
export interface NsigStreamTarget {
  hlsUrl?: string;
  mp4Url?: string;
}

/**
 * Solve every n-challenge a stream's URLs carry (via the live youtube
 * WebView) and return the stream with the solved values substituted.
 * No-ops (returning the input unchanged) when there is nothing to solve,
 * no page is live, or the solver refuses — never worse than pre-fix.
 */
export const solveStreamNChallenges = async <T extends NsigStreamTarget>(
  stream: T,
): Promise<T> => {
  const challenges = streamNChallenges(stream);
  if (!challenges.length) {
    nsigDiagnostic = null;
    return stream;
  }
  const result = (await webviewEval(
    YT_HOME,
    buildEjsSolveJs(challenges),
    60_000,
  )) as
    | { solved?: Record<string, string>; error?: string; cached?: boolean }
    | null;
  if (!result) {
    nsigDiagnostic = 'no-page';
    return stream;
  }
  if (result.error || !result.solved) {
    nsigDiagnostic = `error:${String(result.error).slice(0, 60)}`;
    return stream;
  }
  const solved = result.solved;
  let applied = 0;
  let hlsUrl = stream.hlsUrl;
  if (hlsUrl) {
    const c = manifestNChallenge(hlsUrl);
    const v = c ? solved[c] : undefined;
    if (c && v) {
      hlsUrl = applySolvedManifestN(hlsUrl, c, v);
      applied += 1;
    }
  }
  let mp4Url = stream.mp4Url;
  if (mp4Url) {
    const c = formatNChallenge(mp4Url);
    const v = c ? solved[c] : undefined;
    if (c && v) {
      mp4Url = applySolvedFormatN(mp4Url, v);
      applied += 1;
    }
  }
  nsigDiagnostic = `ok:n=${applied}${result.cached ? ',cached' : ''}`;
  return { ...stream, hlsUrl, mp4Url };
};

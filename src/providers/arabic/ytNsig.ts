/**
 * v3.9.1 — THE N-CHALLENGE SOLVER for YouTube's googlevideo URLs.
 * v3.9.2 — DE-WEBVIEW: the solve now runs NATIVELY (./ytEjs.ts) — the
 * user's directive «جلب طبيعي تقليدي بدون ويب فيو» retires the hidden
 * youtube.com WebView from the whole YouTube wave. The challenge solver
 * itself stays (an unsolved `n` is the «المشغل يحاول تشغيله لكنه يفشل»
 * root cause — YouTube throttles/403s the transfer when the n-transform
 * was never computed), but its engine is now the vendored EJS bundle
 * running in the app's own Hermes runtime, against the player bundle
 * fetched over plain HTTP — the exact architecture yt-dlp uses in Python.
 *
 * Failure semantics: unsolvable → the URL is returned UNSOLVED (the
 * pre-fix behavior, never worse) and the trace says why
 * (`nsig=ok:n=2` · `no-challenges` · `no-player-url` · `error:…`) so the
 * next field report carries the verdict with it.
 */

import { fetchPlayerUrl, solvePlayerChallenges } from './ytEjs';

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

/** A stream whose URLs may carry n-challenges (the YtStream shape). */
export interface NsigStreamTarget {
  hlsUrl?: string;
  mp4Url?: string;
}

/** The player-bundle URL of the current build (homepage read, cached). */
let cachedPlayerUrl: string | null = null;
let cachedPlayerUrlAt = 0;
const PLAYER_URL_TTL_MS = 10 * 60 * 1000;
const playerUrl = async (): Promise<string | null> => {
  if (
    cachedPlayerUrl &&
    Date.now() - cachedPlayerUrlAt < PLAYER_URL_TTL_MS
  ) {
    return cachedPlayerUrl;
  }
  const url = await fetchPlayerUrl();
  if (url) {
    cachedPlayerUrl = url;
    cachedPlayerUrlAt = Date.now();
  }
  return url;
};

/**
 * Solve every n-challenge a stream's URLs carry (via the NATIVE EJS
 * runner — no WebView) and return the stream with the solved values
 * substituted. No-ops (returning the input unchanged) when there is
 * nothing to solve, no player bundle could be fetched, or the solver
 * refuses — never worse than pre-fix.
 */
export const solveStreamNChallenges = async <T extends NsigStreamTarget>(
  stream: T,
): Promise<T> => {
  const challenges = streamNChallenges(stream);
  if (!challenges.length) {
    nsigDiagnostic = 'no-challenges';
    return stream;
  }
  const purl = await playerUrl();
  if (!purl) {
    nsigDiagnostic = 'no-player-url';
    return stream;
  }
  const solved = await solvePlayerChallenges(purl, { n: challenges });
  const solvedN = solved?.n ?? {};
  let applied = 0;
  let hlsUrl = stream.hlsUrl;
  if (hlsUrl) {
    const c = manifestNChallenge(hlsUrl);
    const v = c ? solvedN[c] : undefined;
    if (c && v) {
      hlsUrl = applySolvedManifestN(hlsUrl, c, v);
      applied += 1;
    }
  }
  let mp4Url = stream.mp4Url;
  if (mp4Url) {
    const c = formatNChallenge(mp4Url);
    const v = c ? solvedN[c] : undefined;
    if (c && v) {
      mp4Url = applySolvedFormatN(mp4Url, v);
      applied += 1;
    }
  }
  nsigDiagnostic = applied
    ? `ok:n=${applied}`
    : `unsolved:${challenges.length}`;
  return { ...stream, hlsUrl, mp4Url };
};

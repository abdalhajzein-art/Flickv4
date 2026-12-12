/**
 * v3.6.0 — THE UPLOAD GATES.
 *
 * Every "official upload" lane (Dailymotion, and now the open hosts:
 * Archive.org, Rutube, OK.ru) asks the same question: is THIS upload the
 * episode the user asked for? The answer is the same five gates, and they
 * used to live inside the Dailymotion provider — which made them
 * untestable offline (that file pulls the HTTP client, which pulls
 * AsyncStorage and the Cloudflare WebView) and unavailable to any other
 * lane.
 *
 * They live here now: pure functions, no I/O, no React Native imports.
 * The wrong-content law is the same one the site lane's scorer enforces —
 * a different show is worse than no show.
 */

import {
  fallbackTitleMatches,
  nameCandidates,
  parseTitleHints,
  seasonDigitAfterName,
  toAsciiDigits,
} from '../tmdbBridge';
import { isArabicOriginContent } from '../strategy';
import type { TmdbMeta } from '../types';

const DUBBED_RE = /مدبلج/i;

/** v3.1.0 — exported for the v3.1.0 regression suite. */
export const isWrongContentDub = (
  title: string,
  channel: string,
  meta: TmdbMeta,
): boolean =>
  isArabicOriginContent(meta) &&
  (DUBBED_RE.test(title) || DUBBED_RE.test(channel));

/**
 * v3.1.0 — the YEAR GATE. A title carrying a 19xx/20xx year that
 * conflicts with TMDB's year (±1, the same tolerance the site lane's
 * scorer uses) is a different-era upload of a same-named show. Uploads
 * rarely carry years, so this only fires on the conflicting minority —
 * the ليل البنفسج look-alike class that DOES carry years in titles.
 * Exported for the regression suite.
 */
const YEAR_TOKEN_RE = /\b((?:19|20)\d{2})\b/;

export const yearConflicts = (
  title: string,
  meta: TmdbMeta,
): boolean => {
  if (!meta.year) return false;
  // v3.1.1 — Hindi-digit years («٢٠٢٤») read through the shared digit law.
  const m = YEAR_TOKEN_RE.exec(toAsciiDigits(title));
  return m != null && Math.abs(Number(m[1]) - meta.year) > 1;
};

/**
 * The TV gates shared by the episode-query pass and the channel sweep:
 * exact episode equality + the v2.7.2 STRICT season rule.
 *
 * Season > 1 now REQUIRES a positive season signal in the title — an
 * explicit marker that resolves to the wanted season (الجزء/الموسم word,
 * or the name-adjacent sequel digit). Unmarked titles used to slip
 * through as "season unknown, assume it fits" — which handed S1
 * re-uploads (go24go's unmarked أهل الراية halves) to S2 requests as
 * wrong-season content. Season 1 stays lenient (unmarked ≈ S1, the
 * convention everywhere): tightening it would break the majority of
 * first-season uploads that never mention a season.
 */
const episodeAndSeasonPass = (
  title: string,
  showName: string,
  meta: TmdbMeta,
): boolean => {
  const hints = parseTitleHints(title);
  if (hints.episode == null || hints.episode !== meta.episode) return false;
  const digitSeason = seasonDigitAfterName(title, showName);
  const digitPinsSeason =
    digitSeason != null && meta.season != null && digitSeason === meta.season;
  if (meta.season != null && meta.season > 1) {
    if (digitPinsSeason) return true;
    return hints.season != null && hints.season === meta.season;
  }
  if (
    hints.season != null &&
    meta.season != null &&
    hints.season !== meta.season
  ) {
    return false;
  }
  return true;
};
export { episodeAndSeasonPass };

/** One search hit from any open host, normalized. */
export interface OpenHostHit {
  /** Host-side id used to resolve the stream. */
  id: string;
  /** Title as the host shows it. */
  title: string;
  /** Channel/uploader name (gate input + label). */
  channel: string;
  /** Length in seconds when the host reports one. */
  durationSec: number | null;
  /** Year when the host reports one. */
  year?: number | null;
}

/** An episode upload is ≥8 min; a movie ≥30 min. Clips/trailers never are. */
export const MIN_EPISODE_SEC = 480;
export const MIN_MOVIE_SEC = 1800;
export const MAX_OPEN_SEC = 4 * 3600;

/**
 * v3.6.0 — pick the ONE hit worth resolving, or `null`.
 *
 * Pure (no network), so the whole wrong-content policy is testable
 * offline. The order is deliberate: cheap string gates first, the
 * duration gate last (the only one that reads the host's clock).
 */
export const pickOpenHostHit = (
  hits: OpenHostHit[],
  meta: TmdbMeta,
  names?: string[],
): OpenHostHit | null => {
  const wanted = names?.length ? names : nameCandidates(meta);
  if (!wanted.length) return null;
  const isTv = meta.mediaType === 'tv';
  const minSec = isTv ? MIN_EPISODE_SEC : MIN_MOVIE_SEC;
  for (const hit of hits) {
    if (!hit.title || !hit.id) continue;
    if (isWrongContentDub(hit.title, hit.channel, meta)) continue;
    if (yearConflicts(hit.title, meta)) continue;
    if (hit.year != null && meta.year != null && Math.abs(hit.year - meta.year) > 4) {
      continue;
    }
    const matchedName = wanted.find((name) =>
      fallbackTitleMatches(hit.title, name, {
        mediaType: isTv ? 'tv' : 'movie',
        season: meta.season,
      }),
    );
    if (!matchedName) continue;
    if (isTv && !episodeAndSeasonPass(hit.title, matchedName, meta)) continue;
    if (hit.durationSec != null) {
      if (hit.durationSec < minSec || hit.durationSec > MAX_OPEN_SEC) continue;
    }
    return hit;
  }
  return null;
};

/**
 * v3.6.2 — a ONE-TOKEN verdict from a thrown error.
 *
 * The report has one line per host, so the verdict must be short and
 * must distinguish the failure CLASSES: `net` (the request never left the
 * device), `http=403` (the host refused), `json` (the shape changed).
 * Guessing which one it was costs a release.
 */
export const shortVerdict = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);
  const clean = message.replace(/\s+/g, ' ').trim();
  if (/Network request failed|Failed to fetch|timed out|aborted|timeout/i.test(clean)) {
    return 'net';
  }
  return clean.slice(0, 24) || 'err';
};

/** Best-effort length parse for the hosts that only state it in text. */
export const secondsFromText = (text: string): number | null => {
  const hms = /(\d{1,2}):(\d{2}):(\d{2})/.exec(text);
  if (hms) {
    return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
  }
  const m = /(\d{1,2}):(\d{2})\b/.exec(text);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  return null;
};

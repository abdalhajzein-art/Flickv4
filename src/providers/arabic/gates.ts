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
 * v3.6.3 — EPISODE NUMBERS IN OTHER LANGUAGES.
 *
 * `parseTitleHints` knows every Arabic wording, which is right for the
 * Arabic sites and wrong for the open hosts: the first report with the
 * gates live read `Rutube[q=4 hits=120 matched=0]` — a hundred and twenty
 * real results refused, almost certainly because their titles say
 * «серия 1» / «Episode 1» / «1. Bölüm» and the episode gate could not
 * read a number out of any of them. 120 hits and zero matches is not
 * "the show is missing", it is "we cannot read the label".
 *
 * A wrong episode is still a refusal: only titles that clearly carry the
 * wanted number pass.
 */
const FOREIGN_EPISODE_RES: RegExp[] = [
  /(?:серия|серии|серию|seriya|seria)\s*[№#]?\s*(\d{1,3})/i,
  /(\d{1,3})\s*(?:серия|серии|seriya|seria)/i,
  /(?:bölüm|bolum)\s*[:\.]?\s*(\d{1,3})/i,
  /(\d{1,3})\s*\.?\s*(?:bölüm|bolum)/i,
  /(?:cap[ií]tulo|episodio|episódio)\s*(\d{1,3})/i,
  /\b(?:ep|e)\s*\.?\s*(\d{1,3})\b/i,
  /\bpart\s*(\d{1,3})\b/i,
];

/**
 * v3.6.3 — remove a FOREIGN episode marker from a title before the NAME
 * gate sees it.
 *
 * A name gate is a containment test: «ورود في تربة مالحة серия 1» contains
 * the show, but the unknown Cyrillic token «серия» fails every strict
 * pass (verified with `debugTitleMatch`: plainAlignment.tail = «серия»,
 * tailOk = false). Stripping the marker leaves exactly the show's name,
 * which is what the gate was ever meant to test.
 */
export const stripForeignEpisodeMarkers = (title: string): string =>
  title
    .replace(/(?:серия|серии|серию|seriya|seria)\s*[№#]?\s*\d{1,3}/gi, ' ')
    .replace(/\d{1,3}\s*(?:серия|серии|seriya|seria)/gi, ' ')
    .replace(/(?:bölüm|bolum)\s*[:\.]?\s*\d{1,3}/gi, ' ')
    .replace(/\d{1,3}\s*\.?\s*(?:bölüm|bolum)/gi, ' ')
    .replace(/(?:cap[ií]tulo|episodio|episódio)\s*\d{1,3}/gi, ' ')
    .replace(/\b(?:episode|ep)\s*\.?\s*\d{1,3}\b/gi, ' ')
    .replace(/\bpart\s*\d{1,3}\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The episode number from ANY title the open hosts return. */
export const episodeFromTitle = (title: string): number | null => {
  const local = parseTitleHints(title).episode;
  if (local != null) return local;
  for (const re of FOREIGN_EPISODE_RES) {
    const match = re.exec(title);
    if (match) {
      const value = Number(match[1]);
      if (Number.isFinite(value) && value > 0) return value;
    }
  }
  return null;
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
  const episode = episodeFromTitle(title);
  if (episode == null || episode !== meta.episode) return false;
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

/** Why a raw hit was refused (one bucket per gate). */
export type OpenHostReject =
  | 'empty'
  | 'dub'
  | 'year'
  | 'name'
  | 'episode'
  | 'duration';

export interface OpenHostSelection {
  hit: OpenHostHit | null;
  /** One count per gate that refused a hit — the field report's X-ray. */
  rejects: Partial<Record<OpenHostReject, number>>;
  /** The first raw title seen (so a report shows WHAT came back). */
  sample: string | null;
}

/**
 * v3.6.0 — pick the ONE hit worth resolving.
 *
 * v3.6.3 — and SAY why the others were refused. The first field report
 * with the gates live read `Rutube[q=4 hits=120 matched=0]`: 120 real
 * results, none accepted, and no way to tell whether the titles were
 * Russian, transliterated, or simply the wrong show. `rejects` + `sample`
 * answer that from a single screenshot.
 */
export const selectOpenHostHit = (
  hits: OpenHostHit[],
  meta: TmdbMeta,
  names?: string[],
): OpenHostSelection => {
  const wanted = names?.length ? names : nameCandidates(meta);
  const rejects: Partial<Record<OpenHostReject, number>> = {};
  const bump = (reason: OpenHostReject) => {
    rejects[reason] = (rejects[reason] ?? 0) + 1;
  };
  let sample: string | null = null;
  if (!wanted.length) return { hit: null, rejects, sample };
  const isTv = meta.mediaType === 'tv';
  const minSec = isTv ? MIN_EPISODE_SEC : MIN_MOVIE_SEC;
  for (const hit of hits) {
    if (!hit.title || !hit.id) {
      bump('empty');
      continue;
    }
    if (!sample) sample = hit.title.slice(0, 70);
    // The NAME gate reads the title without a foreign episode marker; the
    // EPISODE gate still reads the original (where the number lives).
    const gatedTitle = stripForeignEpisodeMarkers(hit.title);
    if (isWrongContentDub(hit.title, hit.channel, meta)) {
      bump('dub');
      continue;
    }
    if (yearConflicts(hit.title, meta)) {
      bump('year');
      continue;
    }
    if (hit.year != null && meta.year != null && Math.abs(hit.year - meta.year) > 4) {
      bump('year');
      continue;
    }
    const matchedName = wanted.find((name) =>
      fallbackTitleMatches(gatedTitle, name, {
        mediaType: isTv ? 'tv' : 'movie',
        season: meta.season,
      }),
    );
    if (!matchedName) {
      bump('name');
      continue;
    }
    if (isTv && !episodeAndSeasonPass(hit.title, matchedName, meta)) {
      bump('episode');
      continue;
    }
    if (hit.durationSec != null) {
      if (hit.durationSec < minSec || hit.durationSec > MAX_OPEN_SEC) {
        bump('duration');
        continue;
      }
    }
    return { hit, rejects, sample };
  }
  return { hit: null, rejects, sample };
};

/** The hit alone (the shape most callers want). */
export const pickOpenHostHit = (
  hits: OpenHostHit[],
  meta: TmdbMeta,
  names?: string[],
): OpenHostHit | null => selectOpenHostHit(hits, meta, names).hit;

/**
 * v3.7.0 — DOES THE HOST HONOUR THE QUERY?
 *
 * The Rutube report read `hits=120` with `sample: Телеканал "Беларусь 1"`
 * for an Arabic query — thirty unrelated Russian channels per request.
 * That is not a matching problem, it is a search API silently ignoring
 * the query (or an endpoint that answers a "trending" list). This ratio
 * separates "the host has nothing" from "the host did not search".
 *
 * Pure: the caller passes the titles it got back.
 */
export const queryEchoRatio = (titles: string[], query: string): number => {
  if (!titles.length) return 0;
  const words = query
    .split(/\s+/)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter((word) => word.length > 2);
  if (!words.length) return 1;
  const hit = titles.filter((title) => {
    const normalized = title.toLowerCase();
    return words.some((word) => normalized.includes(word.toLowerCase()));
  }).length;
  return hit / titles.length;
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

/**
 * v3.7.3 — FILLING TMDB'S GAPS FROM YOUTUBE.
 *
 * THE FIELD REPORT: «بقعة ضوء» lists episodes for seasons 1–2 only, and
 * «بكرا أحلى» lists a single episode. The shows are long-running Syrian
 * productions whose TMDB entries are partial (the anthology بقعة ضوء has
 * decades of seasons; TMDB has two). A viewer cannot reach an episode the
 * app does not list, even though every one of them is on YouTube.
 *
 * v3.7.5 — THE SECOND REPORT, and it changed the shape of this module:
 *
 *   «الحلقات التي زوّدنا بها من يوتيوب لا تظهر داخل درج المشغّل، ولا يظهر
 *    تعداد الحلقات بجانب كل موسم… ولا تملك الحلقات المزوّدة عناوين،
 *    وبكرا أحلى لا زال حلقة واحدة، وشيفون بدون حلقات»
 *
 * Three separate defects hid behind that:
 *   1. only the NUMBERS were kept, so invented rows read «الحلقة 7» with no
 *      title even though YouTube hands us the real one;
 *   2. the season list in the picker came from TMDB alone — a count we
 *      discovered never reached it;
 *   3. the discovery only ran when the detail screen passed a title, and
 *      only for a season TMDB already had (شيفون has none) — the drawer
 *      never passed anything.
 *
 * So discovery now returns a CATALOG: real titles, real ids, real seasons,
 * one network round for the whole show, shared by the picker, the drawer
 * and the counts.
 *
 * The parse is deliberately conservative: a title must mention the show
 * name, carry an episode number, and (for seasons > 1) not belong to a
 * different season. A wrong episode on the list is worse than a gap.
 */

import { http } from '../http';
import {
  fallbackTitleMatches,
  nameCandidates,
  parseTitleHints,
  seasonDigitAfterName,
} from '../tmdbBridge';
import type { TmdbMeta } from '../types';

/** One video row as Invidious' search returns it. */
interface MirrorSearchRow {
  type?: string;
  videoId?: string;
  title?: string;
  lengthSeconds?: number;
  author?: string;
}

/** A real episode is ≥10 min (clips/promos are not). */
const MIN_EPISODE_SEC = 600;

/**
 * v3.7.6 — clips/songs/promos that still carry a number in their title
 * («إعلان الحلقة 5», «مقدمة مسلسل شيفون 1»). The runtime filter catches most
 * of them, but a search row without `lengthSeconds` slips through — and the
 * شيفون report showed exactly one row: the promo, and none of the episodes.
 */
const CLIP_NOISE =
  /شارة|مقدمة|اغنية|أغنية|أغنيّه|استعراض|مقتطف|لقطات|تقرير|مقابلة|بودكاست|تحليل|اعلان|إعلان|برومو|ترايلر|trailer|teaser|كليب|مقطع|حفل|لقاء/i;

/** One real upload, parsed and attributed to a season + episode. */
export interface DiscoveredEpisode {
  season: number;
  number: number;
  /** The YouTube title verbatim — the episode's honest name. */
  title: string;
  videoId: string;
  /** Runtime in seconds when the row carried it (0 = unknown). */
  seconds: number;
}

/**
 * v3.7.5 — the titles that PROVE an episode exists, attributed to a season.
 *
 * Pure (no network) so the whole policy is testable offline, and it is the
 * piece the field report asked to be checked: Arabic spelling drifts between
 * TMDB and YouTube («بكرا أحلى» vs «بكرا احلى», «شيفون ـ الحلقة 1» with a
 * tatweel separator, «بقعة ضوء الجزء الأول» vs «الموسم 1»), so the name test
 * goes through `fallbackTitleMatches` (which normalises hamza/alef/ta
 * marbuta/tatweel and enforces strict containment) and the season comes from
 * three spellings in order of trust: «الموسم N» → «الجزء N»/«جN» → the digit
 * glued after the name.
 *
 * `filterSeason` (optional) restricts the result to one season — that is what
 * a season page needs; the picker asks for the whole catalog.
 */
export const catalogFromRows = (
  rows: MirrorSearchRow[],
  meta: TmdbMeta,
  filterSeason?: number | null,
): DiscoveredEpisode[] => {
  const names = nameCandidates(meta);
  if (!names.length) return [];
  const best = new Map<string, DiscoveredEpisode>();
  for (const row of rows) {
    if (row.type && row.type !== 'video') continue;
    const title = typeof row.title === 'string' ? row.title : '';
    if (!title || CLIP_NOISE.test(title)) continue;
    const seconds = typeof row.lengthSeconds === 'number' ? row.lengthSeconds : 0;
    if (seconds && seconds < MIN_EPISODE_SEC) continue;
    // Name first (the containment gate is what keeps a look-alike out),
    // season cell left open: this catalog spans EVERY season of the show.
    const matchedName = names.find((name) =>
      fallbackTitleMatches(title, name, { mediaType: 'tv' }),
    );
    if (!matchedName) continue;
    const hints = parseTitleHints(title);
    if (hints.episode == null || hints.episode < 1 || hints.episode > 300) {
      continue;
    }
    const digit = seasonDigitAfterName(title, matchedName);
    const season = hints.season ?? digit ?? 1;
    if (season < 1 || season > 60) continue;
    if (filterSeason != null && season !== filterSeason) continue;
    const key = `${season}:${hints.episode}`;
    const previous = best.get(key);
    // Two uploads of the same episode: keep the LONGER one (a full episode
    // beats a half-split or a "ملخص" that still carries the number).
    if (previous && previous.seconds >= seconds) continue;
    best.set(key, {
      season,
      number: hints.episode,
      title,
      videoId: typeof row.videoId === 'string' ? row.videoId : '',
      seconds,
    });
  }
  return [...best.values()].sort((a, b) =>
    a.season === b.season ? a.number - b.number : a.season - b.season,
  );
};

/**
 * v3.7.3 — the episode numbers a set of titles proves exist (kept for the
 * season page's original contract and its regression checks).
 */
export const episodesFromTitles = (
  titles: string[],
  meta: TmdbMeta,
): number[] => {
  const rows: MirrorSearchRow[] = titles.map((title) => ({
    type: 'video',
    title,
  }));
  const season = meta.season;
  const catalog = catalogFromRows(rows, meta, season ?? undefined);
  return catalog.map((episode) => episode.number);
};

/** Which mirror to ask (the same ladder the player uses). */
const searchBases = (): string[] => ['https://yt.chocolatemoo53.com'];

/** In-memory catalog cache: one show = one network round per session. */
const catalogCache = new Map<
  string,
  { at: number; episodes: DiscoveredEpisode[] }
>();
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

const cacheKey = (meta: TmdbMeta): string =>
  `${meta.tmdbId}:${nameCandidates(meta)[0] ?? ''}`;

/** Arabic ordinal word for a season number («الجزء الثاني»). */
const seasonWordAr = (n: number): string | null => {
  const words = [
    'الأول',
    'الثاني',
    'الثالث',
    'الرابع',
    'الخامس',
    'السادس',
    'السابع',
    'الثامن',
    'التاسع',
    'العاشر',
    'الحادي عشر',
    'الثاني عشر',
    'الثالث عشر',
    'الرابع عشر',
    'الخامس عشر',
    'السادس عشر',
    'السابع عشر',
    'الثامن عشر',
    'التاسع عشر',
    'العشرون',
  ];
  return words[n - 1] ?? null;
};

/**
 * v3.7.6 — the Arabic name of a show from whatever the caller has.
 *
 * The field report's drawer defect: the player's MediaItem carries the
 * ENGLISH title the user tapped through («Bakran Ahla»), so the discovery
 * gate (Arabic names only) saw nothing and the drawer listed TMDB's one
 * episode. The other spellings were right there on the same object.
 */
export const arabicShowName = (
  ...candidates: Array<string | null | undefined>
): string | null => {
  for (const value of candidates) {
    if (value && isArabicName(value)) return value.trim();
  }
  return null;
};

/**
 * v3.7.5 — this lane is the ARABIC net (the three-source rule). A non-Arabic
 * show would cost five queries × three pages and match nothing, on every
 * detail screen it opens; the gate keeps the cost on the shows it serves.
 */
export const isArabicName = (value: string | null | undefined): boolean =>
  !!value && /[\u0600-\u06FF]/.test(value);

/** The search queries for one show, Arabic spellings first. */
const queriesForShow = (meta: TmdbMeta): string[] => {
  const names = nameCandidates(meta);
  const primary = names[0];
  if (!primary) return [];
  const queries = [`مسلسل ${primary} الحلقة`, `${primary} الحلقة`];
  const adjective = seasonWordAr(meta.season ?? 1);
  if (meta.season != null && meta.season > 1) {
    // Both spellings in the wild: «الموسم 2» and «الجزء الثاني».
    queries.unshift(`مسلسل ${primary} الموسم ${meta.season}`);
    if (adjective) queries.push(`مسلسل ${primary} الجزء ${adjective}`);
  }
  for (const alias of names.slice(1, 3)) {
    queries.push(`مسلسل ${alias} الحلقة`);
  }
  return queries.slice(0, 5);
};

/**
 * Ask a mirror's search endpoint for the show's whole catalog. Best effort:
 * any failure is an empty list, never an exception into a screen.
 */
export const discoverCatalogViaMirror = async (
  meta: TmdbMeta,
  timeoutMs = 6_000,
  maxPages = 3,
): Promise<DiscoveredEpisode[]> => {
  if (!isArabicName(nameCandidates(meta)[0])) return [];
  const key = cacheKey(meta);
  const cached = catalogCache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.episodes;

  const rows: MirrorSearchRow[] = [];
  let best = 0;
  for (const base of searchBases()) {
    for (const query of queriesForShow(meta)) {
      for (let page = 1; page <= maxPages; page += 1) {
        try {
          const res = await http(
            `${base}/api/v1/search?q=${encodeURIComponent(query)}&type=video&page=${page}`,
            { headers: { Accept: 'application/json' }, timeoutMs },
          );
          if (!res.ok) break;
          const parsed = JSON.parse(res.text) as MirrorSearchRow[];
          if (!Array.isArray(parsed) || !parsed.length) break;
          rows.push(...parsed);
        } catch {
          break;
        }
        // Stop paging the moment a page adds nothing: YouTube's relevance
        // list flattens out after the channel's own uploads, and every
        // further page is a request the user waits for.
        const found = catalogFromRows(rows, meta).length;
        if (page > 1 && found <= best) break;
        best = found;
      }
      // One query that already carries a season's worth of episodes is
      // enough — the extra spellings exist to rescue shows whose primary
      // name never surfaces («بكرا أحلى» vs «بكرا احلى»).
      if (best >= 15) break;
    }
    if (best) break;
  }
  const episodes = catalogFromRows(rows, meta);
  if (episodes.length) catalogCache.set(key, { at: Date.now(), episodes });
  return episodes;
};

/** v3.7.3 API kept: the episode numbers for one season. */
export const discoverEpisodesViaMirror = async (
  meta: TmdbMeta,
  timeoutMs = 6_000,
): Promise<number[]> => {
  const catalog = await discoverCatalogViaMirror(meta, timeoutMs);
  return catalog
    .filter((episode) => meta.season == null || episode.season === meta.season)
    .map((episode) => episode.number);
};

/** Test seam. */
export const resetCatalogCache = (): void => {
  catalogCache.clear();
};

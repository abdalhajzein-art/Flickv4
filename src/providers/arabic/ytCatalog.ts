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
import { searchDailymotion } from './dailymotion';
import { searchYouTube } from './youtube';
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

/** Which mirror to ask (the SECONDARY lane now — see discoverShowCatalog). */
const searchBases = (): string[] => ['https://yt.chocolatemoo53.com'];

/**
 * v3.7.8 — THE DISCOVERY LANE ORDER, field-evidence-driven:
 *
 *   LANE 1 — the app's OWN YouTube search (innertube + HTML, the same
 *     functions the player lane uses). The ليل field report proved this
 *     lane healthy ON THE USER'S DEVICE (results=40) while the Invidious
 *     mirror answered http=500 from the same network — a discovery wired
 *     to the mirror alone can never fill بقعة ضوء's seasons there.
 *   LANE 2 — the Invidious mirror search (kept: it answers 200 with the
 *     same rows from other networks, and one of the two lanes dying must
 *     not empty the picker).
 *   LANE 3 — Dailymotion's public search API (v3.8.1, the عمر الفاروق
 *     report). A mistyped-movie series often lives ONLY there: TMDB filed
 *     عمر 2013 as a movie, the real 30-episode series sits on Dailymotion
 *     as «مسلسل عمر بن الخطاب (الفاروق) - الحلقة N», and neither YouTube
 *     lane ranks those uploads under the movie's own spelling. Without
 *     this lane the 2013 movie's page NEVER grows its Episodes tab and
 *     the user's only path to the episodes is the WRONG twin's poster
 *     («جلبت الحلقات الخاصة بعمر ٢٠١٣ لداخل بوستر المسلسل عمر ٢٠٠۷»).
 *     The rows ride the same catalogFromRows gates as every other lane
 *     (name containment, runtime, clip-noise) and the DM search is the
 *     cheapest REST call of the three.
 */
const rowsFromAppSearch = (
  videos: { videoId: string; title: string; channel: string; durationSec: number }[],
): MirrorSearchRow[] =>
  videos.map((v) => ({
    type: 'video',
    videoId: v.videoId,
    title: v.title,
    lengthSeconds: v.durationSec,
    author: v.channel,
  }));

/** In-memory catalog cache: one show = one network round per session. */
const catalogCache = new Map<
  string,
  { at: number; episodes: DiscoveredEpisode[] }
>();
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * v3.9.0 — a season page needs a real list before it trusts the cache.
 *
 * The بقعة ضوء live audit: the show-wide pass (useShowEpisodeCounts, its
 * queries carry no season wording) proved 15 episodes across NINE seasons —
 * one to four per season — and cached that for six hours. The S3 page then
 * inherited the same thin list (the cache key has no season), although ITS
 * queries («مسلسل بقعة ضوء الموسم 3» / «الجزء الثالث») surface the
 * season's own uploads. A season with fewer than this many proofs is
 * under-proven: re-run the (season-worded) queries and merge.
 */
const MIN_SEASON_PROOF = 5;

/** v3.9.0 — union of two catalogs; per season:number the LONGER upload
 * wins (a full episode beats a half-split), a tie keeps the FRESH one. */
export const mergeCatalogs = (
  a: DiscoveredEpisode[],
  b: DiscoveredEpisode[],
): DiscoveredEpisode[] => {
  const best = new Map<string, DiscoveredEpisode>();
  for (const episode of [...a, ...b]) {
    const key = `${episode.season}:${episode.number}`;
    const previous = best.get(key);
    if (previous && previous.seconds >= episode.seconds) continue;
    best.set(key, episode);
  }
  return [...best.values()].sort((x, y) =>
    x.season === y.season ? x.number - y.number : x.season - y.season,
  );
};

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
 * The lane ladder for one query set — LANE 1 (the app's own YouTube
 * search) → LANE 2 (the Invidious mirror) → LANE 3 (Dailymotion's public
 * API), each lane only when the previous proved nothing (see the lane
 * table in the module doc). Extracted v3.9.0 so the season-aware cache
 * pass can run it with the season-worded queries.
 */
const runDiscoveryLanes = async (
  queries: string[],
  meta: TmdbMeta,
  timeoutMs: number,
  maxPages: number,
): Promise<DiscoveredEpisode[]> => {
  // LANE 1 — the app's own search (innertube → HTML; no WebView lane, no
  // mint dependency). ~20 rows per query, no paging needed for a picker.
  const rows: MirrorSearchRow[] = [];
  let best = 0;
  for (const query of queries) {
    const videos = await searchYouTube(query).catch(() => []);
    rows.push(...rowsFromAppSearch(videos));
    // One query that already carries a season's worth of episodes is
    // enough — the extra spellings exist to rescue shows whose primary
    // name never surfaces («بكرا أحلى» vs «بكرا احلى»).
    const found = catalogFromRows(rows, meta).length;
    best = Math.max(best, found);
    if (best >= 15) break;
  }
  let episodes = catalogFromRows(rows, meta);

  // LANE 2 — the mirror search, only when lane 1 proved nothing.
  if (!episodes.length) {
    const mirrorRows: MirrorSearchRow[] = [];
    let mirrorBest = 0;
    for (const base of searchBases()) {
      for (const query of queries) {
        for (let page = 1; page <= maxPages; page += 1) {
          try {
            const res = await http(
              `${base}/api/v1/search?q=${encodeURIComponent(query)}&type=video&page=${page}`,
              { headers: { Accept: 'application/json' }, timeoutMs },
            );
            if (!res.ok) break;
            const parsed = JSON.parse(res.text) as MirrorSearchRow[];
            if (!Array.isArray(parsed) || !parsed.length) break;
            mirrorRows.push(...parsed);
          } catch {
            break;
          }
          const found = catalogFromRows(mirrorRows, meta).length;
          if (page > 1 && found <= mirrorBest) break;
          mirrorBest = Math.max(mirrorBest, found);
        }
        if (mirrorBest >= 15) break;
      }
      if (mirrorBest) break;
    }
    episodes = catalogFromRows(mirrorRows, meta);
  }

  // LANE 3 — Dailymotion's public search API (v3.8.1, the عمر الفاروق
  // report — see the lane table in the module doc). One REST query per
  // spelling, the same early-exit law as lane 1, and rows flow through
  // the identical catalogFromRows gates (name word-set, ≥600s runtime,
  // clip-noise filter) — the DM durations fill lengthSeconds directly.
  if (!episodes.length) {
    const dmRows: MirrorSearchRow[] = [];
    let dmBest = 0;
    for (const query of queries) {
      const videos = await searchDailymotion(query).catch(() => []);
      dmRows.push(
        ...videos.map((v) => ({
          type: 'video' as const,
          videoId: v.id,
          title: v.title,
          lengthSeconds: v.duration,
          author: v.channel,
        })),
      );
      const found = catalogFromRows(dmRows, meta).length;
      dmBest = Math.max(dmBest, found);
      if (dmBest >= 15) break;
    }
    episodes = catalogFromRows(dmRows, meta);
  }

  return episodes;
};

/**
 * Ask the lanes for the show's whole catalog. Best effort: any failure is
 * an empty list, never an exception into a screen.
 *
 * v3.7.8 — renamed from discoverCatalogViaMirror (the mirror is now the
 * SECOND lane; the app's own innertube search is the first). The old name
 * stays exported as an alias so every caller keeps working.
 *
 * v3.9.0 — THE SEASON-AWARE CACHE. The show-wide pass (the season picker)
 * and the season pages share one cache entry, but their queries differ:
 * a season page asks with season wording («الموسم 3», «الجزء الثالث»)
 * the show-wide pass never sent. When a season page arrives and the cache
 * proves fewer than MIN_SEASON_PROOF episodes for THAT season, the
 * season-worded queries run and their finds MERGE into the cached catalog
 * (per season:number, the longer upload wins) — the six-hour cache can
 * only ever grow thicker, never block a season's own uploads.
 */
export const discoverShowCatalog = async (
  meta: TmdbMeta,
  timeoutMs = 8_000,
  maxPages = 3,
): Promise<DiscoveredEpisode[]> => {
  if (!isArabicName(nameCandidates(meta)[0])) return [];
  const key = cacheKey(meta);
  const cached = catalogCache.get(key);
  const cacheIsFresh =
    !!cached && Date.now() - cached.at < CACHE_TTL_MS;
  const wantedSeason = meta.season ?? null;
  const proofsForWantedSeason = cached
    ? cached.episodes.filter((episode) => episode.season === wantedSeason)
        .length
    : 0;

  if (cacheIsFresh && cached) {
    // The show-wide caller (no season / season 1 — its queries carry no
    // season wording either way) or a season the cache already serves
    // well: the cached catalog IS the answer.
    const wantsSeasonDepth = wantedSeason != null && wantedSeason > 1;
    if (!wantsSeasonDepth || proofsForWantedSeason >= MIN_SEASON_PROOF) {
      return cached.episodes;
    }
    // Else: this season is under-proven — fall through and let the
    // season-worded queries deepen exactly it.
  }

  const queries = queriesForShow(meta);
  const episodes = await runDiscoveryLanes(queries, meta, timeoutMs, maxPages);
  const merged =
    cacheIsFresh && cached
      ? mergeCatalogs(cached.episodes, episodes)
      : episodes;
  if (merged.length) catalogCache.set(key, { at: Date.now(), episodes: merged });
  return merged;
};

/** v3.7.8 — the previous name, kept as an alias (the callers' import sites
 * are unchanged; the mirror is one of the two lanes inside now). */
export const discoverCatalogViaMirror = discoverShowCatalog;

/** v3.7.3 API kept: the episode numbers for one season. */
export const discoverEpisodesViaMirror = async (
  meta: TmdbMeta,
  timeoutMs = 8_000,
): Promise<number[]> => {
  const catalog = await discoverShowCatalog(meta, timeoutMs);
  return catalog
    .filter((episode) => meta.season == null || episode.season === meta.season)
    .map((episode) => episode.number);
};

/** Test seam. */
export const resetCatalogCache = (): void => {
  catalogCache.clear();
};

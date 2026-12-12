/**
 * v3.7.3 — FILLING TMDB'S GAPS FROM YOUTUBE.
 *
 * THE FIELD REPORT: «بقعة ضوء» lists episodes for seasons 1–2 only, and
 * «بكرا أحلى» lists a single episode. The shows are long-running Syrian
 * productions whose TMDB entries are partial (the anthology بقعة ضوء has
 * decades of seasons; TMDB has two). A viewer cannot reach an episode the
 * app does not list, even though every one of them is on YouTube — the
 * same source that now resolves through the mirror lane.
 *
 * So: when a season's episode list is thinner than it should be, ask the
 * mirror's SEARCH endpoint (a plain HTTP JSON call — no WebView, no
 * token) for the show, read the episode numbers out of the titles that
 * match the show, and synthesise the missing ones. The player then
 * resolves each episode through the normal ladder.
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
 * v3.7.3 — the episode numbers a set of titles proves exist.
 *
 * Pure (no network) so the whole policy is testable offline. Exported for
 * the regression suite.
 */
export const episodesFromTitles = (
  titles: string[],
  meta: TmdbMeta,
): number[] => {
  const names = nameCandidates(meta);
  if (!names.length) return [];
  const found = new Set<number>();
  for (const title of titles) {
    const matchedName = names.find((name) =>
      fallbackTitleMatches(title, name, {
        mediaType: 'tv',
        season: meta.season,
      }),
    );
    if (!matchedName) continue;
    const hints = parseTitleHints(title);
    if (hints.episode == null) continue;
    if (hints.episode < 1 || hints.episode > 200) continue;
    if (meta.season != null && meta.season > 1) {
      const digit = seasonDigitAfterName(title, matchedName);
      const digitPins = digit != null && digit === meta.season;
      const wordPins = hints.season != null && hints.season === meta.season;
      // A later season has TWO valid spellings: «الموسم 3» and «ج3» —
      // and «عالية» style anthologies carry neither, so an unmarked
      // title is ambiguous for season > 1 and must be skipped.
      if (!digitPins && !wordPins) continue;
    } else if (
      hints.season != null &&
      meta.season != null &&
      hints.season !== meta.season
    ) {
      continue;
    }
    found.add(hints.episode);
  }
  return Array.from(found).sort((a, b) => a - b);
};

/** Which mirror to ask (the same ladder the player uses). */
const searchBases = (): string[] => [
  'https://yt.chocolatemoo53.com',
];

/**
 * Ask a mirror's search endpoint for the show's episodes. Best effort:
 * any failure is an empty list, never an exception into the detail screen.
 */
export const discoverEpisodesViaMirror = async (
  meta: TmdbMeta,
  timeoutMs = 6_000,
): Promise<number[]> => {
  const names = nameCandidates(meta);
  const name = names[0];
  if (!name) return [];
  const season = meta.season;
  const queries = [
    season != null && season > 1
      ? `مسلسل ${name} الموسم ${season}`
      : `مسلسل ${name} الحلقة`,
    `مسلسل ${name} الحلقة`,
  ];
  for (const base of searchBases()) {
    for (const query of queries.slice(0, 2)) {
      try {
        const res = await http(
          `${base}/api/v1/search?q=${encodeURIComponent(query)}&type=video&page=1`,
          { headers: { Accept: 'application/json' }, timeoutMs },
        );
        if (!res.ok) continue;
        const rows = JSON.parse(res.text) as MirrorSearchRow[];
        if (!Array.isArray(rows)) continue;
        const titles = rows
          .filter(
            (row) =>
              row.type === 'video' &&
              typeof row.title === 'string' &&
              (row.lengthSeconds == null || row.lengthSeconds >= MIN_EPISODE_SEC),
          )
          .map((row) => String(row.title));
        const numbers = episodesFromTitles(titles, meta);
        if (numbers.length) return numbers;
      } catch {
        // try the next query / base
      }
    }
  }
  return [];
};

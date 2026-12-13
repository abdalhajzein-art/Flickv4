import type { Episode } from '@/src/types';

/**
 * v3.4.1 — fill the episode list TMDB does not carry.
 *
 * Field report (بقعة ضوء): TMDB's season payloads are user-maintained and
 * routinely incomplete — a whole season can answer `episodes: []` while
 * the show's `seasons[].episode_count` says 30 aired. The app then showed
 * an EMPTY episode list, so the user could not even ask the providers for
 * episode 17 although every provider carries it.
 *
 * Deliberately conservative:
 *   • only fills the GAP — existing TMDB rows are never replaced or
 *     re-ordered, so real titles/stills stay authoritative;
 *   • never invents beyond the season's own `episode_count`;
 *   • marks synthetic rows by their generated name ("الحلقة N"), since
 *     there is no honest overview/air date to show.
 *
 * Exported (pure, no React/network) so the offline suite can gate it.
 */
export const synthesizeEpisodes = (
  seasonNumber: number,
  expectedCount: number | null | undefined,
  current: Episode[],
  /**
   * Localized label factory. Injected so this module stays pure (no i18n
   * import → no react-native in the Node test harness); the hook passes
   * `(n) => t('episodes.fallbackName', { n })`.
   */
  nameFor: (n: number) => string = (n) => `الحلقة ${n}`,
): Episode[] => {
  if (!expectedCount || expectedCount <= 0) return current;
  const known = new Set(current.map((episode) => episode.episode_number));
  const lastKnown = current.reduce(
    (max, episode) => Math.max(max, episode.episode_number),
    0,
  );
  if (lastKnown >= expectedCount) return current;
  const out = [...current];
  for (let number = 1; number <= expectedCount; number += 1) {
    if (known.has(number)) continue;
    out.push({
      id: -(seasonNumber * 1000 + number),
      episode_number: number,
      season_number: seasonNumber,
      name: nameFor(number),
      overview: '',
      still_path: null,
    });
  }
  return out.sort((a, b) => a.episode_number - b.episode_number);
};

/** A YouTube upload that proves an episode exists (see ytCatalog). */
export interface DiscoveredEpisodeLike {
  number: number;
  /** The upload's own title — used as the episode's name. */
  title: string;
  /**
   * v3.7.7 — the upload's video id. Present on every real discovered
   * row; used to render the episode's still so the discovered rows are
   * not the only image-less cards in the picker («صور الحلقات كي لا
   * تبقى فارغة»).
   */
  videoId?: string;
}

/**
 * v3.7.7 — the still for a YouTube-proved episode: the upload's own
 * thumbnail (hqdefault always exists, 480×360, no key required).
 */
export const youtubeEpisodeStill = (videoId: string): string =>
  `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

/**
 * v3.7.5 — merge TMDB's rows with the episodes YouTube proved exist.
 *
 * The v3.7.3 version synthesised bare numbers («الحلقة 7»): the list was
 * reachable but anonymous, and the field report called it out — «لا تملك
 * الحلقات المزوّدة عناوين». The upload title is sitting right there in the
 * search row, so it becomes the name; the invented «الحلقة N» label is now
 * only the last resort for a number nobody could name.
 *
 * Order of authority: TMDB rows keep their curated name/still (never
 * replaced); discovered rows fill the gaps with their real titles; and only
 * numbers beyond every discovered upload get the generic label — up to
 * `expectedCount` (the season's own aired count) or the highest discovered
 * number, whichever is larger.
 *
 * Pure (no React/i18n) for the offline suite.
 */
export const mergeDiscoveredEpisodes = (
  seasonNumber: number,
  expectedCount: number | null | undefined,
  current: Episode[],
  discovered: DiscoveredEpisodeLike[],
  nameFor: (n: number) => string = (n) => `الحلقة ${n}`,
): Episode[] => {
  const byNumber = new Map<number, Episode>();
  for (const episode of current) byNumber.set(episode.episode_number, episode);

  const discoveredByNumber = new Map<number, DiscoveredEpisodeLike>();
  for (const item of discovered) {
    const previous = discoveredByNumber.get(item.number);
    // Prefer the richer title (the longer one usually carries the episode
    // name too: «مسلسل شيفون ـ الحلقة 1 الأولى كاملة HD»).
    if (previous && previous.title.length >= item.title.length) continue;
    discoveredByNumber.set(item.number, item);
  }

  for (const [number, item] of discoveredByNumber) {
    const existing = byNumber.get(number);
    if (existing) {
      // v3.9.0 — ENRICH the row TMDB left incomplete (the ورود في تربة
      // مالحة live audit: 25 rows, every name «الحلقة N», every still
      // null — while YouTube carries real uploads with thumbnails for
      // 19 of them). The old law skipped an existing number entirely,
      // so a placeholder row never learned anything from the discovery
      // and the picker stayed image-less exactly where the user looked
      // («يعرض صور حلقات كي لا تبقى فارغة»). The enrichment is
      // PER-FIELD fill-the-null, never replace:
      //   • a null still takes the upload's thumbnail — a REAL episode
      //     name with no still (بقعة ضوء S1: 29 named rows, 0 stilled)
      //     is exactly as image-less as a placeholder row;
      //   • an EMPTY name takes the upload's title. A placeholder name
      //     («الحلقة N») keeps its localized form — it is not wrong.
      const stillIsMissing = !existing.still_path && !!item.videoId;
      const nameIsMissing = !existing.name?.trim();
      if (!stillIsMissing && !nameIsMissing) continue;
      byNumber.set(number, {
        ...existing,
        name: nameIsMissing ? item.title : existing.name,
        still_path: stillIsMissing
          ? youtubeEpisodeStill(item.videoId as string)
          : existing.still_path,
      });
      continue;
    }
    byNumber.set(number, {
      id: -(seasonNumber * 1000 + number),
      episode_number: number,
      season_number: seasonNumber,
      name: item.title,
      overview: '',
      // v3.7.7 — the upload's own thumbnail when the row carries its
      // video id (it always does on a real discovered row). An absolute
      // URL is passed through by TMDBService.getImageUrl unchanged.
      still_path: item.videoId ? youtubeEpisodeStill(item.videoId) : null,
    });
  }

  // v3.7.5 — pad to TMDB's OWN aired count only. The first cut padded to the
  // highest discovered number, which the simulation exposed: بقعة ضوء's S3
  // knows episodes 1 and 10 on YouTube, so the list invented 2…9 — nine rows
  // that open nothing. A number no source proved and TMDB never claimed is a
  // phantom, and a wrong row is worse than a gap.
  const target = expectedCount ?? 0;
  for (let number = 1; number <= target; number += 1) {
    if (byNumber.has(number)) continue;
    byNumber.set(number, {
      id: -(seasonNumber * 1000 + number),
      episode_number: number,
      season_number: seasonNumber,
      name: nameFor(number),
      overview: '',
      still_path: null,
    });
  }

  return [...byNumber.values()].sort(
    (a, b) => a.episode_number - b.episode_number,
  );
};

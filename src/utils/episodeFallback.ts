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

import { useCallback, useEffect, useState } from 'react';
import { pickTrailerKey, TMDBService } from '@/src/services/TMDBService';
import { t } from '@/src/i18n';
import { healMistypedMovie } from '@/src/providers/tmdbBridge';
import {
  mergeDiscoveredEpisodes,
  synthesizeEpisodes,
} from '@/src/utils/episodeFallback';
import {
  discoverCatalogViaMirror,
  type DiscoveredEpisode,
} from '@/src/providers/arabic/ytCatalog';
import {
  isMovie,
  type CastMember,
  type CrewMember,
  type Episode,
  type MediaItem,
  type MovieDetails,
  type Season,
  type TVShowDetails,
  type VideoResult,
} from '@/src/types';

interface DetailState {
  loading: boolean;
  error: string | null;
  details: MovieDetails | TVShowDetails | null;
  trailerKey: string | null;
  videos: VideoResult[];
  similar: MediaItem[];
  seasons: Season[];
  cast: CastMember[];
  crew: CrewMember[];
  certification: string | null;
  logoPath: string | null;
}

/**
 * @param transitionSettled Gate supplied by the screen (see
 * `useTransitionSettled`): false while the slide_from_bottom push is still
 * animating. All six TMDB requests wait for it — `runAfterInteractions`
 * was a NO-OP here (native-stack transitions register no JS interactions,
 * verified in the packages' sources), so the fetches used to fire mid-slide
 * and a fast response re-rendered the whole detail tree during the
 * animation — the intermittent "slide hesitates then continues".
 */
export const useDetailData = (
  item: MediaItem,
  transitionSettled = true,
) => {
  const movie = isMovie(item);
  const [state, setState] = useState<DetailState>({
    loading: true,
    error: null,
    details: null,
    trailerKey: null,
    videos: [],
    similar: [],
    seasons: [],
    cast: [],
    crew: [],
    certification: null,
    logoPath: null,
  });

  useEffect(() => {
    // DEFERRED FETCH (the reported mid-slide stutter): this hook mounts
    // WHILE the slide_from_bottom push animation is still running, and the
    // six parallel TMDB requests must not fire until the transition
    // actually settled. `InteractionManager.runAfterInteractions` did NOT
    // defer anything here (native-stack transitions run on the UI thread
    // and register no JS interactions — the callback fired on the very
    // next tick, mid-slide), which is why the stutter survived the first
    // fix: whenever a fast response landed inside the ~350 ms window, its
    // setState re-rendered the whole detail tree DURING the slide. The
    // screen now gates us on the real `transitionEnd` event, so the slide
    // animates over the featherweight skeleton at full frame rate and the
    // data lands in one commit right after the transition settles.
    if (!transitionSettled) return;
    let cancelled = false;
    const run = async () => {
      try {
        if (movie) {
          const [details, videos, similar, credits, certification, images] =
            await Promise.all([
              TMDBService.getMovieDetails(item.id),
              TMDBService.getMovieVideos(item.id),
              TMDBService.getSimilarMovies(item.id),
              TMDBService.getMovieCredits(item.id),
              TMDBService.getCertification(item.id, 'movie'),
              TMDBService.getMovieImages(item.id),
            ]);
          if (cancelled) return;
          setState({
            loading: false,
            error: null,
            details,
            trailerKey: pickTrailerKey(videos),
            videos: videos.results ?? [],
            similar: similar.results.map((m) => ({
              ...m,
              media_type: 'movie',
            })),
            seasons: [],
            cast: credits.cast ?? [],
            crew: credits.crew ?? [],
            certification,
            logoPath: TMDBService.pickLogoPath(images.logos),
          });
        } else {
          const [details, videos, similar, credits, certification, images] =
            await Promise.all([
              TMDBService.getTVShowDetails(item.id),
              TMDBService.getTVShowVideos(item.id),
              TMDBService.getSimilarTVShows(item.id),
              TMDBService.getTVShowCredits(item.id),
              TMDBService.getCertification(item.id, 'tv'),
              TMDBService.getTVImages(item.id),
            ]);
          if (cancelled) return;
          const seasons = (details.seasons ?? []).filter(
            (s) => s.season_number > 0,
          );
          setState({
            loading: false,
            error: null,
            details,
            trailerKey: pickTrailerKey(videos),
            videos: videos.results ?? [],
            similar: similar.results.map((t) => ({ ...t, media_type: 'tv' })),
            seasons,
            cast: credits.cast ?? [],
            crew: credits.crew ?? [],
            certification,
            logoPath: TMDBService.pickLogoPath(images.logos),
          });
        }
      } catch (err) {
        if (!cancelled)
          setState((s) => ({
            ...s,
            loading: false,
            error: err instanceof Error ? err.message : t('detail.loadFailed'),
          }));
      }
    };
    run();
    return () => {
      cancelled = true;
    };
  }, [item.id, movie, transitionSettled]);

  return state;
};

/**
 * Loads episodes for a given TV season on demand.
 *
 * `expectedCount` is the season's `episode_count` from the show payload —
 * when TMDB's season endpoint is incomplete (or empty), the list is
 * completed up to that number so every episode stays reachable.
 */
export const useSeasonEpisodes = (
  tvId: number,
  seasonNumber: number | null,
  expectedCount?: number | null,
  /**
   * v3.7.3 — the show's title. When TMDB's episode list for this season is
   * thin (بقعة ضوء has two seasons of a thirty-season run; بكرا أحلى lists
   * one episode), the missing numbers are discovered from YouTube through
   * the mirror's search API — the same source the player now resolves.
   *
   * v3.7.5 — every caller passes it now. The player's episode drawer used to
   * call this hook without a title, so the episodes the detail screen had
   * just discovered were invisible one screen away.
   */
  showTitle?: string | null,
  /** v3.7.5 — other known spellings (TMDB alt titles), Arabic first. */
  altTitles?: string[] | null,
) => {
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [loading, setLoading] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredEpisode[]>([]);

  const load = useCallback(async () => {
    if (seasonNumber == null) return;
    setLoading(true);
    // v3.7.8 — a TMDB season fetch that FAILS no longer skips the
    // discovery lane. شيفون is the case that proved the gap: TMDB
    // mis-typed the series as a 2011 film, so the season endpoint 404s
    // and the old code fell straight into the generic-name synthesis —
    // every real episode sat on YouTube while the list read «الحلقة 1…2…3»
    // with no titles and no stills. A failed fetch is now just an EMPTY
    // TMDB list: thin, and the discovery lane gets its chance.
    let tmdbEpisodes: Episode[] = [];
    try {
      const data = await TMDBService.getSeasonDetails(tvId, seasonNumber);
      tmdbEpisodes = data.episodes ?? [];
    } catch {
      // no season payload for this id — the gates below decide what fills it
    }
    try {
      const nameFor = (n: number) => t('episodes.fallbackName', { n });
      // A list is "thin" when TMDB returned nothing usable, or fewer
      // episodes than the season is known to have — a single episode is
      // always thin (just one aired episode is not a thing for a 30-part
      // Syrian series, and the cost is one cached search).
      const thin =
        tmdbEpisodes.length <= 1 ||
        (expectedCount != null && tmdbEpisodes.length < expectedCount);
      if (thin && showTitle && seasonNumber > 0) {
        const catalog = await discoverCatalogViaMirror({
          tmdbId: tvId,
          title: showTitle,
          arabicTitle: showTitle,
          mediaType: 'tv',
          season: seasonNumber,
          episode: 1,
          altTitles: altTitles?.length ? altTitles : undefined,
        }).catch(() => [] as DiscoveredEpisode[]);
        const forSeason = catalog.filter(
          (episode) => episode.season === seasonNumber,
        );
        if (forSeason.length) {
          setDiscovered(forSeason);
          setEpisodes(
            mergeDiscoveredEpisodes(
              seasonNumber,
              expectedCount,
              tmdbEpisodes,
              forSeason,
              nameFor,
            ),
          );
          return;
        }
      }
      setEpisodes(
        synthesizeEpisodes(seasonNumber, expectedCount, tmdbEpisodes, nameFor),
      );
    } catch {
      // A failed request must not leave the season empty when we know how
      // many episodes aired.
      setEpisodes(
        synthesizeEpisodes(seasonNumber, expectedCount, [], (n) =>
          t('episodes.fallbackName', { n }),
        ),
      );
    } finally {
      setLoading(false);
    }
  }, [tvId, seasonNumber, expectedCount, showTitle, altTitles]);

  useEffect(() => {
    load();
  }, [load]);

  return { episodes, loading, discovered };
};

/**
 * v3.7.5 — the show's YouTube catalog, once per show, for the season picker.
 *
 * The picker listed TMDB's season counts only, so a season whose episodes we
 * had just discovered still read «0» beside it (the field report: «لا يظهر
 * تعداد الحلقات … بجانب كل موسم»). This hook returns `{ season: count }`
 * where the count is `max(TMDB's episode_count, what YouTube proved)`, plus
 * the seasons YouTube knows and TMDB does not (شيفون's TMDB entry has none —
 * the show simply had no episodes at all).
 *
 * Runs in the background after the screen settles; a failure changes nothing.
 */
export const useShowEpisodeCounts = (
  tvId: number,
  showTitle?: string | null,
  altTitles?: string[] | null,
  enabled = true,
) => {
  const [counts, setCounts] = useState<Record<number, number>>({});
  const [extraSeasons, setExtraSeasons] = useState<number[]>([]);

  useEffect(() => {
    if (!enabled || !showTitle) return;
    let cancelled = false;
    discoverCatalogViaMirror({
      tmdbId: tvId,
      title: showTitle,
      arabicTitle: showTitle,
      mediaType: 'tv',
      season: 1,
      episode: 1,
      altTitles: altTitles?.length ? altTitles : undefined,
    })
      .then((catalog) => {
        if (cancelled || !catalog.length) return;
        const next: Record<number, number> = {};
        for (const episode of catalog) {
          next[episode.season] = Math.max(
            next[episode.season] ?? 0,
            episode.number,
          );
        }
        setCounts(next);
        setExtraSeasons(
          Object.keys(next)
            .map(Number)
            .filter((season) => season > 0)
            .sort((a, b) => a - b),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tvId, showTitle, altTitles, enabled]);

  return { counts, extraSeasons };
};

/**
 * v3.8.1 — a MOVIE's discovery names after the mistyped-entry heal
 * (the عمر الفاروق dilemma's detail-page half).
 *
 * The walk-side heal (resolveAllLinks) rejects the wrong-poster twin and
 * carries its fuller spelling («الفاروق عمر بن الخطاب») as an ALT title
 * — but the DETAIL page's episode discovery (useShowEpisodeCounts /
 * useSeasonEpisodes) builds its name set from the item's raw names
 * alone, and a 2-word name like «الفاروق عمر» never matches the uploads
 * the world actually carries («مسلسل عمر بن الخطاب (الفاروق) - الحلقة
 * N» — matched 0 of 50 live DM rows before this). Running the SAME heal
 * here (cached per movie id — the walk reuses the verdict) hands the
 * discovery the richer spellings so the 2013 movie page grows its
 * Episodes tab under its OWN poster, never the 2007 twin's.
 */
export const useHealedMovieNames = (
  movie: boolean,
  tmdbId: number,
  showTitle: string | null,
  altTitles: string[],
  year: number | string | null,
): string[] => {
  const [extra, setExtra] = useState<string[]>([]);
  useEffect(() => {
    if (!movie || !showTitle || !tmdbId) return;
    let cancelled = false;
    const numericYear =
      typeof year === 'string' ? Number(year) || null : (year ?? null);
    void healMistypedMovie({
      tmdbId,
      title: showTitle,
      arabicTitle: showTitle,
      originalTitle: showTitle,
      year: numericYear,
      mediaType: 'movie',
      altTitles: altTitles.length ? altTitles : undefined,
    })
      .then((healed) => {
        if (cancelled) return;
        const richer = (healed.altTitles ?? []).filter(
          (name) => name && !altTitles.includes(name),
        );
        if (richer.length) setExtra(richer);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [movie, tmdbId, showTitle, year]);
  return extra;
};

import { useCallback, useEffect, useState } from 'react';
import { pickTrailerKey, TMDBService } from '@/src/services/TMDBService';
import { t } from '@/src/i18n';
import { synthesizeEpisodes } from '@/src/utils/episodeFallback';
import { discoverEpisodesViaMirror } from '@/src/providers/arabic/ytCatalog';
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
   */
  showTitle?: string | null,
) => {
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (seasonNumber == null) return;
    setLoading(true);
    try {
      const data = await TMDBService.getSeasonDetails(tvId, seasonNumber);
      const tmdbEpisodes = data.episodes ?? [];
      const nameFor = (n: number) => t('episodes.fallbackName', { n });
      // A list is "thin" when TMDB returned nothing usable, or fewer
      // episodes than the season is known to have.
      const thin =
        tmdbEpisodes.length <= 1 ||
        (expectedCount != null && tmdbEpisodes.length < expectedCount);
      if (thin && showTitle && seasonNumber > 0) {
        const discovered = await discoverEpisodesViaMirror({
          tmdbId: tvId,
          title: showTitle,
          mediaType: 'tv',
          season: seasonNumber,
          episode: 1,
        }).catch(() => [] as number[]);
        if (discovered.length) {
          const highest = discovered[discovered.length - 1];
          setEpisodes(
            synthesizeEpisodes(
              seasonNumber,
              Math.max(expectedCount ?? 0, highest),
              tmdbEpisodes,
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
  }, [tvId, seasonNumber, expectedCount]);

  useEffect(() => {
    load();
  }, [load]);

  return { episodes, loading };
};

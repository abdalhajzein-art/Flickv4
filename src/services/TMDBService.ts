import { TMDB_CONFIG } from '@/src/config/env';
import { getLanguage, whenLanguageReady } from '@/src/i18n';
import {
  ContentRatingsResponse,
  CreditsResponse,
  ExternalIdsResponse,
  Genre,
  MediaImagesResponse,
  MediaItem,
  Movie,
  MovieDetails,
  ReleaseDatesResponse,
  SeasonDetails,
  TmdbImage,
  TMDBResponse,
  TVShow,
  TVShowDetails,
  VideoResponse,
} from '@/src/types';

type QueryParams = Record<string, string | number | boolean | undefined>;

/** Logo/image languages to request from TMDB: the app's language first, then
 *  English, then language-less artwork. */
const imageLanguageParam = (): string => `${getLanguage()},en,null`;

/** Abort a request if the network stalls, so the UI never hangs forever. */
const REQUEST_TIMEOUT_MS = 15000;
/**
 * v2.6.29 — cold-start retry. The first app open fires the home wave-1
 * fetches while Android's network stack is still coming up (airplane-mode
 * just switched off, DNS cold, captive portal just cleared). A single
 * transient failure used to land the user on the Home "try again" error
 * screen — pressing it worked because the network was warm by then.
 * Idempotent GETs now get up to 2 automatic retries with backoff before
 * the error state ever renders.
 */
const REQUEST_ATTEMPTS = 3;
const RETRY_BACKOFF_MS = [900, 2200];

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** v2.6.38 — response cache TTL. The user's network reaches TMDB slowly
 *  (other apps on the same phone are fast), so every re-navigation
 *  (search→details→episodes, back, another episode list…) was paying the
 *  full round-trip again. GET responses are pure and stable for minutes
 *  (trending rotates daily; episode lists barely change), so a 5-minute
 *  in-memory TTL makes repeated navigation instant without staleness
 *  that any user could notice. */
const CACHE_TTL_MS = 5 * 60 * 1000;
/** Hard cap so a long browsing session cannot grow it unbounded. */
const CACHE_MAX_ENTRIES = 400;

export class TMDBError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'TMDBError';
    this.status = status;
  }
}

/**
 * Thin TMDB client built on the native fetch API (no axios).
 */
class TMDBServiceImpl {
  private readonly baseUrl = TMDB_CONFIG.BASE_URL;
  private readonly apiKey = TMDB_CONFIG.API_KEY;
  /** v2.6.38 — (cache key → { at, promise }) response cache with TTL. */
  private readonly cache = new Map<
    string,
    { at: number; promise: Promise<unknown> }
  >();

  private cacheKey(path: string, params: QueryParams): string {
    const sorted = Object.entries(params)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${k}=${String(v)}`)
      .join('&');
    return `${path}?${sorted}`;
  }

  /** Cache lookup + in-flight dedupe. Returns the stored/shared promise
   *  when fresh, or null on a miss. */
  private fromCache(key: string): Promise<unknown> | null {
    const hit = this.cache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > CACHE_TTL_MS) {
      this.cache.delete(key);
      return null;
    }
    return hit.promise;
  }

  private toCache(key: string, promise: Promise<unknown>): void {
    if (this.cache.size >= CACHE_MAX_ENTRIES) {
      // FIFO eviction (Map preserves insertion order).
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, { at: Date.now(), promise });
  }

  /** Clear the cache (settings language change, pull-to-refresh …). */
  clearCache(): void {
    this.cache.clear();
  }

  private async request<T>(path: string, params: QueryParams = {}): Promise<T> {
    // CONTENT LANGUAGE (the "purely Arabic or purely English" ask): every
    // catalog/detail request carries the app's language so titles, overviews,
    // episode names, genres… come localized from TMDB (which falls back to
    // English server-side when a translation is missing — never an empty
    // card). `whenLanguageReady` closes the startup race: the first home
    // fetches fire before any component mounts, so they await the stored
    // preference (settled at i18n module load) instead of racing it.
    await whenLanguageReady;
    const url = new URL(`${this.baseUrl}${path}`);
    url.searchParams.set('api_key', this.apiKey);
    if (params.language === undefined) {
      params = { ...params, language: getLanguage() };
    }
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    // v2.6.39 — the params loop above was dropped when the response cache
    // landed in v2.6.38: every param (query, page, with_genres, …) made it
    // into the CACHE KEY but never into the URL. TMDB got /search/multi
    // with no `query` and answers 200 + `results: []` — so search (and
    // every other param-carrying endpoint: paging, genre filters, watch
    // providers) silently returned nothing. The loop is restored exactly
    // as it was in v2.6.37; the cache keeps working unchanged because its
    // key is built from the same params.
    const key = this.cacheKey(path, params);
    const cached = this.fromCache(key);
    if (cached) return cached as Promise<T>;
    const live = this.requestLive<T>(url.toString());
    this.toCache(key, live as Promise<unknown>);
    // A rejected entry must never be served later — evict on failure.
    live.catch(() => this.cache.delete(key));
    return live;
  }

  /** The original network path (retries, timeouts). Rejected promises are
   *  evicted from the cache so a failure is never served later. */
  private async requestLive<T>(url: string): Promise<T> {
    let response: Response;
    let lastError: TMDBError = new TMDBError(
      'Network request failed. Check your connection.',
    );
    for (let attempt = 1; attempt <= REQUEST_ATTEMPTS; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        response = await fetch(url, {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          lastError = new TMDBError(
            'Request timed out. TMDB may be blocked on your network — try another connection or a VPN.',
          );
        } else {
          lastError = new TMDBError(
            'Network request failed. Check your connection.',
          );
        }
        // Transient network failure — one cold-start blip must not become
        // the "try again" screen (see REQUEST_ATTEMPTS above).
        if (attempt < REQUEST_ATTEMPTS) {
          await sleep(RETRY_BACKOFF_MS[attempt - 1]);
          continue;
        }
        throw lastError;
      } finally {
        clearTimeout(timeout);
      }

      if (!response.ok) {
        // 5xx is worth another attempt; 4xx (bad key, 404) never is.
        lastError = new TMDBError(
          `TMDB request failed (${response.status})`,
          response.status,
        );
        if (response.status >= 500 && attempt < REQUEST_ATTEMPTS) {
          await sleep(RETRY_BACKOFF_MS[attempt - 1]);
          continue;
        }
        throw lastError;
      }

      return (await response.json()) as T;
    }
    throw lastError;
  }

  getImageUrl(
    path: string | null | undefined,
    size: 'w185' | 'w200' | 'w300' | 'w500' | 'w780' | 'original' = 'w500',
  ): string {
    if (!path) return '';
    // v3.7.7 — absolute URLs pass through unchanged: YouTube-discovered
    // episodes carry their own still (i.ytimg.com/vi/{id}/hqdefault.jpg)
    // in still_path, and prefixing the TMDB image base onto it would
    // produce a broken URL («صور الحلقات كي لا تبقى فارغة»).
    if (/^https?:\/\//i.test(path)) return path;
    return `https://image.tmdb.org/t/p/${size}${path}`;
  }

  // ── Trending / discover ──────────────────────────────────────────────
  getTrendingMovies(page = 1) {
    return this.request<TMDBResponse<Movie>>('/trending/movie/week', { page });
  }

  getTrendingTVShows(page = 1) {
    return this.request<TMDBResponse<TVShow>>('/trending/tv/week', { page });
  }

  getPopularMovies(page = 1, region?: string) {
    return this.request<TMDBResponse<Movie>>('/movie/popular', {
      page,
      region,
    });
  }

  getPopularTVShows(page = 1, region?: string) {
    return this.request<TMDBResponse<TVShow>>('/tv/popular', {
      page,
      region,
    });
  }

  getTopRatedMovies(page = 1) {
    return this.request<TMDBResponse<Movie>>('/movie/top_rated', { page });
  }

  discoverMoviesByGenre(genreId: number, page = 1, region?: string) {
    return this.request<TMDBResponse<Movie>>('/discover/movie', {
      with_genres: genreId,
      sort_by: 'popularity.desc',
      page,
      region,
      watch_region: region,
    });
  }

  discoverTVByGenre(genreId: number, page = 1, region?: string) {
    return this.request<TMDBResponse<TVShow>>('/discover/tv', {
      with_genres: genreId,
      sort_by: 'popularity.desc',
      page,
      region,
      watch_region: region,
    });
  }

  discoverByWatchProvider(
    media: 'movie' | 'tv',
    providerId: number,
    page = 1,
    region = 'US',
  ) {
    const path = media === 'movie' ? '/discover/movie' : '/discover/tv';
    return this.request<TMDBResponse<Movie | TVShow>>(path, {
      with_watch_providers: providerId,
      watch_region: region,
      region,
      with_watch_monetization_types: 'flatrate',
      sort_by: 'popularity.desc',
      page,
    });
  }

  // ── Search ───────────────────────────────────────────────────────────
  async searchMulti(query: string, page = 1): Promise<TMDBResponse<MediaItem>> {
    const data = await this.request<TMDBResponse<MediaItem>>('/search/multi', {
      query,
      page,
      include_adult: false,
    });
    // Keep only movies and tv shows (drop person results).
    return {
      ...data,
      results: data.results.filter(
        (item) => item.media_type === 'movie' || item.media_type === 'tv',
      ),
    };
  }

  // ── Details ──────────────────────────────────────────────────────────
  getMovieDetails(id: number) {
    return this.request<MovieDetails>(`/movie/${id}`);
  }

  getTVShowDetails(id: number) {
    return this.request<TVShowDetails>(`/tv/${id}`);
  }

  getMovieVideos(id: number) {
    return this.request<VideoResponse>(`/movie/${id}/videos`);
  }

  getTVShowVideos(id: number) {
    return this.request<VideoResponse>(`/tv/${id}/videos`);
  }

  getMovieCredits(id: number) {
    return this.request<CreditsResponse>(`/movie/${id}/credits`);
  }

  getTVShowCredits(id: number) {
    return this.request<CreditsResponse>(`/tv/${id}/credits`);
  }

  getSimilarMovies(id: number, page = 1) {
    return this.request<TMDBResponse<Movie>>(`/movie/${id}/similar`, { page });
  }

  getSimilarTVShows(id: number, page = 1) {
    return this.request<TMDBResponse<TVShow>>(`/tv/${id}/similar`, { page });
  }

  getSeasonDetails(tvId: number, seasonNumber: number) {
    return this.request<SeasonDetails>(`/tv/${tvId}/season/${seasonNumber}`);
  }

  /** IMDb (+ other) external ids for a movie — used to fill a playback
   * server's `{imdbId}` URL placeholder, see `streamUrl.ts`. */
  getMovieExternalIds(id: number) {
    return this.request<ExternalIdsResponse>(`/movie/${id}/external_ids`);
  }

  /** IMDb (+ other) external ids for a TV show — see `getMovieExternalIds`. */
  getTVExternalIds(id: number) {
    return this.request<ExternalIdsResponse>(`/tv/${id}/external_ids`);
  }

  getMovieGenres() {
    return this.request<{ genres: Genre[] }>('/genre/movie/list');
  }

  getTVGenres() {
    return this.request<{ genres: Genre[] }>('/genre/tv/list');
  }

  getMovieReleaseDates(id: number) {
    return this.request<ReleaseDatesResponse>(`/movie/${id}/release_dates`);
  }

  getTVContentRatings(id: number) {
    return this.request<ContentRatingsResponse>(`/tv/${id}/content_ratings`);
  }

  getMovieImages(id: number) {
    return this.request<MediaImagesResponse>(`/movie/${id}/images`, {
      include_image_language: imageLanguageParam(),
    });
  }

  getTVImages(id: number) {
    return this.request<MediaImagesResponse>(`/tv/${id}/images`, {
      include_image_language: imageLanguageParam(),
    });
  }

  /** Prefer a logo in the app's language, then English, then null-language,
   *  then highest-voted. */
  pickLogoPath(logos: TmdbImage[] | undefined): string | null {
    if (!logos?.length) return null;
    const appLang = getLanguage();
    const scored = [...logos].sort((a, b) => {
      const langScore = (img: TmdbImage) =>
        img.iso_639_1 === appLang
          ? 3
          : img.iso_639_1 === 'en'
            ? 2
            : img.iso_639_1 == null
              ? 1
              : 0;
      const langDiff = langScore(b) - langScore(a);
      if (langDiff !== 0) return langDiff;
      return (b.vote_average ?? 0) - (a.vote_average ?? 0);
    });
    return scored[0]?.file_path ?? null;
  }

  /** Best-effort US (or first available) certification string. */
  async getCertification(
    id: number,
    mediaType: 'movie' | 'tv',
  ): Promise<string | null> {
    try {
      if (mediaType === 'movie') {
        const data = await this.getMovieReleaseDates(id);
        const us = data.results.find((r) => r.iso_3166_1 === 'US');
        const pool = us ?? data.results[0];
        const cert = pool?.release_dates.find((d) => d.certification)?.certification;
        return cert || null;
      }
      const data = await this.getTVContentRatings(id);
      const us = data.results.find((r) => r.iso_3166_1 === 'US');
      return us?.rating || data.results[0]?.rating || null;
    } catch {
      return null;
    }
  }
}

export const TMDBService = new TMDBServiceImpl();

/** First official YouTube trailer/teaser key from a videos response. */
export const pickTrailerKey = (videos: VideoResponse | undefined): string | null => {
  if (!videos?.results?.length) return null;
  const youtube = videos.results.filter((v) => v.site === 'YouTube');
  const trailer =
    youtube.find((v) => v.type === 'Trailer' && v.official) ??
    youtube.find((v) => v.type === 'Trailer') ??
    youtube.find((v) => v.type === 'Teaser') ??
    youtube[0];
  return trailer?.key ?? null;
};

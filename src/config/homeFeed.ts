import type { CategoryQuery } from '@/src/services/categories';
import { t } from '@/src/i18n';
import { GENRE_IDS, getGenreName } from '@/src/utils/genres';

/** TMDB watch-provider ids used by `/discover` `with_watch_providers`. */
export const WATCH_PROVIDERS = {
  netflix: 8,
  disneyPlus: 337,
  primeVideo: 9,
  appleTv: 350,
  max: 1899,
} as const;

export type HomeRowVariant = 'standard' | 'topTen';

export interface HomeRowSpec {
  id: string;
  title: string;
  variant: HomeRowVariant;
  query: CategoryQuery;
  /** Wave 1 is splash-blocking (regional popular → hero + country Top 10s). */
  wave: 1 | 2;
}

/** Home catalog for a catalog region. Worldwide Top 10s stay unscoped. */
export const buildHomeFeed = (
  region: string,
  regionName: string,
): HomeRowSpec[] => [
  {
    id: 'top-10-movies-regional',
    title: t('home.topMoviesIn', { r: regionName }),
    variant: 'topTen',
    query: { kind: 'popularMovies', region },
    wave: 1,
  },
  {
    id: 'netflix',
    title: t('home.popularOn', { p: 'Netflix' }),
    variant: 'standard',
    query: {
      kind: 'providerMixed',
      providerId: WATCH_PROVIDERS.netflix,
      region,
    },
    wave: 2,
  },
  {
    id: 'top-10-movies-worldwide',
    title: t('home.topMoviesWorldwide'),
    variant: 'topTen',
    query: { kind: 'trendingMovies' },
    wave: 2,
  },
  {
    id: 'action',
    title: getGenreName(GENRE_IDS.action),
    variant: 'standard',
    query: { kind: 'genreMovie', genreId: GENRE_IDS.action, region },
    wave: 2,
  },
  {
    id: 'top-10-tv-regional',
    title: t('home.topTvIn', { r: regionName }),
    variant: 'topTen',
    query: { kind: 'popularTv', region },
    wave: 1,
  },
  {
    id: 'disney-plus',
    title: t('home.popularOn', { p: 'Disney+' }),
    variant: 'standard',
    query: {
      kind: 'providerMixed',
      providerId: WATCH_PROVIDERS.disneyPlus,
      region,
    },
    wave: 2,
  },
  {
    id: 'top-10-tv-worldwide',
    title: t('home.topTvWorldwide'),
    variant: 'topTen',
    query: { kind: 'trendingTv' },
    wave: 2,
  },
  {
    id: 'horror',
    title: getGenreName(GENRE_IDS.horror),
    variant: 'standard',
    query: { kind: 'genreMovie', genreId: GENRE_IDS.horror, region },
    wave: 2,
  },
  {
    id: 'animation',
    title: getGenreName(GENRE_IDS.animation),
    variant: 'standard',
    query: { kind: 'genreMovie', genreId: GENRE_IDS.animation, region },
    wave: 2,
  },
  {
    id: 'prime-video',
    title: t('home.popularOn', { p: 'Prime Video' }),
    variant: 'standard',
    query: {
      kind: 'providerMixed',
      providerId: WATCH_PROVIDERS.primeVideo,
      region,
    },
    wave: 2,
  },
  {
    id: 'comedy',
    title: getGenreName(GENRE_IDS.comedy),
    variant: 'standard',
    query: { kind: 'genreMovie', genreId: GENRE_IDS.comedy, region },
    wave: 2,
  },
  {
    id: 'drama-tv',
    title: t('home.genreTv', { g: getGenreName(GENRE_IDS.drama) }),
    variant: 'standard',
    query: { kind: 'genreTv', genreId: GENRE_IDS.drama, region },
    wave: 2,
  },
  {
    id: 'apple-tv',
    title: t('home.popularOn', { p: 'Apple TV+' }),
    variant: 'standard',
    query: {
      kind: 'providerMixed',
      providerId: WATCH_PROVIDERS.appleTv,
      region,
    },
    wave: 2,
  },
  {
    id: 'sci-fi',
    title: getGenreName(GENRE_IDS.sciFi),
    variant: 'standard',
    query: { kind: 'genreMovie', genreId: GENRE_IDS.sciFi, region },
    wave: 2,
  },
  {
    id: 'crime-tv',
    title: t('home.genreTv', { g: getGenreName(GENRE_IDS.crime) }),
    variant: 'standard',
    query: { kind: 'genreTv', genreId: GENRE_IDS.crime, region },
    wave: 2,
  },
  {
    id: 'max',
    title: t('home.popularOn', { p: 'Max' }),
    variant: 'standard',
    query: {
      kind: 'providerMixed',
      providerId: WATCH_PROVIDERS.max,
      region,
    },
    wave: 2,
  },
  {
    id: 'romance',
    title: getGenreName(GENRE_IDS.romance),
    variant: 'standard',
    query: { kind: 'genreMovie', genreId: GENRE_IDS.romance, region },
    wave: 2,
  },
  {
    id: 'thriller',
    title: getGenreName(GENRE_IDS.thriller),
    variant: 'standard',
    query: { kind: 'genreMovie', genreId: GENRE_IDS.thriller, region },
    wave: 2,
  },
];

export const buildBrowseChips = (
  region: string,
): { label: string; query: CategoryQuery }[] => [
  { label: t('browse.topMovies'), query: { kind: 'popularMovies', region } },
  { label: t('browse.topTv'), query: { kind: 'popularTv', region } },
  { label: t('browse.worldwide'), query: { kind: 'trendingMovies' } },
  {
    label: 'Netflix',
    query: {
      kind: 'providerMixed',
      providerId: WATCH_PROVIDERS.netflix,
      region,
    },
  },
  { label: getGenreName(GENRE_IDS.action), query: { kind: 'genreMovie', genreId: GENRE_IDS.action, region } },
  { label: getGenreName(GENRE_IDS.horror), query: { kind: 'genreMovie', genreId: GENRE_IDS.horror, region } },
  {
    label: getGenreName(GENRE_IDS.animation),
    query: { kind: 'genreMovie', genreId: GENRE_IDS.animation, region },
  },
  { label: t('home.genreTv', { g: getGenreName(GENRE_IDS.drama) }), query: { kind: 'genreTv', genreId: GENRE_IDS.drama, region } },
  { label: t('home.genreTv', { g: getGenreName(GENRE_IDS.crime) }), query: { kind: 'genreTv', genreId: GENRE_IDS.crime, region } },
];

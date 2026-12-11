import { getLanguage } from '@/src/i18n';

/** Common TMDB genre ids used to build home rows. */
export const GENRE_IDS = {
  action: 28,
  comedy: 35,
  horror: 27,
  romance: 10749,
  documentary: 99,
  sciFi: 878,
  animation: 16,
  drama: 18,
  crime: 80,
  thriller: 53,
} as const;

/** Bilingual genre names — the app's two voices, like every other string.
 *  TMDB's own genre lists are localized server-side too (language=ar), but
 *  these LOCAL names feed the home rows / browse chips which are built
 *  client-side, so they carry both languages here. */
const GENRE_NAMES: Record<number, { ar: string; en: string }> = {
  28: { ar: 'أكشن', en: 'Action' },
  12: { ar: 'مغامرة', en: 'Adventure' },
  16: { ar: 'رسوم متحركة', en: 'Animation' },
  35: { ar: 'كوميديا', en: 'Comedy' },
  80: { ar: 'جريمة', en: 'Crime' },
  99: { ar: 'وثائقي', en: 'Documentary' },
  18: { ar: 'دراما', en: 'Drama' },
  10751: { ar: 'عائلي', en: 'Family' },
  14: { ar: 'خيال', en: 'Fantasy' },
  36: { ar: 'تاريخي', en: 'History' },
  27: { ar: 'رعب', en: 'Horror' },
  10402: { ar: 'موسيقى', en: 'Music' },
  9648: { ar: 'غموض', en: 'Mystery' },
  10749: { ar: 'رومانسي', en: 'Romance' },
  878: { ar: 'خيال علمي', en: 'Science Fiction' },
  53: { ar: 'إثارة', en: 'Thriller' },
  10752: { ar: 'حرب', en: 'War' },
  37: { ar: 'غربي', en: 'Western' },
  10759: { ar: 'أكشن ومغامرة', en: 'Action & Adventure' },
  10762: { ar: 'أطفال', en: 'Kids' },
  10763: { ar: 'أخبار', en: 'News' },
  10764: { ar: 'برامج واقعية', en: 'Reality' },
  10765: { ar: 'خيال علمي وفانتازيا', en: 'Sci-Fi & Fantasy' },
  10766: { ar: 'دراما يومية', en: 'Soap' },
  10767: { ar: 'حواريات', en: 'Talk' },
  10768: { ar: 'حرب وسياسة', en: 'War & Politics' },
  10770: { ar: 'فيلم تلفزيوني', en: 'TV Movie' },
};

/** Genre name in the CURRENT app language ('' when unknown). */
export const getGenreName = (id: number): string =>
  GENRE_NAMES[id]?.[getLanguage()] ?? '';

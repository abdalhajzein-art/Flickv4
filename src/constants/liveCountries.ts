/**
 * The Live TV tab's country list (v4.6.0).
 *
 * The channel INDEX is fetched per country from iptv-org (see
 * `LiveTVService`), but the country PICKER itself is bundled: instant
 * on first open, no network dependency, and — most importantly — every
 * country name exists in BOTH app languages (the upstream API is
 * English-only). Arab countries lead the list (the app's audience),
 * then the majors, then everything else stays reachable by fetch if a
 * user lands on an unlisted playlist via search.
 */

export interface LiveCountry {
  /** iptv-org / ISO 3166-1 alpha-2 code — also the playlist file name. */
  code: string;
  ar: string;
  en: string;
}

/** Order matters: Arabic countries first (the audience), then the majors. */
export const LIVE_COUNTRIES: readonly LiveCountry[] = [
  { code: 'sa', ar: 'السعودية', en: 'Saudi Arabia' },
  { code: 'ae', ar: 'الإمارات', en: 'UAE' },
  { code: 'eg', ar: 'مصر', en: 'Egypt' },
  { code: 'sy', ar: 'سوريا', en: 'Syria' },
  { code: 'lb', ar: 'لبنان', en: 'Lebanon' },
  { code: 'jo', ar: 'الأردن', en: 'Jordan' },
  { code: 'ps', ar: 'فلسطين', en: 'Palestine' },
  { code: 'iq', ar: 'العراق', en: 'Iraq' },
  { code: 'kw', ar: 'الكويت', en: 'Kuwait' },
  { code: 'qa', ar: 'قطر', en: 'Qatar' },
  { code: 'bh', ar: 'البحرين', en: 'Bahrain' },
  { code: 'om', ar: 'عُمان', en: 'Oman' },
  { code: 'ye', ar: 'اليمن', en: 'Yemen' },
  { code: 'ly', ar: 'ليبيا', en: 'Libya' },
  { code: 'sd', ar: 'السودان', en: 'Sudan' },
  { code: 'dz', ar: 'الجزائر', en: 'Algeria' },
  { code: 'ma', ar: 'المغرب', en: 'Morocco' },
  { code: 'tn', ar: 'تونس', en: 'Tunisia' },
  { code: 'mr', ar: 'موريتانيا', en: 'Mauritania' },
  { code: 'so', ar: 'الصومال', en: 'Somalia' },
  { code: 'us', ar: 'أمريكا', en: 'United States' },
  { code: 'gb', ar: 'بريطانيا', en: 'United Kingdom' },
  { code: 'fr', ar: 'فرنسا', en: 'France' },
  { code: 'de', ar: 'ألمانيا', en: 'Germany' },
  { code: 'it', ar: 'إيطاليا', en: 'Italy' },
  { code: 'es', ar: 'إسبانيا', en: 'Spain' },
  { code: 'tr', ar: 'تركيا', en: 'Turkey' },
  { code: 'ru', ar: 'روسيا', en: 'Russia' },
  { code: 'ir', ar: 'إيران', en: 'Iran' },
  { code: 'in', ar: 'الهند', en: 'India' },
  { code: 'pk', ar: 'باكستان', en: 'Pakistan' },
  { code: 'cn', ar: 'الصين', en: 'China' },
  { code: 'jp', ar: 'اليابان', en: 'Japan' },
  { code: 'kr', ar: 'كوريا الجنوبية', en: 'South Korea' },
  { code: 'id', ar: 'إندونيسيا', en: 'Indonesia' },
  { code: 'my', ar: 'ماليزيا', en: 'Malaysia' },
  { code: 'th', ar: 'تايلاند', en: 'Thailand' },
  { code: 'vn', ar: 'فيتنام', en: 'Vietnam' },
  { code: 'ph', ar: 'الفلبين', en: 'Philippines' },
  { code: 'au', ar: 'أستراليا', en: 'Australia' },
  { code: 'nz', ar: 'نيوزيلندا', en: 'New Zealand' },
  { code: 'ca', ar: 'كندا', en: 'Canada' },
  { code: 'mx', ar: 'المكسيك', en: 'Mexico' },
  { code: 'br', ar: 'البرازيل', en: 'Brazil' },
  { code: 'ar', ar: 'الأرجنتين', en: 'Argentina' },
  { code: 'ng', ar: 'نيجيريا', en: 'Nigeria' },
  { code: 'za', ar: 'جنوب أفريقيا', en: 'South Africa' },
  { code: 'ke', ar: 'كينيا', en: 'Kenya' },
  { code: 'et', ar: 'إثيوبيا', en: 'Ethiopia' },
  { code: 'gr', ar: 'اليونان', en: 'Greece' },
  { code: 'nl', ar: 'هولندا', en: 'Netherlands' },
  { code: 'be', ar: 'بلجيكا', en: 'Belgium' },
  { code: 'se', ar: 'السويد', en: 'Sweden' },
  { code: 'pl', ar: 'بولندا', en: 'Poland' },
  { code: 'ua', ar: 'أوكرانيا', en: 'Ukraine' },
  { code: 'pt', ar: 'البرتغال', en: 'Portugal' },
  { code: 'rs', ar: 'صربيا', en: 'Serbia' },
  { code: 'bg', ar: 'بلغاريا', en: 'Bulgaria' },
  { code: 'ro', ar: 'رومانيا', en: 'Romania' },
  { code: 'hu', ar: 'هنغاريا', en: 'Hungary' },
  { code: 'at', ar: 'النمسا', en: 'Austria' },
  { code: 'ch', ar: 'سويسرا', en: 'Switzerland' },
  { code: 'az', ar: 'أذربيجان', en: 'Azerbaijan' },
  { code: 'kz', ar: 'كازاخستان', en: 'Kazakhstan' },
  { code: 'af', ar: 'أفغانستان', en: 'Afghanistan' },
];

/** Default country: the first open of the TV tab lands here. */
export const LIVE_DEFAULT_COUNTRY = 'sa';

/** A country entry's bilingual label for the app's current language. */
export const liveCountryName = (
  country: LiveCountry,
  lang: 'ar' | 'en',
): string => (lang === 'ar' ? country.ar : country.en);

/** Find a bundled entry by its playlist code (case-insensitive). */
export const findLiveCountry = (
  code: string,
): LiveCountry | null =>
  LIVE_COUNTRIES.find((c) => c.code === code.trim().toLowerCase()) ?? null;

/** Valid iptv-org playlist code (defensive before it becomes a URL). */
export const isValidCountryCode = (code: string): boolean =>
  /^[a-z]{2}$/.test(code.trim().toLowerCase());

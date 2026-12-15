/**
 * The Live TV tab's satellite bouquets (v4.6.2).
 *
 * The field request: «الا نستطيع ان يكون البحث على حسب القمر والدول؟
 * مثلا نيلسات ودوله عرب سات ودوله هوتبيرد ودوله» — browse the way a
 * satellite dish owner thinks: pick the SATELLITE, then the country.
 *
 * The channel index itself (iptv-org) carries no satellite metadata — it
 * is an internet-stream catalogue. So a satellite here is the FTA-footprint
 * metaphor it names on the roof: the bouquet a dish pointed at that
 * satellite actually receives, expressed as the countries whose channels
 * broadcast on it. Implementation stays trivial by design:
 *
 *  • every country code is one of `LIVE_COUNTRIES`' codes — the tier-2
 *    chips reuse the same bilingual names, and each country grid is the
 *    SAME `loadCountryChannels` fetch the tab already serves (cached the
 *    same way, one tap deeper). Zero new network code.
 *  • a satellite's own row («كل دول القمر») is the merged view of its
 *    countries' playlists (see `loadSatelliteChannels`) — the "whole
 *    bouquet" scan.
 *
 * Order matters inside each bouquet: the audience's countries lead.
 */

import type { LiveCountry } from '@/src/constants/liveCountries';
import { LIVE_COUNTRIES } from '@/src/constants/liveCountries';

export interface LiveSatellite {
  /** Stable id, used in row keys ('sat:nilesat'). */
  code: string;
  ar: string;
  en: string;
  /** The bouquet: iptv-org playlist codes, audience-first order. */
  countries: readonly string[];
}

/** Order matters: the audience's satellites lead. */
export const LIVE_SATELLITES: readonly LiveSatellite[] = [
  {
    // 7°W — the pan-Arab beam over North Africa + the Levant + the Gulf.
    code: 'nilesat',
    ar: 'نيل سات',
    en: 'Nilesat',
    countries: [
      'sa', 'eg', 'ae', 'qa', 'kw', 'bh', 'om', 'ye',
      'jo', 'ps', 'iq', 'sy', 'lb', 'ly', 'sd', 'dz', 'ma', 'tn', 'mr',
    ],
  },
  {
    // Badr/26°E — the Gulf-centric pan-Arab beam.
    code: 'arabsat',
    ar: 'عرب سات',
    en: 'Arabsat',
    countries: [
      'sa', 'ae', 'qa', 'kw', 'bh', 'om', 'ye', 'iq',
      'jo', 'ps', 'eg', 'sd', 'sy', 'lb', 'ly', 'dz', 'ma', 'tn', 'mr', 'so',
    ],
  },
  {
    // 13°E — Europe's core beam + the big Arabic diaspora bouquet
    // (MBC, Al Jazeera, Rotana… broadcast here too).
    code: 'hotbird',
    ar: 'هوت بيرد',
    en: 'Hotbird',
    countries: [
      'sa', 'eg', 'ae', 'lb', 'sy',
      'it', 'fr', 'de', 'gb', 'es', 'tr', 'gr', 'nl', 'be', 'at', 'ch',
      'pt', 'pl', 'rs', 'bg', 'ro', 'hu', 'ua', 'az',
    ],
  },
  {
    // 19.2°E — the Western-Europe beam (German/French core).
    code: 'astra',
    ar: 'أسترا',
    en: 'Astra',
    countries: [
      'de', 'fr', 'at', 'ch', 'nl', 'be', 'es', 'it', 'gb', 'pl', 'pt',
    ],
  },
  {
    // 42°E — the Turkish beam (+ its European diaspora channels).
    code: 'turksat',
    ar: 'ترك سات',
    en: 'Türksat',
    countries: ['tr', 'az', 'de'],
  },
];

/** Default satellite: the first open of the TV tab lands in its bouquet. */
export const LIVE_DEFAULT_SATELLITE = 'nilesat';

/** A satellite entry's bilingual label for the app's current language. */
export const liveSatelliteName = (
  satellite: LiveSatellite,
  lang: 'ar' | 'en',
): string => (lang === 'ar' ? satellite.ar : satellite.en);

/** Find a bundled satellite by its code (case-insensitive). */
export const findLiveSatellite = (code: string): LiveSatellite | null =>
  LIVE_SATELLITES.find((s) => s.code === code.trim().toLowerCase()) ?? null;

/** The satellite a country code is bundled under, if any (first match). */
export const satelliteOfCountry = (code: string): LiveSatellite | null => {
  const country = code.trim().toLowerCase();
  return (
    LIVE_SATELLITES.find((s) => s.countries.includes(country)) ?? null
  );
};

/**
 * Defensive self-check used by the offline regression gate: every
 * bouquet country must exist in the bundled country list (a typo'd code
 * would render an empty chip that fetches a 404 playlist).
 */
export const liveSatelliteUnknownCountries = (): string[] => {
  const known = new Set(LIVE_COUNTRIES.map((c: LiveCountry) => c.code));
  const unknown = new Set<string>();
  for (const sat of LIVE_SATELLITES) {
    for (const code of sat.countries) {
      if (!known.has(code)) unknown.add(`${sat.code}:${code}`);
    }
  }
  return [...unknown];
};

/**
 * v4.6.2 OFFLINE REGRESSION — satellite bouquets + the live quality law.
 *
 * The field reports this gate pins:
 *
 *   1. «الا نستطيع ان يكون البحث على حسب القمر والدول؟ مثلا نيلسات
 *      ودوله عرب سات ودوله هوتبيرد ودوله» — the satellite bouquets are
 *      a pure CONSTANT layer over the same country playlists: every
 *      bouquet code must exist in the bundled country list, and a
 *      bouquet row is the MERGED, deduped, alphabetized union of its
 *      countries' playlists — one dead country playlist must not sink
 *      the bouquet, a total failure must reject honestly, and the
 *      per-country caches keep a bouquet↔country round trip fetch-free.
 *   2. «لازم القنوات اصلا تبدأ بالجودة الوسطية 480 افتراضيا» — the
 *      live default tier is 480p and the tier→variant mapping is the
 *      closest rung at-or-below (the closest-to-468p in the reported
 *      ladder), falling back to the LOWEST rung, with auto staying null
 *      (master ABR).
 *   3. The funnel's pin-grace revert is PlayerCore's (not testable
 *      offline), but its INPUT — the tier mapping above and the 20s
 *      grace window's shape (a manual pick stamp vs. a cold failure) —
 *      is pinned by proxy through the pick function's contract.
 */

// The repo's standard Node harness dance: AsyncStorage must be shimmed
// BEFORE any provider module (LiveTVService) is required.
const asStore = new Map<string, string>();
const asShim = {
  getItem: async (k: string) => asStore.get(k) ?? null,
  setItem: async (k: string, v: string) => void asStore.set(k, v),
  removeItem: async (k: string) => void asStore.delete(k),
};
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asShim,
} as unknown as (typeof require.cache)[string];

// protocol.ts → i18n → react-native. RN's Flow-typed index.js cannot be
// loaded by Node; the same property-multiplying stub keeps the import
// graph loadable (the v4.5.0 harness dance — needed here too because
// useVideoQuality imports i18n for getQualityLabel).
const rnPath = require.resolve('react-native');
require.cache[rnPath] = {
  id: rnPath,
  filename: rnPath,
  loaded: true,
  exports: new Proxy(
    {},
    {
      get: () => () => ({
        addEventListener: () => ({ remove: () => {} }),
        removeEventListener: () => {},
      }),
    },
  ),
} as unknown as (typeof require.cache)[string];

let failures = 0;
let checks = 0;
const ok = (label: string, cond: unknown): void => {
  checks += 1;
  if (cond) console.log(`  ✓ ${label}`);
  else {
    failures += 1;
    console.log(`  ✗ ${label}`);
  }
};

// ------------------------------------------------------------ iptv stubs

const SA_PLAYLIST = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="AlEkhbariya.sa@SD" tvg-logo="https://i.imgur.com/ekh.png" group-title="News",Al Ekhbariya (1080p)',
  'https://ekh.example.com/smil:x.smil/chunklist.m3u8',
].join('\n');

const EG_PLAYLIST = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="MBCMasr.eg@SD" tvg-logo="https://i.imgur.com/masr.png" group-title="General",MBC Masr (1080p)',
  'https://masr.example.com/live/index.m3u8',
].join('\n');

const AE_PLAYLIST = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="MBC1.ae@SD" tvg-logo="https://i.imgur.com/CiA3plN.png" group-title="General",MBC 1 (1080p)',
  'https://shd-gcp-live.example.net/live/bitmovin-mbc-1/index.m3u8',
].join('\n');

let countryFetches: Record<string, number> = {};
const countFetch = (url: string): void => {
  countryFetches[url] = (countryFetches[url] ?? 0) + 1;
};
globalThis.fetch = (async (input: unknown) => {
  const url = String(input);
  if (url.endsWith('/sa.m3u')) {
    countFetch(url);
    return new Response(SA_PLAYLIST, { status: 200 });
  }
  if (url.endsWith('/eg.m3u')) {
    countFetch(url);
    return new Response(EG_PLAYLIST, { status: 200 });
  }
  if (url.endsWith('/ae.m3u')) {
    countFetch(url);
    return new Response(AE_PLAYLIST, { status: 200 });
  }
  // Every other nilesat member is "dead" (404) on purpose: the bouquet
  // must survive its dead countries.
  if (url.includes('/countries/')) {
    countFetch(url);
    return new Response('', { status: 404 });
  }
  return new Response('', { status: 404 });
}) as typeof fetch;

// --------------------------------------------------------------- imports

const {
  LIVE_SATELLITES,
  LIVE_DEFAULT_SATELLITE,
  findLiveSatellite,
  liveSatelliteName,
  satelliteOfCountry,
  liveSatelliteUnknownCountries,
} = require('../src/constants/liveSatellites');
const { LIVE_COUNTRIES, LIVE_DEFAULT_COUNTRY } = require(
  '../src/constants/liveCountries',
);
const {
  loadCountryChannels,
  loadSatelliteChannels,
  clearSatelliteCache,
} = require('../src/services/LiveTVService');
const {
  DEFAULT_LIVE_PREFERENCE,
  QUALITY_PREFERENCES,
  pickVariantForPreference,
} = require('../src/hooks/useVideoQuality');

// The ladder from the field screenshot (MBC 1): 468p — not 480p — is
// the real mid rung the default must land on.
const ladder = [
  { uri: 'v/1080', width: 1920, height: 1080, bandwidth: 3_200_000, label: '1080p' },
  { uri: 'v/720', width: 1280, height: 720, bandwidth: 2_400_000, label: '720p' },
  { uri: 'v/576', width: 1024, height: 576, bandwidth: 1_700_000, label: '576p' },
  { uri: 'v/468', width: 832, height: 468, bandwidth: 1_200_000, label: '468p' },
  { uri: 'v/360', width: 640, height: 360, bandwidth: 865_000, label: '360p' },
  { uri: 'v/288', width: 512, height: 288, bandwidth: 678_000, label: '288p' },
];

const run = async (): Promise<void> => {
  console.log('\n1) the bouquets — constants sanity');
  {
    ok('five satellites bundle (nilesat/arabsat/hotbird/astra/turksat)',
      LIVE_SATELLITES.length === 5 &&
        ['nilesat', 'arabsat', 'hotbird', 'astra', 'turksat'].every((code) =>
          LIVE_SATELLITES.some(
            (s: { code: string }) => s.code === code,
          ),
        ));
    ok('every bouquet country exists in the bundled country list',
      liveSatelliteUnknownCountries().length === 0);
    const nilesat = findLiveSatellite('nilesat');
    ok('nilesat carries the Arab beam (sa, eg, lb, sy, ma…)',
      !!nilesat &&
        ['sa', 'eg', 'lb', 'sy', 'ma'].every((c) =>
          nilesat!.countries.includes(c),
        ));
    ok('hotbird carries the European beam (it, fr, de, gb…)',
      findLiveSatellite('hotbird')!.countries.includes('it') &&
        findLiveSatellite('hotbird')!.countries.includes('gb'));
    ok('findLiveSatellite is case-insensitive',
      findLiveSatellite('NILESAT')?.code === 'nilesat');
    ok('findLiveSatellite rejects the unknown',
      findLiveSatellite('mars') === null);
    ok('bilingual names exist for every satellite',
      LIVE_SATELLITES.every(
        (s: { ar: string; en: string }) =>
          s.ar.length > 0 && s.en.length > 0,
      ));
    ok('liveSatelliteName flips with the language',
      liveSatelliteName(findLiveSatellite('nilesat')!, 'ar') === 'نيل سات' &&
        liveSatelliteName(findLiveSatellite('nilesat')!, 'en') === 'Nilesat');
    ok('the default satellite exists', !!findLiveSatellite(LIVE_DEFAULT_SATELLITE));
    // The first open of the tab lands on the default country INSIDE the
    // default satellite's bouquet — the sub-row highlights it.
    ok(
      'the default country lives in the default satellite bouquet',
      findLiveSatellite(LIVE_DEFAULT_SATELLITE)!.countries.includes(
        LIVE_DEFAULT_COUNTRY,
      ),
    );
    ok('satelliteOfCountry: sa → nilesat (first match)',
      satelliteOfCountry('sa')?.code === 'nilesat');
    ok('satelliteOfCountry: it → hotbird',
      satelliteOfCountry('it')?.code === 'hotbird');
    ok('satelliteOfCountry: in → null (outside every bouquet)',
      satelliteOfCountry('in') === null);
  }

  console.log('\n2) the bouquet row — merged, dead-tolerant, cached');
  {
    countryFetches = {};
    const nilesat = findLiveSatellite('nilesat')!;
    const merged = await loadSatelliteChannels(nilesat);
    // sa + eg + ae answer; every other nilesat member 404s. The three
    // live playlists carry exactly 3 channels total (no shared ids).
    ok('the merged bouquet carries every live member channel',
      merged.length === 3);
    ok('the bouquet is alphabetized',
      merged[0].name === 'Al Ekhbariya (1080p)');
    ok(
      'every LIVE bouquet member was fetched exactly once (dedup + memory cache)',
      ['sa', 'eg', 'ae'].every(
        (code) =>
          countryFetches[
            `https://iptv-org.github.io/iptv/countries/${code}.m3u`
          ] === 1,
      ),
    );
    ok('the dead countries did not sink the bouquet', merged.length > 0);

    // A country row inside the bouquet is the SAME cache the merge used:
    // zero new fetches.
    const saBefore = countryFetches[
      'https://iptv-org.github.io/iptv/countries/sa.m3u'
    ];
    await loadCountryChannels('sa');
    ok(
      'a country row after its bouquet is fetch-free (shared cache)',
      countryFetches[
        'https://iptv-org.github.io/iptv/countries/sa.m3u'
      ] === saBefore,
    );

    // The bouquet round trip: clear the satellite → every member's disk
    // cache is gone → the next bouquet load refetches the live ones.
    await clearSatelliteCache(nilesat);
    const after = await loadSatelliteChannels(nilesat);
    ok('the reloaded bouquet still merges to the same channels',
      after.length === 3);

    // Total failure: a satellite whose every member is dead rejects.
    const deadSat = {
      code: 'dead',
      ar: 'ميت',
      en: 'Dead',
      countries: ['fr', 'gb'],
    };
    let rejected = false;
    try {
      await loadSatelliteChannels(deadSat);
    } catch {
      rejected = true;
    }
    ok('a fully dead bouquet rejects (the honest retry state)', rejected);
  }

  console.log('\n3) the live quality law — start at the mid rung');
  {
    ok('the LIVE default tier is 480p (not the VOD auto default)',
      DEFAULT_LIVE_PREFERENCE === '480p');
    ok('480p lands on the 468p rung of the field ladder',
      pickVariantForPreference('480p', ladder)?.height === 468);
    ok('480p on a 720p-only ladder falls back to the lowest rung',
      pickVariantForPreference('480p', [ladder[1]])?.height === 720);
    ok('auto keeps the master ABR (null pin)',
      pickVariantForPreference('auto', ladder) === null);
    ok('an empty ladder pins nothing',
      pickVariantForPreference('480p', []) === null);
    ok('720p picks the 720p rung',
      pickVariantForPreference('720p', ladder)?.height === 720);
    ok(
      '1080p picks the 1080p rung (the user can raise it)',
      pickVariantForPreference('1080p', ladder)?.height === 1080,
    );
    ok('360p picks the 360p rung',
      pickVariantForPreference('360p', ladder)?.height === 360);
    ok('every tier is mapped by the exported preference list',
      ['auto', '1080p', '720p', '480p', '360p'].every(
        (value) =>
          QUALITY_PREFERENCES.some(
            (p: { value: string }) => p.value === value,
          ),
      ),
    );
  }

  console.log('');
  if (failures > 0) {
    console.log(`FAILED — ${failures}/${checks} checks red`);
    process.exit(1);
  }
  console.log(`ALL GREEN — ${checks}/${checks} checks passed`);
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});

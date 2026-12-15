/**
 * v4.6.3 OFFLINE REGRESSION — the honest live broadcast.
 *
 * The field report this gate pins:
 *
 *   «كل المحطات من اي دولة كانت، تعمل لمدة تقريبا ١٠ ثواني وبعدها تعاد
 *    من البداية و هكذا … نفس المقطع العشر ثواني تقريبا، يلي كان شغال
 *    من ساعة» — every channel replayed the SAME ~10s clip from an hour
 *    ago. Root cause: react-native-video's `cacheSizeMB` installs a
 *    CacheDataSource over the whole HLS pipeline (playlists included);
 *    a live media playlist gets cached once and then served FROZEN
 *    forever. The fix: live sources carry `cacheSizeMB: 0`.
 *
 * Also pinned:
 *   • the 480p live default tier law (carried over from v4.6.2) — the
 *     closest rung at-or-below, lowest-rung fallback, auto = null;
 *   • the index dedupe (v4.6.3) — a hash-id row whose normalized name
 *     matches a tvg-id row merges into it (one card per station), while
 *     two tvg-id rows with the same name are NEVER merged;
 *   • satellites are GONE (v4.6.2's bouquets removed in v4.6.3) — the
 *     service exposes only the country + global lanes.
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
// loaded by Node; the property-multiplying stub keeps the import graph
// loadable (the v4.5.0 harness dance — needed here too because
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
  if (url.includes('/countries/')) {
    countFetch(url);
    return new Response('', { status: 404 });
  }
  return new Response('', { status: 404 });
}) as typeof fetch;

// --------------------------------------------------------------- imports

const {
  parseIptvPlaylist,
  parseGlobalPlaylist,
  mergeDuplicateRows,
} = require('../src/services/livePlaylist');
const { loadCountryChannels, resolveLiveChannel } = require(
  '../src/services/LiveTVService',
);
const {
  DEFAULT_LIVE_PREFERENCE,
  QUALITY_PREFERENCES,
  pickVariantForPreference,
} = require('../src/hooks/useVideoQuality');
const {
  toAndroidBufferConfig,
} = require('../src/utils/playerBufferConfig');
const service = require('../src/services/LiveTVService');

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
  console.log('\n1) the live cache law — a live playlist never rides the cache');
  {
    const vod = toAndroidBufferConfig(30);
    const live = toAndroidBufferConfig(30, true);
    ok('VOD keeps the 200 MB disk cache', vod.cacheSizeMB === 200);
    ok('LIVE strips the disk cache (cacheSizeMB 0 — plain HTTP)',
      live.cacheSizeMB === 0);
    ok('the load-control numbers are identical (no buffering regression)',
      live.minBufferMs === vod.minBufferMs &&
        live.maxBufferMs === vod.maxBufferMs &&
        live.bufferForPlaybackMs === vod.bufferForPlaybackMs &&
        live.bufferForPlaybackAfterRebufferMs ===
          vod.bufferForPlaybackAfterRebufferMs);
    ok('the cache default stays VOD-shaped', toAndroidBufferConfig(10).cacheSizeMB === 200);
  }

  console.log('\n2) the live quality law — start at the mid rung');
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

  console.log('\n3) the index dedupe — one card per station');
  {
    // The same station twice: a tvg-id row + a hash-id row whose name
    // differs only by the quality tag.
    const dupPlaylist = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="MBC1.ae@SD" tvg-logo="https://i.imgur.com/CiA3plN.png" group-title="General",MBC 1 (1080p)',
      'https://mbc.example.com/live/master.m3u8',
      '#EXTINF:-1 tvg-logo="https://i.imgur.com/other.png" group-title="General",MBC 1 (576p)',
      'https://mbc-2.example.com/live/master.m3u8',
    ].join('\n');
    const parsed = parseIptvPlaylist(dupPlaylist, 'ae');
    ok('a hash-id duplicate merges into the tvg-id row (one card)',
      parsed.length === 1);
    ok('the merged card keeps the tvg-id identity',
      parsed[0]?.id === 'MBC1.ae@SD');
    ok('both feeds survive the merge as failover rungs',
      parsed[0]?.feeds.length === 2);
    ok(
      'the merged feeds are the right URLs',
      parsed[0]?.feeds[0]?.url === 'https://mbc.example.com/live/master.m3u8' &&
        parsed[0]?.feeds[1]?.url === 'https://mbc-2.example.com/live/master.m3u8',
    );

    // Two DIFFERENT tvg-id stations sharing a display name stay apart.
    const twoStations = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="Prime.sy@HD" tvg-logo="https://x.test/p.png" group-title="General",Prime (Syria) (1080p)',
      'https://prime-sy.example.com/live/index.m3u8',
      '#EXTINF:-1 tvg-id="Prime.ps@HD" tvg-logo="https://x.test/q.png" group-title="General",Prime (Syria) (720p)',
      'https://prime-ps.example.com/live/index.m3u8',
    ].join('\n');
    const both = parseIptvPlaylist(twoStations, 'sy');
    ok('two tvg-id rows with the same name are NEVER merged',
      both.length === 2);

    // The merge also applies to the global index lane.
    const globalParsed = parseGlobalPlaylist(dupPlaylist);
    ok('the global lane dedupes too',
      globalParsed.length === 1 && globalParsed[0]?.id === 'MBC1.ae@SD');

    // mergeDuplicateRows is stable on an already-clean list.
    const clean = parseIptvPlaylist(SA_PLAYLIST, 'sa');
    ok('a clean playlist passes through unchanged',
      clean.length === 1 && clean[0]?.id === 'AlEkhbariya.sa@SD');
    ok('mergeDuplicateRows is idempotent on a merged list',
      mergeDuplicateRows([...parsed]).length === 1);
  }

  console.log('\n4) the service surface — countries + global, no satellites');
  {
    ok('loadSatelliteChannels is gone', typeof service.loadSatelliteChannels === 'undefined');
    ok('clearSatelliteCache is gone', typeof service.clearSatelliteCache === 'undefined');
    ok('the country lane still works (fetch + parse + cache)',
      (await loadCountryChannels('sa')).length === 1);
    ok(
      'a repeat country load is fetch-free (the 24h cache)',
      countryFetches['https://iptv-org.github.io/iptv/countries/sa.m3u'] === 1,
    );
    const resolved = await resolveLiveChannel('AlEkhbariya.sa@SD', 'sa');
    ok('a channel identity still resolves to its feed',
      resolved?.feeds[0]?.url ===
        'https://ekh.example.com/smil:x.smil/chunklist.m3u8');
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

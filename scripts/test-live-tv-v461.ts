/**
 * v4.6.1 OFFLINE REGRESSION — the global-index TV fixes.
 *
 * The field reports this gate pins:
 *
 *   1. «قنوات شهيرة ما بتنوجد» — the country playlists are FILTERED
 *      SUBSETS of iptv-org's index: MBC 1 lives in the UAE playlist,
 *      MBC Max ONLY in the global index. The «الكل» row and the
 *      resolver both read the global index now.
 *   2. «مابعرف شو دولتها ف بكون عم ابحث بالتبويب الغلط» — a channel
 *      carries its OWN country (derived from its tvg-id), so the global
 *      row finds it wherever it lives.
 *   3. «اذا فشلت القناة بيرجع بيعمل بحث بلا جدى» — feeds that fail on
 *      THIS device are remembered (TTL'd) and ordered LAST, so the
 *      failover walk stops trying corpses first; the funnel's terminal
 *      error law is PlayerCore's (not testable offline), but its
 *      ORDERING primitives are pinned here.
 *   4. Global channels with no valid country code ('' — hash-id rows)
 *      must still be playable and room-able: the identity carries no
 *      country param and the resolver goes straight to the global index.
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
// graph loadable (the v4.5.0 harness dance).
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

/** A realistic sa.m3u slice: MBC Max is deliberately ABSENT (it is not
 *  in the real sa.m3u either — that's the exact field bug). */
const SA_PLAYLIST = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="MBCMood.sa@HD" tvg-logo="https://i.imgur.com/mood.png" group-title="Music",MBC Mood (1080p)',
  'https://mbcmood.example.com/live/index.m3u8',
  '#EXTINF:-1 tvg-id="AlEkhbariya.sa@SD" tvg-logo="https://i.imgur.com/ekh.png" group-title="News",Al Ekhbariya (1080p)',
  'https://ekh.example.com/smil:x.smil/chunklist.m3u8',
].join('\n');

/** A realistic index.m3u slice: the famous channels, one under a
 *  different country than the user expects, one that exists ONLY here,
 *  and one hash-id row (no tvg-id → no country). */
const GLOBAL_PLAYLIST = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="MBC1.ae@SD" tvg-logo="https://i.imgur.com/CiA3plN.png" group-title="General",MBC 1 (1080p)',
  'https://shd-gcp-live.example.net/live/bitmovin-mbc-1/index.m3u8',
  '#EXTINF:-1 tvg-id="MBC1.ae@SD" tvg-logo="https://i.imgur.com/CiA3plN.png" group-title="General",MBC 1 (720p)',
  'https://mbc1-alt.example.net/720/playlist.m3u8',
  '#EXTINF:-1 tvg-id="MBC3.ae@SD" tvg-logo="https://i.imgur.com/4FXiyjn.png" group-title="Kids",MBC 3 (1080p)',
  'http://edge01.cdn.example.net/live/ar/sa/mbc/mbc_3/index.m3u8',
  '#EXTINF:-1 tvg-id="MBCMax.sa@SD" tvg-logo="https://i.imgur.com/A02CptP.png" group-title="Movies",MBC Max (1080p)',
  'http://edge01.cdn.example.net/live/ar/sa/mbc/mbc_max/index.m3u8',
  '#EXTINF:-1 tvg-id="AlJazeera.qa@Arabic" tvg-logo="https://i.imgur.com/7bRVpnu.png" group-title="News",Al Jazeera (1080p)',
  'https://live-hls-apps-aja.example.net/AJA/01.m3u8',
  '#EXTINF:-1 tvg-logo="https://i.imgur.com/noid.png" group-title="Music",قناة بلا هوية',
  'https://shaabi.example.net/hls/stream.m3u8',
].join('\n');

let countryFetches = 0;
let globalFetches = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown) => {
  const url = String(input);
  if (url.includes('iptv-org.github.io/iptv/index.m3u')) {
    globalFetches += 1;
    return new Response(GLOBAL_PLAYLIST, {
      status: 200,
      headers: { 'content-type': 'application/vnd.apple.mpegurl' },
    });
  }
  if (url.includes('iptv-org.github.io/iptv/countries/sa.m3u')) {
    countryFetches += 1;
    return new Response(SA_PLAYLIST, {
      status: 200,
      headers: { 'content-type': 'application/vnd.apple.mpegurl' },
    });
  }
  if (url.includes('iptv-org.github.io/iptv/countries/ae.m3u')) {
    // The AE playlist carries MBC 1 (as in the real index).
    return new Response(
      [
        '#EXTM3U',
        '#EXTINF:-1 tvg-id="MBC1.ae@SD" tvg-logo="https://i.imgur.com/CiA3plN.png" group-title="General",MBC 1 (1080p)',
        'https://shd-gcp-live.example.net/live/bitmovin-mbc-1/index.m3u8',
      ].join('\n'),
      { status: 200 },
    );
  }
  return new Response('', { status: 404 });
}) as typeof fetch;

// --------------------------------------------------------------- imports

const {
  parseGlobalPlaylist,
  globalCountryOfId,
  filterLiveChannels,
} = require('../src/services/livePlaylist');
const {
  loadCountryChannels,
  loadGlobalChannels,
  clearGlobalCache,
  resolveLiveChannel,
  reportLiveFeedFailure,
  isDeadLiveFeed,
  orderLiveFeeds,
} = require('../src/services/LiveTVService');
const { partyContentFromChannel } = require('../src/party/content');
const {
  liveChannelUri,
  liveChannelField,
  isLiveIdentityUri,
} = require('../src/utils/liveChannelId');

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const run = async (): Promise<void> => {
  console.log('\n1) the global parser — country from the tvg-id');
  {
    const channels = parseGlobalPlaylist(GLOBAL_PLAYLIST);
    ok('5 channels from the slice (two MBC 1 feeds merge)', channels.length === 5);
    const byName = new Map(channels.map((c: { name: string }) => [c.name, c]));
    ok('MBC 1 derives country ae (it lives in the UAE playlist!)',
      byName.get('MBC 1 (1080p)')?.country === 'ae');
    ok('MBC Max derives country sa', byName.get('MBC Max (1080p)')?.country === 'sa');
    ok('Al Jazeera derives country qa',
      byName.get('Al Jazeera (1080p)')?.country === 'qa');
    ok('a hash-id row keeps NO country',
      byName.get('قناة بلا هوية')?.country === '');
    ok('globalCountryOfId: MBC1.ae@SD → ae', globalCountryOfId('MBC1.ae@SD') === 'ae');
    ok('globalCountryOfId: x1a2b3c4 → empty', globalCountryOfId('x1a2b3c4') === '');
    ok('globalCountryOfId: Weird.Ident.abcde → empty (not 2 letters)',
      globalCountryOfId('Weird.Ident.abcde') === '');
    ok('the merged MBC 1 carries both feeds',
      byName.get('MBC 1 (1080p)')?.feeds?.length === 2);
    ok('«mbc» finds MBC 1, MBC 3 and MBC Max in the global list',
      filterLiveChannels(channels, 'mbc').length === 3);
    ok('«al jazeera» finds Al Jazeera in the global list',
      filterLiveChannels(channels, 'al jazeera').length === 1);
  }

  console.log('\n2) the global service — fetch, cache, chunked disk copy');
  {
    globalFetches = 0;
    const channels = await loadGlobalChannels();
    ok('the global load returns the parsed channels', channels.length === 5);
    ok('one network fetch on the first load', globalFetches === 1);
    await loadGlobalChannels();
    ok('the second load is served from memory (no fetch)', globalFetches === 1);
    // The raw text is cached in ~1 MB chunks (AsyncStorage's per-entry
    // limit) — a small stub is one chunk, but the SHAPE must be there.
    ok('the chunk meta row exists on disk',
      asStore.has('flick.live.global.meta.v1'));
    ok('chunk 0 exists on disk', asStore.has('flick.live.global.chunk.0.v1'));
    await clearGlobalCache();
    ok('clearGlobalCache drops the disk copy',
      !asStore.has('flick.live.global.meta.v1') &&
        !asStore.has('flick.live.global.chunk.0.v1'));
    await loadGlobalChannels();
    ok('after clearGlobalCache the index refetches', globalFetches === 2);
  }

  console.log('\n3) resolve — country playlist first, global fallback');
  {
    // The exact field bug: MBC Max is a sa channel that the sa.m3u does
    // NOT list — only the global index has it. (tvg-ids carry their
    // feed suffix: the real id is MBCMax.sa@SD.)
    const max = await resolveLiveChannel('MBCMax.sa@SD', 'sa');
    ok('MBC Max resolves via the GLOBAL fallback (not in sa.m3u)', !!max);
    ok('the resolved MBC Max keeps its sa country', max?.country === 'sa');
    // A channel the country playlist HAS: no global fetch needed.
    const before = globalFetches;
    const mood = await resolveLiveChannel('MBCMood.sa@HD', 'sa');
    ok('MBC Mood resolves from the country playlist', !!mood);
    ok('a country-listed channel does not refetch the global index',
      globalFetches === before);
    // MBC 1 via its own country playlist (ae).
    const mbc1ae = await resolveLiveChannel('MBC1.ae@SD', 'ae');
    ok('MBC 1 resolves from the ae playlist', !!mbc1ae);
    // With NO country at all: straight to the global index.
    const mbc1none = await resolveLiveChannel('MBC1.ae@SD', '');
    ok('an empty country resolves via the global index', !!mbc1none);
    ok('the global MBC 1 carries both feeds (failover order)',
      mbc1none?.feeds.length === 2);
    // A dead row: neither list has it.
    ok('an unknown id resolves to null (honest dead row)',
      (await resolveLiveChannel('Gone.zz@SD', 'sa')) === null);
  }

  console.log('\n4) dead-feed memory — the «بحث بلا جدوى» fix');
  {
    const url = 'https://shd-gcp-live.example.net/live/bitmovin-mbc-1/index.m3u8';
    const altUrl = 'https://mbc1-alt.example.net/720/playlist.m3u8';
    ok('a fresh feed is not dead', !isDeadLiveFeed(url));
    reportLiveFeedFailure(url);
    await tick(); // the persisted write is best-effort async
    ok('a reported feed is dead on this device', isDeadLiveFeed(url));
    ok('the dead list survives to storage', asStore.has('flick.live.deadfeeds.v1'));
    const ordered = orderLiveFeeds([
      { url, referer: 'a' },
      { url: altUrl, referer: 'b' },
    ]);
    ok('orderLiveFeeds walks the LIVE feed first, the corpse last',
      ordered[0].url === altUrl && ordered[1].url === url);
    // And a resolve after the report orders the healthy feed first.
    const resolved = await resolveLiveChannel('MBC1.ae@SD', '');
    ok('the resolver hands back feeds with the dead one LAST',
      resolved?.feeds[0].url === altUrl && resolved?.feeds[1].url === url);
  }

  console.log('\n5) global channels as room content (no country code)');
  {
    // The parsed hash-id channel (its id is derived at parse time).
    const global = await loadGlobalChannels();
    const hashChannel = global.find((c: { name: string }) => c.name === 'قناة بلا هوية');
    ok('the hash-id global channel parsed', !!hashChannel && /^x[0-9a-f]{8}$/.test(hashChannel.id));
    // A hash-id global channel: country '' is valid room content now.
    const content = partyContentFromChannel({
      id: hashChannel.id,
      name: hashChannel.name,
      country: hashChannel.country,
      logo: hashChannel.logo,
    });
    ok('a country-less channel builds party content', content.mediaType === 'channel');
    ok('the channel payload carries the empty country',
      content.channel?.country === '');
    const uri = liveChannelUri({
      channelId: hashChannel.id,
      title: hashChannel.name,
      country: '',
      logo: null,
    });
    ok('the identity builds without a country param',
      isLiveIdentityUri(uri) && liveChannelField(uri, 'country') === null);
    // Host and guests derive the SAME identity from the SAME content.
    const guestCopy = JSON.parse(JSON.stringify(content));
    ok('host and guest identities match',
      liveChannelUri({
        channelId: guestCopy.channel.channelId,
        title: guestCopy.title,
        country: guestCopy.channel.country,
        logo: null,
      }) === uri);
    // The resolver still finds a hash-id channel via the global index.
    const back = await resolveLiveChannel(hashChannel.id, null);
    ok('a country-less identity resolves via the global index',
      back?.name === 'قناة بلا هوية');
    // A non-empty non-2-letter country is still rejected outright.
    let threw = false;
    try {
      partyContentFromChannel({ id: 'x', name: 'x', country: 'saudi' });
    } catch {
      threw = true;
    }
    ok('a malformed country is still rejected', threw);
  }

  globalThis.fetch = realFetch;
  console.log(
    `\n${failures === 0 ? 'ALL GREEN' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
  );
  if (failures > 0) process.exit(1);
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});

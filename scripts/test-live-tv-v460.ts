/**
 * v4.6.0 OFFLINE REGRESSION — the Live TV tab + in-room channel switching.
 *
 * No live IPTV/device call. This gate pins the feature the user asked
 * for — «تبويب جديد تلفزيون… بيختار الشخص الدولة وبيطلعلو القنوات
 * يسحضرها مباشر… نقدر نزامنو ونغير قناة من داخل الغرفة» — on the same
 * v4.3.0 identity law as YouTube: a channel is the tiny
 * `flick-live://channel/<id>` identity, every device resolves its own
 * feed, and the room clock never changes shape.
 *
 *   1. IDENTITY: build/validate/parse round trips, hostile ids rejected.
 *   2. PARSER: a real-shaped iptv-org M3U (referrer pins, geo-blocked
 *      markers, tvg-id-less rows, duplicate feeds) parses to channels.
 *   3. ROOM CONTENT: a channel pick is a first-class `channel`
 *      PartyContent — NOT lobby content, its id in the cache key, the
 *      same source identity derived for host and guests.
 *   4. WIRE RULES: the identity is a legitimate party stream URI, typed
 *      hls, and linkHeaders never stamps playback headers on it.
 *   5. SERVICE: country playlists fetch once + memory cache, resolve
 *      finds the channel's feeds, favorites round-trip storage.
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

// ------------------------------------------------------------ iptv stub

/** A real-shaped Saudi playlist slice: referrer pins, a geo-blocked row,
 *  a tvg-id-less row, two feeds of one channel, odd logo URLs. */
const SA_PLAYLIST = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="MBC1.sa" tvg-logo="https://i.imgur.com/mbc1.png" group-title="General",MBC 1 (1080p)',
  'https://mbc1.example.com/live/index.m3u8',
  '#EXTINF:-1 tvg-id="MBC1.sa" tvg-logo="https://i.imgur.com/mbc1.png" group-title="General",MBC 1 (720p) [Geo-blocked]',
  'https://mbc1-2.example.com/720/playlist.m3u8',
  '#EXTINF:-1 tvg-id="AlEkhbariya.sa" tvg-logo="https://i.imgur.com/ekh.png" group-title="News",Al Ekhbariya',
  '#EXTVLCOPT:http-referrer=https://rotana.net/',
  '#EXTVLCOPT:http-user-agent=ExoPlayer/2.18',
  'https://ekh.example.com/smil:x.smil/chunklist.m3u8',
  '#EXTINF:-1 tvg-logo="https://i.imgur.com/no-id.png" group-title="Music",شعبي بلا هوية',
  'https://shaabi.example.net/hls/stream.m3u8',
  '#EXTINF:-1 tvg-id="AlResalah.sa" tvg-logo="https://rotana.example/risala.png" group-title="Religious",Al Resalah (1080p) [Geo-blocked]',
  '#EXTVLCOPT:http-referrer=https://rotana.net/',
  'https://rotana.hibridcdn.net/rotananet/risala/playlist.m3u8',
  '#EXTINF:-1 tvg-id="SaudiQuran.sa" tvg-logo="https://quran.example/logo.png",Saudi Quran',
  'http://quran.examplelegacy:1935/live/quran/gmswf.m3u8',
].join('\n');

let playlistFetches = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown) => {
  const url = String(input);
  if (url.includes('iptv-org.github.io/iptv/countries/sa.m3u')) {
    playlistFetches += 1;
    return new Response(SA_PLAYLIST, {
      status: 200,
      headers: { 'content-type': 'application/vnd.apple.mpegurl' },
    });
  }
  if (url.includes('iptv-org.github.io/iptv/countries/xx.m3u')) {
    return new Response('not found', { status: 404 });
  }
  return new Response('', { status: 404 });
}) as typeof fetch;

// --------------------------------------------------------------- imports

const {
  liveChannelUri,
  isLiveIdentityUri,
  liveChannelIdOf,
  liveChannelField,
} = require('../src/utils/liveChannelId');
const {
  parseIptvPlaylist,
  filterLiveChannels,
} = require('../src/services/livePlaylist');
const {
  loadCountryChannels,
  resolveLiveChannel,
  clearCountryCache,
  liveNativeLinkFromUri,
  loadLiveFavorites,
  saveLiveFavorites,
  toggleLiveFavorite,
  isLiveFavorite,
} = require('../src/services/LiveTVService');
const {
  LIVE_COUNTRIES,
  LIVE_DEFAULT_COUNTRY,
  findLiveCountry,
} = require('../src/constants/liveCountries');
const {
  partyContentFromChannel,
  isChannelPartyContent,
  partyLiveChannel,
  liveSourceUriFromContent,
} = require('../src/party/content');
const {
  isPartyStreamUri,
  partySourceKind,
  isLobbyContent,
} = require('../src/party/protocol');
const { linkHeaders, inferLinkType } = require('../src/providers/types');
const { roomContentKey } = require('../src/party/roomSourceCache');

const run = async (): Promise<void> => {
  console.log('\n1) identity — flick-live://channel/<id>');
  {
    const uri = liveChannelUri({
      channelId: 'MBC1.sa@SD',
      title: 'MBC 1',
      country: 'sa',
      logo: 'https://i.imgur.com/mbc1.png',
    });
    ok('built with the scheme prefix', uri.startsWith('flick-live://channel/'));
    ok('validates as an identity', isLiveIdentityUri(uri));
    ok('id round-trips through the @ sign', liveChannelIdOf(uri) === 'MBC1.sa@SD');
    ok('title field round-trips', liveChannelField(uri, 'title') === 'MBC 1');
    ok('country field round-trips', liveChannelField(uri, 'country') === 'sa');
    ok('logo field round-trips', liveChannelField(uri, 'logo') === 'https://i.imgur.com/mbc1.png');
    ok('a plain https URL is NOT an identity', !isLiveIdentityUri('https://x.com/a.m3u8'));
    ok('a youtube identity is NOT a live identity', !isLiveIdentityUri('flick-youtube://watch/dQw4w9WgXcQ'));
    ok('a bare scheme is rejected', !isLiveIdentityUri('flick-live://channel/'));
    let threw = false;
    try {
      liveChannelUri({ channelId: 'bad id with spaces', title: 'x', country: 'sa' });
    } catch {
      threw = true;
    }
    ok('a hostile id is rejected at build time', threw);
  }

  console.log('\n2) the iptv-org M3U parser');
  {
    const channels = parseIptvPlaylist(SA_PLAYLIST, 'sa');
    ok('5 channels from the slice', channels.length === 5);
    const mbc1 = channels.find((c: { id: string }) => c.id === 'MBC1.sa');
    ok('MBC 1 exists by tvg-id', !!mbc1);
    ok('MBC 1 carries its logo', mbc1?.logo === 'https://i.imgur.com/mbc1.png');
    ok('two feeds of the same channel merge under one id', mbc1?.feeds.length === 2);
    ok('[Geo-blocked] stripped from the display name', !/\[Geo-blocked\]/i.test(mbc1?.name ?? ''));
    const ekh = channels.find((c: { id: string }) => c.id === 'AlEkhbariya.sa');
    ok('EXTVLCOPT referrer lands on the feed', ekh?.feeds[0]?.referer === 'https://rotana.net/');
    ok('EXTVLCOPT user-agent lands on the feed', ekh?.feeds[0]?.userAgent === 'ExoPlayer/2.18');
    ok('m3u8 URLs flagged HLS', ekh?.feeds[0]?.hls === true);
    const noId = channels.find((c: { name: string }) => c.name === 'شعبي بلا هوية');
    ok('a tvg-id-less row gets the deterministic name-hash id', !!noId && /^x[0-9a-f]{8}$/.test(noId.id));
    ok('country stamped on every channel', channels.every((c: { country: string }) => c.country === 'sa'));
    // The name-hash id is stable (same text+url → same id on every device).
    const again = parseIptvPlaylist(SA_PLAYLIST, 'sa');
    ok('name-hash ids are deterministic across parses',
      again.find((c: { name: string }) => c.name === 'شعبي بلا هوية')?.id === noId?.id);
    ok('search: «mbc1» finds «MBC 1…»', filterLiveChannels(channels, 'mbc1').some((c: { id: string }) => c.id === 'MBC1.sa'));
    ok('search: arabic name matches', filterLiveChannels(channels, 'شعبي').length === 1);
    ok('search: empty query returns everything', filterLiveChannels(channels, '').length === 5);
    ok('parse of a geo-blocked NAME keeps the channel', channels.some((c: { name: string }) => c.name === 'Al Resalah (1080p)'));
  }

  console.log('\n3) channel room content');
  {
    const content = partyContentFromChannel({
      id: 'MBC1.sa',
      name: 'MBC 1',
      country: 'sa',
      logo: 'https://i.imgur.com/mbc1.png',
    });
    ok('mediaType is channel', content.mediaType === 'channel');
    ok('tmdbId 0 (no TMDB identity)', content.tmdbId === 0);
    ok('the logo is the absolute posterPath', content.posterPath === 'https://i.imgur.com/mbc1.png');
    ok('NOT lobby content', !isLobbyContent(content));
    ok('lobby content stays lobby', isLobbyContent({ tmdbId: 0, mediaType: 'movie', title: '' }));
    ok('recognized as channel content', isChannelPartyContent(content));
    const back = partyLiveChannel(content);
    ok('payload round-trips (id)', back?.channelId === 'MBC1.sa');
    ok('payload round-trips (country)', back?.country === 'sa');
    ok('payload falls back to posterPath for the logo',
      partyLiveChannel({ ...content, channel: { channelId: 'MBC1.sa', country: 'sa' } })?.logo === content.posterPath);
    const uri = liveSourceUriFromContent(content);
    ok('derives the flick-live source identity', !!uri && isLiveIdentityUri(uri) && liveChannelIdOf(uri) === 'MBC1.sa');
    // Host and guests derive the SAME identity from the SAME content.
    const guestContent = JSON.parse(JSON.stringify(content));
    ok('host and guest identities match',
      liveSourceUriFromContent(guestContent) === uri);
    let threw = false;
    try {
      partyContentFromChannel({ id: 'x', name: 'x', country: 'saudi' });
    } catch {
      threw = true;
    }
    ok('a bad country code is rejected', threw);
    ok('cache key carries the channel marker',
      roomContentKey(content).includes(':ch:MBC1.sa'));
    ok('two channels never collide on the cache key',
      roomContentKey(content) !==
        roomContentKey(partyContentFromChannel({ id: 'AlEkhbariya.sa', name: 'Al Ekhbariya', country: 'sa' })));
  }

  console.log('\n4) wire rules');
  {
    const uri = liveChannelUri({ channelId: 'MBC1.sa', title: 'MBC 1', country: 'sa' });
    ok('the identity is a legitimate party stream URI', isPartyStreamUri(uri));
    ok('the identity plays as hls', partySourceKind(uri) === 'hls');
    const link = liveNativeLinkFromUri(uri);
    ok('engine link built (type live)', !!link && link.type === 'live');
    ok('engine link url is the identity', link?.url === uri);
    ok('linkHeaders stamps NOTHING on an identity', Object.keys(linkHeaders(link!)).length === 0);
    ok('inferLinkType routes the identity to live', inferLinkType(uri) === 'live');
    ok('liveNativeLinkFromUri rejects foreign URIs', liveNativeLinkFromUri('https://x.com/a.m3u8') === null);
  }

  console.log('\n5) the service (fetch → cache → resolve)');
  {
    playlistFetches = 0;
    const channels = await loadCountryChannels('sa');
    ok('country load returns the parsed channels', channels.length === 5);
    ok('one network fetch for the first load', playlistFetches === 1);
    await loadCountryChannels('sa');
    ok('the second load is served from memory (no fetch)', playlistFetches === 1);
    const channel = await resolveLiveChannel('MBC1.sa', 'sa');
    ok('resolve finds the channel by id', !!channel && channel.name.includes('MBC 1'));
    ok('resolve carries the feed list (failover order)', channel?.feeds.length === 2);
    ok('resolve returns null for a dead row', (await resolveLiveChannel('Gone.sa', 'sa')) === null);
    let rejected = false;
    try {
      await loadCountryChannels('xx');
    } catch {
      rejected = true;
    }
    ok('a 404 playlist rejects (the screen shows the error state)', rejected);
    await clearCountryCache('sa');
    await loadCountryChannels('sa');
    ok('after clearCountryCache the playlist refetches', playlistFetches === 2);

    // Favorites round-trip through the (shimmed) storage.
    ok('favorites start empty', (await loadLiveFavorites()).length === 0);
    const mbc = channels.find((c: { id: string }) => c.id === 'MBC1.sa');
    const favs = toggleLiveFavorite([], mbc);
    ok('toggling adds the channel', favs.length === 1 && isLiveFavorite(favs, 'MBC1.sa'));
    await saveLiveFavorites(favs);
    ok('favorites survive storage round-trip', (await loadLiveFavorites())[0].id === 'MBC1.sa');
    ok('toggling again removes it', toggleLiveFavorite(favs, mbc).length === 0);
  }

  console.log('\n6) the bundled country list');
  {
    const codes = LIVE_COUNTRIES.map((c: { code: string }) => c.code);
    ok('every code is a 2-letter playlist code',
      codes.every((c: string) => /^[a-z]{2}$/.test(c)));
    ok('no duplicate codes', new Set(codes).size === codes.length);
    ok('the Arab league core is present',
      ['sa', 'ae', 'eg', 'sy', 'lb', 'jo', 'ps', 'iq', 'kw', 'qa', 'bh', 'om', 'ye', 'ly', 'sd', 'dz', 'ma', 'tn'].every(
        (code) => codes.includes(code),
      ));
    ok('the majors are present', ['us', 'gb', 'fr', 'tr', 'in'].every((code) => codes.includes(code)));
    ok('the default country exists in the list', !!findLiveCountry(LIVE_DEFAULT_COUNTRY));
    ok('every entry carries BOTH language names',
      LIVE_COUNTRIES.every(
        (c: { ar: string; en: string }) => c.ar.trim().length > 0 && c.en.trim().length > 0,
      ));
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

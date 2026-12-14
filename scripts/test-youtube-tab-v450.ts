/**
 * v4.5.0/v4.5.1 OFFLINE REGRESSION — the YouTube tab + in-room YouTube
 * picks + the field fixes from the first v4.5.0 build.
 *
 * No live YouTube/device call. This gate pins the feature the user asked
 * for — «تبويب خاص بيوتيوب… احتمال حابب شاهد او زامن مع صديق فيديو مختلف
 * او اغنية» + «من داخل الغرفة نبحث و نغير عن طريق تبويبنا الجديد» — with
 * the v4.4.0 law intact: NO WebView anywhere; a discovered video becomes
 * the tiny `flick-youtube://watch/<videoId>` identity that the ONE native
 * player resolves.
 *
 *   1. DISCOVERY: `youtubeDiscover.ts` parses search/related rows from the
 *      HTTP lanes (Innertube /search + the /watch HTML page) and the
 *      suggestion feed answers through the SEARCH engine (YouTube gates
 *      every anonymous trending feed in late 2026: /browse FEtrending →
 *      400, /feed/trending → a personalized EMPTY shell); the NewPipe
 *      native rows map through the same funnel.
 *   2. ROOM CONTENT: a YouTube pick is a first-class `youtube`
 *      PartyContent — NOT lobby content, with its videoId in the cache
 *      key (two different videos must never collide), and it derives the
 *      SAME source identity for host and guests.
 *   3. WIRING: the tab, the in-room picker's YouTube mode (its FlatLists
 *      keyed apart — the numColumns invariant that crashed the first
 *      build), the solo direct-source player and the native module
 *      surface all exist and route through the identity pipeline.
 *
 * Run: npm test
 */

// The repo's standard Node harness dance: AsyncStorage must be shimmed
// BEFORE any provider module (http.ts) is required.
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
// loaded by Node/esbuild; the same property-multiplying stub keeps the
// import graph loadable.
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

const fs = require('fs');
const path = require('path');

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

// ------------------------------------------------------------- HTTP stubs

/** One videoRenderer row (the only shape `collectVideos` reads). */
const row = (videoId: string, title: string, length: string, channel = 'قناة رسمية') => ({
  videoRenderer: {
    videoId,
    title: { runs: [{ text: title }] },
    ownerText: { runs: [{ text: channel }] },
    lengthText: { simpleText: length },
  },
});

const searchRows = JSON.stringify({
  contents: [
    row('dQw4w9WgXcQ', 'أغنية تجريبية — النسخة الأصلية', '3:35'),
    row('dQw4w9WgXcQ', 'أغنية تجريبية — النسخة الأصلية', '3:35'), // dup
    row('ZbZSe6N_BXs', 'حفلة كاملة بجودة عالية', '1:01:11', 'أوركسترا'),
  ],
});

const relatedWatchPage = (selfId: string) => `<!DOCTYPE html><html><head><script>
window.ytInitialData = ${JSON.stringify({
  contents: [
    { videoRenderer: { videoId: selfId, title: { runs: [{ text: 'الفيديو نفسه' }] }, lengthText: { simpleText: '5:00' } } },
    { richItemRenderer: { content: row('relBBB04', 'توصية بعد هذا الفيديو', '8:08', 'قناة موصية') } },
  ],
})};
</script></head><body></body></html>`;

/** Lanes can be toggled to exercise the fallback chain. */
const lanes = {
  search: true,
  watch: true,
};
let fetchCalls: string[] = [];

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown, init?: { method?: string }) => {
  const url = String(input);
  fetchCalls.push(url);
  if (url.includes('/youtubei/v1/search')) {
    if (!lanes.search) return new Response('', { status: 500 });
    return new Response(searchRows, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (url.includes('/youtubei/v1/browse')) {
    // v4.5.1: the gated FEtrending browse lane is GONE — answering 400
    // here proves nothing quietly depends on it anymore.
    return new Response(
      JSON.stringify({ error: { code: 400, message: 'Request contains an invalid argument.' } }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );
  }
  if (url.includes('/feed/trending')) {
    // v4.5.1: the anonymous trending page is a personalized EMPTY shell.
    return new Response(
      '<!DOCTYPE html><html><head><script>window.ytInitialData = {"contents":{"twoColumnBrowseResultsRenderer":{"tabs":[{"tabRenderer":{"selected":true,"content":{"richGridRenderer":{"contents":[{"richSectionRenderer":{"content":{"feedNudgeRenderer":{"title":{"runs":[{"text":"البحث عن محتوى للبدء"}]}}}}}]}}}}}]}}};</script></head><body></body></html>',
      { status: 200, headers: { 'content-type': 'text/html' } },
    );
  }
  if (url.includes('/watch?v=')) {
    if (!lanes.watch) return new Response('', { status: 500 });
    return new Response(relatedWatchPage('relSELF0'), {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
  }
  return new Response('', { status: 200 });
}) as typeof fetch;

// A discovery row must never be range-probed — the card leads straight to
// the identity, and the identity to the native resolver.
class NoNetworkXhr {
  open(): void {
    throw new Error('a discovered row must never be HTTP-probed');
  }
  setRequestHeader(): void {}
  getResponseHeader(): string | null {
    return null;
  }
  abort(): void {}
  send(): void {}
}
// @ts-expect-error Node harness shim
globalThis.XMLHttpRequest = NoNetworkXhr;

const {
  isLobbyContent,
  PARTY_LOBBY_CONTENT,
  isPartyStreamUri,
  partySourceKind,
} = require('../src/party/protocol');
const {
  partyContentFromYoutube,
  isYoutubePartyContent,
  partyYoutubeVideo,
  youtubeSourceUriFromContent,
  youtubeThumbnailUrl,
} = require('../src/party/content');
const {
  roomContentKey,
  saveResolvedSource,
  loadResolvedSource,
} = require('../src/party/roomSourceCache');
const {
  searchYoutubeVideos,
  youtubeTrending,
  youtubeRelated,
  nativeRowToSummary,
  clearYoutubeDiscoveryCaches,
  youtubeVideoThumb,
  SUGGESTION_QUERIES,
} = require('../src/providers/arabic/youtubeDiscover');
const {
  youtubeNativeLinkFromUri,
} = require('../src/providers/arabic/youtube');
const {
  youtubeIdentityUri,
  youtubeVideoIdOf,
} = require('../src/utils/youtubeVideoId');
const {
  youtubeDurationLabel,
  youtubeViewCountLabel,
} = require('../src/components/youtube/YouTubeVideoCard');

const SRC = (p: string): string =>
  fs.readFileSync(path.resolve(__dirname, '..', p), 'utf8');

const main = async (): Promise<void> => {
  // ------------------------------------------------------------- discovery
  console.log('▪ discovery — search (Innertube lane, Node: no native module)');

  const found = await searchYoutubeVideos('أغنية تجريبية', 5_000);
  ok('search returns the parsed rows', found.length === 2);
  ok(
    'rows carry raw videoIds',
    found.some((v: { videoId: string }) => v.videoId === 'dQw4w9WgXcQ') &&
      found.some((v: { videoId: string }) => v.videoId === 'ZbZSe6N_BXs'),
  );
  const song = found.find(
    (v: { videoId: string }) => v.videoId === 'dQw4w9WgXcQ',
  );
  ok('m:ss durations parse (3:35 → 215)', song?.durationSec === 215);
  ok('h:mm:ss durations parse (1:01:11 → 3671)', found[1]?.durationSec === 3671);
  ok('channels parse', song?.channel === 'قناة رسمية');
  ok(
    'thumbnails derive from the videoId',
    song?.thumbnailUrl === youtubeVideoThumb('dQw4w9WgXcQ') &&
      /i\.ytimg\.com\/vi\/dQw4w9WgXcQ\/hqdefault\.jpg/.test(song.thumbnailUrl),
  );
  ok(
    'short queries never hit the wire',
    (await searchYoutubeVideos('أ', 1_000)).length === 0,
  );

  console.log('▪ discovery — the suggestion feed (search-backed, v4.5.1)');
  clearYoutubeDiscoveryCaches();
  fetchCalls = [];
  const suggestions = await youtubeTrending(5_000);
  ok(
    'the feed answers through the WORKING search engine',
    suggestions.length === 2 &&
      suggestions.some((v: { videoId: string }) => v.videoId === 'dQw4w9WgXcQ') &&
      suggestions.some((v: { videoId: string }) => v.videoId === 'ZbZSe6N_BXs'),
  );
  ok(
    'two interest queries were sampled (variety per refresh)',
    fetchCalls.filter((u) => u.includes('/youtubei/v1/search')).length === 2,
  );
  ok(
    'the gated FEtrending browse endpoint is never touched',
    !fetchCalls.some((u) => u.includes('/youtubei/v1/browse')),
  );
  ok(
    'every suggestion query clears the 2-char search floor',
    SUGGESTION_QUERIES.every((q: string) => q.trim().length >= 2),
  );
  ok(
    'the query pool is rich enough to rotate (>= 8 axes)',
    SUGGESTION_QUERIES.length >= 8,
  );
  const callsAfterFirst = fetchCalls.length;
  await youtubeTrending(5_000);
  ok(
    'the second feed read is served from cache (no new wire calls)',
    fetchCalls.length === callsAfterFirst,
  );

  console.log('▪ discovery — related (watch page fallback)');
  clearYoutubeDiscoveryCaches();
  const related = await youtubeRelated('relSELF0', 5_000);
  ok(
    'related rows parse and EXCLUDE the watched video itself',
    related.length === 1 && related[0].videoId === 'relBBB04',
  );

  console.log('▪ discovery — native NewPipe row normalization');
  const nativeRow = nativeRowToSummary({
    videoId: 'nativeAAA1',
    title: 'صف من وحدة نيوبايب',
    channel: 'قناة نيوبايب',
    durationSec: 271,
    thumbnailUrl: '',
    viewCount: 1_250_000,
    live: false,
  });
  ok('a native row becomes a card summary', !!nativeRow && nativeRow.videoId === 'nativeAAA1');
  ok('a missing thumbnail falls back to ytimg', nativeRow?.thumbnailUrl === youtubeVideoThumb('nativeAAA1'));
  ok('view counts survive normalization', nativeRow?.viewCount === 1_250_000);
  ok('invalid native videoIds are dropped', nativeRowToSummary({ videoId: 'bad id!', title: 'x' }) === null);
  ok('non-object native rows are dropped', nativeRowToSummary(null) === null);

  // ---------------------------------------------------------- room content
  console.log('▪ room content — the youtube PartyContent');
  const video = {
    videoId: 'dQw4w9WgXcQ',
    title: 'أغنية تجريبية — النسخة الأصلية',
    channel: 'قناة رسمية',
    durationSec: 215,
  };
  const content = partyContentFromYoutube(video);
  ok('mediaType is youtube', content.mediaType === 'youtube');
  ok('tmdbId stays 0 (no TMDB identity exists)', content.tmdbId === 0);
  ok('title carries the video title', content.title === video.title);
  ok(
    'posterPath is the ABSOLUTE ytimg thumbnail',
    content.posterPath === youtubeThumbnailUrl('dQw4w9WgXcQ'),
  );
  ok('the video payload rides along', content.youtube?.videoId === 'dQw4w9WgXcQ' && content.youtube?.channel === 'قناة رسمية');
  ok('a youtube pick is NOT lobby content', isLobbyContent(content) === false);
  ok('an empty room is still lobby content', isLobbyContent(PARTY_LOBBY_CONTENT) === true);
  ok('isYoutubePartyContent accepts it', isYoutubePartyContent(content) === true);
  ok('a movie content is not youtube', isYoutubePartyContent({ tmdbId: 5, mediaType: 'movie', title: 'x' }) === false);
  ok(
    'partyYoutubeVideo reads the payload back',
    partyYoutubeVideo(content)?.videoId === 'dQw4w9WgXcQ',
  );
  ok(
    'invalid videoIds are rejected at build time',
    (() => {
      try {
        partyContentFromYoutube({ videoId: 'spaces in id', title: 'x' });
        return false;
      } catch {
        return true;
      }
    })(),
  );

  console.log('▪ room content — identity derivation (host ≡ guest)');
  const identity = youtubeSourceUriFromContent(content);
  ok('content derives the identity URI', isPartyStreamUri(identity));
  ok('the identity round-trips to the same videoId', youtubeVideoIdOf(identity) === 'dQw4w9WgXcQ');
  ok(
    'display fields ride the identity',
    identity.includes('title=') && identity.includes('channel=') && identity.includes('duration=215'),
  );
  const link = youtubeNativeLinkFromUri(identity);
  ok(
    'the identity becomes a first-class engine link (type youtube)',
    link?.type === 'youtube' && link.url === identity,
  );
  ok(
    'the identity is a legal room source kind (file on the wire)',
    partySourceKind(identity) === 'file',
  );

  console.log('▪ room content — cache keys distinguish videos');
  const contentB = partyContentFromYoutube({
    videoId: 'ZbZSe6N_BXs',
    title: 'حفلة كاملة بجودة عالية',
    channel: 'أوركسترا',
    durationSec: 3671,
  });
  const keyA = roomContentKey(content);
  const keyB = roomContentKey(contentB);
  ok('two different videos have different room keys', keyA !== keyB);
  ok(
    'the videoId is part of the key (no tmdbId-0 collision)',
    keyA.includes('dQw4w9WgXcQ') && keyB.includes('ZbZSe6N_BXs'),
  );
  await saveResolvedSource(content, 'engine', { uri: identity, kind: 'file' });
  const cached = await loadResolvedSource(content);
  ok('the saved source is adopted for the same video', cached?.uri === identity);
  ok(
    'a DIFFERENT video does not adopt the cached source',
    (await loadResolvedSource(contentB)) === null,
  );

  // ------------------------------------------------------- module + wiring
  console.log('▪ native module — discovery surface (NewPipeStreamModule.kt)');
  const kt = SRC(
    'android/app/src/main/java/com/flickv4/newpipe/NewPipeStreamModule.kt',
  );
  ok('@ReactMethod fun search( exists', /fun search\(/.test(kt));
  ok('@ReactMethod fun trending( exists', /fun trending\(/.test(kt));
  ok('@ReactMethod fun related( exists', /fun related\(/.test(kt));
  ok('search runs SearchInfo on the worker thread', /SearchInfo\.getInfo/.test(kt));
  ok(
    'trending opens the Trending kiosk BY ID (v4.5.1 — the old getInfo(service, "Trending") read the id as a URL and always failed)',
    /getExtractorById\(\s*"Trending",\s*null\s*\)/.test(kt) &&
      /kiosk\.fetchPage\(\)/.test(kt) &&
      /KioskInfo\.getInfo\(\s*kiosk\s*\)/.test(kt),
  );
  ok(
    'the dead url-as-id trending call is gone',
    !/KioskInfo\.getInfo\(\s*ServiceList\.YouTube,\s*"Trending"/.test(kt),
  );
  // 0.27.1 has no RelatedStreamInfo class — related items live on the
  // full StreamInfo, exactly how the NewPipe app lists them.
  ok('related resolves through StreamInfo.getInfo', /StreamInfo\.getInfo\(\s*ServiceList\.YouTube,/.test(kt));
  ok('thumbnails come from the 0.27.x Images list', /item\.thumbnails\.maxByOrNull/.test(kt));
  ok('rows normalize to raw videoIds', /getStreamLHFactory\(\)\.fromUrl/.test(kt));
  ok('only StreamInfoItem rows map', /is StreamInfoItem/.test(kt));
  ok('every discovery method stays off the JS thread', (kt.match(/Thread\s*\{/g) ?? []).length >= 4);

  console.log('▪ wiring — the tab, the picker, the room, the player');
  const tabNav = SRC('src/navigation/TabNavigator.tsx');
  ok('the YouTube tab is registered', /name="YouTube"/.test(tabNav) && /YouTubeScreen/.test(tabNav));
  const ytScreen = SRC('src/screens/YouTubeScreen.tsx');
  ok('the tab searches through the discovery layer', /searchYoutubeVideos/.test(ytScreen));
  ok('the tab offers solo play via directSource', /directSource/.test(ytScreen));
  ok('the tab creates rooms with youtube content', /partyContentFromYoutube/.test(ytScreen) && /createRoom/.test(ytScreen));
  ok(
    'the tab grid remounts on column-count change (foldable invariant)',
    /key=\{columns\}/.test(ytScreen),
  );
  const picker = SRC('src/components/party/RoomContentPicker.tsx');
  ok("the in-room picker has a YouTube mode toggle", /'youtube'/.test(picker) && /tabYoutube/.test(picker));
  ok('the picker searches YouTube inside the room', /searchYoutubeVideos/.test(picker) && /youtubeTrending/.test(picker));
  ok('the picker emits youtube party content', /partyContentFromYoutube/.test(picker));
  ok(
    'the picker FlatLists are SEPARATE instances (the numColumns invariant that hard-crashed release builds)',
    /key="youtube"/.test(picker) && /key="tmdb"/.test(picker),
  );
  const card = SRC('src/components/youtube/YouTubeVideoCard.tsx');
  ok(
    'cards carry a 12px column gutter (v4.5.1 — titles used to run into the neighbor column)',
    /px-1\.5/.test(card) && /mt-2/.test(card),
  );
  const roomScreen = SRC('src/screens/RoomScreen.tsx');
  ok('RoomScreen applies youtube content WITHOUT TMDB', /applyYoutubeContent/.test(roomScreen) && /isYoutubePartyContent/.test(roomScreen));
  ok('RoomScreen keys content by videoId (roomContentKey)', /roomContentKey\(content\)/.test(roomScreen));
  ok(
    'RoomScreen renders absolute poster URLs verbatim',
    /test\(content\.posterPath\)/.test(roomScreen) &&
      /\? content\.posterPath/.test(roomScreen),
  );
  const playerScreen = SRC('src/screens/PlayerScreen.tsx');
  ok('the solo player honors directSource', /directSource/.test(playerScreen));
  ok('directSource skips the provider engine', /if \(directSource\) return null/.test(playerScreen));
  ok('a host publishes youtube content (not tmdbId-0 lobby)', /partyContentFromYoutube\(youtubeVideo\)/.test(playerScreen));
  const playerCore = SRC('src/components/player/PlayerCore.tsx');
  ok('the lobby carries the video identity (partyContentOverride)', /partyContentOverride/.test(playerCore));
  const protocol = SRC('src/party/protocol.ts');
  ok("PartyContent's mediaType includes youtube", /'movie' \| 'tv' \| 'youtube'/.test(protocol));
  ok('lobby detection keys off the videoId too', /!content\.youtube\?\.videoId/.test(protocol));
  const history = SRC('src/party/roomHistory.ts');
  ok("room history accepts youtube media types", /'movie' \| 'tv' \| 'youtube'/.test(history));
  const i18n = SRC('src/i18n/index.tsx');
  ok("the tab label exists in both languages", /'tabs\.youtube'/.test(i18n) && /'yt\.watchNow'/.test(i18n) && /'yt\.watchTogether'/.test(i18n));
  ok('the picker YouTube keys exist', /'picker\.tabYoutube'/.test(i18n) && /'picker\.youtubePlaceholder'/.test(i18n));

  console.log('▪ card labels');
  ok('3:35 formats from 215', youtubeDurationLabel(215) === '3:35');
  ok('1:01:11 formats from 3671', youtubeDurationLabel(3671) === '1:01:11');
  ok('live rows carry no duration', youtubeDurationLabel(0) === '');
  ok('1.25M view label', youtubeViewCountLabel(1_250_000) === '1.3M');
  ok('950K view label', youtubeViewCountLabel(950_000) === '950K');

  console.log(
    `\n${checks}/${checks} checks ${failures ? 'FAILED' : 'green'}${failures ? ` (${failures} failed)` : ''}`,
  );
  process.exitCode = failures ? 1 : 0;
};

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = realFetch;
  });

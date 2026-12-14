/**
 * v4.3.0 OFFLINE REGRESSION — YouTube as a NATIVE HTTP stream.
 *
 * No live YouTube/device call. This is the gate that keeps the correction
 * honest after v4.2.0's rejected in-player WebView:
 *   1. the two field-report titles still produce compact video identities
 *      through the strict search/match gates, with NO on-device /player,
 *      BotGuard mint, cipher solver or IFrame surface;
 *   2. the identity is resolved by `youtubeNative.ts` into real HLS/MP4
 *      URLs, with healthy Invidious/Piped APIs first and bounded fallbacks;
 *   3. PlayerCore feeds ONLY those URLs to the ONE native <Video>, while
 *      the room continues to publish the tiny identity and sync the clock;
 *   4. Arabic priority عرب سيد → Dailymotion → YouTube is unchanged.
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
// loaded by Node/esbuild; the same property-multiplying stub used by
// scripts/test-room-v330.ts keeps the import graph loadable.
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

// A videoRenderer answer for the Innertube /search endpoint. `collectVideos`
// walks recursively, so only the renderer shape matters.
const searchPayload = (videoId: string, title: string) =>
  JSON.stringify({
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: {
          sectionListRenderer: {
            contents: [
              {
                itemSectionRenderer: {
                  contents: [
                    {
                      videoRenderer: {
                        videoId,
                        title: { runs: [{ text: title }] },
                        ownerText: { runs: [{ text: 'قناة الإنتاج الرسمية' }] },
                        lengthText: { simpleText: '45:00' },
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
    },
  });

const invidiousPayload = (videoId: string) =>
  JSON.stringify({
    videoId,
    title: 'حلقة كاملة',
    lengthSeconds: 2700,
    hlsUrl: null,
    adaptiveFormats: [
      {
        itag: '137',
        url: 'https://video-only.example/1080.mp4',
        qualityLabel: '1080p',
        type: 'video/mp4',
      },
    ],
    formatStreams: [
      {
        itag: '22',
        url: `https://inv.example/videoplayback?id=${videoId}&itag=22`,
        qualityLabel: '720p',
        type: 'video/mp4',
      },
      {
        itag: '18',
        url: `https://inv.example/videoplayback?id=${videoId}&itag=18`,
        qualityLabel: '360p',
        type: 'video/mp4',
      },
    ],
  });

const pipedPayload = (videoId: string) =>
  JSON.stringify({
    title: 'حلقة كاملة',
    duration: 2700,
    hls: null,
    videoStreams: [
      {
        url: `https://piped.example/proxy/videoplayback?id=${videoId}&itag=18`,
        quality: '360p',
        videoOnly: false,
        format: 'MPEG_4',
      },
      {
        url: `https://piped.example/proxy/videoplayback?id=${videoId}&itag=137`,
        quality: '1080p',
        videoOnly: true,
        format: 'MPEG_4',
      },
    ],
  });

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

let activeTitle = '';
let activeId = '';
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown) => {
  const url = String(input);
  if (url.includes('/youtubei/v1/search')) {
    return new Response(searchPayload(activeId, activeTitle), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (url.includes('invidious-watch/main/instances.json')) {
    return new Response(
      JSON.stringify({
        endpoints: {
          video: { working_instances: ['https://inv.example'] },
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  if (url.includes('/api/v1/videos/')) {
    return new Response(invidiousPayload(activeId || 'pCUJqqLxDzQ'), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (url.includes('/streams/')) {
    return new Response(pipedPayload(activeId || 'pCUJqqLxDzQ'), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (url.includes('/youtubei/v1/player')) {
    return new Response(
      JSON.stringify({
        playabilityStatus: { status: 'LOGIN_REQUIRED' },
        streamingData: null,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  if (url.includes('providers.json')) {
    // No self-hosted potServer in the offline harness.
    return new Response('[]', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  return new Response('', { status: 200 });
}) as typeof fetch;

// If any code tries to range-probe a YouTube identity, this explodes loudly.
class NoNetworkXhr {
  open(): void {
    throw new Error('a YouTube identity must never be HTTP-probed');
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
  youtubeIdentityUri,
  youtubeVideoIdOf,
  isYoutubeIdentityUri,
  youtubeIdentityField,
} = require('../src/utils/youtubeVideoId');
const {
  inferLinkType,
  linkHeaders,
} = require('../src/providers/types');
const {
  probeLinkDetailed,
} = require('../src/providers/linkHealth');
const { sortLinks, orderForStart } = require('../src/providers/registry');
const { pinPreferredOrder } = require('../src/providers/sourceMemory');
const { providerTimeoutMs, strategyWaveFor } = require('../src/providers/strategy');
const {
  youtubeProvider,
  youtubeNativeLinkFromUri,
  getYoutubeTrace,
} = require('../src/providers/arabic/youtube');
const {
  invidiousStreamFromResponse,
  pipedStreamFromResponse,
  newPipeStreamsFromResult,
  resolveYoutubeNativeStreams,
  reportYoutubeNativeStreamFailure,
  clearYoutubeNativeCache,
} = require('../src/providers/arabic/youtubeNative');
const {
  PARTY_URI_MAX,
  isPartyStreamUri,
  partySourceKind,
} = require('../src/party/protocol');
const {
  cachedSourceToVideoSource,
  loadResolvedSource,
  saveResolvedSource,
} = require('../src/party/roomSourceCache');

const readSrc = (relative: string): string =>
  fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');

const metaFor = (title: string, year: number) => ({
  tmdbId: 12345,
  title,
  arabicTitle: title,
  englishTitle: 'Latin Display Name',
  originalTitle: title,
  originalLanguage: 'ar',
  year,
  mediaType: 'tv',
  season: 1,
  episode: 1,
  altTitles: [],
  castNames: [],
});

async function main(): Promise<void> {
  console.log('\n▪ native-stream identity');
  const uri = youtubeIdentityUri('pCUJqqLxDzQ', {
    title: 'ورود في تربة مالحة | الحلقة ١',
    channel: 'مفتاح',
    durationSec: 2700,
  });
  ok('private URI is not an HTTP page', uri.startsWith('flick-youtube://watch/'));
  ok('video id round-trips', youtubeVideoIdOf(uri) === 'pCUJqqLxDzQ');
  ok('watch URL still parses', youtubeVideoIdOf('https://www.youtube.com/watch?v=pCUJqqLxDzQ') === 'pCUJqqLxDzQ');
  ok('ordinary watch URL is not an identity URI', !isYoutubeIdentityUri('https://www.youtube.com/watch?v=pCUJqqLxDzQ'));
  ok('encoded Arabic title round-trips', youtubeIdentityField(uri, 'title')?.includes('ورود'));
  ok('a title with & stays one field', (() => {
    const withAmp = youtubeIdentityUri('pCUJqqLxDzQ', { title: 'حلقة 1 & 2' });
    return youtubeIdentityField(withAmp, 'title') === 'حلقة 1 & 2';
  })());
  ok('bare scheme without a videoId is rejected', !isYoutubeIdentityUri('flick-youtube://watch/'));
  ok('invalid ids are rejected', (() => {
    try {
      youtubeIdentityUri('bad id!');
      return false;
    } catch {
      return true;
    }
  })());

  console.log('\n▪ the two field-report titles, end-to-end through resolveTmdb');
  const cases = [
    {
      title: 'ورود في تربة مالحة',
      upload: 'مسلسل ورود في تربة مالحة الحلقة ١ كاملة',
      id: 'pCUJqqLxDzQ',
      year: 2002,
    },
    {
      title: 'أهل الراية',
      upload: 'مسلسل أهل الراية الحلقة 1 كاملة',
      id: 'ahlAlraya01',
      year: 2008,
    },
  ];
  const emitted: any[] = [];
  for (const c of cases) {
    activeTitle = c.upload;
    activeId = c.id;
    emitted.length = 0;
    await youtubeProvider.resolveTmdb(metaFor(c.title, c.year), (link: any) =>
      emitted.push(link),
    );
    ok(`${c.title}: emits a link (no /player, no PO token)`, emitted.length >= 1);
    const link = emitted[0] ?? {};
    ok(`${c.title}: link is a native-stream identity`, link.type === 'youtube' && isYoutubeIdentityUri(link.url));
    ok(`${c.title}: carries the matched videoId`, youtubeVideoIdOf(link.url ?? '') === c.id);
    ok(`${c.title}: source/quality are engine-safe`, link.source === 'youtube' && link.quality === 0);
    const rebuilt = youtubeNativeLinkFromUri(link.url);
    ok(`${c.title}: room URI rebuilds a first-class link`, rebuilt?.type === 'youtube' && rebuilt?.url === link.url);
    const verdict = await probeLinkDetailed(link);
    ok(`${c.title}: probe accepts identity without a range GET`, verdict.ok && verdict.reason === 'ok');
    ok(`${c.title}: link carries no fake CDN headers`, Object.keys(linkHeaders(link)).length === 0);
    ok(`${c.title}: inferLinkType says youtube`, inferLinkType(link.url) === 'youtube');
  }
  const trace = getYoutubeTrace();
  ok('trace says native-stream mode', trace?.mode === 'native-stream');
  ok('trace counts identities, not extractions', (trace?.embeds ?? 0) > 0 && trace?.extractOk === trace?.embeds);
  ok('trace carries no dead-lane diagnostics', trace?.tokenless === null && trace?.mint === null && trace?.watch === null);

  console.log('\n▪ direct HTTP stream parsing');
  const invidious = invidiousStreamFromResponse(
    JSON.parse(invidiousPayload('pCUJqqLxDzQ')),
    'https://inv.example',
  );
  ok('Invidious returns a real HTTP muxed MP4', /^https?:\/\//.test(invidious?.url ?? '') && invidious?.type === 'mp4');
  ok('Invidious prefers proven itag-18 over 720p', /itag=18/.test(invidious?.url ?? ''));
  ok('Invidious never offers video-only adaptive formats', !/video-only\.example/.test(invidious?.url ?? ''));
  const invidiousHls = invidiousStreamFromResponse(
    { hlsUrl: 'https://inv.example/api/manifest/hls/variant.m3u8', formatStreams: [] },
    'https://inv.example',
  );
  ok('Invidious HLS master is accepted as hls', invidiousHls?.type === 'hls' && invidiousHls.url.endsWith('.m3u8'));
  const piped = pipedStreamFromResponse(
    JSON.parse(pipedPayload('pCUJqqLxDzQ')),
    'https://piped.example',
  );
  ok('Piped returns a real HTTP muxed MP4', /^https?:\/\//.test(piped?.url ?? '') && piped?.type === 'mp4');
  ok('Piped skips videoOnly streams', !/itag=137/.test(piped?.url ?? ''));
  const pipedHls = pipedStreamFromResponse(
    { hls: 'https://piped.example/hls/master.m3u8', videoStreams: [] },
    'https://piped.example',
  );
  ok('Piped HLS master is accepted as hls', pipedHls?.type === 'hls');

  console.log('\n▪ resolver + lane failover');
  clearYoutubeNativeCache();
  activeId = 'pCUJqqLxDzQ';
  const streams = await resolveYoutubeNativeStreams(activeId, 1_000);
  ok('resolver returns at least one direct stream', streams.length >= 1);
  ok('every resolved URL is HTTP(S), never a private identity', streams.every((s: any) => /^https?:\/\//.test(s.url)));
  ok('resolved streams carry a known lane', streams.every((s: any) => ['newpipe', 'invidious', 'piped', 'pot-server', 'innertube', 'on-device-mint'].includes(s.via)));
  ok('Invidious is preferred over Piped', streams[0]?.via === 'invidious');
  ok('resolver supplies multiple failover lanes', streams.length >= 2 && streams[1]?.via === 'piped');
  ok('invalid videoId resolves to nothing', (await resolveYoutubeNativeStreams('bad id!', 100)).length === 0);
  const next = reportYoutubeNativeStreamFailure(activeId, streams[0].url);
  ok('a dead proxy URL fails over to the next lane', next?.url === streams[1]?.url);
  ok('the failed URL is not offered again', next?.url !== streams[0]?.url);
  clearYoutubeNativeCache();

  console.log('\n▪ engine ordering + strategy');
  const native = {
    source: 'arabseed',
    name: 'عرب سيد',
    url: 'https://cdn.example/episode-480.mp4',
    type: 'mp4',
    quality: 480,
    language: 'ar',
  };
  const youtube = emitted[0] ?? youtubeNativeLinkFromUri(uri);
  ok('sortLinks keeps YouTube behind native files', sortLinks([youtube, native], 'ar')[0] === native);
  ok('orderForStart keeps YouTube last', orderForStart([youtube, native], 'ar').at(-1) === youtube);
  ok('a pinned YouTube source never outranks native files', pinPreferredOrder([youtube, native], 'youtube')[0] === native);
  ok('Arabic priority: عرب سيد → Dailymotion → YouTube', (() => {
    const p = (id: string) => ({ id });
    return (
      strategyWaveFor(p('arabseed'), true) === 1 &&
      strategyWaveFor(p('dailymotion'), true) === 2 &&
      strategyWaveFor(p('youtube'), true) === 3
    );
  })());
  ok('YouTube search-only budget is 20s (was 120s)', providerTimeoutMs({ id: 'youtube' }) === 20_000);

  console.log('\n▪ watch-party sync invariants');
  const content = {
    tmdbId: 12345,
    mediaType: 'tv' as const,
    title: 'ورود في تربة مالحة',
    season: 1,
    episode: 1,
  };
  ok('host can publish the YouTube identity', isPartyStreamUri(uri));
  ok('wire kind stays file (no protocol break)', partySourceKind(uri) === 'file');
  ok('identity fits the 8192-char room source cap', uri.length < PARTY_URI_MAX);
  ok('an invalid identity is not publishable', !isPartyStreamUri('flick-youtube://watch/'));
  const cachedSource = cachedSourceToVideoSource({ uri, kind: 'file' });
  ok('cached room source keeps the same videoId', cachedSource.uri === uri && !cachedSource.type);
  await saveResolvedSource(content, 'youtube', { uri, kind: 'file' });
  const cached = await loadResolvedSource(content);
  ok('re-entering the room replays the same upload', cached?.uri === uri && cached?.kind === 'file');
  // A private identity is NOT an IP-bound CDN token, even if an encoded
  // title happens to contain a token-looking query parameter.
  const oldIdentity = `${youtubeIdentityUri('pCUJqqLxDzQ')}&exp=999`;
  asStore.set(
    'flick.room.resolvedSource.v1',
    JSON.stringify({
      contentKey: 'tv:12345:1:1',
      serverId: 'youtube',
      uri: oldIdentity,
      kind: 'file',
      savedAt: Date.now() - 60 * 60 * 1000,
    }),
  );
  const oldCached = await loadResolvedSource(content);
  ok('YouTube identity never gets the 45-min token TTL', oldCached?.uri === oldIdentity);
  ok('native HLS keeps its hls wire kind', partySourceKind('https://cdn.example/master.m3u8') === 'hls');

  console.log('\n▪ NO WebView in the playback hierarchy');
  const core = readSrc('src/components/player/PlayerCore.tsx');
  ok('rejected YoutubeEmbedSurface file is gone', !fs.existsSync(path.join(__dirname, '..', 'src/components/player/YoutubeEmbedSurface.tsx')));
  ok('PlayerCore has no IFrame/WebView import', !/YoutubeEmbedSurface|react-native-youtube-iframe/.test(core));
  ok('PlayerCore resolves identities to native streams', /resolveYoutubeNativeStreams/.test(core));
  ok('PlayerCore keeps a separate room identity and playback URL', /const masterUri =/.test(core) && /const playbackUri =/.test(core));
  ok('PlayerCore gives <Video> the resolved source', /source=\{initialSource\}/.test(core));
  ok('PlayerCore keeps ONE seek adapter', /videoRef\.current\?\.seek\(seconds\)/.test(core) && !/youtubeRef/.test(core));
  ok('PlayerCore publishes the compact identity to the room', /const uri = masterUri;/.test(core) && /type: 'source'/.test(core));
  ok('PlayerCore tries another native lane before screen failover', /reportYoutubeNativeStreamFailure/.test(core));
  const room = readSrc('src/screens/RoomScreen.tsx');
  ok('guests still adopt the host identity verbatim', /isYoutubeIdentityUri\(room\?\.source\?\.uri\)/.test(room) && /youtubeNativeLinkFromUri\(hostYoutubeUri\)/.test(room));

  console.log('\n▪ v4.4.0 NewPipeExtractor native integration');
  const nativeSrc = readSrc('src/providers/arabic/youtubeNative.ts');
  // The user's own direction: «اذا كنا نستطيع الاكتفاء بالنسبة ليوتيوب
  // بمكتبة نيو بايب فلنفعلها، المكتبة قوية» — NewPipe is the FIRST lane.
  ok('NewPipe is the first-listed lane', nativeSrc.indexOf("'newpipe'") < nativeSrc.indexOf("'invidious'"));
  ok('bridge reaches NativeModules lazily and safely', /declare const require/.test(nativeSrc) && /NewPipeStream/.test(nativeSrc));
  ok('absent native module falls back to HTTP lanes', /return newPipeModuleCache;/.test(nativeSrc) || /newPipeModule\(\)/.test(nativeSrc));
  ok('NewPipe result shapes map to native streams', typeof newPipeStreamsFromResult === 'function');
  const shaped = newPipeStreamsFromResult({
    streamType: 'VIDEO_STREAM',
    hls: 'https://manifest.example/hls.m3u8',
    ua: 'com.google.android.apps.youtube.vr.oculus/1.60.19',
    streams: [
      { url: 'https://googlevideo.example/itag22', kind: 'mp4', quality: '720p' },
      { url: 'https://googlevideo.example/itag18', kind: 'mp4', quality: '360p' },
      { url: 'https://video-only.example/137', kind: 'video', quality: '1080p' },
    ],
  });
  ok('HLS master comes first from a NewPipe answer', shaped[0]?.type === 'hls' && shaped[0]?.via === 'newpipe');
  ok('NewPipe muxed rungs follow, sanest first', shaped[1]?.url === 'https://googlevideo.example/itag22' && shaped[2]?.url === 'https://googlevideo.example/itag18');
  ok('NewPipe streams carry the extractor client UA', shaped.every((s: any) => s.headers?.['User-Agent']?.includes('vr.oculus')));
  ok('empty NewPipe answer is no answer', newPipeStreamsFromResult(null).length === 0);
  ok('deep mint tier only after cheap lanes refuse', /resolveYoutubeNativeStreamsWithMint/.test(nativeSrc) && /resolveYouTubeStreamOnDevice/.test(nativeSrc));
  ok('PlayerCore runs the mint-aware resolver', /resolveYoutubeNativeStreamsWithMint/.test(core));
  // The native module wiring (Android):
  const androidDir = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'java', 'com', 'flickv4', 'newpipe');
  ok('NewPipeDownloader.kt exists', fs.existsSync(path.join(androidDir, 'NewPipeDownloader.kt')));
  ok('NewPipeStreamModule.kt exists', fs.existsSync(path.join(androidDir, 'NewPipeStreamModule.kt')));
  ok('NewPipeStreamPackage.kt exists', fs.existsSync(path.join(androidDir, 'NewPipeStreamPackage.kt')));
  const appGradle = readSrc('android/app/build.gradle');
  ok('gradle wires NewPipeExtractor (JitPack)', /com\.github\.TeamNewPipe:NewPipeExtractor:v0\.27\.1/.test(appGradle));
  const mainApplication = readSrc('android/app/src/main/java/com/flickv4/MainApplication.kt');
  ok('MainApplication registers the NewPipe package', /add\(NewPipeStreamPackage\(\)\)/.test(mainApplication));
  const proguard = readSrc('android/app/proguard-rules.pro');
  ok('proguard keeps the extractor API surface', /-keep class org\.schabi\.newpipe\.extractor\.\*\* \{ \*; \}/.test(proguard));
  const moduleKt = readSrc('android/app/src/main/java/com/flickv4/newpipe/NewPipeStreamModule.kt');
  ok('module name matches the TS bridge', /getName\(\): String = "NewPipeStream"/.test(moduleKt));
  ok('module validates the videoId shape', /Regex\("\^\[\\\\w-\]\{6,20\}\$"\)/.test(moduleKt) || /\[\\\\w-\]\{6,20\}/.test(moduleKt));
  ok('module resolves off the JS thread', /Thread\s*\{/.test(moduleKt));
  ok('module reports the extractor client UA', /lastPlayerUa/.test(moduleKt));
  ok('diagnostics carry the native lane verdicts', /getYoutubeNativeTrace/.test(readSrc('src/components/SourceDiagnostics.tsx')));
  // The ANDROID_VR third client (live-verified in the v4.1.0 audit).
  ok('tokenless battery includes ANDROID_VR', /ANDROID_VR/.test(nativeSrc));

  globalThis.fetch = realFetch;
  console.log(`\n${checks - failures}/${checks} checks green${failures ? ' — FAILED' : ''}\n`);
  if (failures) process.exit(1);
}

void main();

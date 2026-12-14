/**
 * HISTORICAL — v4.2.0 OFFLINE REGRESSION (rejected in-player WebView).
 *
 * Kept for archaeology only. The active contract is
 * `scripts/test-youtube-native-v430.ts`; this file still expects the
 * v4.2.0 `official-embed` trace mode and is NOT part of `npm test`.
 *
 * No network, no device, no PO token. This is the gate that keeps the
 * radical simplification honest:
 *   1. the two field-report titles produce PLAYABLE embed identities from
 *      a scripted search response, with ZERO stream extraction;
 *   2. those identities are first-class links the probe/sort/party
 *      machinery can carry without mistaking them for media files;
 *   3. the strict Arabic priority order and the reduced 20s budget hold.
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
  return new Response('', { status: 200 });
}) as typeof fetch;

// If any code tries to range-probe a YouTube identity, this explodes loudly.
class NoNetworkXhr {
  open(): void {
    throw new Error('a YouTube embed identity must never be HTTP-probed');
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
  youtubeEmbedUri,
  youtubeVideoIdOf,
  isYoutubeEmbedUri,
  youtubeEmbedField,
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
  youtubeEmbedLinkFromUri,
  getYoutubeTrace,
} = require('../src/providers/arabic/youtube');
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
  console.log('\n▪ official-embed identity');
  const uri = youtubeEmbedUri('pCUJqqLxDzQ', {
    title: 'ورود في تربة مالحة | الحلقة ١',
    channel: 'مفتاح',
    durationSec: 2700,
  });
  ok('private URI is not an HTTP page', uri.startsWith('flick-youtube://watch/'));
  ok('video id round-trips', youtubeVideoIdOf(uri) === 'pCUJqqLxDzQ');
  ok('watch URL still parses', youtubeVideoIdOf('https://www.youtube.com/watch?v=pCUJqqLxDzQ') === 'pCUJqqLxDzQ');
  ok('ordinary watch URL is not an embed URI', !isYoutubeEmbedUri('https://www.youtube.com/watch?v=pCUJqqLxDzQ'));
  ok('encoded Arabic title round-trips', youtubeEmbedField(uri, 'title')?.includes('ورود'));
  ok('a title with & stays one field', (() => {
    const withAmp = youtubeEmbedUri('pCUJqqLxDzQ', { title: 'حلقة 1 & 2' });
    return youtubeEmbedField(withAmp, 'title') === 'حلقة 1 & 2';
  })());
  ok('bare scheme without a videoId is rejected', !isYoutubeEmbedUri('flick-youtube://watch/'));
  ok('invalid ids are rejected', (() => {
    try {
      youtubeEmbedUri('bad id!');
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
    ok(`${c.title}: link is an official embed identity`, link.type === 'youtube' && isYoutubeEmbedUri(link.url));
    ok(`${c.title}: carries the matched videoId`, youtubeVideoIdOf(link.url ?? '') === c.id);
    ok(`${c.title}: source/quality are engine-safe`, link.source === 'youtube' && link.quality === 0);
    const rebuilt = youtubeEmbedLinkFromUri(link.url);
    ok(`${c.title}: room URI rebuilds a first-class link`, rebuilt?.type === 'youtube' && rebuilt?.url === link.url);
    const verdict = await probeLinkDetailed(link);
    ok(`${c.title}: probe accepts identity without a range GET`, verdict.ok && verdict.reason === 'ok');
    ok(`${c.title}: link carries no fake CDN headers`, Object.keys(linkHeaders(link)).length === 0);
    ok(`${c.title}: inferLinkType says youtube`, inferLinkType(link.url) === 'youtube');
  }
  const trace = getYoutubeTrace();
  ok('trace says official-embed mode', trace?.mode === 'official-embed');
  ok('trace counts embeds, not extractions', (trace?.embeds ?? 0) > 0 && trace?.extractOk === trace?.embeds);
  ok('trace carries no dead-lane diagnostics', trace?.tokenless === null && trace?.mint === null && trace?.watch === null);

  console.log('\n▪ engine ordering + strategy');
  const native = {
    source: 'arabseed',
    name: 'عرب سيد',
    url: 'https://cdn.example/episode-480.mp4',
    type: 'mp4',
    quality: 480,
    language: 'ar',
  };
  const youtube = emitted[0] ?? youtubeEmbedLinkFromUri(uri);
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
  const oldIdentity = `${youtubeEmbedUri('pCUJqqLxDzQ')}&exp=999`;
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

  globalThis.fetch = realFetch;
  console.log(`\n${checks - failures}/${checks} checks green${failures ? ' — FAILED' : ''}\n`);
  if (failures) process.exit(1);
}

void main();

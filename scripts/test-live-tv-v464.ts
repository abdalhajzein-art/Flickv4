/**
 * v4.6.4 OFFLINE REGRESSION — the honest quality row + best-ladder feed start.
 *
 * The field question this gate pins:
 *
 *   «ليش بعض القنوات بتوفر جودات و بعضها لا؟ بتنحل هالقضية باحترافية؟»
 *
 * Measured on the global index (11,467 stations): 11,413 carry exactly ONE
 * feed; of the 54 multi-feed stations only 6 have a LATER feed strictly
 * richer than feed [0] (Bloomberg TV: single 1080p first, a 4-rung ladder
 * topping at 2160p second). So:
 *
 *   • ranking law — ONLY a proven multi-rendition ladder (>= 2 variants
 *     parsed) may jump the queue; tallest first, playlist order on ties;
 *     single-rendition feeds, non-HLS feeds, dead URLs and probe failures
 *     keep their exact playlist order;
 *   • the parse-level law behind the honest quality row — a media playlist
 *     (no #EXT-X-STREAM-INF) parses to ZERO variants: "no ladder", which is
 *     the state a single-quality channel honestly reports (and the drawer
 *     now explains instead of hiding the control);
 *   • the probe contract — only feeds the playlist marks HLS are fetched
 *     (a raw media URL must never be slurped as "text"), and the
 *     EXTVLCOPT referer/agent ride along as headers.
 */

// The repo's standard Node harness dance: AsyncStorage must be shimmed
// BEFORE any provider module is required.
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
// loadable (the v4.5.0 harness dance).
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

// --------------------------------------------------------------- imports

const {
  orderFeedsByLadder,
  rankLiveFeeds,
  headersForLiveFeed,
  LIVE_FEED_PROBE_TIMEOUT_MS,
} = require('../src/utils/liveFeedRanking');
const { parseMasterPlaylist } = require('../src/utils/hlsVariants');

const feed = (url: string, extra: Record<string, unknown> = {}) => ({
  url,
  hls: true,
  ...extra,
});

const run = async (): Promise<void> => {
  console.log('\n1) the ranking law — only proven ladders jump the queue');
  {
    ok('all-unknown keeps the exact playlist order',
      JSON.stringify(orderFeedsByLadder([null, null, null])) === '[0,1,2]');

    // The Bloomberg case from the live measurement: feed 1 is a single
    // 1080p master, feed 2 is a 4-rung ladder topping at 2160p.
    ok('a later 4-rung ladder jumps ahead of a single-rendition feed',
      JSON.stringify(
        orderFeedsByLadder([null, { variants: 4, maxHeight: 2160 }]),
      ) === '[1,0]');

    ok('a single-rendition feed is NEVER promoted over the playlist order',
      JSON.stringify(
        orderFeedsByLadder([null, { variants: 1, maxHeight: 720 }, null]),
      ) === '[0,1,2]');

    ok('ladders first by top rung, playlist order on ties',
      JSON.stringify(
        orderFeedsByLadder([
          { variants: 2, maxHeight: 720 },
          null,
          { variants: 4, maxHeight: 1080 },
          { variants: 2, maxHeight: 720 },
        ]),
      ) === '[2,0,3,1]');

    ok('a bandwidth-only ladder (height 0) still counts as a ladder',
      JSON.stringify(
        orderFeedsByLadder([null, { variants: 5, maxHeight: 0 }]),
      ) === '[1,0]');

    ok('an empty feed list orders to nothing',
      JSON.stringify(orderFeedsByLadder([])) === '[]');
  }

  console.log('\n2) the probe contract — probe only what the playlist marks HLS');
  {
    const probed: string[] = [];
    const probe = async (url: string): Promise<never[]> => {
      probed.push(url);
      return [];
    };

    const single = await rankLiveFeeds([feed('https://a.test/one.m3u8')], {
      probe,
    });
    ok('a single-feed station is returned untouched (no probe fired)',
      single.length === 1 && probed.length === 0);

    const mixed = await rankLiveFeeds(
      [
        feed('https://a.test/single.m3u8'),
        { url: 'https://b.test/video.mp4', hls: false },
        feed('https://c.test/ladder.m3u8'),
      ],
      { probe },
    );
    ok('the non-HLS feed is never fetched (no media slurp)',
      !probed.includes('https://b.test/video.mp4'));
    ok('probed exactly the two HLS feeds', probed.length === 2);
    ok('no ladder proven → exact playlist order (mp4 stays first)',
      JSON.stringify(mixed.map((f: { url: string }) => f.url)) ===
        JSON.stringify([
          'https://a.test/single.m3u8',
          'https://b.test/video.mp4',
          'https://c.test/ladder.m3u8',
        ]));
  }

  console.log('\n3) rankLiveFeeds — the Bloomberg start, the failures, the headers');
  {
    const ladder = [
      { uri: 'v/2160', width: 3840, height: 2160, bandwidth: 15_000_000, label: '2160p' },
      { uri: 'v/1080', width: 1920, height: 1080, bandwidth: 5_000_000, label: '1080p' },
      { uri: 'v/720', width: 1280, height: 720, bandwidth: 3_000_000, label: '720p' },
      { uri: 'v/480', width: 854, height: 480, bandwidth: 1_800_000, label: '480p' },
    ];
    let seenHeaders: Record<string, string> = {};
    const bloomberg = await rankLiveFeeds(
      [
        feed('https://bbg.test/feed1/master.m3u8'),
        feed('https://bbg.test/feed2/master.m3u8', {
          referer: 'https://bbg.test/',
          userAgent: 'BBG-Client/1.0',
        }),
      ],
      {
        probe: async (url, headers, timeoutMs) => {
          seenHeaders = { ...headers, __timeout: String(timeoutMs) };
          if (url.endsWith('feed2/master.m3u8')) return ladder;
          // feed 1: a master with exactly ONE rendition — not a ladder.
          return [
            { uri: 'v/1080x', width: 1920, height: 1080, bandwidth: 5_000_000, label: '1080p' },
          ];
        },
      },
    );
    ok('the station starts on its richest proven feed (Bloomberg: 2160p×4 first)',
      bloomberg[0].url === 'https://bbg.test/feed2/master.m3u8');
    ok('the single-rendition feed follows as the failover rung',
      bloomberg[1].url === 'https://bbg.test/feed1/master.m3u8');
    ok('the EXTVLCOPT referer/agent ride along as probe headers',
      seenHeaders.Referer === 'https://bbg.test/' &&
        seenHeaders['User-Agent'] === 'BBG-Client/1.0');
    ok('the probe runs with the capped channel-start timeout',
      Number(seenHeaders.__timeout) === LIVE_FEED_PROBE_TIMEOUT_MS);

    const throwing = await rankLiveFeeds(
      [feed('https://x.test/one.m3u8'), feed('https://x.test/two.m3u8')],
      {
        probe: async () => {
          throw new Error('CDN hung');
        },
      },
    );
    ok('a probe that throws degrades to playlist order (never rejects)',
      JSON.stringify(throwing.map((f: { url: string }) => f.url)) ===
        JSON.stringify(['https://x.test/one.m3u8', 'https://x.test/two.m3u8']));

    ok('headersForLiveFeed maps referer + userAgent only when present',
      JSON.stringify(headersForLiveFeed(feed('u', { referer: 'https://r.test/' }))) ===
        JSON.stringify({ Referer: 'https://r.test/' }) &&
        JSON.stringify(headersForLiveFeed(feed('u'))) === '{}');
  }

  console.log('\n4) the parse-level law — why a single-quality channel has no ladder');
  {
    const mediaPlaylist = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:6',
      '#EXTINF:6.0,',
      'seg-1.ts',
      '#EXTINF:6.0,',
      'seg-2.ts',
    ].join('\n');
    ok('a media playlist (no #EXT-X-STREAM-INF) parses to ZERO variants — the honest "no ladder"',
      parseMasterPlaylist(mediaPlaylist, 'https://x.test/live/index.m3u8').length === 0);

    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720',
      '720/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=854x480',
      '480/index.m3u8',
    ].join('\n');
    const parsed = parseMasterPlaylist(master, 'https://x.test/master.m3u8');
    ok('a real master parses to its rungs, tallest first',
      parsed.length === 2 && parsed[0].height === 720 && parsed[1].height === 480);
    ok('rung URIs resolve against the master (playable children)',
      parsed[0].uri === 'https://x.test/720/index.m3u8');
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

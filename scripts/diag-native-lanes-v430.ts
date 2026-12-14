/**
 * Live probe of the four v4.3.0 native lanes for a REAL Arabic series
 * episode videoId. Mirrors src/providers/arabic/youtubeNative.ts exactly.
 * Run: npx tsx scripts/diag-native-lanes-v430.ts <videoId>
 */
const videoId = process.argv[2] ?? 'dQw4w9WgXcQ';

const INVIDIOUS_WATCH_FEED =
  'https://raw.githubusercontent.com/train233kei/invidious-watch/main/instances.json';
const INVIDIOUS_APIS = [
  'https://invidious.ducks.party',
  'https://yt.chocolatemoo53.com',
  'https://invidious.darkness.services',
];
const PIPED_APIS = [
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.leptons.xyz',
  'https://pipedapi.ducks.party',
  'https://api.piped.private.coffee',
  'https://pipedapi.nosebs.ru',
];
const YT_ANDROID_UA =
  'com.google.android.youtube/21.38.35 (Linux; U; Android 16) gzip';
const YT_IOS_UA =
  'com.google.ios.youtube/21.38.3 (iPhone17,3; U; CPU iOS 26_2 like Mac OS X)';

const timeout = (ms: number) => {
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
};

const get = async (url: string, ms = 8000, headers: Record<string, string> = {}) => {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { headers, signal: timeout(ms) });
    const text = (await res.text()).slice(0, 400);
    return { ok: res.ok, status: res.status, ms: Date.now() - t0, text };
  } catch (e: unknown) {
    return { ok: false, status: 0, ms: Date.now() - t0, text: String((e as Error).message).slice(0, 120) };
  }
};

const post = async (url: string, body: unknown, ms = 8000, headers: Record<string, string> = {}) => {
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: timeout(ms),
    });
    const text = (await res.text()).slice(0, 400);
    return { ok: res.ok, status: res.status, ms: Date.now() - t0, text };
  } catch (e: unknown) {
    return { ok: false, status: 0, ms: Date.now() - t0, text: String((e as Error).message).slice(0, 120) };
  }
};

const summarize = (label: string, r: { ok: boolean; status: number; ms: number; text: string }) => {
  const verdict = r.ok ? 'OK' : 'FAIL';
  console.log(`  ${label}: ${verdict} status=${r.status} ${r.ms}ms :: ${r.text.replace(/\n/g, ' ').slice(0, 160)}`);
};

const main = async () => {
  console.log(`videoId=${videoId}\n`);

  console.log('— Lane 1: Invidious healthy-instance feed');
  summarize('feed', await get(INVIDIOUS_WATCH_FEED, 6000));
  for (const base of INVIDIOUS_APIS) {
    summarize(
      `static ${base}`,
      await get(`${base}/api/v1/videos/${videoId}?local=true`, 9000, { Accept: 'application/json' }),
    );
  }

  console.log('\n— Lane 2: Piped /streams');
  for (const base of PIPED_APIS) {
    summarize(`piped ${base}`, await get(`${base}/streams/${videoId}`, 9000, { Accept: 'application/json' }));
  }

  console.log('\n— Lane 4: tokenless Innertube battery');
  const clients = [
    {
      key: 'AIzaSyA8eiZmM1FaDVjRy-df2KTyQ_vz_yYM39w',
      ua: YT_ANDROID_UA,
      client: {
        clientName: 'ANDROID',
        clientVersion: '21.38.35',
        androidSdkVersion: 36,
        osName: 'Android',
        osVersion: '16',
        hl: 'ar',
      },
    },
    {
      key: 'AIzaSyB-63vPrdThhKuerbB2N_l7Kwwcxj6yUAc',
      ua: YT_IOS_UA,
      client: {
        clientName: 'IOS',
        clientVersion: '21.38.3',
        deviceMake: 'APPLE',
        deviceModel: 'iPhone17,3',
        osName: 'iPhone',
        osVersion: '26.2.23C64',
        hl: 'ar',
      },
    },
  ];
  for (const c of clients) {
    const r = await post(
      `https://www.youtube.com/youtubei/v1/player?key=${c.key}&prettyPrint=false`,
      { videoId, contentCheckOk: true, racyCheckOk: true, context: { client: c.client } },
      9000,
      { 'User-Agent': c.ua },
    );
    let playability = '?';
    let streams = 0;
    let hls = false;
    try {
      const full = await (await fetch(
        `https://www.youtube.com/youtubei/v1/player?key=${c.key}&prettyPrint=false`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': c.ua },
          body: JSON.stringify({ videoId, contentCheckOk: true, racyCheckOk: true, context: { client: c.client } }),
          signal: timeout(9000),
        },
      )).json();
      playability = full?.playabilityStatus?.status ?? 'none';
      streams = full?.streamingData?.formats?.length ?? 0;
      hls = !!full?.streamingData?.hlsManifestUrl;
    } catch { /* keep r.text summary */ }
    console.log(
      `  ${c.client.clientName}: ${r.ok ? 'OK' : 'FAIL'} status=${r.status} ${r.ms}ms playability=${playability} formats=${streams} hls=${hls}`,
    );
  }
};

void main();

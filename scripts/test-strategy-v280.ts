/**
 * v2.8.0 REGRESSION SUITE — the strategy rebuild, proven on the REAL
 * engine code (no network, no mocks of engine logic):
 *
 *   1. WAVE ROUTING — Arabic content skips the external lane and runs
 *      arabseed+dailymotion+mycima at wave 1 with YouTube alone at
 *      wave 2; foreign content runs everything but YouTube at wave 1.
 *   2. VERDICT-CACHE HONESTY (the retry-trap root fix) — timeouts are
 *      NEVER cached; definitive dead verdicts expire after 60s; healthy
 *      verdicts live 10 min; markLinkDead + clearProbeVerdicts work.
 *   3. PROBE/PLAYER UA ALIGNMENT — linkHeaders carries the same UA the
 *      probe sends (kept in sync with http.ts's PROVIDER_UA by an
 *      explicit equality check).
 *   4. THE ARABSEED episodeNumberOf NaN FIX — "الحلقة N" labels parse.
 *   5. THE QUERY-LADDER EARLY BREAK — one gated hit stops the search
 *      variant ladder; a zero-hit first query still lets later
 *      variants rescue.
 *   6. THE YOUTUBE LANE BUDGET — a budget whose lanes already failed
 *      returns null without touching the network.
 *   7. WATCH-PARTY TOKENIZED-URI TTL — a 3h-old Dailymotion/googlevideo
 *      cached URI is dropped, a plain 3h-old CDN file survives.
 *
 * Run: npx tsx scripts/test-strategy-v280.ts
 */

/* ------------------------------------------------------------------ XHR shim
 * linkHealth.probeLink is a raw XMLHttpRequest in React Native; Node has
 * none. This controllable stub lets each test script a verdict per URL:
 *   { verdict: 'healthy' }        -> readyState 2, 206, video/mp4
 *   { verdict: 'dead' }           -> readyState 2, 404, text/html
 *   { verdict: 'timeout' }        -> never fires (the probe timer rules)
 * plus a send counter so cached paths prove they never touched the wire.
 */
interface ScriptedResponse {
  verdict: 'healthy' | 'dead' | 'timeout';
}
const scripted = new Map<string, ScriptedResponse>();
const sendsByUrl = new Map<string, number>();

class NodeXhrShim {
  onreadystatechange: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  readyState = 0;
  responseText = '';
  private url = '';

  open(_method: string, url: string): void {
    this.url = url;
  }

  setRequestHeader(): void {
    // recorded but unused by the stub
  }

  getResponseHeader(name: string): string | null {
    if (name.toLowerCase() !== 'content-type') return null;
    const s = scripted.get(this.url);
    if (!s) return null;
    if (s.verdict === 'healthy') return 'video/mp4';
    return 'text/html';
  }

  abort(): void {
    // probeLink wraps abort in try/catch — nothing to do
  }

  send(): void {
    sendsByUrl.set(this.url, (sendsByUrl.get(this.url) ?? 0) + 1);
    const s = scripted.get(this.url);
    if (!s || s.verdict === 'timeout') return; // silence = timeout
    this.status = s.verdict === 'healthy' ? 206 : 404;
    this.readyState = 2;
    this.onreadystatechange?.();
  }
}

const asStore = new Map<string, string>();
const asyncStorageShim = {
  getItem: async (k: string) => asStore.get(k) ?? null,
  setItem: async (k: string, v: string) => {
    asStore.set(k, v);
  },
  removeItem: async (k: string) => {
    asStore.delete(k);
  },
};
// @ts-expect-error runtime shim for the probe
globalThis.XMLHttpRequest = NodeXhrShim;
// The app modules import the REAL AsyncStorage package — patch its CJS
// entry in require.cache BEFORE the first app import so every consumer
// (http.ts cookie jar, roomSourceCache) lands on the shim.
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asyncStorageShim,
} as unknown as (typeof require.cache)[string];

/* eslint-disable @typescript-eslint/no-var-requires -- CJS require AFTER the
 * globals exist, so the imported engine sees the shims. */
const {
  strategyWaveFor,
  providerTimeoutMs,
  isArabicOriginContent,
} = require('../src/providers/strategy');
const { providerForTest } = require('./helpers/providerForTest');
const { linkHeaders } = require('../src/providers/types');
const { episodeNumberOf } = require('../src/providers/arabic/arabseed');
const { findProviderMatches } = require('../src/providers/tmdbBridge');
const { probeLink, markLinkDead, clearProbeVerdicts } = require('../src/providers/linkHealth');
const { extractYouTubeStream, newYtLaneBudget } = require('../src/providers/arabic/youtube');
const { saveResolvedSource, loadResolvedSource } = require('../src/party/roomSourceCache');
const { PROVIDER_UA } = require('../src/providers/http');

let failed = 0;
let passed = 0;
const expect = (label: string, got: unknown, want: unknown) => {
  const ok = got === want;
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${label} => ${String(got)} (want ${String(want)})`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const linkFor = (url: string) => ({
  source: 'test',
  name: 'Test',
  url,
  type: 'mp4' as const,
  quality: 480,
});

async function main() {
  clearProbeVerdicts();

  /* ------------------------------------------------ 1. wave routing */
  console.log('\n--- 1. WAVE ROUTING (v3.3.0 FOCUS) ---');
  const arabseed = providerForTest('arabseed', 'site', 'ar');
  const dailymotion = providerForTest('dailymotion', 'official', 'ar');
  const mycima = providerForTest('mycima', 'site', 'ar');
  const youtube = providerForTest('youtube', 'official', 'ar');
  const embed = providerForTest('embed:rive', 'embed-server', 'en');
  const vidrock = providerForTest('vidrock', 'direct-api', 'en');
  const flixquest = providerForTest('fq:rive', 'direct-api', 'en');
  const unknown = providerForTest('someFutureSite', 'site', 'ar');
  // Arabic: EXACTLY the three proven-stable lanes.
  expect('arabic: arabseed wave 1', strategyWaveFor(arabseed, true), 1);
  expect('arabic: dailymotion wave 1', strategyWaveFor(dailymotion, true), 1);
  expect('arabic: youtube wave 2 (جسر يوتيوب أخيراً)', strategyWaveFor(youtube, true), 2);
  expect('arabic: mycima SKIPPED (focus)', strategyWaveFor(mycima, true), null);
  expect('arabic: embed skipped', strategyWaveFor(embed, true), null);
  expect('arabic: vidrock skipped', strategyWaveFor(vidrock, true), null);
  expect('arabic: flixquest skipped', strategyWaveFor(flixquest, true), null);
  // Foreign: vidrock ONLY — the whole swarm sits out.
  expect('foreign: vidrock wave 1', strategyWaveFor(vidrock, false), 1);
  expect('foreign: arabseed SKIPPED (focus)', strategyWaveFor(arabseed, false), null);
  expect('foreign: dailymotion SKIPPED (focus)', strategyWaveFor(dailymotion, false), null);
  expect('foreign: mycima SKIPPED', strategyWaveFor(mycima, false), null);
  expect('foreign: embed-server SKIPPED', strategyWaveFor(embed, false), null);
  expect('foreign: flixquest SKIPPED', strategyWaveFor(flixquest, false), null);
  expect('foreign: youtube SKIPPED (vidrock فقط)', strategyWaveFor(youtube, false), null);
  // Unknown/future providers join NOTHING by default under focus.
  expect('unknown: arabic null', strategyWaveFor(unknown, true), null);
  expect('unknown: foreign null', strategyWaveFor(unknown, false), null);
  expect('youtube budget 120s', providerTimeoutMs(youtube), 120_000);
  expect('dailymotion budget 60s', providerTimeoutMs(dailymotion), 60_000);
  expect('arabseed budget 45s', providerTimeoutMs(arabseed), 45_000);
  const arMeta = { tmdbId: 1, title: 'x', originalLanguage: 'ar', mediaType: 'tv' as const };
  expect('isArabicOrigin(ar)', isArabicOriginContent(arMeta), true);
  expect('isArabicOrigin(missing) → false (registry routes it to the Arabic fleet)', isArabicOriginContent({ ...arMeta, originalLanguage: null }), false);

  /* --------------------------------- 2. verdict-cache honesty */
  console.log('\n--- 2. VERDICT-CACHE HONESTY (the retry-trap fix) ---');
  scripted.set('https://cdn.test/timeout.mp4', { verdict: 'timeout' });
  scripted.set('https://cdn.test/dead.mp4', { verdict: 'dead' });
  scripted.set('https://cdn.test/live.mp4', { verdict: 'healthy' });

  // A timeout verdict is unhealthy for THIS pick but NOT cached:
  expect('timeout verdict false', await probeLink(linkFor('https://cdn.test/timeout.mp4')), false);
  // (the probe waited its full 4.5s timer; send() happened but stayed silent)
  sendsByUrl.clear();
  scripted.set('https://cdn.test/timeout.mp4', { verdict: 'healthy' });
  expect('timeout NOT cached (re-probe hits wire)', await probeLink(linkFor('https://cdn.test/timeout.mp4')), true);
  expect('re-probe touched the wire', sendsByUrl.get('https://cdn.test/timeout.mp4'), 1);

  // A definitive dead verdict caches (60s) — the failover walk stays fast:
  clearProbeVerdicts();
  sendsByUrl.clear();
  expect('dead verdict false', await probeLink(linkFor('https://cdn.test/dead.mp4')), false);
  expect('dead cached (no second wire hit)', await probeLink(linkFor('https://cdn.test/dead.mp4')), false);
  expect('second probe offline', sendsByUrl.get('https://cdn.test/dead.mp4'), 1);

  // ...but it EXPIRES: patch the clock past the 60s DEAD_TTL.
  const realNow = Date.now;
  Date.now = () => realNow() + 61_000;
  expect('dead verdict expired after 60s', await probeLink(linkFor('https://cdn.test/dead.mp4')), false);
  expect('expiry re-probed the wire', sendsByUrl.get('https://cdn.test/dead.mp4'), 2);
  Date.now = realNow;

  // Healthy verdicts cache long (10 min)…
  clearProbeVerdicts();
  sendsByUrl.clear();
  expect('healthy verdict true', await probeLink(linkFor('https://cdn.test/live.mp4')), true);
  expect('healthy cached', await probeLink(linkFor('https://cdn.test/live.mp4')), true);
  expect('second probe offline', sendsByUrl.get('https://cdn.test/live.mp4'), 1);
  Date.now = () => realNow() + 9 * 60_000;
  expect('healthy still cached at 9min', await probeLink(linkFor('https://cdn.test/live.mp4')), true);
  expect('still offline', sendsByUrl.get('https://cdn.test/live.mp4'), 1);
  Date.now = () => realNow() + 11 * 60_000;
  expect('healthy expired at 11min', await probeLink(linkFor('https://cdn.test/live.mp4')), true);
  expect('expired → wire again', sendsByUrl.get('https://cdn.test/live.mp4'), 2);
  Date.now = realNow;

  // markLinkDead drops a HEALTHY verdict (the v2.6.45 law)…
  sendsByUrl.clear();
  markLinkDead('https://cdn.test/live.mp4');
  expect('markLinkDead re-probes', await probeLink(linkFor('https://cdn.test/live.mp4')), true);
  expect('markLinkDead hit the wire', sendsByUrl.get('https://cdn.test/live.mp4'), 1);

  // …and clearProbeVerdicts empties everything.
  clearProbeVerdicts();
  sendsByUrl.clear();
  expect('cleared → wire again', await probeLink(linkFor('https://cdn.test/live.mp4')), true);
  expect('clearProbeVerdicts hit the wire', sendsByUrl.get('https://cdn.test/live.mp4'), 1);

  /* ------------------------------ 3. probe/player UA alignment */
  console.log('\n--- 3. PROBE/PLAYER UA ALIGNMENT ---');
  const h = linkHeaders({ ...linkFor('https://cdn.test/x.mp4'), referer: 'https://wecima.energy/' });
  expect('UA present on playback headers', h['User-Agent'], PROVIDER_UA);
  expect('UA equals PROVIDER_UA (drift guard)', h['User-Agent'], PROVIDER_UA);
  expect('Referer forwarded', h.Referer, 'https://wecima.energy/');
  const customUA = linkHeaders({
    ...linkFor('https://cdn.test/x.mp4'),
    headers: { 'User-Agent': 'CustomUA/1.0' },
  });
  expect('custom UA preserved', customUA['User-Agent'], 'CustomUA/1.0');
  const noRef = linkHeaders(linkFor('https://cdn.test/x.mp4'));
  expect('no Referer when none set', 'Referer' in noRef, false);
  expect('UA still present without referer', noRef['User-Agent'], PROVIDER_UA);

  /* ------------------------------ 4. arabseed episode NaN fix */
  console.log('\n--- 4. ARABSEED episodeNumberOf (NaN fix) ---');
  expect('"الحلقة 24" label parses', episodeNumberOf('الحلقة 24'), 24);
  expect('"الحلقة 1 الأولى" parses', episodeNumberOf('الحلقة 1 الأولى'), 1);
  expect('"-eps8" slug parses', episodeNumberOf('https://m.myseed.tv/x-eps8/'), 8);
  expect('bare digit parses', episodeNumberOf('24'), 24);
  expect('no number → null', episodeNumberOf('مسلسل تجربة'), null);

  /* ------------------------------ 5. query-ladder early break */
  console.log('\n--- 5. QUERY-LADDER EARLY BREAK ---');
  const meta = {
    tmdbId: 99,
    title: 'تجربة فريدة',
    arabicTitle: 'تجربة فريدة',
    mediaType: 'tv' as const,
    season: 1,
    episode: 1,
    year: 2020,
  };
  let searchCalls = 0;
  const hitProvider = providerForTest('hitp', 'site', 'ar', async (q: string) => {
    searchCalls += 1;
    return [
      {
        title: 'تجربة فريدة',
        matchTitle: 'تجربة فريدة',
        url: `https://hit.test/${encodeURIComponent(q)}`,
        year: 2020,
        type: 'series' as const,
      },
    ];
  });
  const matches = await findProviderMatches(meta, [hitProvider]);
  expect('hit found', matches.length, 1);
  expect('early break: ONE search call', searchCalls, 1);

  // Zero-hit first query → later variants still rescue (the ladder only
  // breaks on a gated hit, never on a miss). Two DISTINCT query variants
  // are needed for the ladder to have a second rung to climb.
  let calls2 = 0;
  const missThenHit = providerForTest('mth', 'site', 'ar', async () => {
    calls2 += 1;
    return calls2 === 1
      ? []
      : [
          {
            title: 'التجارب الأصيلة',
            matchTitle: 'التجارب الأصيلة',
            url: 'https://mth.test/1',
            year: 2020,
            type: 'series' as const,
          },
        ];
  });
  const meta2 = {
    ...meta,
    arabicTitle: 'التجارب الأصيلة',
    originalTitle: 'التجارب الأصيلة',
    title: 'A Wholly Unique Trial',
    englishTitle: 'A Wholly Unique Trial',
  };
  const matches2 = await findProviderMatches(meta2, [missThenHit]);
  expect('rescue match found', matches2.length, 1);
  expect('ladder continued past a miss', calls2, 2);

  /* ------------------------------ 6. YouTube lane budget */
  console.log('\n--- 6. YOUTUBE LANE BUDGET ---');
  const deadBudget = newYtLaneBudget();
  deadBudget.allowNative = false;
  deadBudget.allowWatch = false;
  deadBudget.allowPotServer = false;
  deadBudget.allowMint = false;
  const t0 = Date.now();
  expect('failed lanes return null instantly', await extractYouTubeStream('dQw4w9WgXcQ', deadBudget), null);
  expect('no lane re-burned (fast null)', Date.now() - t0 < 250, true);
  const fresh = newYtLaneBudget();
  expect('fresh budget armed', fresh.allowNative && fresh.allowWatch && fresh.allowPotServer && fresh.allowMint, true);

  /* --------------------------- 7. watch-party tokenized TTL */
  console.log('\n--- 7. WATCH-PARTY TOKENIZED-URI TTL ---');
  const content = {
    tmdbId: 42,
    mediaType: 'tv' as const,
    title: 'T',
    season: 1,
    episode: 2,
  };
  const DM_URI = 'https://www.dailymotion.com/cdn/manifest/video/x123/m3u8?sec=abc123';
  const PLAIN_URI = 'https://cdn63.cdn.makeup/d/abc123xyz';
  await saveResolvedSource(content, 'engine', { uri: DM_URI, kind: 'hls' });
  const freshDm = await loadResolvedSource(content);
  expect('fresh DM uri cached', freshDm?.uri, DM_URI);
  // Back-date the stored entries by 3h.
  const backdate = async (hours: number) => {
    const raw = asStore.get('flick.room.resolvedSource.v1');
    const parsed = JSON.parse(raw ?? '{}');
    parsed.savedAt = Date.now() - hours * 3600_000;
    asStore.set('flick.room.resolvedSource.v1', JSON.stringify(parsed));
  };
  await backdate(3);
  expect('3h-old DM uri dropped', await loadResolvedSource(content), null);
  await saveResolvedSource(content, 'engine', { uri: PLAIN_URI, kind: 'file' });
  await backdate(3);
  const plainKept = await loadResolvedSource(content);
  expect('3h-old plain file kept', plainKept?.uri, PLAIN_URI);

  /* ------------------------------------------ summary */
  console.log(
    `\n${failed ? `${failed} FAILED` : 'ALL PASSED'} (${passed} checks)`,
  );
  process.exit(failed ? 1 : 0);
}

void main();

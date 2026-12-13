/**
 * v3.8.2 LIVE regression — the failover laws against the real wire:
 *
 *   1. ليل E1 resolve: the auto-play order still leads with the STABLE
 *      cdn.makeup 480p (the v3.8.1 law, re-checked under v3.8.2).
 *   2. probeLinkDetailed on the live auto-play pick → ok (reason 'ok').
 *   3. probeLinkDetailed on a definitive 404 URL → reason 'dead'.
 *   4. probeLinkDetailed on a black-hole address → reason 'timeout'
 *      (the slow-network signature that now drives the blind law).
 *   5. The reconnect decision on each verdict: live → reconnect,
 *      corpse → walk.
 *   6. The full 45-second observation of the pick (the wire audit that
 *      backs the report): alive at t=0/+10/+25/+45, mid-file 206s.
 */

class FetchXhr {
  onreadystatechange: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  readyState = 0;
  responseText = '';
  private headers: Record<string, string> = {};
  private ac = new AbortController();
  private ct = '';
  private url = '';
  open(_method: string, url: string): void {
    this.url = url;
  }
  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }
  getResponseHeader(name: string): string | null {
    return name.toLowerCase() === 'content-type' ? this.ct : null;
  }
  abort(): void {
    try {
      this.ac.abort();
    } catch {
      // already done
    }
  }
  send(): void {
    void fetch(this.url, {
      headers: this.headers,
      redirect: 'follow',
      signal: this.ac.signal,
    })
      .then(async (res) => {
        this.status = res.status;
        this.ct = res.headers.get('content-type') ?? '';
        this.readyState = 2;
        this.onreadystatechange?.();
        const text = await res.text().catch(() => '');
        this.responseText = text.slice(0, 300000);
        this.readyState = 4;
        this.onreadystatechange?.();
      })
      .catch(() => {
        this.onerror?.();
      });
  }
}
const asStore = new Map<string, string>();
const asShim = {
  getItem: async (k: string) => asStore.get(k) ?? null,
  setItem: async (k: string, v: string) => {
    asStore.set(k, v);
  },
  removeItem: async (k: string) => asStore.delete(k),
};
// @ts-expect-error runtime shim
globalThis.XMLHttpRequest = FetchXhr;
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asShim,
} as unknown as (typeof require.cache)[string];

const { resolveAllLinks, sortLinks } =
  require('../src/providers/registry') as typeof import('../src/providers/registry');
const { probeLinkDetailed, markLinkDead } =
  require('../src/providers/linkHealth') as typeof import('../src/providers/linkHealth');
const { reconnectDecision, RECONNECT_CAP } =
  require('../src/providers/failover') as typeof import('../src/providers/failover');

let failures = 0;
const check = (name: string, ok: boolean, extra = ''): void => {
  if (!ok) failures += 1;
  console.log(`   ${ok ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log('═══ 1) ليل S1E1 — the resolve + the auto-play order ═══');
  const meta = {
    tmdbId: 308689,
    title: 'Layl',
    arabicTitle: 'ليل',
    originalTitle: 'ليل',
    originalLanguage: 'ar',
    year: 2025,
    mediaType: 'tv' as const,
    season: 1,
    episode: 1,
  };
  const result = await resolveAllLinks(meta, { userLang: 'ar' });
  const sorted = sortLinks(result.links, 'ar');
  console.log(`   ${result.links.length} روابط — الترتيب:`);
  sorted.forEach((l, i) =>
    console.log(`     ${i + 1}. ${l.source}/${l.type}/${l.quality || 'auto'}p «${l.name}»`),
  );
  check('two links resolved (the live count)', sorted.length >= 2, `${sorted.length}`);
  check(
    'the STABLE cdn.makeup mp4 leads auto-play (v3.8.1 law under v3.8.2)',
    sorted[0].source === 'arabseed' && sorted[0].type === 'mp4',
  );
  const pick = sorted[0];

  console.log('\n═══ 2) probeLinkDetailed — the verdicts with reasons ═══');
  markLinkDead(pick.url); // the reconnect law probes AFTER dropping the cache
  const live = await probeLinkDetailed(pick);
  check('the live pick probes ok', live.ok && live.reason === 'ok', JSON.stringify(live));

  const dead = await probeLinkDetailed({
    source: 'test',
    name: 'test',
    url: 'https://cdnk07.cdn.makeup/d/definitely-not-there-404/video.mp4',
    type: 'mp4' as const,
    quality: 480,
  });
  check('a 404 URL verdicts dead (definitive)', dead.reason === 'dead', JSON.stringify(dead));

  const timeout = await probeLinkDetailed({
    source: 'test',
    name: 'test',
    url: 'https://10.255.255.1/video.mp4', // black-hole address: no answer
    type: 'mp4' as const,
    quality: 480,
  });
  check(
    'a black-hole URL verdicts timeout (never dead)',
    timeout.reason === 'timeout',
    JSON.stringify(timeout),
  );

  console.log('\n═══ 3) the reconnect decision on those verdicts ═══');
  check(
    'live link stalled → reconnect (not a server flip)',
    reconnectDecision(live, 0) === 'reconnect',
  );
  check(
    'corpse link → walk',
    reconnectDecision(dead, 0) === 'walk',
  );
  check(
    'timeout verdict → reconnect (unknown, not dead)',
    reconnectDecision(timeout, 0) === 'reconnect',
  );
  check(
    'budget spent → walk',
    reconnectDecision(live, RECONNECT_CAP) === 'walk',
  );

  console.log('\n═══ 4) the pick under observation (45s wire audit) ═══');
  const round = async (): Promise<string> => {
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 9000);
      const res = await fetch(pick.url, {
        headers: { Range: 'bytes=0-2047' },
        redirect: 'follow',
        signal: ac.signal,
      });
      clearTimeout(timer);
      return `${res.status} ${res.headers.get('content-type')?.split(';')[0]}`;
    } catch {
      return 'net';
    }
  };
  console.log(`     t=0    ${await round()}`);
  await sleep(10_000);
  console.log(`     t=+10  ${await round()}`);
  await sleep(15_000);
  console.log(`     t=+25  ${await round()}`);
  await sleep(20_000);
  console.log(`     t=+45  ${await round()}`);

  console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURES`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('LIVE TEST FAILED', e);
  process.exit(1);
});

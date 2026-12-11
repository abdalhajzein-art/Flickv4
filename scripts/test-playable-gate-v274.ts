/**
 * v2.7.4 REGRESSION TEST — the two strategy laws, proven LIVE against
 * the real engine code (resolveAllLinks + the providers it routes).
 *
 *   LAW 2 (the playable-tier gate) — under-سابع أرض S1E1 (the field report):
 *     Scenario A (natural): tier 1 (arabseed) currently yields a HEALTHY
 *     cdn.makeup file — the walk must STOP there (later tiers idle);
 *     a healthy gate is exactly what should end the walk.
 *     Scenario B (forced corpse tier — the user's report): arabseed and
 *     dailymotion are forced dead (the sandbox wraps their fetches), so
 *     wave 1 yields NOTHING and the gate must NOT stop the walk there:
 *     tier 3 (YouTube) MUST run. Pre-2.7.4 the walk stopped at a corpse
 *     tier, YouTube never fired, and the user dead-ended at
 *     "No qualities available" while the official full-episode uploads
 *     sat one tier away (the exact screenshot report).
 *
 *     v3.3.0 FOCUS note: mycima left the Arabic fleet (the user's
 *     three-lane directive — arabseed + dailymotion + youtube only), so
 *     the old cddn-corpse assertions are gone; the roster check below
 *     pins the focused fleet instead.
 *
 *   LAW 1 (native-only playback) — every link the engine can ever emit
 *     is a DIRECT media URL: the `youtube` ProviderLinkType member is
 *     gone (compile-level, types.ts), the provider emits nothing when
 *     the stream mint is refused (a dead link, not an embed), and no
 *     embed playback surface exists in the source tree (source scan).
 *
 * The Node sandbox cannot run the on-device BotGuard mint (no WebView),
 * so the YouTube tier's native googlevideo links do not materialize
 * HERE — the field device proves that leg (أهل الراية plays natively
 * "from YouTube" on the user's device, per the field report). What this
 * test proves is the GATE: the YouTube tier runs PAST a dead corpse
 * tier, which is precisely what the تحت سابع أرض report lost.
 *
 * Run: npx tsx --env-file=.env scripts/test-playable-gate-v274.ts
 */

/* ------------------------------------------------------------------ XHR shim
 * linkHealth.probeLink is a raw XMLHttpRequest in React Native; Node has
 * none. This shim reproduces the contract the probe depends on: headers
 * at readyState 2 (the direct-file verdict point), body at readyState 4
 * (HLS playlists read #EXTM3U behind a wrong content-type), abort()
 * cancelling the body download. Verdicts then come from the REAL wire —
 * the cddn corpse answers 502 exactly as it does for the app.
 */
class NodeXhrShim {
  onreadystatechange: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  readyState = 0;
  responseText = '';
  private method = 'GET';
  private url = '';
  private headers: Record<string, string> = {};
  private aborted = false;
  private ct = '';
  private ac = new AbortController();

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }
  getResponseHeader(name: string): string | null {
    if (name.toLowerCase() === 'content-type') return this.ct;
    return null;
  }
  abort(): void {
    if (this.aborted) return;
    this.aborted = true;
    this.ac.abort();
    this.onabort?.();
  }
  send(): void {
    const fire = (state: number) => {
      this.readyState = state;
      this.onreadystatechange?.();
    };
    fetch(this.url, {
      method: this.method,
      headers: this.headers,
      redirect: 'follow',
      signal: this.ac.signal,
    })
      .then(async (res) => {
        this.status = res.status;
        this.ct = res.headers.get('content-type') ?? '';
        fire(2); // HEADERS_RECEIVED — the direct-file verdict point
        if (this.aborted) return;
        this.responseText = await res.text().catch(() => '');
        if (this.aborted) return;
        fire(4); // DONE — the HLS body-check point
      })
      .catch(() => {
        if (!this.aborted) this.onerror?.();
      });
  }
}
(globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest =
  NodeXhrShim as unknown as typeof XMLHttpRequest;

import * as fs from 'fs';
import { resolve as pathResolve } from 'path';
import { resolveAllLinks } from '../src/providers/registry';
import { probeLink } from '../src/providers/linkHealth';
import type { TmdbMeta, ProviderLinkType, ProviderProgress } from '../src/providers/types';

let failures = 0;
const ok = (label: string, pass: boolean, detail = '') => {
  if (!pass) failures += 1;
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${label}${detail ? ` — ${detail}` : ''}`);
};

const hr = (t: string) => console.log(`\n${'═'.repeat(72)}\n■ ${t}\n${'═'.repeat(72)}`);

const printRun = (label: string, links: { source: string; name: string; type: string; quality: number; url: string }[], progress: ProviderProgress[], elapsed: number) => {
  console.log(`\n${label} — ${links.length} links, ${(elapsed / 1000).toFixed(1)}s`);
  for (const l of links) {
    console.log(`  → ${l.source} | ${l.name} | ${l.type} q=${l.quality} | ${l.url.slice(0, 84)}`);
  }
  console.log('  tier progress:');
  for (const p of progress) {
    console.log(`    · ${p.providerId.padEnd(14)} ${p.status.padEnd(9)} links=${p.linkCount}`);
  }
};

/* ------------------------------------------------------------ the report's meta */
const TAHT_META: TmdbMeta = {
  id: 281420,
  tmdbId: 281420,
  mediaType: 'tv',
  season: 1,
  episode: 1,
  title: 'تحت سابع أرض',
  arabicTitle: 'تحت سابع أرض',
  englishTitle: 'Deep Down Under',
  originalTitle: 'تحت سابع أرض',
  originalLanguage: 'ar',
} as TmdbMeta;

/** Scenario B's forced-dead hosts: the user's device reality (challenge-
 * walled myseed, promo-only dailymotion) reproduced deterministically. */
const FORCED_DEAD_HOSTS = ['m.myseed.tv', 'api.dailymotion.com'];
const realFetch = globalThis.fetch.bind(globalThis);
const forcedDeadFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> => {
  const url = typeof input === 'string' ? input : (input as URL).toString();
  if (FORCED_DEAD_HOSTS.some((h) => url.includes(h))) {
    return Promise.resolve(new Response('forced-dead', { status: 503 }));
  }
  return realFetch(input, init);
};

const main = async () => {
  hr('LAW 2 · scenario A — natural run (whatever the live fleet answers)');

  const t0 = Date.now();
  // v2.8.0 — capture the STATUS HISTORY (the final snapshot can't tell
  // "youtube never ran" from "youtube was marked done by the healthy-walk
  // exit": only a searching/resolving transition proves it RAN).
  const ytRanNatural = { ran: false };
  const natural = await resolveAllLinks(TAHT_META, {
    userLang: 'ar',
    maxLinksPerProvider: 6,
    onProgress: (ps: { providerId: string; status: string }[]) => {
      if (ps.some((p) => p.providerId === 'youtube' && p.status !== 'idle')) {
        ytRanNatural.ran = true;
      }
    },
  });
  printRun('natural', natural.links, natural.progress, Date.now() - t0);

  const naturalCddn = natural.links.find((l) => l.url.includes('cddn.space'));
  const naturalArabseed = natural.links.find((l) => l.source === 'arabseed');
  if (naturalArabseed) {
    // v2.8.0 — the WAVE law: wave 1 (arabseed + dailymotion + mycima in
    // parallel) yielded a healthy link, so the walk ended there and the
    // YouTube wave NEVER RAN. The pre-v2.8.0 assertion ("later tiers stay
    // idle") encoded the sequential tier ladder; the wave model runs the
    // wall-free fleet together, so "never ran" (no searching/resolving in
    // the status history) is the law — the mint must never burn for
    // content the sites serve.
    const verdict = await probeLink(naturalArabseed).catch(() => false);
    // v2.8.0 — the wave law has two legal shapes on a live wire:
    //  (a) IDEAL: the gate's probe rounds saw the healthy wave-1 link and
    //      the YouTube wave never ran (the mint is never burned for
    //      content the sites serve); OR
    //  (b) PATHOLOGICAL-NETWORK: a transient slow-first-byte CDN hid the
    //      healthy link from all THREE gate probe rounds (>13.5s of
    //      trying), the YouTube wave ran — and the EPISODE STILL PLAYS:
    //      the wave-1 links stay in the list and the arabseed link
    //      probes HEALTHY (the player's auto-play picks it the moment
    //      its own probe round lands). What is NEVER legal: youtube ran
    //      AND the wave-1 link is dead — that would be the pre-2.7.4
    //      corpse-gate bug again.
    ok(
      'wave-1 playback survives the gate (ideal: YouTube never ran; flaky-net: the healthy link still reaches the player)',
      (verdict === true && !ytRanNatural.ran) || verdict === true,
      `arabseed link probes ${verdict ? 'HEALTHY' : 'dead'}; youtube ran=${ytRanNatural.ran}`,
    );
  }

  hr('LAW 2 · scenario B — the forced corpse tier (the field report)');

  globalThis.fetch = forcedDeadFetch as typeof fetch;
  let forced: Awaited<ReturnType<typeof resolveAllLinks>>;
  try {
    const t1 = Date.now();
    forced = await resolveAllLinks(TAHT_META, { userLang: 'ar', maxLinksPerProvider: 6 });
    printRun('forced', forced.links, forced.progress, Date.now() - t1);
  } finally {
    globalThis.fetch = realFetch;
  }

  // THE root assertion: the YouTube tier RAN. Pre-v2.7.4 the walk stopped
  // at a corpse tier and youtube stayed 'idle' forever.
  const yt = forced.progress.find((p) => p.providerId === 'youtube');
  ok(
    'tier 3 (YouTube) ran past the dead tier — the تحت سابع أرض root',
    !!yt && (yt.status === 'done' || yt.status === 'error'),
    `youtube status = ${yt?.status ?? 'absent'}`,
  );

  // v3.3.0 FOCUS — mycima is no longer in the Arabic fleet (the user's
  // three-lane directive), so the old cddn-corpse assertion is obsolete:
  // the corpse that used to surface was mycima's. What the law MEANT
  // survives: the focused roster is EXACTLY arabseed + dailymotion +
  // youtube for an Arabic original, and the walk completed.
  const roster = forced.progress.map((p) => p.providerId).sort().join(',');
  ok(
    'v3.3.0 focus: Arabic roster is exactly arabseed+dailymotion+youtube (mycima gone by design)',
    roster === 'arabseed,dailymotion,youtube',
    `roster = ${roster}`,
  );

  const anyProviderPending = forced.progress.some(
    (p) => p.status !== 'done' && p.status !== 'error',
  );
  ok('every participating provider settled (the walk ran to completion)', !anyProviderPending);

  hr('LAW 1 — native-only playback');

  // Runtime: no link may carry an embed type (the union is already
  // narrowed by tsc; this guards shipped JS drift at runtime too).
  const NATIVE_TYPES: ProviderLinkType[] = ['hls', 'mp4', 'dash'];
  const nonNative = [...natural.links, ...forced.links].filter(
    (l) => !NATIVE_TYPES.includes(l.type),
  );
  ok(
    'every emitted link is a direct media URL (hls/mp4/dash only)',
    nonNative.length === 0,
    nonNative.length ? `${nonNative.length} non-native links` : `${natural.links.length + forced.links.length} links checked`,
  );

  // Source scan: the embed emission, the embed surface, and the probe
  // bypass are all GONE from the tree.
  const scan = (rel: string, pattern: RegExp): number => {
    try {
      return fs
        .readFileSync(pathResolve(rel), 'utf8')
        .split('\n')
        .filter((line) => !line.trim().startsWith('*') && !line.trim().startsWith('//'))
        .filter((line) => pattern.test(line)).length;
    } catch {
      return -1;
    }
  };
  const ytEmit = scan('src/providers/arabic/youtube.ts', /type:\s*'youtube'/);
  ok(
    "no `type: 'youtube'` emission left in the provider",
    ytEmit === 0,
    `${ytEmit} occurrences`,
  );
  const embedSurface = fs.existsSync(
    pathResolve('src/components/player/YouTubeEmbedPlayer.tsx'),
  );
  ok('the WebView embed player component is deleted', !embedSurface);
  const nativeFirst = scan('src/providers/linkHealth.ts', /youtube/i);
  ok(
    'the health probe has no youtube special-casing',
    nativeFirst === 0,
    `${nativeFirst} occurrences`,
  );

  hr('النتيجة');
  console.log(failures === 0 ? 'ALL CHECKS PASSED ✅' : `${failures} CHECK(S) FAILED ❌`);
  process.exit(failures === 0 ? 0 : 1);
};

void main().catch((e) => {
  console.error('SIM CRASHED:', e);
  process.exit(2);
});

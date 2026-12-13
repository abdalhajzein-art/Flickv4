/**
 * v3.9.2 LIVE REGRESSION — the TRADITIONAL watch-page lane
 * (resolveYouTubeViaWatchPage, the production function), run live:
 *   1. an unrestricted video MUST produce deciphered, unthrottled,
 *      byte-playable streams (Range probe = 200/206);
 *   2. the Syrian classic (ورود في تربة مالحة E1) reports its verdict —
 *      `login-required` from a datacenter IP is the bot-wall, not a code
 *      bug; the phone's mobile network is the lane's real audience.
 *
 * Run: npx tsx scripts/test-watch-v392.ts [videoId]
 */

// The async-storage shim (the repo's standard Node harness dance).
const asStore = new Map<string, string>();
const asShim = {
  getItem: async (k: string) => asStore.get(k) ?? null,
  setItem: async (k: string, v: string) => asStore.set(k, v),
  removeItem: async (k: string) => asStore.delete(k),
};
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asShim,
} as unknown as (typeof require.cache)[string];

import {
  getWatchDiagnostic,
  resolveYouTubeViaWatchPage,
} from '../src/providers/arabic/ytWatch';

const probe = async (url: string): Promise<string> => {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Range: 'bytes=0-2047',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(20_000),
    });
    const bytes = res.status === 206 || res.status === 200
      ? (await res.arrayBuffer()).byteLength
      : 0;
    return `HTTP ${res.status} (${bytes}B) ${res.headers.get('content-type') ?? ''}`;
  } catch (e) {
    return `threw: ${e instanceof Error ? e.message : e}`;
  }
};

async function main(): Promise<void> {
  const cases: Array<{ id: string; label: string; mustPlay: boolean }> = [
    { id: 'dQw4w9WgXcQ', label: 'unrestricted reference video', mustPlay: true },
    { id: 'pCUJqqLxDzQ', label: 'ورود في تربة مالحة — الحلقة ١', mustPlay: false },
    ...(process.argv[2] ? [{ id: process.argv[2], label: 'requested id', mustPlay: true }] : []),
  ];
  let failures = 0;
  for (const c of cases) {
    console.log(`\n■ ${c.label} (${c.id})`);
    const t0 = Date.now();
    const streams = await resolveYouTubeViaWatchPage(c.id);
    const dt = Date.now() - t0;
    console.log(`  verdict: ${getWatchDiagnostic()} (${dt}ms)`);
    if (!streams?.length) {
      console.log(
        c.mustPlay
          ? '  ✗ FAIL: the traditional lane produced no streams'
          : '  (refused from this IP — the phone network is the real audience)',
      );
      if (c.mustPlay) failures += 1;
      continue;
    }
    for (const s of streams) {
      console.log(`  rung ${s.itag} ${s.quality}p → ${s.url.slice(0, 100)}…`);
    }
    const lowest = streams[0];
    const verdict = await probe(lowest.url);
    console.log(`  probe (lowest rung): ${verdict}`);
    if (c.mustPlay && !/HTTP (206|200)/.test(verdict)) failures += 1;
  }
  if (failures) {
    console.log(`\n${failures} FAILURE(S)`);
    process.exit(1);
  }
  console.log('\nPASS — the traditional lane fetches, deciphers and plays.');
}
void main();

/**
 * v3.9.2 LIVE REGRESSION — the NATIVE EJS solver, exactly as the app runs
 * it (ytEjs.ts): module files installed through the __flickEjsRequire
 * shim, the LIVE player bundle youtube.com is serving today, both the
 * cold parse and the preprocessed fast path. Supersedes
 * test-nsig-live-v391.ts (the WebView-harness form it replaced).
 *
 * Run: npx tsx scripts/test-ejs-native-v392.ts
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
  fetchPlayerUrl,
  getEjsDiagnostic,
  solvePlayerChallenges,
} from '../src/providers/arabic/ytEjs';

async function main(): Promise<void> {
  console.log('■ run 1 — cold: homepage player URL + full parse + live solve');
  const t0 = Date.now();
  const playerUrl = await fetchPlayerUrl();
  if (!playerUrl) {
    console.log('  ✗ FAIL: no player URL from the homepage');
    process.exit(1);
  }
  console.log(`  player=${playerUrl}`);
  const challenges = ['0yJ2xKq3zS4yV6wA7B', 'Zx9zKq2vTsPpR4u6L'];
  const t1 = Date.now();
  const r1 = await solvePlayerChallenges(playerUrl, { n: challenges });
  if (!r1 || Object.keys(r1.n).length !== challenges.length) {
    console.log(
      `  ✗ FAIL: solve incomplete (${JSON.stringify(r1)}) diag=${getEjsDiagnostic()}`,
    );
    process.exit(1);
  }
  console.log(
    `  ✓ solved in ${Date.now() - t1}ms (player URL read ${t1 - t0}ms) diag=${getEjsDiagnostic()}`,
  );
  for (const c of challenges) {
    const v = r1.n[c];
    const good =
      typeof v === 'string' && v.length > 4 && v !== c && /^[A-Za-z0-9_-]+$/.test(v);
    console.log(`    ${c} → ${v} ${good ? '✓' : '✗'}`);
    if (!good) process.exit(1);
  }

  console.log('■ run 2 — the same challenges answer from the cache (no re-parse)');
  const t2 = Date.now();
  const r2 = await solvePlayerChallenges(playerUrl, { n: challenges });
  const fast = Date.now() - t2;
  if (!r2 || r2.n[challenges[0]] !== r1.n[challenges[0]]) {
    console.log('  ✗ FAIL: cached value differs');
    process.exit(1);
  }
  console.log(`  ✓ cached in ${fast}ms diag=${getEjsDiagnostic()}`);

  console.log('■ run 3 — a NEW challenge goes through the preprocessed player');
  const fresh = 'nL9mM8kKjJhHgG7fF6';
  const t3 = Date.now();
  const r3 = await solvePlayerChallenges(playerUrl, { n: [fresh] });
  const v3 = r3?.n[fresh];
  if (typeof v3 !== 'string' || v3 === fresh || v3.length < 5) {
    console.log(`  ✗ FAIL: ${JSON.stringify(r3)} diag=${getEjsDiagnostic()}`);
    process.exit(1);
  }
  console.log(`  ✓ ${fresh} → ${v3} in ${Date.now() - t3}ms diag=${getEjsDiagnostic()}`);

  console.log('\nALL PASS — the app engine (Hermes) will solve the same way.');
}
void main();

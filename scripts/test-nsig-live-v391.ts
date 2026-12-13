/**
 * v3.9.1 LIVE REGRESSION — the FULL n-challenge solve path, exactly as the
 * hidden youtube.com WebView will run it on the phone.
 *
 * The path under test is the production one: `buildEjsSolveJs` (the snippet
 * ytNsig.ts hands webviewEval) evaluated against a stood-up `window` whose
 * `fetch` is Node's real one — so the snippet must:
 *   1. read the player URL from the LIVE homepage (no ytcfg in this fake
 *      page → the '/'-fetch fallback),
 *   2. fetch the ~3 MB player bundle youtube.com is serving TODAY,
 *   3. install the vendored EJS solver via INDIRECT eval (the page contract),
 *   4. solve the n-challenges,
 *   5. cache (preprocessed player + solved map) and answer the second call
 *      from the cache without re-fetching.
 *
 * Run: npx tsx scripts/test-nsig-live-v391.ts
 */

import { buildEjsSolveJs } from '../src/providers/arabic/ytNsig';

const fakePageEval = async (code: string): Promise<unknown> => {
  // The WebView's __flickEval: `eval(req.code)` with the result posted
  // back JSON-shaped. Same semantics here.
  const result = await (eval(code) as Promise<unknown>);
  return result;
};

async function main(): Promise<void> {
  // The fake page: `window` IS the global (indirect eval's `var lib=…`
  // lands on globalThis, which is exactly what a page's top-level var is).
  (globalThis as Record<string, unknown>).window = globalThis;

  // The page resolves relative URLs natively; Node's fetch demands absolute
  // ones — bridge that exactly like a document base would.
  const rawFetch = globalThis.fetch.bind(globalThis);
  const BASE = 'https://www.youtube.com';
  (globalThis as { fetch: typeof fetch }).fetch = ((input: RequestInfo | URL,
    init?: RequestInit) => {
    const url =
      typeof input === 'string' && input.startsWith('/')
        ? BASE + input
        : input;
    return rawFetch(url as RequestInfo, init);
  }) as typeof fetch;

  const challenges = ['0yJ2xKq3zS4yV6wA7B', 'Zx9zKq2vTsPpR4u6L'];
  console.log('■ run 1 — cold install + live player solve');
  const t0 = Date.now();
  const r1 = (await fakePageEval(buildEjsSolveJs(challenges))) as {
    solved?: Record<string, string>;
    playerUrl?: string;
    preprocessed?: boolean;
    error?: string;
  };
  const dt1 = Date.now() - t0;
  if (!r1 || r1.error || !r1.solved) {
    console.log('  ✗ FAIL:', JSON.stringify(r1)?.slice(0, 300));
    process.exit(1);
  }
  console.log(
    `  ✓ solved in ${dt1}ms · player=${r1.playerUrl} · preprocessed=${r1.preprocessed}`,
  );
  let pass = true;
  for (const c of challenges) {
    const v = r1.solved[c];
    const good =
      typeof v === 'string' &&
      v.length > 4 &&
      v !== c &&
      /^[A-Za-z0-9_-]+$/.test(v);
    console.log(`    ${c} → ${v} ${good ? '✓' : '✗'}`);
    if (!good) pass = false;
  }
  if (!pass) process.exit(1);

  console.log('■ run 2 — the page cache fast path (no re-fetch)');
  const t2 = Date.now();
  const r2 = (await fakePageEval(buildEjsSolveJs(challenges))) as {
    solved?: Record<string, string>;
    cached?: boolean;
  };
  const dt2 = Date.now() - t2;
  if (!r2?.cached || !r2.solved) {
    console.log('  ✗ FAIL: cache path not taken:', JSON.stringify(r2)?.slice(0, 200));
    process.exit(1);
  }
  console.log(`  ✓ cached in ${dt2}ms`);
  if (r2.solved[challenges[0]] !== r1.solved[challenges[0]]) {
    console.log('  ✗ FAIL: cached value differs from the solved one');
    process.exit(1);
  }

  console.log('■ run 3 — a NEW challenge goes through the preprocessed player');
  const fresh = 'nL9mM8kKjJhHgG7fF6';
  const t3 = Date.now();
  const r3 = (await fakePageEval(buildEjsSolveJs([fresh]))) as {
    solved?: Record<string, string>;
  };
  const dt3 = Date.now() - t3;
  const v3 = r3?.solved?.[fresh];
  if (typeof v3 !== 'string' || v3 === fresh || v3.length < 5) {
    console.log('  ✗ FAIL:', JSON.stringify(r3)?.slice(0, 200));
    process.exit(1);
  }
  console.log(`  ✓ ${fresh} → ${v3} in ${dt3}ms (preprocessed, no full parse)`);

  console.log('\nALL PASS — the phone page will solve the same way.');
}

void main();

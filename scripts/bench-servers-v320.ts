/**
 * v3.2.0 — WHY does the engine emit only ONE link for بخمس ارواح when
 * the watch page offers FOUR servers (native + vidara + vidmoly + voe)?
 *
 * Runs arabseed's OWN search → loadLinks chain on the real wire and
 * prints EVERY onLink emission plus every server-node decision, so the
 * exact drop-point becomes visible.
 *
 * Run: npx tsx --env-file=.env scripts/bench-servers-v320.ts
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
        this.responseText = text.slice(0, 4096);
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
  removeItem: async (k: string) => {
    asStore.delete(k);
  },
};
// @ts-expect-error runtime shim for the probe
globalThis.XMLHttpRequest = FetchXhr;
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asShim,
} as unknown as (typeof require.cache)[string];

const { arabseedProvider } = require('../src/providers/arabic/arabseed');
const { loadExtractor } = require('../src/providers/extractors');

async function main(): Promise<void> {
  // 1. Search
  const results = await arabseedProvider.search('بخمس ارواح');
  console.log(`search → ${results.length} نتيجة`);
  for (const r of results.slice(0, 6)) {
    console.log(`  · «${r.title}» ${r.url.slice(0, 70)} eps=${(r as { episodes?: unknown[] }).episodes?.length ?? '?'}`);
  }
  const series = results.find((r: { episodes?: unknown[] }) => (r.episodes?.length ?? 0) > 5) ?? results[0];
  if (!series) throw new Error('no series result');

  // 2. loadLinks on the series entry (same entry the engine uses).
  console.log(`\nloadLinks على «${series.title}» …`);
  const emitted: { source: string; name: string; quality: number; url: string }[] = [];
  await arabseedProvider.loadLinks(series.url, (link: { source: string; name: string; quality: number; url: string }) => {
    emitted.push(link);
    console.log(`  ✓ انبعث: ${link.source} «${link.name}» q=${link.quality} ${link.url.slice(0, 80)}`);
  });
  console.log(`\nالمجموع: ${emitted.length} رابط من السيرفرات الأربعة`);

  // 3. Direct vidara probe for comparison (bypasses the watch page).
  console.log('\n— فحص vidara مباشرة —');
  await loadExtractor('https://vidara.to/e/dfrkIWehbx9eb', 'https://m.myseed.tv/', (link: { source: string; name: string }) => {
    console.log(`  ✓ vidara مباشر: «${link.name}»`);
  }).catch((e: unknown) => console.log('  ✗ vidara فشل:', String(e).slice(0, 80)));
}

main().catch((e) => {
  console.error('FAILED', e);
  process.exit(1);
});

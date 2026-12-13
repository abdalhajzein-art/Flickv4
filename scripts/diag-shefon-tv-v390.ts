class FetchXhr {
  onreadystatechange: (() => void) | null = null; onerror: (() => void) | null = null; onabort: (() => void) | null = null;
  status = 0; readyState = 0; responseText = '';
  private headers: Record<string, string> = {}; private ac = new AbortController(); private ct = ''; private url = '';
  open(_m: string, url: string): void { this.url = url; }
  setRequestHeader(n: string, v: string): void { this.headers[n] = v; }
  getResponseHeader(n: string): string | null { return n.toLowerCase() === 'content-type' ? this.ct : null; }
  abort(): void { try { this.ac.abort(); } catch {} }
  send(): void {
    void fetch(this.url, { headers: this.headers, redirect: 'follow', signal: this.ac.signal })
      .then(async (res) => { this.status = res.status; this.ct = res.headers.get('content-type') ?? ''; this.readyState = 2; this.onreadystatechange?.();
        const text = await res.text().catch(() => ''); this.responseText = text.slice(0, 300000); this.readyState = 4; this.onreadystatechange?.(); })
      .catch(() => { this.onerror?.(); });
  }
}
const asStore = new Map<string, string>();
const asShim = { getItem: async (k: string) => asStore.get(k) ?? null, setItem: async (k: string, v: string) => { asStore.set(k, v); }, removeItem: async (k: string) => asStore.delete(k) };
// @ts-expect-error runtime shim
globalThis.XMLHttpRequest = FetchXhr;
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = { id: asPath, filename: asPath, loaded: true, exports: asShim } as unknown as (typeof require.cache)[string];

const { dailymotionProvider } = require('/home/z/my-project/flickv4/src/providers/arabic/dailymotion');
const { resolveAllLinks, sortLinks } = require('/home/z/my-project/flickv4/src/providers/registry');

async function main() {
  // شيفون as the DETAIL PAGE sends it (movieSeries flip: tv shape, S1E1)
  const meta = {
    tmdbId: 1368966, title: 'شيفون', arabicTitle: 'شيفون', originalTitle: 'شيفون',
    originalLanguage: 'ar', year: 2011, mediaType: 'tv' as const, season: 1, episode: 1,
  };
  console.log('═══ شيفون S1E1 بميتا المسلسل (كما ترسلها شاشة التفاصيل) ═══');
  const dmLinks: unknown[] = [];
  await dailymotionProvider.resolveTmdb(meta as never, (l: never) => dmLinks.push(l));
  console.log(`   DM مباشرة: ${dmLinks.length} رابط`);
  dmLinks.forEach((l) => console.log(`   · ${JSON.stringify(l).slice(0, 130)}`));

  console.log('\n═══ المشي الكامل (الموجات الثلاث كما هي) ═══');
  const t = Date.now();
  const result = await resolveAllLinks(meta as never, { userLang: 'ar' });
  const sorted = sortLinks(result.links, 'ar');
  console.log(`   ${((Date.now()-t)/1000).toFixed(1)}s — ${sorted.length} رابط:`);
  sorted.forEach((l, i) => console.log(`   ${i+1}. ${l.source}/${l.type}/${l.quality||'auto'}p «${String(l.name??'').slice(0,44)}»`));
  result.progress.forEach((p) => console.log(`   مسار ${p.providerName}: ${p.status} (${p.linkCount})`));
}
main().catch((e) => { console.error('FAILED', e); process.exit(1); });

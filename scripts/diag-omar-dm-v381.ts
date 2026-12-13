/** v3.8.1 — dump the DM search rows for عمر spellings (discovery gate audit). */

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

  open(_m: string, url: string): void {
    this.url = url;
  }
  setRequestHeader(n: string, v: string): void {
    this.headers[n] = v;
  }
  getResponseHeader(n: string): string | null {
    return n.toLowerCase() === 'content-type' ? this.ct : null;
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
        const t = await res.text().catch(() => '');
        this.responseText = t.slice(0, 300000);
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
// @ts-expect-error runtime shim
globalThis.XMLHttpRequest = FetchXhr;
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asShim,
} as unknown as (typeof require.cache)[string];

const { searchDailymotion } =
  require('../src/providers/arabic/dailymotion') as typeof import('../src/providers/arabic/dailymotion');

async function main() {
  for (const q of [
    'مسلسل الفاروق عمر الحلقة',
    'مسلسل عمر بن الخطاب الفاروق الحلقة',
  ]) {
    const rows = await searchDailymotion(q);
    console.log(`query: ${q} → ${rows.length} rows`);
    rows.slice(0, 14).forEach((r) =>
      console.log(`   ${r.duration}s · ${r.channel} · ${r.title.slice(0, 72)}`),
    );
    console.log('');
  }
}

main();

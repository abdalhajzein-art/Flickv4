/**
 * v3.2.0 CDN SUSTAINED-READ EXPERIMENT — the «يبدأ ثم يفشل فوراً» root.
 *
 * بخمس ارواح (عرب سيد) starts, then dies IMMEDIATELY on the user's
 * device — while the engine's probe (a 2KB range GET) said HEALTHY.
 * The probe and the player send the same headers (linkHeaders flows
 * into react-native-video's source). The remaining difference is the
 * READ PATTERN: the probe reads 2KB once; playback opens a sustained,
 * multi-megabyte, seekable stream.
 *
 * This script resolves a FRESH arabseed link for بخمس ارواح S1E1 and
 * prints its URL for the shell harness below, which then measures:
 *   1. the probe-style 2KB range GET (the engine's own verdict),
 *   2. a SUSTAINED 6MB read (what playback actually does) with timing,
 *   3. a DEEP range read at +40MB (does the tail of the file answer?),
 *   4. a REPEAT of the probe (does the CDN's mood change mid-file?).
 *
 * Run: npx tsx --env-file=.env scripts/bench-cdn-v320.ts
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

const { resolveAllLinks, resetActiveProviders } = require('../src/providers/registry');

async function main(): Promise<void> {
  resetActiveProviders();
  const result = await resolveAllLinks(
    {
      tmdbId: 310476,
      title: 'With Five Souls',
      mediaType: 'tv',
      season: 1,
      episode: 1,
    } as never,
    { userLang: 'ar' },
  );
  const links = result.links as { source: string; url: string; name: string; quality: number }[];
  console.log('ENGINE-HEALTHY-LINKS:', links.length);
  for (const l of links) {
    console.log(`URL\t${l.source}\t${l.quality}p\t${l.url}\t«${l.name}»`);
  }
}

main().catch((e) => {
  console.error('FAILED', e);
  process.exit(1);
});

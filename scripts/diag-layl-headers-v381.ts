/**
 * v3.8.1 diag part 2 — fresh ليل links + the HEADER MATRIX:
 * does the CDN hotlink-block a player that omits the Referer/UA?
 * ExoPlayer introducing itself without browser headers is the classic
 * "probe says healthy, playback dies" split.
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

const { arabseedProvider } =
  require('../src/providers/arabic/arabseed') as typeof import('../src/providers/arabic/arabseed');
const { findProviderMatches, resolveWatchUrl } =
  require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');

const PROVIDER_UA =
  'Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36';

const probe = async (
  url: string,
  headers: Record<string, string>,
  hls: boolean,
): Promise<string> => {
  const h = { ...headers };
  if (!hls) h.Range = 'bytes=0-2047';
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 9000);
    const res = await fetch(url, { headers: h, redirect: 'follow', signal: ac.signal });
    clearTimeout(timer);
    const ct = res.headers.get('content-type') ?? '';
    const body = hls ? (await res.text().catch(() => '')).slice(0, 60) : '';
    return `${res.status} · ${ct || '—'}${body ? ` · ${body.replace(/\s+/g, ' ')}` : ''}`;
  } catch {
    return 'net';
  }
};

async function main() {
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
  const matches = await findProviderMatches(meta, [arabseedProvider]);
  if (!matches.length) throw new Error('no matches');
  const watch = await resolveWatchUrl(matches[0], meta);
  if (!watch) throw new Error('no watch url');
  const links: { source: string; name: string; type: string; url: string; referer?: string | null }[] = [];
  await arabseedProvider.loadLinks(watch.url, (l) =>
    links.push({ source: l.source, name: l.name, type: l.type, url: l.url, referer: l.referer }),
  );
  console.log(`fresh links: ${links.length}`);
  const referer = watch.url;
  for (const l of links) {
    const hls = l.type === 'hls';
    console.log(`\n── ${l.source} «${l.name}» ${l.type}`);
    console.log(`   +UA +Ref : ${await probe(l.url, { 'User-Agent': PROVIDER_UA, Referer: referer }, hls)}`);
    console.log(`   +UA -Ref : ${await probe(l.url, { 'User-Agent': PROVIDER_UA }, hls)}`);
    console.log(`   -UA +Ref : ${await probe(l.url, { Referer: referer }, hls)}`);
    console.log(`   -UA -Ref : ${await probe(l.url, {}, hls)}`);
    console.log(`   exo-UA   : ${await probe(l.url, { 'User-Agent': 'ExoPlayerLib/2.19.1' }, hls)}`);
  }
}

main().catch((e) => {
  console.error('DIAG FAILED', e);
  process.exit(1);
});

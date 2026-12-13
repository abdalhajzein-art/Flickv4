/**
 * v3.8.1 diag part 3 — deep dive on the watch page's FOUR servers:
 *  1. byse master.m3u8 — EVERY variant + its first segments (a dead variant
 *     kills ExoPlayer seconds in, exactly «بعد ثواني بيفشل»).
 *  2. vidmoly embed — the extractor exists; why did it emit nothing?
 *  3. up4fun embed — no extractor exists; what does the page actually
 *     carry (is it an easy direct MP4 lane)?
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
const { loadExtractor } = require('../src/providers/extractors') as {
  loadExtractor: (url: string, referer: string, emit: (l: Record<string, unknown>) => void) => Promise<void>;
};
const { httpGet } = require('../src/providers/http') as typeof import('../src/providers/http');

const PROVIDER_UA =
  'Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36';

const text = async (url: string, referer: string): Promise<string> => {
  const res = await fetch(url, {
    headers: { 'User-Agent': PROVIDER_UA, Referer: referer },
    redirect: 'follow',
  }).catch(() => null);
  if (!res) return '';
  return res.text().catch(() => '');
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
  const watch = await resolveWatchUrl(matches[0], meta);
  if (!watch) throw new Error('no watch url');
  const watchUrl = `${watch.url.replace(/\/+$/, '')}/watch/`;

  // ── 1) the byse master: every variant, every first segment ──────────
  console.log('═══ 1) byse master — full variant audit ═══');
  const master =
    'https://edge1-frankfurt-sprintcdn.owphbf24.com/hls2/02/10563/ux0huyzhvkb8_x/master.m3u8?t=_-uoY0MfUTiuBhWXRkGq';
  const mtext = await text(master, watchUrl);
  console.log(mtext.split('\n').filter(Boolean).join('\n'));
  const entries = mtext.split('\n').map((s) => s.trim());
  const variants = entries.filter((s) => !s.startsWith('#') && s);
  for (const v of variants) {
    const abs = new URL(v, master).toString();
    const vtext = await text(abs, watchUrl);
    const firstSeg = vtext.split('\n').map((s) => s.trim()).find((s) => !s.startsWith('#') && s) ?? '';
    const segAbs = firstSeg ? new URL(firstSeg, abs).toString() : '';
    console.log(`\n   variant ${v}`);
    console.log(`     playlist ${vtext ? 'OK' : 'DEAD'} · lines=${vtext.split('\n').filter(Boolean).length}`);
    if (segAbs) {
      const res = await fetch(segAbs, {
        headers: { 'User-Agent': PROVIDER_UA, Referer: watchUrl, Range: 'bytes=0-1023' },
      }).catch(() => null);
      console.log(
        `     first-seg: ${res ? res.status : 'net'} · ${res?.headers.get('content-type') ?? ''}`,
      );
    }
  }

  // ── 2) vidmoly — why silent? ────────────────────────────────────────
  console.log('\n═══ 2) vidmoly embed — extractor trace ═══');
  const vidmoly = 'https://vidmoly.net/embed-y588a9yle3l.html';
  const emitted: unknown[] = [];
  try {
    await loadExtractor(vidmoly, watchUrl, (l) => emitted.push(l));
  } catch (e) {
    console.log(`   extractor threw: ${String(e).slice(0, 120)}`);
  }
  console.log(`   emitted: ${emitted.length}`);
  emitted.forEach((l) => console.log(`   · ${JSON.stringify(l).slice(0, 140)}`));

  // ── 3) up4fun — no extractor; what does the page carry? ─────────────
  console.log('\n═══ 3) up4fun embed — raw page audit ═══');
  const up4 = 'https://up4fun.top/embed-maxn15yype7c.html';
  const page = await text(up4, watchUrl);
  console.log(`   page ${page ? `${page.length}B` : 'DEAD/net-blocked'}`);
  if (page) {
    const sources = [...page.matchAll(/<source[^>]*src="([^"]+)"[^>]*>/gi)].map((m) => m[1]);
    const jw = [...page.matchAll(/sources:\s*\[([^\]]+)\]/gi)].map((m) => m[1]);
    const iframes = [...page.matchAll(/<iframe[^>]*src="([^"]+)"/gi)].map((m) => m[1]);
    console.log(`   <source> tags: ${sources.length}`);
    sources.forEach((s) => console.log(`     · ${s.slice(0, 110)}`));
    console.log(`   jw sources blocks: ${jw.length}`);
    jw.forEach((s) => console.log(`     · ${s.slice(0, 110)}`));
    console.log(`   inner iframes: ${iframes.length}`);
    iframes.forEach((s) => console.log(`     · ${s.slice(0, 110)}`));
    const direct = /https?:\/\/[^"'\s]+\.mp4[^"'\s]*/i.exec(page)?.[0];
    console.log(`   direct mp4 sniff: ${direct ? direct.slice(0, 110) : '—'}`);
  }

  // ── 4) sanity: what does the extractor registry know? ───────────────
  console.log('\n═══ 4) extractor registry — up4fun known? ═══');
  const { KNOWN_EXTRACTOR_HOSTS } = require('../src/providers/extractors') as Record<
    string,
    unknown
  >;
  const hosts = Object.keys((KNOWN_EXTRACTOR_HOSTS ?? {}) as Record<string, unknown>);
  console.log(`   known hosts (${hosts.length}): ${hosts.join(', ')}`);
}

main().catch((e) => {
  console.error('DIAG FAILED', e);
  process.exit(1);
});

/**
 * v3.8.1 diag — ليل E1: WHY do arabseed's links die seconds into playback?
 *
 * The field report (2026-12-13):
 *   «عرب سيد عم يجلب بشكل صحيح لكن بعد ثواني بيفشل و بيبدأ بيبحث
 *    باماكن اخرى و بيفشل»
 *   arabseed: search=ok:42 host=myseed.tv lane=html matched=1 watch=ok links=2
 *   providers: عرب سيد: 2 · Dailymotion: 0 · YouTube: 0
 *
 * So the chain DOES reach 2 links — the failure is AT PLAYBACK, seconds in,
 * and the failover walk then has nothing (DM 0, YT extraction dead).
 *
 * This diag runs the REAL chain (search → match → watch → loadLinks), then
 * keeps every emitted link under observation for ~24 seconds:
 *   • t=0   — ranged GET with the link's own Referer+UA (the probe the app does)
 *   • t=0   — the same GET with NO Referer (does the CDN hotlink-block?)
 *   • t=+8s — re-probe (a short-TTL token dies in this window)
 *   • t=+20s — final re-probe
 *   • HLS links: manifest + first segment, then the segment re-probed at +8/+20s.
 * A link that answers 206/200 at t=0 and 403 at t=+8 is EXACTLY «يجلب بشكل
 * صحيح لكن بعد ثواني بيفشل».
 *
 * No TMDB key needed — the meta is fully populated.
 */

/* ---------------- fetch-backed XHR (same shim as diag-farouk-v380) */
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
// @ts-expect-error runtime shim for the probe
globalThis.XMLHttpRequest = FetchXhr;
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asShim,
} as unknown as (typeof require.cache)[string];

const { arabseedProvider, getArabseedTrace } =
  require('../src/providers/arabic/arabseed') as typeof import('../src/providers/arabic/arabseed');
const { findProviderMatches, resolveWatchUrl } =
  require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');
const { httpGet } = require('../src/providers/http') as typeof import('../src/providers/http');
const { parse } = require('../src/providers/html') as typeof import('../src/providers/html');
const { PROVIDER_UA } = require('../src/providers/http') as { PROVIDER_UA: string };

interface Link {
  source: string;
  name: string;
  type: string;
  quality: number;
  url: string;
  referer?: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One observation round: ranged GET with the app's own playback headers. */
const round = async (
  url: string,
  referer: string | null,
): Promise<{ status: number; ct: string; total: string }> => {
  const headers: Record<string, string> = { 'User-Agent': PROVIDER_UA };
  if (referer) headers.Referer = referer;
  if (!/\.m3u8/i.test(url.split('?')[0])) headers.Range = 'bytes=0-2047';
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 9000);
    const res = await fetch(url, { headers, redirect: 'follow', signal: ac.signal });
    clearTimeout(timer);
    const cr = res.headers.get('content-range') ?? '';
    const total = /\/(\d+)$/.exec(cr)?.[1] ?? '';
    return {
      status: res.status,
      ct: res.headers.get('content-type') ?? '',
      total,
    };
  } catch {
    return { status: 0, ct: 'net', total: '' };
  }
};

const fmt = (r: { status: number; ct: string; total: string }): string =>
  `${r.status === 0 ? 'net' : r.status} · ${r.ct || '—'}${r.total ? ` · ${r.total}B` : ''}`;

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

  console.log('═══ 1) search — ليل ═══');
  const results = await arabseedProvider.search('ليل');
  console.log(`   ${results.length} نتائج`);
  results.slice(0, 6).forEach((r) =>
    console.log(`   · «${r.title}» ${r.year ?? ''} ${r.type} ${r.url.slice(0, 72)}`),
  );

  console.log('\n═══ 2) match + watch ═══');
  const matches = await findProviderMatches(meta, [arabseedProvider]);
  console.log(`   matches=${matches.length}`);
  if (!matches.length) throw new Error('no matches — cannot diagnose');
  const watch = await resolveWatchUrl(matches[0], meta);
  if (!watch) throw new Error('resolveWatchUrl → null');
  console.log(`   watch: ${watch.url.slice(0, 100)}`);

  // ALSO dump every raw server button the watch page carries — the 2 emitted
  // links are a subset of what the page offers and the skipped ones matter.
  const page = await httpGet(`${watch.url.replace(/\/+$/, '')}/watch/`, {
    referer: watch.url,
    timeoutMs: 15_000,
  });
  const root = parse(page.text);
  console.log('\n═══ 3) the watch page\'s FULL server grid ═══');
  for (const li of root.querySelectorAll('li[data-link]')) {
    const link = li.getAttribute('data-link') ?? '';
    const qu = li.getAttribute('data-qu') ?? '';
    const sname = li.getAttribute('data-server-name') ?? '';
    console.log(`   · [${sname || '—'} · ${qu || '?'}p] ${link.slice(0, 90)}`);
  }

  console.log('\n═══ 4) loadLinks — the REAL emissions ═══');
  const links: Link[] = [];
  await arabseedProvider.loadLinks(watch.url, (l) => {
    links.push({
      source: l.source,
      name: l.name,
      type: l.type,
      quality: l.quality,
      url: l.url,
      referer: l.referer,
    });
  });
  const trace = getArabseedTrace();
  console.log(
    `   trace: search=${trace?.search} lane=${trace?.lane} matched=${trace?.matched} watch=${trace?.watch} links=${trace?.links}`,
  );
  console.log(`   → ${links.length} رابط`);
  links.forEach((l) =>
    console.log(
      `   · ${l.source} «${l.name}» ${l.type} ${l.quality}p ref=${l.referer ? 'y' : 'n'} token=${/[?&](s|sig|signature|token|exp|expires)=/i.test(l.url) ? 'y' : 'n'}\n     ${l.url.slice(0, 110)}`,
    ),
  );

  console.log('\n═══ 5) THE 24-SECOND OBSERVATION (the «بعد ثواني بيفشل» test) ═══');
  for (const [i, l] of links.entries()) {
    console.log(`   ── link #${i + 1}: ${l.source} ${l.type} ${l.quality}p`);
    const a = await round(l.url, l.referer ?? null);
    console.log(`     t=0    +ref : ${fmt(a)}`);
    if (!l.referer) {
      const bare = await round(l.url, null);
      console.log(`     t=0    -ref : ${fmt(bare)}`);
    }
    // HLS: also probe the manifest's first media segment (the manifest can
    // live while its segments 403 — the player dies mid-buffer exactly then).
    let segment: string | null = null;
    if (l.type === 'hls') {
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 9000);
        const res = await fetch(l.url, {
          headers: { 'User-Agent': PROVIDER_UA, ...(l.referer ? { Referer: l.referer } : {}) },
          signal: ac.signal,
        });
        clearTimeout(timer);
        const text = await res.text().catch(() => '');
        const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
        const isMaster = lines.some((s) => s.startsWith('#EXT-X-STREAM-INF'));
        const target = isMaster
          ? (lines.find((s, idx) => lines[idx - 1]?.startsWith('#EXT-X-STREAM-INF') && /\.m3u8/.test(s)) ?? null)
          : (lines.find((s) => !s.startsWith('#')) ?? null);
        if (target) {
          const abs = new URL(target, l.url).toString();
          console.log(`     hls ${isMaster ? 'master→variant' : 'media'}: ${abs.slice(0, 90)}`);
          if (isMaster) {
            const vres = await fetch(abs, {
              headers: { 'User-Agent': PROVIDER_UA, ...(l.referer ? { Referer: l.referer } : {}) },
            }).catch(() => null);
            const vtext = vres ? await vres.text().catch(() => '') : '';
            segment = vtext.split('\n').map((s) => s.trim()).find((s) => !s.startsWith('#') && s) ?? null;
            if (segment) segment = new URL(segment, abs).toString();
          } else {
            segment = abs;
          }
        }
      } catch {
        // manifest unreadable — the plain rounds still cover it
      }
    }
    await sleep(8000);
    const b = await round(l.url, l.referer ?? null);
    console.log(`     t=+8s  +ref : ${fmt(b)}`);
    if (segment) {
      const sb = await round(segment, l.referer ?? null);
      console.log(`     t=+8s  seg  : ${fmt(sb)}`);
    }
    await sleep(12000);
    const c = await round(l.url, l.referer ?? null);
    console.log(`     t=+20s +ref : ${fmt(c)}`);
    if (segment) {
      const sc = await round(segment, l.referer ?? null);
      console.log(`     t=+20s seg  : ${fmt(sc)}`);
    }
    const verdict =
      a.status === 200 || a.status === 206
        ? b.status === 200 || b.status === 206
          ? c.status === 200 || c.status === 206
            ? 'ALIVE @20s — the link itself is NOT the dying one'
            : 'DIED between +8s and +20s'
          : 'DIED between t=0 and +8s — short-TTL token (the «بعد ثواني بيفشل» signature)'
        : `DEAD at t=0 (${a.status}) — never playable at all`;
    console.log(`     VERDICT: ${verdict}`);
  }
}

main().catch((e) => {
  console.error('DIAG FAILED', e);
  process.exit(1);
});

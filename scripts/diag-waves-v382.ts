/**
 * v3.8.2 diag — «الموجات ال٣ ما عم يشتغلوا حتى لو وجدوا المحتوى…
 * حتى لو العمل اشتغل ما بينتقدم بيمشي او بيقلب السيرفر»
 *
 * The field report (2026-12-13): all three waves (عرب سيد → ديلي موشن →
 * يوتيوب) FIND the content but playback doesn't advance — it limps or the
 * app flips the server. This diag runs the REAL engine end-to-end
 * (resolveAllLinks — the exact call the Player screen makes) for the two
 * shows in the screenshots:
 *
 *   A. ليل S1E1            (tmdbId 308689 — the arabseed-carried path)
 *   B. ورود في تربة مالحة S1E1 (tmdbId 326997 — the DM/YouTube path)
 *
 * then puts every emitted link AND the auto-play pick (sortLinks[0]) under
 * a 45-second observation: t=0 / +10 / +25 / +45 ranged GETs with the
 * link's own playback headers, HLS master→variant→segment chains, and a
 * MID-FILE ranged read (1MB and 20MB deep) — the exact bytes ExoPlayer
 * would be requesting when the playhead sits at 0:00 and stalls.
 *
 * No TMDB key needed — metas fully populated.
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
  removeItem: async (k: string) => asStore.delete(k),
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

const { resolveAllLinks, sortLinks } =
  require('../src/providers/registry') as typeof import('../src/providers/registry');
const { getArabseedTrace } =
  require('../src/providers/arabic/arabseed') as typeof import('../src/providers/arabic/arabseed');
const { getYoutubeTrace } =
  require('../src/providers/arabic/youtube') as typeof import('../src/providers/arabic/youtube');
const { PROVIDER_UA } =
  require('../src/providers/http') as typeof import('../src/providers/http');
const { linkHeaders } =
  require('../src/providers/types') as typeof import('../src/providers/types');
const typeMod = require('../src/providers/types') as typeof import('../src/providers/types');

interface Link {
  source: string;
  name: string;
  type: string;
  quality: number;
  url: string;
  referer?: string | null;
  headers?: Record<string, string>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One observation round: ranged GET with the link's own playback headers. */
const round = async (
  url: string,
  headers: Record<string, string>,
  range?: string,
): Promise<{ status: number; ct: string; total: string; ms: number }> => {
  const h = { ...headers };
  if (range && !/\.m3u8/i.test(url.split('?')[0])) h.Range = range;
  const t0 = Date.now();
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 9000);
    const res = await fetch(url, {
      headers: h,
      redirect: 'follow',
      signal: ac.signal,
    });
    clearTimeout(timer);
    const cr = res.headers.get('content-range') ?? '';
    const total = /\/(\d+)$/.exec(cr)?.[1] ?? '';
    return {
      status: res.status,
      ct: res.headers.get('content-type') ?? '',
      total,
      ms: Date.now() - t0,
    };
  } catch {
    return { status: 0, ct: 'net', total: '', ms: Date.now() - t0 };
  }
};

const fmt = (r: { status: number; ct: string; total: string; ms: number }): string =>
  `${r.status === 0 ? 'net' : r.status} · ${r.ct.split(';')[0] || '—'}${r.total ? ` · ${r.total}B` : ''} · ${r.ms}ms`;

const label = (l: Link): string =>
  `${l.source}/${l.type}/${l.quality || 'auto'}p`;

/** The 45-second observation for one link, HLS chains included. */
const observe = async (l: Link): Promise<string> => {
  const headers = {
    ...(l.headers ?? {}),
    ...typeMod.linkHeaders({
      source: l.source,
      name: l.name,
      url: l.url,
      type: l.type as 'hls' | 'mp4',
      quality: l.quality,
      referer: l.referer ?? null,
      headers: l.headers,
    } as never),
  };
  console.log(`   ── ${label(l)} «${l.name}»`);
  console.log(`     ${l.url.slice(0, 120)}`);

  // HLS: walk master → variant → first segment, keep the segment URL for
  // the re-probe rounds — the manifest can live while segments die.
  let segment: string | null = null;
  if (l.type === 'hls') {
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 9000);
      const res = await fetch(l.url, { headers, signal: ac.signal });
      clearTimeout(timer);
      const text = await res.text().catch(() => '');
      const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
      const isMaster = lines.some((s) => s.startsWith('#EXT-X-STREAM-INF'));
      const target = isMaster
        ? (lines.find((s, idx) => lines[idx - 1]?.startsWith('#EXT-X-STREAM-INF') && /\.m3u8/.test(s)) ?? null)
        : (lines.find((s) => !s.startsWith('#')) ?? null);
      if (target) {
        const abs = new URL(target, l.url).toString();
        if (isMaster) {
          const vres = await fetch(abs, { headers }).catch(() => null);
          const vtext = vres ? await vres.text().catch(() => '') : '';
          const seg = vtext.split('\n').map((s) => s.trim()).find((s) => !s.startsWith('#') && s) ?? null;
          if (seg) segment = new URL(seg, abs).toString();
        } else {
          segment = abs;
        }
      }
    } catch {
      // manifest unreadable — the plain rounds still cover it
    }
  }

  const a = await round(l.url, headers);
  console.log(`     t=0      : ${fmt(a)}`);
  // Mid-file reads — what ExoPlayer requests while the playhead crawls.
  const m1 = await round(l.url, headers, 'bytes=1048576-1050623');
  console.log(`     t=0  +1MB: ${fmt(m1)}`);
  if (l.type !== 'hls') {
    const m20 = await round(l.url, headers, 'bytes=20971520-20973567');
    console.log(`     t=0 +20MB: ${fmt(m20)}`);
  }
  if (segment) {
    const sg = await round(segment, headers);
    console.log(`     t=0  seg : ${fmt(sg)}`);
  }

  await sleep(10_000);
  const b = await round(l.url, headers);
  console.log(`     t=+10    : ${fmt(b)}`);
  await sleep(15_000);
  const c = await round(l.url, headers);
  console.log(`     t=+25    : ${fmt(c)}`);
  if (segment) {
    const sg2 = await round(segment, headers);
    console.log(`     t=+25 seg: ${fmt(sg2)}`);
  }
  await sleep(20_000);
  const d = await round(l.url, headers);
  console.log(`     t=+45    : ${fmt(d)}`);

  const ok = (r: { status: number }) => r.status === 200 || r.status === 206;
  if (!ok(a)) return `DEAD at t=0 (${a.status})`;
  if (!ok(b)) return 'DIED within 10s';
  if (!ok(c)) return 'DIED between +10s and +25s';
  if (!ok(d)) return 'DIED between +25s and +45s';
  if (segment) {
    const sgA = await round(segment, headers);
    if (!ok(sgA)) return 'MANIFEST ALIVE, SEGMENTS DEAD at +45s';
  }
  return 'ALIVE @45s';
};

const runShow = async (
  name: string,
  meta: Record<string, unknown>,
): Promise<void> => {
  console.log(`\n═════════ ${name} — resolveAllLinks (the app's exact call) ═════════`);
  const started = Date.now();
  let lastProgress = '';
  const result = await resolveAllLinks(meta as never, {
    userLang: 'ar',
    onProgress: (p) => {
      const line = p
        .map((x) => `${x.providerId}:${x.status}${x.linkCount ? `×${x.linkCount}` : ''}`)
        .join(' ');
      if (line !== lastProgress) {
        lastProgress = line;
        console.log(`   [${((Date.now() - started) / 1000).toFixed(1)}s] ${line}`);
      }
    },
  });
  console.log(
    `   ⏱ ${((Date.now() - started) / 1000).toFixed(1)}s — ${result.links.length} روابط`,
  );
  const bySource = new Map<string, number>();
  for (const l of result.links) bySource.set(l.source, (bySource.get(l.source) ?? 0) + 1);
  console.log(`   المزودون: ${[...bySource.entries()].map(([k, v]) => `${k}: ${v}`).join(' · ') || '—'}`);
  const ast = getArabseedTrace();
  if (ast?.at) {
    console.log(
      `   arabseed: search=${ast.search} lane=${ast.lane} matched=${ast.matched} watch=${ast.watch} links=${ast.links}`,
    );
  }
  const yt = getYoutubeTrace?.();
  if (yt) console.log(`   youtube: ${JSON.stringify(yt).slice(0, 200)}`);

  const sorted = sortLinks(result.links, 'ar');
  console.log(`   ── ترتيب التشغيل التلقائي (sortLinks):`);
  sorted.slice(0, 8).forEach((l, i) =>
    console.log(`     ${i + 1}. ${label(l as unknown as Link)} «${l.name}»`),
  );

  // Observe the auto-play pick and (in parallel) every other link briefly.
  if (!sorted.length) return;
  const pick = sorted[0] as unknown as Link;
  const verdict = await observe(pick);
  console.log(`     VERDICT (auto-play pick): ${verdict}`);
};

async function main() {
  console.log('═══════════════════════════════════════════════════════════');
  console.log(' A. ليل S1E1 (308689) — the arabseed-carried path');
  console.log('═══════════════════════════════════════════════════════════');
  await runShow('ليل', {
    tmdbId: 308689,
    title: 'Layl',
    arabicTitle: 'ليل',
    originalTitle: 'ليل',
    originalLanguage: 'ar',
    year: 2025,
    mediaType: 'tv',
    season: 1,
    episode: 1,
  });

  console.log('\n═══════════════════════════════════════════════════════════');
  console.log(' B. ورود في تربة مالحة S1E1 (326997) — the DM/YT path');
  console.log('═══════════════════════════════════════════════════════════');
  await runShow('ورود في تربة مالحة', {
    tmdbId: 326997,
    title: 'Roses in salty soil',
    arabicTitle: 'ورود في تربة مالحة',
    originalTitle: 'ورود في تربة مالحة',
    originalLanguage: 'ar',
    year: 2002,
    mediaType: 'tv',
    season: 1,
    episode: 1,
  });
}

main().catch((e) => {
  console.error('DIAG FAILED', e);
  process.exit(1);
});

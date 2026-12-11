/**
 * v3.1.1 FIELD DIAGNOSTIC — the "كلها لم تعمل" report.
 *
 * The user's failing set (screenshots 17:25–17:31, app UI in English):
 *   • رجال تحت الطربوش (296791, ar, 2004) — golden-age Syrian drama
 *   • أحلام كبيرة (115550, ar, 2004) — golden-age Syrian drama
 *   • ورود في تربة مالحة (326997, ar, 2002) — golden-age Syrian drama
 *   • بخمس ارواح (310476, ar, 2026) — new 2026 series
 *   • ليل (308689, ar, 2025) — "worked a little, then stopped"
 * All land on «No qualities available right now» — the engine's
 * zero-HEALTHY-links state.
 *
 * This script runs the REAL engine (resolveAllLinks) against the REAL
 * wire with the device's own env (TMDB enrichment live), one show at a
 * time, and prints the full per-provider trace: statuses, links,
 * health verdicts, and which wave the walk reached.
 *
 * Run: npx tsx --env-file=.env scripts/diag-golden-v311.ts
 */

/* ---------------- fetch-backed XHR (the REAL wire verdicts) */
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
const { clearProbeVerdicts } = require('../src/providers/linkHealth');
const { queriesFor } = require('../src/providers/tmdbBridge');

interface RunResult {
  links: { source: string; name: string; quality: number; url: string }[];
  statuses: Map<string, Set<string>>;
  wallMs: number;
}

const runEngine = async (label: string, meta: Record<string, unknown>): Promise<RunResult> => {
  clearProbeVerdicts();
  resetActiveProviders();
  const statuses = new Map<string, Set<string>>();
  const t0 = Date.now();
  const result = await resolveAllLinks(meta as never, {
    userLang: 'ar',
    onProgress: (progress: { providerId: string; status: string; linkCount: number }[]) => {
      for (const p of progress) {
        const set = statuses.get(p.providerId) ?? new Set<string>();
        set.add(p.status);
        set.add(`links:${p.linkCount}`);
        statuses.set(p.providerId, set);
      }
    },
  });
  const wallMs = Date.now() - t0;
  console.log(`\n== ${label} == (${(wallMs / 1000).toFixed(1)}s)`);
  for (const [id, set] of statuses) {
    console.log(`   ${id.padEnd(12)} → ${[...set].join(' ')}`);
  }
  const links = result.links.map((l: { source: string; name: string; quality: number; url: string }) => ({
    source: l.source,
    name: l.name,
    quality: l.quality,
    url: l.url,
  }));
  console.log(`   healthy links: ${links.length}`);
  links.forEach((l) =>
    console.log(`     ${l.source} ${l.quality}p «${l.name}» ${l.url.slice(0, 78)}`),
  );
  return { links, statuses, wallMs };
};

async function main(): Promise<void> {
  const SHOWS: Array<{ label: string; meta: Record<string, unknown> }> = [
    {
      label: 'رجال تحت الطربوش S1E1 (2004)',
      meta: { tmdbId: 296791, title: 'Men Underneath the Fez', mediaType: 'tv', season: 1, episode: 1 },
    },
    {
      label: 'أحلام كبيرة S1E1 (2004)',
      meta: { tmdbId: 115550, title: 'Big Dreams', mediaType: 'tv', season: 1, episode: 1 },
    },
    {
      label: 'ورود في تربة مالحة S1E1 (2002)',
      meta: { tmdbId: 326997, title: 'Roses in salty soil', mediaType: 'tv', season: 1, episode: 1 },
    },
    {
      label: 'بخمس ارواح S1E1 (2026)',
      meta: { tmdbId: 310476, title: 'With Five Souls', mediaType: 'tv', season: 1, episode: 1 },
    },
    {
      label: 'ليل S1E2 (الفاشل المتقطع)',
      meta: { tmdbId: 308689, title: 'Layl', mediaType: 'tv', season: 1, episode: 2 },
    },
  ];

  // Show what the query builder produces per show (post-enrichment).
  for (const s of SHOWS) {
    const { fetchTmdbTitles } = require('../src/providers/tmdbBridge');
    const t = await fetchTmdbTitles(s.meta as never);
    const enriched = {
      ...s.meta,
      arabicTitle: t.arabic,
      englishTitle: t.english,
      originalTitle: t.original,
      originalLanguage: t.originalLanguage,
    };
    console.log(`\n### ${s.label}`);
    console.log(
      `   arabicTitle=${t.arabic} | originalTitle=${t.original} | lang=${t.originalLanguage}`,
    );
    console.log(`   queriesFor → ${JSON.stringify(queriesFor(enriched as never))}`);
  }

  for (const s of SHOWS) {
    await runEngine(s.label, s.meta);
  }
}

main().catch((e) => {
  console.error('DIAG FAILED', e);
  process.exit(1);
});

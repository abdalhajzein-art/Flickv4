/**
 * v3.7.8 — the عرب سيد chain, live: does the app's own code find ليل S1E1
 * links on m.myseed.tv? Plus: what does «مسلسل شيفون» look like on
 * YouTube (the series TMDB does not carry)?
 *
 * Run: npx tsx scripts/diag-arabseed-v378.ts
 */

/* ---------------- fetch-backed XHR (same shim as diag-layl-v310) */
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

const { arabseedProvider } =
  require('../src/providers/arabic/arabseed') as typeof import('../src/providers/arabic/arabseed');
const { findProviderMatches, resolveWatchUrl } =
  require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');
const { searchYouTube } =
  require('../src/providers/arabic/youtube') as typeof import('../src/providers/arabic/youtube');
const { discoverCatalogViaMirror } =
  require('../src/providers/arabic/ytCatalog') as typeof import('../src/providers/arabic/ytCatalog');

const LAYL_META = {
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

async function main() {
  // 1) raw search
  console.log('═══ 1) arabseed.search(«ليل») ═══');
  const results = await arabseedProvider.search('ليل');
  console.log(`   ${results.length} search results`);
  results.slice(0, 12).forEach((r) =>
    console.log(`   · «${r.title}» year=${r.year ?? '-'} type=${r.type}\n     ${r.url}`),
  );

  // 2) the matcher
  console.log('\n═══ 2) findProviderMatches(LAYL_META, [arabseed]) ═══');
  const matches = await findProviderMatches(LAYL_META, [arabseedProvider]);
  console.log(`   ${matches.length} matches`);
  matches.slice(0, 6).forEach((m) => {
    const match = m as unknown as { entry: { title: string; url: string }; score?: number };
    console.log(`   · score=${match.score ?? '?'} «${match.entry?.title ?? m}»`);
  });

  // 3) watch URL + links for each match
  console.log('\n═══ 3) resolveWatchUrl + loadLinks ═══');
  for (const m of matches.slice(0, 3)) {
    const watch = await resolveWatchUrl(m, LAYL_META);
    console.log(`   watch=${watch ? String(watch).slice(0, 110) : 'null'}`);
    if (!watch) continue;
    const links: { source: string; name: string; quality: number; url: string }[] = [];
    try {
      await arabseedProvider.loadLinks(
        typeof watch === 'string' ? watch : (watch as { url: string }).url,
        (l: { source: string; name: string; quality: number; url: string }) =>
          links.push({ source: l.source, name: l.name, quality: l.quality, url: l.url }),
      );
    } catch (e) {
      console.log(`   loadLinks threw: ${String(e).slice(0, 120)}`);
    }
    console.log(`   → ${links.length} links`);
    links.forEach((l) => console.log(`     · ${l.source} ${l.quality}p «${l.name}» ${l.url.slice(0, 90)}`));
    if (links.length) break;
  }

  // 4) شيفون on YouTube — what the series' uploads look like
  console.log('\n═══ 4) YouTube «مسلسل شيفون الحلقة 1» (the series TMDB lacks) ═══');
  const shifon = await searchYouTube('مسلسل شيفون الحلقة 1');
  console.log(`   ${shifon.length} results`);
  shifon.slice(0, 10).forEach((v) =>
    console.log(`   · «${v.title}» · ${Math.round(v.durationSec / 60)}د · ${v.channel}`),
  );
  const shifon2 = await searchYouTube('مسلسل شيفون الحلقة 2');
  console.log(`   «الحلقة 2» → ${shifon2.length} results`);
  shifon2.slice(0, 6).forEach((v) =>
    console.log(`   · «${v.title}» · ${Math.round(v.durationSec / 60)}د · ${v.channel}`),
  );

  // 5) بقعة ضوء S3 discovery through the mirror (TMDB lists S3 with 0 eps)
  console.log('\n═══ 5) discoverCatalogViaMirror(بقعة ضوء, S3) ═══');
  const baqa = {
    tmdbId: 46155,
    title: 'بقعة ضوء',
    arabicTitle: 'بقعة ضوء',
    originalTitle: 'بقعة ضوء',
    originalLanguage: 'ar',
    year: 2001,
    mediaType: 'tv' as const,
    season: 3,
    episode: 1,
  };
  const catalog = await discoverCatalogViaMirror(baqa, 8000);
  console.log(`   ${catalog.length} discovered episodes (all seasons)`);
  const s3 = catalog.filter((e) => e.season === 3);
  console.log(`   S3 rows: ${s3.length}`);
  s3.slice(0, 8).forEach((e) => console.log(`   · S3E${e.number} «${e.title}» ${e.seconds}s`));
}

main().catch((e) => {
  console.error('DIAG FAILED', e);
  process.exit(1);
});

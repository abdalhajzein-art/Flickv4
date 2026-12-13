/**
 * v3.8.0 — the فاروق عمر healing + the word-set matcher, live:
 *
 *  1. fallbackTitleMatches word-set pass: «عمر بن الخطاب (الفاروق)»
 *     must match the name «الفاروق عمر بن الخطاب» (reordered words),
 *     and a DIFFERENT 3-word show must still be rejected.
 *  2. healMistypedMovie: movie 1618029 «الفاروق عمر» (TMDB says movie,
 *     runtime 0) must NOT flip to the 2007 clay-animation twin 202897
 *     (v3.8.1: the flip served عمر 2013's episodes under the 2007 poster —
 *     «جلبت الحلقات الخاصة بعمر ٢٠١٣ لداخل بوستر المسلسل عمر ٢٠٠۷»).
 *     It now keeps the MOVIE's own identity in a series walk: tv-shaped,
 *     tmdbId 1618029, the movie's own names, and the rejected twin's
 *     fuller spelling «الفاروق عمر بن الخطاب» as an ALT title.
 *  3. The healed meta through the Dailymotion lane end-to-end: links
 *     for the real series' episode 1.
 *  4. The arabseed ليل chain regression (unchanged behavior on a
 *     healthy network).
 *
 * Run:
 *   EXPO_PUBLIC_TMDB_API_KEY=… EXPO_PUBLIC_TMDB_BASE_URL=https://api.themoviedb.org/3 \
 *   npx tsx scripts/diag-farouk-v380.ts
 */

/* ---------------- fetch-backed XHR (same shim as diag-arabseed-v378) */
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

const { fallbackTitleMatches, healMistypedMovie, fetchTmdbTitles, mergeScriptAwareTitles } =
  require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');
const { resolveAllLinks } =
  require('../src/providers/registry') as typeof import('../src/providers/registry');
const { dailymotionProvider } =
  require('../src/providers/arabic/dailymotion') as typeof import('../src/providers/arabic/dailymotion');
const { arabseedProvider, getArabseedTrace } =
  require('../src/providers/arabic/arabseed') as typeof import('../src/providers/arabic/arabseed');
const { findProviderMatches, resolveWatchUrl } =
  require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');

async function main() {
  // ─── 1) the word-set matcher pass, offline ────────────────────────────
  console.log('═══ 1) fallbackTitleMatches word-set pass ═══');
  const cases: [string, string, boolean][] = [
    // The فاروق عمر class: same words, reordered.
    ['مسلسل عمر بن الخطاب (الفاروق) - الحلقة 1', 'الفاروق عمر بن الخطاب', true],
    // Same class, parentheses stripped by normalize.
    ['عمر بن الخطاب الفاروق الحلقة 1', 'الفاروق عمر بن الخطاب', true],
    // A DIFFERENT 3-word show sharing no word-set: must stay rejected.
    ['مسلسل بيتنا كه مفروش الحلقة 1', 'الفاروق عمر بن الخطاب', false],
    // Different era carry (2-word name, word-set pass needs ≥3): rejected.
    ['مسلسل الملك فاروق الحلقة 1', 'الفاروق عمر', false],
  ];
  for (const [title, name, want] of cases) {
    const got = fallbackTitleMatches(title, name, {
      mediaType: 'tv',
      season: 1,
    });
    console.log(
      `   ${got === want ? 'OK ' : 'FAIL'} «${title}» vs «${name}» → ${got} (want ${want})`,
    );
  }

  // ─── 2) healMistypedMovie: فاروق عمر → TV twin ────────────────────────
  console.log('\n═══ 2) healMistypedMovie(فاروق عمر movie 1618029) ═══');
  const movieMeta = {
    tmdbId: 1618029,
    title: 'الفاروق عمر',
    arabicTitle: 'الفاروق عمر',
    originalTitle: 'الفاروق عمر',
    originalLanguage: 'ar',
    year: 2013,
    mediaType: 'movie' as const,
  };
  const healed = await healMistypedMovie(movieMeta);
  console.log(
    `   healed: mediaType=${healed.mediaType} tmdbId=${healed.tmdbId} S${healed.season}E${healed.episode} year=${healed.year}`,
  );
  if (healed.mediaType !== 'tv' || healed.tmdbId !== 1618029) {
    console.log('   FAIL — expected the self-identity series walk (tv, id 1618029)');
  } else {
    console.log(
      `   OK — self-identity series walk under the 2013 movie entry (altTitles=${JSON.stringify(healed.altTitles ?? [])})`,
    );
  }

  // ─── 3) the healed meta through Dailymotion, end-to-end ───────────────
  console.log('\n═══ 3) dailymotion.resolveTmdb(healed فاروق عمر S1E1) ═══');
  const titles = await fetchTmdbTitles(healed);
  const enriched = mergeScriptAwareTitles(healed, titles);
  console.log(
    `   enriched names: ar=${titles.arabic} en=${titles.english} orig=${titles.original} alts=${titles.alternatives.length}`,
  );
  const dmLinks: { source: string; name: string; quality: number; url: string }[] = [];
  await dailymotionProvider.resolveTmdb(enriched, (l) =>
    dmLinks.push({ source: l.source, name: l.name, quality: l.quality, url: l.url }),
  );
  console.log(`   → ${dmLinks.length} links`);
  dmLinks.forEach((l) =>
    console.log(`     · ${l.source} ${l.quality}p «${l.name}» ${l.url.slice(0, 80)}`),
  );

  // ─── 4) arabseed ليل regression ────────────────────────────────────────
  console.log('\n═══ 4) arabseed ليل S1E1 regression ═══');
  const layl = {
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
  const matches = await findProviderMatches(layl, [arabseedProvider]);
  console.log(`   matches=${matches.length}`);
  let laylLinks = 0;
  for (const m of matches.slice(0, 3)) {
    const watch = await resolveWatchUrl(m, layl);
    if (!watch) continue;
    const n = { v: 0 };
    try {
      await arabseedProvider.loadLinks(watch.url, () => {
        n.v += 1;
      });
    } catch {
      // next candidate
    }
    if (n.v) {
      laylLinks = n.v;
      break;
    }
  }
  // ─── 5) the healed walk through resolveAllLinks: the HEDGED SWITCH ────
  // فاروق عمر: arabseed does NOT carry it (myseed has no «عمر بن الخطاب»
  // cards) → wave 1 ends empty → the dailymotion lane (pre-searched since
  // +4s via the hedge) adopts instantly. This is the «التبديل بطيء» fix
  // measured live: the switch should cost ~0 search latency.
  console.log(
    '\n═══ 5) resolveAllLinks(healed فاروق عمر) — the hedged wave switch ═══',
  );
  const walkStarted = Date.now();
  const events: string[] = [];
  const { links: walkLinks, progress } = await resolveAllLinks(healed, {
    userLang: 'ar',
    onProgress: (rows) => {
      const now = `${((Date.now() - walkStarted) / 1000).toFixed(1)}s`;
      events.push(
        `   [${now}] ${rows
          .map((r) => `${r.providerId}:${r.status}${r.linkCount ? `×${r.linkCount}` : ''}`)
          .join(' ')}`,
      );
    },
  });
  for (const e of events) console.log(e);
  console.log(
    `   ⏱ ${((Date.now() - walkStarted) / 1000).toFixed(1)}s — ${walkLinks.length} روابط`,
  );
  walkLinks.forEach((l) =>
    console.log(`     · ${l.source} ${l.quality}p «${l.name}» ${l.url.slice(0, 70)}`),
  );
  progress.forEach((p) =>
    console.log(`     · ${p.providerName} → ${p.status}, روابط=${p.linkCount}`),
  );
  const faroukTrace = getArabseedTrace();
  console.log(
    `   arabseed trace: search=${faroukTrace?.search} lane=${faroukTrace?.lane} matched=${faroukTrace?.matched}`,
  );
}

main().catch((e) => {
  console.error('DIAG FAILED', e);
  process.exit(1);
});

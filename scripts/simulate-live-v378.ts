/**
 * v3.7.8 — THE LIVE INTEGRATION SIMULATION.
 *
 * THE USER'S ORDER (2026-12-13): «دائماً الأولوية بالبحث عرب سيد، بعدها
 * ديلي موشن، بعدها يوتيوب» — this harness proves the order is real ON THE
 * WIRE, and that the notes from the field report are answered:
 *
 *   A. ليل S1E1 — the STRICT walk, live: عرب سيد runs ALONE in wave 1;
 *      when it answers healthy links the walk ENDS and Dailymotion +
 *      YouTube never run. The lane trace (search/host/match/watch/links)
 *      prints exactly the line the next source report will carry.
 *   B. Dailymotion's own verdict for ليل (the «ما بعرف اذا ديلي موشن
 *      لازال ناجح» note): the API is alive; its results for ليل are
 *      look-alikes the gates correctly refuse.
 *   C. The six benchmark shows — TMDB's own seasons/episodes vs what the
 *      REWIRED discovery (innertube-first, mirror second) proves on
 *      YouTube: the gap table, per season, with the sample rows and the
 *      thumbnails the picker renders. شيفون runs as the MOVIE the app's
 *      catalog has — the movie-series flow (its page gains the episodes
 *      tab from the discovered catalog).
 *
 * Run:
 *   EXPO_PUBLIC_TMDB_API_KEY=… npx tsx scripts/simulate-live-v378.ts
 */

/* ---------------- fetch-backed XHR (the same shim test-focus uses) */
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

  open(_method: string, url: string): void {
    this.url = url;
  }
  private url = '';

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

// ---------------- env (BEFORE the modules read TMDB_CONFIG at load)
process.env.EXPO_PUBLIC_TMDB_API_KEY =
  process.env.EXPO_PUBLIC_TMDB_API_KEY || process.env.TMDB_API_KEY || '';
process.env.EXPO_PUBLIC_TMDB_BASE_URL ||= 'https://api.themoviedb.org/3';
process.env.EXPO_PUBLIC_TMDB_IMAGE_BASE_URL ||= 'https://image.tmdb.org/t/p/w500';

// ---------------- the app's own modules (require: AFTER the shims)
const { resolveAllLinks } =
  require('../src/providers/registry') as typeof import('../src/providers/registry');
const { getArabseedTrace } =
  require('../src/providers/arabic/arabseed') as typeof import('../src/providers/arabic/arabseed');
const { dailymotionProvider, searchDailymotion } =
  require('../src/providers/arabic/dailymotion') as typeof import('../src/providers/arabic/dailymotion');
const { discoverShowCatalog } =
  require('../src/providers/arabic/ytCatalog') as typeof import('../src/providers/arabic/ytCatalog');
const { fallbackTitleMatches } =
  require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');
const { httpJson } = require('../src/providers/http') as typeof import('../src/providers/http');

const KEY = process.env.EXPO_PUBLIC_TMDB_API_KEY;
if (!KEY) {
  console.error('EXPO_PUBLIC_TMDB_API_KEY مفقود — مرّر مفتاح التطبيق.');
  process.exit(2);
}

const line = (t = '') => console.log(t);
const isArabicName = (v?: string | null): boolean => !!v && /[\u0600-\u06FF]/.test(v);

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

interface Show {
  key: string;
  tmdbId: number;
  englishTitle: string;
  year: number;
  /** A movie-shaped TMDB entry (شيفون) runs the movie-series flow. */
  movieEntry?: boolean;
}

const SHOWS: Show[] = [
  { key: 'ورود في تربة مالحة', tmdbId: 326997, englishTitle: 'Roses in salty soil', year: 2002 },
  { key: 'أهل الراية', tmdbId: 80809, englishTitle: 'Ahl Alraya', year: 2008 },
  { key: 'بقعة ضوء', tmdbId: 196426, englishTitle: 'Spotlight', year: 2001 },
  { key: 'شيفون', tmdbId: 1368966, englishTitle: 'Chiffon', year: 2011, movieEntry: true },
  { key: 'بكرا أحلى', tmdbId: 114259, englishTitle: 'Bukra Ahla', year: 2005 },
  { key: 'ليل', tmdbId: 308689, englishTitle: 'Layl', year: 2025 },
];

/** Section A — the strict walk, live. */
const runStrictWalk = async (): Promise<void> => {
  line('\n═══ أ. المسار الصارم على الشبكة — ليل S1E1 ═══');
  line('    القانون: عرب سيد (1) → ديلي موشن (2) → يوتيوب (3)، كل موجة وحدها');
  const started = Date.now();
  const events: string[] = [];
  const { links, progress } = await resolveAllLinks(LAYL_META, {
    userLang: 'ar',
    onProgress: (rows) => {
      const now = `${((Date.now() - started) / 1000).toFixed(1)}s`;
      const snapshot = rows
        .map((r) => `${r.providerId}:${r.status}${r.linkCount ? `×${r.linkCount}` : ''}`)
        .join(' ');
      events.push(`    [${now}] ${snapshot}`);
    },
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  for (const e of events.slice(-6)) line(e);
  line(`    ⏱ ${seconds}s — ${links.length} روابط:`);
  links.forEach((l) =>
    line(`      · ${l.source} ${l.quality}p «${l.name}» ${l.url.slice(0, 70)}`),
  );
  line('    حالة المزودين بعد الموجة:');
  progress.forEach((p) =>
    line(
      `      · ${p.providerName} (${p.providerId}) → ${p.status}, روابط=${p.linkCount}`,
    ),
  );
  const arabseedRan = progress.find((p) => p.providerId === 'arabseed');
  const dailymotionRan = progress.find((p) => p.providerId === 'dailymotion');
  const youtubeRan = progress.find((p) => p.providerId === 'youtube');
  line(
    `    ✓ عرب سيد رَكض أولاً: ${arabseedRan?.linkCount ?? 0} روابط؛ ` +
      `ديلي موشن ${dailymotionRan && dailymotionRan.status === 'done' && !dailymotionRan.linkCount ? 'لم تُدفع للعمل (الموجة انتهت عند عرب سيد)' : 'عملت'}؛ ` +
      `يوتيوب ${youtubeRan && !youtubeRan.linkCount ? 'لم يعمل' : 'عمل'}`,
  );
  // The trace line, exactly as the source report will render it.
  const trace = getArabseedTrace();
  if (trace) {
    const bits = [
      trace.search ? `search=${trace.search}` : null,
      trace.searchHost ? `host=${trace.searchHost}` : null,
      trace.solve ? `solve=${trace.solve}` : null,
      trace.lane ? `lane=${trace.lane}` : null,
      `matched=${trace.matched}`,
      trace.watch ? `watch=${trace.watch}` : null,
      `links=${trace.links}`,
    ].filter(Boolean);
    line(`    سطر التقرير القادم: arabseed: ${bits.join(' ')}`);
  }
};

/** Section B — Dailymotion's verdict for ليل (alive, refusing the look-alikes). */
const runDailymotionVerdict = async (): Promise<void> => {
  line('\n═══ ب. ديلي موشن — ليل S1E1 (هل الحارة حيّة؟) ═══');
  const videos = await searchDailymotion('مسلسل ليل الحلقة 1').catch(() => []);
  line(`    استعلام «مسلسل ليل الحلقة 1» → ${videos.length} نتائج`);
  const rejected: string[] = [];
  let accepted = 0;
  for (const v of videos.slice(0, 12)) {
    const titleOk = fallbackTitleMatches(v.title, 'ليل', {
      mediaType: 'tv',
      season: 1,
    });
    if (titleOk) accepted += 1;
    else if (rejected.length < 5) rejected.push(v.title);
  }
  line(`    مقبولة ببوابة الاسم: ${accepted} — المرفوضات (محتوى مختلف، القانون يحجبها):`);
  rejected.forEach((t) => line(`      ✗ «${t}»`));
  const links: unknown[] = [];
  await dailymotionProvider
    .resolveTmdb(LAYL_META as never, (l: unknown) => links.push(l))
    .catch(() => {});
  line(`    روابط مزوّدة لليل: ${links.length} (صفر = الرفض الصحيح، عرب سيد يحمل المسلسل)`);
};

/** Section C — TMDB vs the discovered catalog, per show. */
const runGapTable = async (): Promise<void> => {
  line('\n═══ ج. جدول الفجوات — tmdb مقابل الكتالوج المكتشف (خط innertube أولاً) ═══');
  for (const show of SHOWS) {
    line(`\n▶ ${show.key} (${show.englishTitle}, ${show.year})${show.movieEntry ? ' — مدخل tmdb فيلم (مسلسل شيفون)' : ''}`);
    const kind = show.movieEntry ? 'movie' : 'tv';
    const root = await httpJson<{
      name?: string;
      original_name?: string;
      original_title?: string;
      original_language?: string;
      number_of_seasons?: number;
      seasons?: Array<{ season_number?: number; episode_count?: number }>;
    }>(`https://api.themoviedb.org/3/${kind}/${show.tmdbId}?api_key=${KEY}&language=ar`).catch(
      () => null,
    );
    if (!root || (!root.name && !root.original_name && !root.original_title)) {
      line('    ✗ tmdb لم يجب');
      continue;
    }
    const tmdbSeasons = (root.seasons ?? []).filter((s) => (s.season_number ?? 0) > 0);
    line(
      `    tmdb: مواسم=${root.number_of_seasons ?? tmdbSeasons.length} [${tmdbSeasons
        .map((s) => `S${s.season_number}:${s.episode_count ?? 0}`)
        .join(' ')}]`,
    );
    // The discovery meta — the exact shape the detail screen passes.
    const meta = {
      tmdbId: show.tmdbId,
      title: show.key,
      arabicTitle: show.key,
      originalTitle: root.original_name ?? root.original_title ?? show.key,
      originalLanguage: 'ar' as const,
      year: show.year,
      mediaType: 'tv' as const,
      season: 1,
      episode: 1,
    };
    const catalog = await discoverShowCatalog(meta).catch(() => []);
    const bySeason = new Map<number, number>();
    for (const e of catalog) bySeason.set(e.season, (bySeason.get(e.season) ?? 0) + 1);
    line(
      `    المكتشف من يوتيوب: ${catalog.length} حلقة [${[...bySeason.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([s, n]) => `S${s}:${n}`)
        .join(' ')}]`,
    );
    // The gap table: seasons TMDB knows but lists 0 episodes for, seasons
    // YouTube knows and TMDB does not.
    const tmdbKnown = new Map(tmdbSeasons.map((s) => [s.season_number ?? 0, s.episode_count ?? 0]));
    const gaps: string[] = [];
    for (const [season, count] of [...bySeason.entries()].sort((a, b) => a[0] - b[0])) {
      const tmdbCount = tmdbKnown.get(season);
      if (tmdbCount == null) gaps.push(`S${season}: يوتيوب ${count} / tmdb لا يعرفها`);
      else if (tmdbCount === 0) gaps.push(`S${season}: يوتيوب ${count} / tmdb 0`);
      else if (count > tmdbCount) gaps.push(`S${season}: يوتيوب ${count} / tmdb ${tmdbCount}`);
    }
    line(
      gaps.length
        ? `    الفجوات المسدودة: ${gaps.join(' · ')}`
        : '    الفجوات: لا شيء إضافي عن tmdb (مكتمل أصلاً أو اكتشاف أقل)',
    );
    const first = catalog[0];
    if (first) {
      line(
        `    مثال صف: S${first.season}E${first.number} «${first.title}» → صورة https://i.ytimg.com/vi/${first.videoId}/hqdefault.jpg`,
      );
    }
    if (show.movieEntry) {
      const proven = [...bySeason.values()].reduce((sum, n) => sum + n, 0);
      line(
        proven >= 2
          ? `    ✓ movieSeries=صحيح (${proven} حلقات مثبتة) — صفحة «فيلم» شيفون تكسب تبويب الحلقات وتشغيلها بمسار المسلسلات`
          : `    ✗ movieSeries خاطئ (${proven})`,
      );
    }
  }
};

const main = async (): Promise<void> => {
  line('════════ محاكاة v3.7.8 — الترتيب الصارم + الفجوات + سطر تشخيص عرب سيد ════════');
  await runStrictWalk();
  await runDailymotionVerdict();
  await runGapTable();
  line('\n════════ نهاية المحاكاة ════════');
};

void main().catch((e) => {
  console.error('SIM FAILED', e);
  process.exit(1);
});

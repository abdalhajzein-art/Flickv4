/**
 * v3.9.0 — THE FULL INTEGRATION SIMULATION (the user's directive, verbatim:
 * «يجب ان تحاكي التطبيق لديك و تجد نتائج tmdb و ما يجلب لنا و ما النقوصات
 * التي سدها يوتيوب، لنحصل على تكاملية تامة»).
 *
 * This harness runs the app's REAL modules over the LIVE wire, exactly the
 * way the screens run them, for every show the user named:
 *
 *   ورود في تربة مالحة · أهل الراية · بقعة ضوء · شيفون · بكرا أحلى ·
 *   ليل · ستيلتو · كريستال
 *
 * Per show, the simulation answers THREE questions:
 *
 *   1) TMDB — what does it actually hand the app? (search → details →
 *      seasons → per-season episode lists: how many episodes carry a real
 *      name and a real still, and where the holes are)
 *   2) THE WAVES — who carries the show? (عرب سيد matcher verdict on the
 *      live site · Dailymotion rows for episode 1)
 *   3) THE YOUTUBE FILL — what does discoverShowCatalog prove exists
 *      (real episode numbers, real upload titles, real thumbnails) for
 *      exactly the seasons where TMDB is thin or empty?
 *
 * And for one representative show it runs the app's FULL walk
 * (resolveAllLinks — TMDB enrichment, wave 1 عرب سيد, the gate law) so the
 * end-to-end verdict is on the wire too.
 *
 * Env: EXPO_PUBLIC_TMDB_API_KEY (the CI key default). No WebView lanes
 * exist in Node — the PO-token mint is skipped by design (the user's
 * "no YouTube fetching complexity" rule); discovery only needs the plain
 * innertube/HTML search lanes, which are fully live here.
 */

// ───────────────────────────── Node shims (the diag-roses precedent) ──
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
// @ts-expect-error runtime shim
globalThis.XMLHttpRequest = FetchXhr;
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asShim,
} as unknown as (typeof require.cache)[string];

// ───────────────────────────── the app's REAL modules ──
const {
  fetchTmdbTitles,
  mergeScriptAwareTitles,
  healMistypedMovie,
  nameCandidates,
  findProviderMatches,
} = require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');
const { arabseedProvider, getArabseedTrace } =
  require('../src/providers/arabic/arabseed') as typeof import('../src/providers/arabic/arabseed');
const { searchDailymotion } =
  require('../src/providers/arabic/dailymotion') as typeof import('../src/providers/arabic/dailymotion');
const { discoverShowCatalog } =
  require('../src/providers/arabic/ytCatalog') as typeof import('../src/providers/arabic/ytCatalog');
const { searchYouTube } =
  require('../src/providers/arabic/youtube') as typeof import('../src/providers/arabic/youtube');
const { mergeDiscoveredEpisodes } =
  require('../src/utils/episodeFallback') as typeof import('../src/utils/episodeFallback');

const TMDB_KEY = process.env.EXPO_PUBLIC_TMDB_API_KEY || '';
const TMDB_BASE = process.env.EXPO_PUBLIC_TMDB_BASE_URL || 'https://api.themoviedb.org/3';

const SHOWS = [
  'ورود في تربة مالحة',
  'أهل الراية',
  'بقعة ضوء',
  'شيفون',
  'بكرا أحلى',
  'ليل',
  'ستيلتو',
  'كريستال',
];

const tmdb = async <T,>(path: string): Promise<T | null> => {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${TMDB_BASE}${path}${path.includes('?') ? '&' : '?'}api_key=${TMDB_KEY}&language=ar`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) return (await res.json()) as T;
    } catch {
      // retry once
    }
  }
  return null;
};

interface TmdbSearchItem {
  id: number;
  media_type?: string;
  name?: string;
  title?: string;
  original_name?: string;
  original_title?: string;
  original_language?: string;
  first_air_date?: string;
  release_date?: string;
  popularity?: number;
  overview?: string;
}
interface TmdbSeason {
  season_number: number;
  episode_count: number;
  name?: string;
  air_date?: string | null;
}
interface TmdbEpisodeRow {
  episode_number: number;
  name?: string;
  still_path?: string | null;
  air_date?: string | null;
  overview?: string | null;
}

const fmt = (n: number): string => String(n).padStart(2, ' ');
const pct = (part: number, whole: number): string =>
  whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—';

const sec = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

const main = async (): Promise<void> => {
  if (!TMDB_KEY) {
    console.error('EXPO_PUBLIC_TMDB_API_KEY missing');
    process.exit(1);
  }
  console.log('════════ محاكاة التكامل الحية — التطبيق الحقيقي على السلك الحقيقي ════════\n');

  const summary: Array<Record<string, string | number>> = [];

  for (const [index, showName] of SHOWS.entries()) {
    console.log(`\n■■■ [${index + 1}/${SHOWS.length}] «${showName}» ■■■`);

    // ── 1) TMDB: what the search screen hands the app ──
    const search = await tmdb<{ results: TmdbSearchItem[] }>(
      `/search/multi?query=${encodeURIComponent(showName)}&include_adult=false&page=1`,
    );
    const rows = (search?.results ?? []).slice(0, 5);
    if (!rows.length) {
      console.log('   ✗ TMDB: لا نتائج إطلاقاً');
      summary.push({ show: showName, tmdb: 'لا نتائج' });
      continue;
    }
    console.log(`   ① نتائج بحث TMDB (${rows.length}):`);
    for (const row of rows) {
      const name = row.name || row.title || '?';
      const original = row.original_name || row.original_title || '';
      const date = row.first_air_date || row.release_date || '';
      console.log(
        `      · ${row.media_type === 'tv' ? 'مسلسل' : row.media_type === 'movie' ? 'فيلم' : row.media_type} «${name}» (الأصل: «${original}» ${row.original_language ?? ''}) ${String(date).slice(0, 4)} — id=${row.id} pop=${Math.round(row.popularity ?? 0)}`,
      );
    }
    // The app's pick: the first tv row; if only movies came back, the
    // first movie row (the mistyped-entry case the heal exists for).
    const best =
      rows.find((r) => r.media_type === 'tv') ?? rows[0];
    const isTv = best.media_type === 'tv';
    const bestName = best.name || best.title || showName;

    // ── 2) The app's own enrichment (fetchTmdbTitles + merge) ──
    let meta = {
      tmdbId: best.id,
      title: bestName,
      arabicTitle: bestName,
      originalTitle: best.original_name || best.original_title || bestName,
      originalLanguage: best.original_language ?? null,
      year: Number(String(best.first_air_date || best.release_date || '0').slice(0, 4)) || null,
      mediaType: isTv ? ('tv' as const) : ('movie' as const),
      season: 1,
      episode: 1,
    };
    const t0 = Date.now();
    const titles = await fetchTmdbTitles(meta).catch(() => null);
    if (titles) meta = mergeScriptAwareTitles(meta, titles);
    const names = nameCandidates(meta);
    console.log(
      `   ② إثراء الأسماء (ما ستبحث به المسارات فعلياً): ${names.slice(0, 4).join(' | ')} [${sec(Date.now() - t0)}]`,
    );

    // ── 3) TMDB season/episode coverage (the gaps the user asked about) ──
    const tmdbCoverage: Array<{
      season: number;
      declared: number;
      listed: number;
      named: number;
      stilled: number;
    }> = [];
    let overview = '';
    if (isTv) {
      const details = await tmdb<{
        seasons: TmdbSeason[];
        overview?: string;
        number_of_seasons?: number;
      }>(`/tv/${best.id}`);
      overview = details?.overview ?? '';
      const seasons = (details?.seasons ?? []).filter((s) => s.season_number > 0);
      console.log(
        `   ③ تفاصيل المسلسل: ${seasons.length} موسم على TMDB — «${(details?.number_of_seasons ?? seasons.length).toString()}» ${overview ? `نظرة عامة: ${overview.slice(0, 60)}…` : 'بلا نظرة عامة!'}`,
      );
      const cap = seasons.slice(0, 8);
      console.log(`      الموسم | المُعلن | المُدرج فعلياً | له اسم | له صورة`);
      for (const season of cap) {
        const seasonData = await tmdb<{ episodes: TmdbEpisodeRow[] }>(
          `/tv/${best.id}/season/${season.season_number}`,
        );
        const episodes = seasonData?.episodes ?? [];
        const named = episodes.filter(
          (e) => e.name && !/^الحلقة\s*\d+$/.test(e.name) && e.name.trim().length > 1,
        ).length;
        const stilled = episodes.filter((e) => !!e.still_path).length;
        tmdbCoverage.push({
          season: season.season_number,
          declared: season.episode_count,
          listed: episodes.length,
          named,
          stilled,
        });
        console.log(
          `        S${fmt(season.season_number)}   |   ${fmt(season.episode_count)}   |     ${fmt(episodes.length)}     |  ${fmt(named)} (${pct(named, episodes.length)}) | ${fmt(stilled)} (${pct(stilled, episodes.length)})`,
        );
      }
    } else {
      console.log(
        `   ③ TMDB صنّفه «فيلم» — حالة الإدخال المغلوط التي يعالجها healMistypedMovie`,
      );
      const healed = await healMistypedMovie(meta).catch(() => meta);
      const healedNames = nameCandidates(healed);
      if (healedNames.join('|') !== names.join('|')) {
        console.log(
          `      الترميم: «${names[0]}» → التوأم التلفزيوني «${healedNames[0]}» (altNames: ${healedNames.slice(0, 3).join(' | ')})`,
        );
        meta = healed;
      } else {
        console.log('      الترميم: لا توأم تلفزيوني — الفيلم هو الهوية');
      }
    }

    // ── 4) Wave 1: عرب سيد (the real matcher over the live site) ──
    const tW1 = Date.now();
    const arabseedMatches = await findProviderMatches(meta, [arabseedProvider]).catch(() => []);
    const w1 = `${arabseedMatches.length} مطابقة [${sec(Date.now() - tW1)}]`;
    const trace1 = getArabseedTrace();
    console.log(
      `   ④ الموجة 1 (عرب سيد): ${w1}${trace1?.search ? ` — search=${trace1.search}` : ''}${arabseedMatches.length ? ` أفضل: «${arabseedMatches[0].title}»` : ''}`,
    );

    // ── 5) Wave 2: Dailymotion rows for episode 1 ──
    const tW2 = Date.now();
    const primaryName = names[0] ?? showName;
    const dmRows = await searchDailymotion(
      `مسلسل ${primaryName} الحلقة 1`,
    ).catch(() => []);
    const w2 = `${dmRows.length} صف [${sec(Date.now() - tW2)}]`;
    console.log(`   ⑤ الموجة 2 (Dailymotion): ${w2}`);
    for (const row of dmRows.slice(0, 3)) {
      console.log(
        `      · «${row.title.slice(0, 58)}» ${Math.round(row.duration / 60)}د ${row.verified ? 'موثّق' : ''} (${row.channel})`,
      );
    }

    // ── 6) THE YOUTUBE FILL — the app's discovery, real lanes ──
    const tYt = Date.now();
    const catalog = await discoverShowCatalog(meta).catch(() => []);
    const bySeason = new Map<number, typeof catalog>();
    for (const episode of catalog) {
      const list = bySeason.get(episode.season) ?? [];
      list.push(episode);
      bySeason.set(episode.season, list);
    }
    console.log(
      `   ⑥ سد النقائص (يوتيوب): ${catalog.length} حلقة مُثبَتة عبر ${bySeason.size} موسم [${sec(Date.now() - tYt)}]`,
    );
    for (const [seasonNumber, list] of [...bySeason.entries()].sort((a, b) => a[0] - b[0]).slice(0, 8)) {
      const numbers = list.map((e) => e.number).sort((a, b) => a - b);
      const tmdbRow = tmdbCoverage.find((c) => c.season === seasonNumber);
      const sample = list[0];
      console.log(
        `      S${fmt(seasonNumber)}: ${list.length} حلقة ${tmdbRow ? `(TMDB أدرج ${tmdbRow.listed}/${tmdbRow.declared} — اليوتيوب يغطي حتى الحلقة ${numbers[numbers.length - 1]})` : '(موسم غير موجود على TMDB أصلاً)'}`,
      );
      console.log(
        `         عيّنة: «${sample.title.slice(0, 55)}» → صورة: https://i.ytimg.com/vi/${sample.videoId}/hqdefault.jpg`,
      );
    }

    // ── 6b) THE MERGE VERDICT — what the picker actually renders ──
    // The exact useSeasonEpisodes pipeline (TMDB rows + expectedCount +
    // discovery + mergeDiscoveredEpisodes), so the report states the
    // images the user will SEE, not just the rows the lanes found.
    if (isTv && tmdbCoverage.length) {
      const probeSeasons = tmdbCoverage.slice(0, 3);
      for (const seasonRow of probeSeasons) {
        const seasonData = await tmdb<{ episodes: TmdbEpisodeRow[] }>(
          `/tv/${best.id}/season/${seasonRow.season}`,
        );
        const tmdbEpisodes = (seasonData?.episodes ?? []).map((e) => ({
          id: e.episode_number,
          episode_number: e.episode_number,
          season_number: seasonRow.season,
          name: e.name ?? '',
          overview: e.overview ?? '',
          still_path: e.still_path ?? null,
        }));
        const before = tmdbEpisodes.filter((e) => !!e.still_path).length;
        // The season page's own discovery call — season-aware (v3.9.0):
        // an under-proven season re-runs its season-worded queries.
        const seasonMeta = { ...meta, season: seasonRow.season };
        const seasonCatalog = await discoverShowCatalog(seasonMeta).catch(
          () => [],
        );
        const merged = mergeDiscoveredEpisodes(
          seasonRow.season,
          seasonRow.declared,
          tmdbEpisodes,
          seasonCatalog.filter((e) => e.season === seasonRow.season),
        );
        const after = merged.filter((e) => !!e.still_path).length;
        const deepened =
          seasonCatalog.filter((e) => e.season === seasonRow.season).length -
          (catalog.filter((e) => e.season === seasonRow.season).length || 0);
        console.log(
          `      ⟩ S${fmt(seasonRow.season)} الحكم النهائي: ${merged.length} صف معروض — الصور: ${before} قبل ← ${after} بعد الدمج${deepened > 0 ? ` (+${deepened} بالتعمق الموسمي)` : ''}`,
        );
      }
    }

    // ── the integration verdict for this show ──
    const worstSeason = tmdbCoverage.length
      ? tmdbCoverage.reduce((min, c) =>
          c.listed + c.stilled < min.listed + min.stilled ? c : min,
        )
      : null;
    const ytCovers = worstSeason
      ? (bySeason.get(worstSeason.season) ?? []).length
      : catalog.length;
    summary.push({
      show: showName,
      tmdb: isTv
        ? `${tmdbCoverage.length} موسم، أضعفها S${worstSeason?.season}: ${worstSeason?.listed}/${worstSeason?.declclared ?? worstSeason?.declared} حلقة، ${worstSeason?.stilled} صورة`
        : 'فيلم (إدخال مغلوط)',
      arabseed: arabseedMatches.length ? `${arabseedMatches.length}✓` : '0',
      dailymotion: dmRows.length ? `${dmRows.length}✓` : '0',
      youtube: catalog.length ? `${catalog.length} حلقة✓` : '0',
    });
  }

  // ── 7) The FULL walk for one representative show (ورود S1E1) ──
  console.log('\n\n■■■ المحاكاة الكاملة للمشي (resolveAllLinks) — «ورود في تربة مالحة» الحلقة 1 ■■■');
  const { resolveAllLinks, sortLinks } =
    require('../src/providers/registry') as typeof import('../src/providers/registry');
  const search2 = await tmdb<{ results: TmdbSearchItem[] }>(
    `/search/tv?query=${encodeURIComponent('ورود في تربة مالحة')}&page=1`,
  );
  const rose = search2?.results?.[0];
  if (rose) {
    let roseMeta = {
      tmdbId: rose.id,
      title: rose.name || 'ورود في تربة مالحة',
      arabicTitle: rose.name || 'ورود في تربة مالحة',
      originalTitle: rose.original_name || 'ورود في تربة مالحة',
      originalLanguage: rose.original_language || 'ar',
      year: Number(String(rose.first_air_date || '0').slice(0, 4)) || null,
      mediaType: 'tv' as const,
      season: 1,
      episode: 1,
    };
    const roseTitles = await fetchTmdbTitles(roseMeta).catch(() => null);
    if (roseTitles) roseMeta = mergeScriptAwareTitles(roseMeta, roseTitles);
    const tWalk = Date.now();
    const result = await resolveAllLinks(roseMeta, { userLang: 'ar' });
    const sorted = sortLinks(result.links, 'ar');
    console.log(
      `   المشي اكتمل في ${sec(Date.now() - tWalk)} — ${sorted.length} رابط (الترتيب كما سيختار التشغيل التلقائي):`,
    );
    sorted.slice(0, 8).forEach((link, i) => {
      console.log(
        `     ${i + 1}. ${link.source}/${link.type}/${link.quality || 'auto'}p «${String(link.name ?? '').slice(0, 40)}»`,
      );
    });
    for (const p of result.progress) {
      console.log(`     مسار ${p.providerName}: ${p.status} (${p.linkCount} رابط)`);
    }
  }

  console.log('\n\n════════ خلاصة التكامل (نظرة واحدة) ════════');
  console.log('العمل                    | TMDB                       | عرب سيد    | Dailymotion | يوتيوب');
  for (const row of summary) {
    console.log(
      `${String(row.show).padEnd(24)} | ${String(row.tmdb).padEnd(26)} | ${String(row.arabseed).padEnd(10)} | ${String(row.dailymotion).padEnd(11)} | ${row.youtube}`,
    );
  }
};

main().catch((error) => {
  console.error('SIMULATION FAILED', error);
  process.exit(1);
});

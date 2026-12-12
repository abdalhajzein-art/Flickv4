/**
 * v3.7.7 — THE LIVE INTEGRATION SIMULATION (TMDB ↔ YouTube).
 *
 * THE USER'S DIRECTIVE: simulate the app against the five named Syrian
 * shows (ورود في تربة مالحة، أهل الراية، بقعة ضوء، شيفون، بكرا أحلى),
 * record what TMDB actually brings, and prove the gaps YouTube covers —
 * so the three-source rule (عرب سيد + Dailymotion wave 1, YouTube as the
 * last resort) can be trusted end to end.
 *
 * What this harness proves, per show:
 *   1. TMDB state: the language=ar display title (the English fallback
 *      for shows with no Arabic translation), the ORIGINAL name (where
 *      the real Arabic name lives), the alternative/translation lanes,
 *      and how many seasons/episodes TMDB actually carries (بقعة ضوء's
 *      decades vs the two seasons TMDB lists).
 *   2. THE REPORT REPRODUCED: the player's title-only meta → a Latin-only
 *      name list → the YouTube lane's results/matched counters, exactly
 *      as the field report read them («results=77 matched=0»).
 *   3. THE v3.7.7 HEAL: mergeScriptAwareTitles + the translations lane →
 *      the Arabic-led name list → the same YouTube search now MATCHES
 *      real uploads (title gate + episode gate + season gate).
 *   4. THE CATALOG GAP-FILL: the same real rows through catalogFromRows —
 *      the episode numbers/seasons the picker lists and the thumbnails
 *      (i.ytimg.com/vi/{id}) the discovered rows now carry.
 *
 * Networked by design (unlike the offline suite): the TMDB calls use the
 * app's own key (EXPO_PUBLIC_TMDB_API_KEY — the same value the build
 * bakes into .env), and the YouTube lane runs the app's own innertube +
 * HTML search functions. Extraction (the PO-token mint) is device-side
 * and stays out of scope — this harness proves the lane FINDS and
 * MATCHES; the mint has its own budget on the device.
 *
 * Run:
 *   EXPO_PUBLIC_TMDB_API_KEY=… npx tsx scripts/simulate-live-v377.ts
 * (or npx tsx --env-file=.env scripts/simulate-live-v377.ts)
 */

/* ---------------- fetch-backed XHR (the same shim test-golden uses) */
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
// @ts-expect-error runtime shim (modules require()d below read it)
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
const {
  fetchTmdbTitles,
  nameCandidates,
  mergeScriptAwareTitles,
  fallbackTitleMatches,
  parseTitleHints,
  seasonDigitAfterName,
} = require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');
const {
  searchYouTubeInnertube,
  searchYouTubeHtml,
} = require('../src/providers/arabic/youtube') as typeof import('../src/providers/arabic/youtube');
const {
  catalogFromRows,
} = require('../src/providers/arabic/ytCatalog') as typeof import('../src/providers/arabic/ytCatalog');
const { httpJson } = require('../src/providers/http') as typeof import('../src/providers/http');

const KEY = process.env.EXPO_PUBLIC_TMDB_API_KEY;
if (!KEY) {
  console.error('EXPO_PUBLIC_TMDB_API_KEY مفقود — مرّر مفتاح التطبيق.');
  process.exit(2);
}

interface Show {
  /** The name the USER calls it (also the YouTube upload spelling). */
  key: string;
  /** TMDB id when known; otherwise resolved by search queries. */
  tmdbId?: number;
  searchQueries?: string[];
  englishTitle: string;
  year: number;
  season: number;
  episode: number;
}

const SHOWS: Show[] = [
  { key: 'ورود في تربة مالحة', tmdbId: 326997, englishTitle: 'Roses in salty soil', year: 2002, season: 1, episode: 1 },
  { key: 'أهل الراية', tmdbId: 80809, englishTitle: 'Ahl Alraya', year: 2008, season: 1, episode: 1 },
  { key: 'بقعة ضوء', tmdbId: 196426, englishTitle: 'Spotlight', year: 2001, season: 1, episode: 1 },
  { key: 'شيفون', searchQueries: ['شيفون', 'Chiffon', 'Shefon'], englishTitle: 'Chiffon', year: 2011, season: 1, episode: 1 },
  { key: 'بكرا أحلى', searchQueries: ['بكرا أحلى', 'بكرا احلى', 'Bukra Ahla'], englishTitle: 'Bukra Ahla', year: 2005, season: 1, episode: 1 },
];

const line = (t = '') => console.log(t);
const isArabicName = (v?: string | null): boolean => !!v && /[\u0600-\u06FF]/.test(v);

/** Search TMDB for the show id when not known up front. */
const resolveId = async (show: Show): Promise<number | null> => {
  if (show.tmdbId) return show.tmdbId;
  for (const q of show.searchQueries ?? []) {
    const res = await httpJson<{ results?: Array<{ id?: number; name?: string; original_name?: string }> }>(
      `https://api.themoviedb.org/3/search/tv?api_key=${KEY}&language=ar&query=${encodeURIComponent(q)}`,
    );
    const first = res?.results?.[0];
    if (first?.id) {
      line(`    بحث tmdb «${q}» → ${first.id} «${first.name ?? ''}» (الأصلي: ${first.original_name ?? '—'})`);
      return first.id;
    }
  }
  return null;
};

interface TmdbTvRoot {
  name?: string;
  original_name?: string;
  original_language?: string;
  number_of_seasons?: number;
  seasons?: Array<{ season_number?: number; episode_count?: number; name?: string }>;
}

/** The YouTube lane's gates, exactly as resolveTmdb applies them. */
const laneGates = (
  video: { title: string; durationSec: number },
  names: string[],
  season: number,
  episode: number,
): { matched: boolean; why: string } => {
  if (video.durationSec < 600 || video.durationSec > 7200) {
    return { matched: false, why: 'duration' };
  }
  const matchedName = names.find((name) =>
    fallbackTitleMatches(video.title, name, { mediaType: 'tv', season }),
  );
  if (!matchedName) return { matched: false, why: 'name' };
  const hints = parseTitleHints(video.title);
  if (hints.episode == null || hints.episode !== episode) {
    return { matched: false, why: 'episode' };
  }
  if (hints.season != null && hints.season !== season) {
    return { matched: false, why: 'season' };
  }
  return { matched: true, why: 'ok' };
};

const runYouTubeLane = async (show: Show, names: string[], label: string) => {
  const primary = names[0];
  if (!primary) return;
  const query = `مسلسل ${primary} الحلقة ${show.episode}`;
  let videos = await searchYouTubeInnertube(query);
  let lane = 'innertube';
  if (!videos.length) {
    videos = await searchYouTubeHtml(query);
    lane = 'html';
  }
  let matched = 0;
  const matchedRows: string[] = [];
  const rejects: Record<string, number> = {};
  for (const v of videos) {
    const verdict = laneGates(v, names, show.season, show.episode);
    if (verdict.matched) {
      matched += 1;
      if (matchedRows.length < 3) {
        matchedRows.push(`        ✓ ${v.title} · ${v.channel} · ${Math.round(v.durationSec / 60)}د`);
      }
    } else {
      rejects[verdict.why] = (rejects[verdict.why] ?? 0) + 1;
    }
  }
  line(`    [${label}] استعلام: «${query}» (${lane})`);
  line(`    [${label}] results=${videos.length} matched=${matched} مرفوضات=${JSON.stringify(rejects)}`);
  for (const row of matchedRows) line(row);
};

const main = async (): Promise<void> => {
  line('════════ محاكاة v3.7.7 — tmdb ↔ يوتيوب للخمس أعمال ════════');
  for (const show of SHOWS) {
    line(`\n▶ ${show.key} (${show.englishTitle}, ${show.year})`);
    const id = await resolveId(show);
    if (!id) {
      line('    ✗ لا مدخل tmdb يُعثر عليه — يبقى العمل على كتالوج يوتيوب المكتشف');
      continue;
    }

    // ---- 1. TMDB's own state
    const root = await httpJson<TmdbTvRoot>(
      `https://api.themoviedb.org/3/tv/${id}?api_key=${KEY}&language=ar`,
    );
    line(
      `    tmdb: عرض=«${root?.name ?? '—'}» أصلي=«${root?.original_name ?? '—'}» لغة=${root?.original_language ?? '—'} مواسم=${root?.number_of_seasons ?? '—'} [${(root?.seasons ?? [])
        .map((s) => `S${s.season_number}:${s.episode_count ?? 0}`)
        .join(' ')}]`,
    );

    // ---- 2. the enrichment the app runs (details ar/en + alt + translations)
    const playerMeta = {
      tmdbId: id,
      title: show.englishTitle,
      year: show.year,
      mediaType: 'tv' as const,
      season: show.season,
      episode: show.episode,
    };
    const titles = await fetchTmdbTitles(playerMeta);
    line(
      `    إثراء: عربي=${titles.arabic ? `«${titles.arabic}»` : '—'} إنجليزي=«${titles.english ?? '—'}» أصلي=«${titles.original ?? '—'}» بدائل=${titles.alternatives.length ? titles.alternatives.map((a) => `«${a}»`).join(' ') : '—'}`,
    );

    // ---- 3. names BEFORE the heal (the field report's state) and AFTER
    const before = nameCandidates(playerMeta);
    const after = nameCandidates(mergeScriptAwareTitles(playerMeta, titles));
    line(`    أسماء قبل الشفاء: [${before.join(' | ')}]`);
    line(`    أسماء بعد الشفاء: [${after.join(' | ')}]`);

    // ---- 4. the YouTube lane, both ways
    await runYouTubeLane(show, before, 'قبل');
    await runYouTubeLane(show, after, 'بعد');

    // ---- 5. the catalog gap-fill on the healed names
    const arabic = after.find((n) => isArabicName(n));
    if (arabic) {
      const query = `مسلسل ${arabic} الحلقة`;
      let rows = await searchYouTubeInnertube(query);
      if (!rows.length) rows = await searchYouTubeHtml(query);
      const catalog = catalogFromRows(
        rows.map((r) => ({
          type: 'video',
          videoId: r.videoId,
          title: r.title,
          lengthSeconds: r.durationSec,
          author: r.channel,
        })),
        { ...playerMeta, arabicTitle: arabic, originalTitle: arabic },
      );
      const bySeason = new Map<number, number>();
      for (const e of catalog) bySeason.set(e.season, (bySeason.get(e.season) ?? 0) + 1);
      line(
        `    كتالوج يوتيوب المكتشف: ${catalog.length} حلقة ${[...bySeason.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([s, n]) => `S${s}:${n}`)
          .join(' ')} — مقابل مواسم tmdb أعلاه`,
      );
      const first = catalog[0];
      if (first) {
        line(`    مثال صف مكتشف: S${first.season}E${first.number} «${first.title}» → صورة https://i.ytimg.com/vi/${first.videoId}/hqdefault.jpg`);
      }
    }
  }
  line('\n════════ نهاية المحاكاة ════════');
};

void main();

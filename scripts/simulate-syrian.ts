/**
 * v3.5.0 — THE SYRIAN DRAMA SIMULATION.
 *
 * The user asked for the app to be simulated "by searching across a large
 * set of classic/old and modern Syrian series" after the 3.4.x field
 * traces showed `matched=115 extracted=0`: the search layer worked, the
 * extraction did not, and the whole catalogue of Syrian drama hung off
 * that one broken lane.
 *
 * This harness runs the PURE half of the engine — the half that decides
 * whether a page/upload is the right show and which names/queries to ask
 * for — over a corpus of real Syrian titles, both the classics (باب
 * الحارة, ليالي الحلمية, مرايا, بقعة ضوء…) and the modern wave (الهيبة,
 * الحرملك, ما فيي…). For each title it feeds:
 *
 *   ACCEPTS — the shapes real Arabic sites and rights-holder uploads use
 *     (الحلقة/حلقة/ح N/«| كاملة |»/season wording/year suffixes), which
 *     must all score > 0;
 *   REJECTS — the shapes that produced the reported wrong content: a
 *     same-named production from another country, a declared foreign
 *     cast, a different year for a season-1 request, and unrelated shows,
 *     which must all score 0.
 *
 * No network is involved (the sandbox has none, and a live run would make
 * the result non-deterministic anyway). When a live network IS available
 * the same corpus can be pointed at the real lanes later; the assertions
 * here are the regression net the strategy change must keep green.
 *
 * Exit code is non-zero on any miss — a silent suite is worse than none.
 */
import {
  nameCandidates,
  normalizeTitle,
  parseTitleHints,
  queriesFor,
  scoreResult,
} from '../src/providers/tmdbBridge';
import { strategyWaveFor } from '../src/providers/strategy';
import type { Provider, TmdbMeta } from '../src/providers/types';

interface Show {
  /** TMDB display title (what the app shows). */
  title: string;
  /** First air year from TMDB. */
  year: number;
  /** Top-billed cast, as TMDB credits return it. */
  cast: string[];
  /** The era tag, printed in the report. */
  era: 'classic' | 'modern';
}

const SYRIAN: Show[] = [
  // ------------------------------------------------------------- classics
  { title: 'باب الحارة', year: 2006, cast: ['عباس النوري', 'سامر المصري', 'وائل شرف'], era: 'classic' },
  { title: 'ليالي الحلمية', year: 1987, cast: ['يحيى الفخراني', 'صفية العمري', 'أحمد راتب'], era: 'classic' },
  { title: 'مرايا', year: 1998, cast: ['ياسر العظمة', 'نادين الخوري', 'أمل عرفة'], era: 'classic' },
  { title: 'بقعة ضوء', year: 2001, cast: ['بسام كوسا', 'أمل عرفة', 'أيمن رضا'], era: 'classic' },
  { title: 'الفصول الأربعة', year: 1999, cast: ['عباس النوري', 'كندة حنا', 'بسام كوسا'], era: 'classic' },
  { title: 'حمام القيشاني', year: 1997, cast: ['منى واصف', 'عباس النوري', 'يسرى بقاعي'], era: 'classic' },
  { title: 'أيام شامية', year: 1992, cast: ['عباس النوري', 'منى واصف', 'عبد الهادي الصباغ'], era: 'classic' },
  { title: 'الحصرم الشامي', year: 2007, cast: ['بسام كوسا', 'سامر المصري', 'ديمة قندلفت'], era: 'classic' },
  { title: 'أبناء الرية', year: 2008, cast: ['بسام كوسا', 'أمل عرفة', 'أيمن رضا'], era: 'classic' },
  { title: 'عيلة ست نجوم', year: 1996, cast: ['أمل عرفة', 'أيمن رضا', 'كندة حنا'], era: 'classic' },
  { title: 'سيرة الحب', year: 2004, cast: ['منى واصف', 'عبد الهادي الصباغ', 'كندة حنا'], era: 'classic' },
  { title: 'الحصرم الشامي 2', year: 2009, cast: ['بسام كوسا', 'أمل عرفة', 'أيمن رضا'], era: 'classic' },
  { title: 'كسر الخواطر', year: 2022, cast: ['عباس النوري', 'سلافة معمار', 'أمل عرفة'], era: 'classic' },
  { title: 'ورود في تربة مالحة', year: 2023, cast: ['سلافة معمار', 'بسام كوسا', 'نادين الخوري'], era: 'modern' },
  { title: 'عشتار', year: 1999, cast: ['منى واصف', 'عباس النوري', 'أمل عرفة'], era: 'classic' },
  { title: 'حكايا', year: 2010, cast: ['أمل عرفة', 'بسام كوسا', 'أيمن رضا'], era: 'classic' },
  // --------------------------------------------------------------- modern
  { title: 'الهيبة', year: 2017, cast: ['تيم حسن', 'نادين نسيب نجيم', 'عابد فهد'], era: 'modern' },
  { title: 'الحرملك', year: 2020, cast: ['سلافة معمار', 'بسام كوسا', 'نادين نسيب نجيم'], era: 'modern' },
  { title: 'ما فيي', year: 2018, cast: ['تيم حسن', 'سلافة معمار', 'عابد فهد'], era: 'modern' },
  { title: 'عصر الحريم', year: 2021, cast: ['سلافة معمار', 'كندة حنا', 'بسام كوسا'], era: 'modern' },
  { title: 'صرخة روح', year: 2014, cast: ['بسام كوسا', 'أمل عرفة', 'أيمن رضا'], era: 'modern' },
  { title: 'حب للحياة', year: 2019, cast: ['سلافة معمار', 'عابد فهد', 'كندة حنا'], era: 'modern' },
  { title: 'فوضى', year: 2021, cast: ['بسام كوسا', 'ديمة قندلفت', 'أمل عرفة'], era: 'modern' },
  { title: 'الثمن', year: 2023, cast: ['تيم حسن', 'نادين نسيب نجيم', 'عابد فهد'], era: 'modern' },
  { title: 'قيد مجهول', year: 2022, cast: ['عابد فهد', 'كندة حنا', 'سلافة معمار'], era: 'modern' },
  { title: 'زوجة واحدة لا تكفي', year: 2023, cast: ['نادين نسيب نجيم', 'بسام كوسا', 'ديمة قندلفت'], era: 'modern' },
];

const metaFor = (show: Show, season = 1, episode = 1): TmdbMeta => ({
  tmdbId: 1000,
  title: show.title,
  arabicTitle: show.title,
  originalLanguage: 'ar',
  originalTitle: show.title,
  year: show.year,
  mediaType: 'tv',
  season,
  episode,
  castNames: show.cast,
});

/** The title shapes the Arabic lanes actually publish (site + upload). */
const acceptShapes = (title: string, season: number, episode: number): string[] => {
  const shapes = [
    `مسلسل ${title} الحلقة ${episode} كاملة`,
    `${title} الحلقة ${episode}`,
    `${title} | الحلقة ${episode} | كاملة HD`,
    `${title} - ح ${episode}`,
    `مسلسل ${title} حلقة ${episode}`,
    `${title} الحلقه ${episode}`,
    `${title} الحلقة ${episode} مترجمة`,
    `مشاهدة مسلسل ${title} الحلقة ${episode} اون لاين`,
    `${title} الحلقة ${episode} ${showYearSuffix(title)}`,
  ];
  if (season > 1) {
    shapes.push(`مسلسل ${title} الموسم ${season} الحلقة ${episode}`);
    shapes.push(`${title} الجزء ${season} الحلقة ${episode}`);
  }
  return shapes.filter((shape) => !shape.includes('  '));
};

/** A trailing year, as many site cards carry it (e.g. «… 2019»). */
const yearOf: Record<string, number> = {};
const showYearSuffix = (title: string): string => String(yearOf[title] ?? 2023);

const decoys = (show: Show, season: number, episode: number): string[] => [
  // A production of the SAME name from the Gulf — the reported bug.
  `مسلسل ${show.title} 2015 بطولة عبدالعزيز جاسم`,
  // A page that declares a cast sharing nobody with TMDB's top billing.
  `مسلسل ${show.title} ${show.year} بطولة فلان الفلاني وعلان العلاني ومهما كان`,
  // A completely different show.
  'مسلسل سوبر فاميلي الحلقة 1 كاملة',
  'مسلسل عمر أفندي الحلقة 1',
];

const main = (): void => {
  let checks = 0;
  let failures = 0;
  const rows: string[] = [];

  const fail = (label: string) => {
    failures += 1;
    console.error(`  ✗ ${label}`);
  };

  for (const show of SYRIAN) {
    yearOf[show.title] = show.year;
    for (const season of [1, 3]) {
      const meta = metaFor(show, season, 2);
      const names = nameCandidates(meta);
      const queries = queriesFor(meta);

      if (!names.length) fail(`${show.title}: nameCandidates empty`);
      if (!queries.length) fail(`${show.title}: queriesFor empty`);
      checks += 2;

      // The Arabic title must be the first search name for Arabic-origin
      // content — a Latin-first ladder is what matched foreign shows.
      if (!/[\u0600-\u06FF]/.test(names[0] ?? '')) {
        fail(`${show.title}: first name is not Arabic-script`);
      }
      checks += 1;

      let accepted = 0;
      for (const shape of acceptShapes(show.title, season, 2)) {
        checks += 1;
        const score = scoreResult(
          { title: shape, url: 'https://example.com/x', year: show.year },
          meta,
          show.title,
        );
        if (score <= 0) fail(`${show.title} S${season}: rejected «${shape}»`);
        else accepted += 1;
        // The episode number must survive the hint parser for the shapes
        // that carry it (the wrong-episode guard rides on it).
        const hints = parseTitleHints(shape);
        checks += 1;
        if (hints.episode !== 2) fail(`${show.title}: episode lost in «${shape}»`);
      }

      for (const decoy of decoys(show, season, 2)) {
        checks += 1;
        const score = scoreResult(
          { title: decoy, url: 'https://example.com/d' },
          meta,
          show.title,
        );
        if (score > 0) fail(`${show.title}: accepted decoy «${decoy}» (${score})`);
      }

      rows.push(
        `${show.era === 'classic' ? 'ـ' : '•'} ${show.title} S${season} — ` +
          `names=${names.length} queries=${queries.length} ` +
          `accepts=${accepted}/${acceptShapes(show.title, season, 2).length}`,
      );
    }
  }

  // ------------------------------------------------------ strategy routing
  // v3.7.8 — THE USER'S ORDER: عرب سيد (1) → ديلي موشن (2) → يوتيوب (3),
  // each lane strictly alone in its own wave.
  const routes: Array<[string, boolean, number | null]> = [
    ['arabseed', true, 1],
    ['dailymotion', true, 2],
    ['open:archive', true, null],
    ['open:rutube', true, null],
    ['open:okru', true, null],
    ['mycima', true, null],
    ['embed:vidlink', true, null],
    ['youtube', true, 3],
    ['vidrock', false, 1],
    ['embed:vidlink', false, 2],
    ['open:archive', false, 3],
    ['mycima', false, null],
  ];
  for (const [id, arabic, wave] of routes) {
    checks += 1;
    const actual = strategyWaveFor(
      { id, name: id, lang: 'ar', mainUrl: 'https://example.com' } as Provider,
      arabic,
    );
    if (actual !== wave) {
      fail(`strategy: ${id} (arabic=${arabic}) expected ${wave}, got ${actual}`);
    }
  }

  // ------------------------------------------------------------- the report
  console.log('\nSyrian drama simulation — title shapes');
  for (const row of rows) console.log(`  ${row}`);
  const classic = SYRIAN.filter((s) => s.era === 'classic').length;
  console.log(
    `\ncorpus: ${SYRIAN.length} titles (${classic} classic, ${SYRIAN.length - classic} modern)`,
  );

  // A canary on the normaliser: it must keep Arabic letters and drop the
  // punctuation/junk that site cards wrap around a title. A change that
  // eats letters would break every match at once, silently.
  checks += 1;
  if (!normalizeTitle('مرايا (2020) — HD').startsWith('مرايا')) {
    fail('normaliser dropped the title letters');
  }

  console.log(
    `\n${checks - failures}/${checks} checks green${failures ? ` — ${failures} FAILED` : ''}\n`,
  );
  if (failures) process.exit(1);
};

main();

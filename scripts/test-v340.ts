/**
 * v3.4.x — OFFLINE REGRESSION SUITE for the Arabic title/matching layer,
 * the YouTube bridge's pure parts, and the TMDB episode fallback.
 *
 * Runs in plain Node (no device, no network) so GitHub Actions can gate
 * every push: `npm test`. Each block prints ✓/✗ and the process exits
 * non-zero on the first failing block, so a regression can never ship
 * silently again (the v3.3.0 note about a suite that had been crashing
 * silently for three releases is the reason this file exits loudly).
 *
 * Coverage:
 *   1. parseTitleHints — digits (ASCII + Hindi), ordinals, bare «حلقة»,
 *      «ح N», season markers, S/E forms, sequel digits.
 *   2. fallbackTitleMatches — the official-upload shapes that MUST match
 *      (including the field report's show) and the look-alike titles that
 *      must NEVER match.
 *   3. The FOCUS strategy table (strategy.ts) — Arabic content routes to
 *      arabseed + dailymotion (wave 1) and youtube (wave 2) only; foreign
 *      content routes to vidrock alone; per-provider budgets.
 *   4. The YouTube in-page search snippet: valid JS, query safely
 *      embedded (JSON-escaped), and no unescaped template leakage.
 *   5. v3.4.1 — nameCandidates (Arabic-first alias ordering) and the
 *      synthesizeEpisodes gap filler (بقعة ضوء's incomplete TMDB season).
 */

import {
  fallbackTitleMatches,
  parseTitleHints,
  episodeOrdinalAr,
  nameCandidates,
  seasonDigitAfterName,
} from '../src/providers/tmdbBridge';
import { synthesizeEpisodes } from '../src/utils/episodeFallback';
import type { Episode } from '../src/types';
import {
  isArabicOriginContent,
  providerDisplayName,
  providerTimeoutMs,
  strategyWaveFor,
} from '../src/providers/strategy';
import { searchResultsJs } from '../src/providers/arabic/youtubePot';
import type { Provider, TmdbMeta } from '../src/providers/types';

let failures = 0;
let checks = 0;

const ok = (label: string, cond: boolean): void => {
  checks += 1;
  if (cond) return;
  failures += 1;
  console.error(`✗ ${label}`);
};

const block = (name: string, fn: () => void): void => {
  const before = failures;
  console.log(`\n▪ ${name}`);
  fn();
  console.log(
    failures === before ? '  all green' : `  ${failures - before} FAILED`,
  );
};

/** A TV meta shaped like the enricher's output. */
const tvMeta = (over: Partial<TmdbMeta>): TmdbMeta => ({
  id: 1,
  mediaType: 'tv',
  title: 'X',
  originalLanguage: 'ar',
  season: 1,
  episode: 1,
  ...over,
});

const provider = (id: string): Provider =>
  ({ id, name: id, lang: 'ar', mainUrl: 'https://example.com' }) as Provider;

// ------------------------------------------------------------ 1. hint parser
block('parseTitleHints', () => {
  ok('الحلقة 1', parseTitleHints('مسلسل X الحلقة 1').episode === 1);
  ok('الحلقه 01', parseTitleHints('مسلسل X الحلقه 01').episode === 1);
  ok('حلقة بدون ال', parseTitleHints('مسلسل X حلقة 7').episode === 7);
  ok('حلقات', parseTitleHints('مسلسل X حلقات 3').episode === 3);
  ok('ح 5', parseTitleHints('مسلسل X - ح 5').episode === 5);
  ok('ح5', parseTitleHints('X ح5').episode === 5);
  ok('هندية ١٢', parseTitleHints('الحلقة ١٢').episode === 12);
  ok('Ep 4', parseTitleHints('Show Ep 4').episode === 4);
  ok('E04', parseTitleHints('Show E04').episode === 4);
  ok('ordinal الأولى', parseTitleHints('الحلقة الأولى').episode === 1);
  ok('ordinal الخامسة والعشرون', parseTitleHints('الحلقة الخامسة والعشرون').episode === 25);
  ok('ordinal spaced و', parseTitleHints('الحلقة الخامسة و العشرون').episode === 25);
  ok('season الموسم الثالث', parseTitleHints('الموسم الثالث الحلقة 2').season === 3);
  ok('season الجزء 2', parseTitleHints('مسلسل X الجزء 2 الحلقة 1').season === 2);
  ok('S2E5', parseTitleHints('Show S2E5').season === 2);
  ok('S2E5 ep', parseTitleHints('Show S2E5').episode === 5);
  ok('sequel 2', parseTitleHints('الفيل الأزرق 2').sequel === 2);
  ok(
    'episodeOrdinalAr 24',
    episodeOrdinalAr(24) === 'الرابعة والعشرون',
  );
  ok('no fake episode', parseTitleHints('مسلسل ورود').episode === null);
});

// ----------------------------------------------------------- 2. title match
block('fallbackTitleMatches', () => {
  const SHOW = 'ورود في تربة مالحة';
  const accepts: string[] = [
    'مسلسل ورود في تربة مالحة الحلقة 1 كاملة',
    'ورود في تربة مالحة - الحلقة 1',
    'ورود في تربة مالحة | الحلقة 1 | كاملة HD',
    'ورود في تربة مالحة. الحلقة ١',
    'مسلسل ورود في تربة مالحة حلقة 1',
    'ورود في تربة مالحة - ح 1',
    'ورود في تربة مالحة الحلقة 1 كاملة | رمضان 2024',
    'ورود في تربة مالحة | الحلقة 1 | الوردة',
    'مسلسل ورود في تربة مالحة الحلقة 1 جزء 1',
    'مسلسل ورود في تربة مالحة الموسم الاول الحلقة 1',
    '#ورود_في_تربة_مالحة الحلقة 1',
    'ورود في تربة مالحة الحلقة 1/25',
  ];
  for (const title of accepts) {
    ok(
      `accept: ${title}`,
      fallbackTitleMatches(title, SHOW, { mediaType: 'tv', season: 1 }),
    );
  }
  const rejects: Array<[string, string]> = [
    ['مسلسل ليل البنفسج الحلقة 1', 'ليل'],
    ['مسلسل أمانه يا ليل الحلقة 1', 'ليل'],
    ['مسلسل كسر الخواطر الحلقة 1 عبدالعزيز جاسم', 'كسر الخواطر'],
    ['مسلسل تربة مالحة الحلقة 1', 'ورود في تربة مالحة'],
    ['فيلم آخر الحلقة 1', 'ورود في تربة مالحة'],
  ];
  for (const [title, show] of rejects) {
    ok(
      `reject: ${title}`,
      !fallbackTitleMatches(title, show, { mediaType: 'tv', season: 1 }),
    );
  }
  // The sequel digit must agree with the wanted season.
  ok(
    'roject S2 upload for an S1 request',
    !fallbackTitleMatches('كسر عضم 2 السراديب الحلقة 1', 'كسر عضم', {
      mediaType: 'tv',
      season: 1,
    }),
  );
  ok(
    'accept S2 upload for an S2 request',
    fallbackTitleMatches('كسر عضم 2 السراديب الحلقة 1', 'كسر عضم', {
      mediaType: 'tv',
      season: 2,
    }),
  );
  ok(
    'seasonDigitAfterName reads the sequel digit',
    seasonDigitAfterName('كسر عضم 2 السراديب الحلقة 1', 'كسر عضم') === 2,
  );
  // Article-stripped recursion: the TMDB name carries «ال», the upload
  // drops it («هيبة الحلقة 1» for «الهيبة»).
  ok(
    'article-stripped name',
    fallbackTitleMatches('هيبة - الحلقة 1', 'الهيبة', {
      mediaType: 'tv',
      season: 1,
    }),
  );
});

// ------------------------------------------------- 2b. name candidates (aliases)
block('nameCandidates', () => {
  const meta = (over: Record<string, unknown>) =>
    ({
      tmdbId: 1,
      mediaType: 'tv',
      title: 'Roses in salty soil',
      ...over,
    }) as Parameters<typeof nameCandidates>[0];

  // Arabic-script names lead; the Latin display title sinks last.
  const names = nameCandidates(
    meta({
      arabicTitle: 'ورود في تربة مالحة',
      englishTitle: 'Roses in salty soil',
      originalTitle: 'ورود في تربة مالحة',
      altTitles: ['ورود بتربة مالحة', 'Roses in Salty Soil'],
    }),
  );
  ok('arabic primary first', names[0] === 'ورود في تربة مالحة');
  ok('alias kept', names.includes('ورود بتربة مالحة'));
  const firstLatin = names.findIndex((n) => !/[\u0600-\u06FF]/.test(n));
  const lastArabic = names.reduce(
    (last, n, i) => (/[\u0600-\u06FF]/.test(n) ? i : last),
    -1,
  );
  ok(
    'latin names sink below arabic',
    firstLatin === -1 || firstLatin > lastArabic,
  );
  ok('deduped original', names.filter((n) => n === 'ورود في تربة مالحة').length === 1);
  ok('capped', names.length <= 5);

  // An alias spelling must satisfy the matcher on its own.
  ok(
    'alias matches upload',
    fallbackTitleMatches('مسلسل ورود بتربة مالحة الحلقة 3', 'ورود بتربة مالحة', {
      mediaType: 'tv',
      season: 1,
    }),
  );

  // Only Latin titles available (a western show): still searchable.
  const western = nameCandidates(
    meta({ title: 'Breaking Bad', arabicTitle: null, originalTitle: null }),
  );
  ok('western keeps latin', western[0] === 'Breaking Bad');
});

// -------------------------------------------- 2c. episode-list fallback (TMDB)
block('synthesizeEpisodes', () => {
  const real: Episode[] = [
    {
      id: 1,
      episode_number: 1,
      season_number: 2,
      name: 'الحلقة الأولى',
      overview: '',
      still_path: null,
    },
  ];
  // Empty season + known count → the whole season becomes reachable.
  const filled = synthesizeEpisodes(2, 30, [], (n) => `Ep ${n}`);
  ok('fills empty season', filled.length === 30);
  ok('numbers are 1..30', filled[0].episode_number === 1 && filled[29].episode_number === 30);
  ok('season stamped', filled.every((e) => e.season_number === 2));
  ok('ids are negative (synthetic)', filled.every((e) => e.id < 0));

  // Partial season → only the gap is added, real rows untouched.
  const partial = synthesizeEpisodes(2, 3, real, (n) => `Ep ${n}`);
  ok('gap filled', partial.length === 3);
  ok('real row preserved', real[0].name === 'الحلقة الأولى' && partial[0].id === 1);
  ok('sorted', partial[1].episode_number === 2);

  // No count / count already covered → no change.
  ok('no count no change', synthesizeEpisodes(2, null, real, (n) => `Ep ${n}`).length === 1);
  ok('covered no change', synthesizeEpisodes(2, 1, real, (n) => `Ep ${n}`).length === 1);
});

// -------------------------------------------------------- 3. FOCUS strategy
block('FOCUS strategy routing', () => {
  const ar = tvMeta({ originalLanguage: 'ar' });
  ok('arabic detected', isArabicOriginContent(ar));
  ok('arabseed wave 1', strategyWaveFor(provider('arabseed'), true) === 1);
  ok('dailymotion wave 1', strategyWaveFor(provider('dailymotion'), true) === 1);
  ok('youtube wave 2', strategyWaveFor(provider('youtube'), true) === 2);
  ok('mycima skipped', strategyWaveFor(provider('mycima'), true) === null);
  ok('vidrock skipped for arabic', strategyWaveFor(provider('vidrock'), true) === null);
  ok('embed skipped for arabic', strategyWaveFor(provider('embed:rive'), true) === null);
  ok('flq skipped for arabic', strategyWaveFor(provider('fq:rive'), true) === null);
  ok('vidrock wave 1 for foreign', strategyWaveFor(provider('vidrock'), false) === 1);
  ok('arabseed skipped for foreign', strategyWaveFor(provider('arabseed'), false) === null);
  ok('youtube skipped for foreign', strategyWaveFor(provider('youtube'), false) === null);
  ok('youtube budget 120s', providerTimeoutMs(provider('youtube')) === 120_000);
  ok('dailymotion budget 60s', providerTimeoutMs(provider('dailymotion')) === 60_000);
  ok('fleet budget 45s', providerTimeoutMs(provider('arabseed')) === 45_000);
  ok('display name arabseed', providerDisplayName('arabseed') === 'عرب سيد');
  ok('display name embed', providerDisplayName('embed:rive') === 'rive');
  ok('display name override wins', providerDisplayName('x', 'مخصص') === 'مخصص');
});

// --------------------------------------------------- 4. in-page search snippet
block('in-page search snippet', () => {
  const nasty = `ورود "في" تربة \\ مالحة \`x\` </script>`;
  const js = searchResultsJs(nasty);
  let compiles = true;
  try {
    // The snippet is an expression; compiling it proves the template did
    // not break the JS (an unescaped quote would throw here, exactly like
    // it would inside the WebView).
    new Function(`return ${js};`);
  } catch {
    compiles = false;
  }
  ok('snippet compiles', compiles);
  ok(
    'query embedded as one JSON literal',
    js.includes(JSON.stringify(nasty)),
  );
  ok('no raw quote leak from the query', !js.includes('""في""'));
  ok('parses videoRenderer entries', js.includes('videoRenderer'));
  ok('only fetches the results page', js.includes('/results?search_query='));
});

// ----------------------------------------------------------------- summary
console.log(
  `\n${checks - failures}/${checks} checks green${failures ? ` — ${failures} FAILED` : ''}`,
);
if (failures) process.exit(1);

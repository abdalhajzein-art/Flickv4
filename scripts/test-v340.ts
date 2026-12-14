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
  mergeScriptAwareTitles,
  parseTitleHints,
  episodeOrdinalAr,
  nameCandidates,
  seasonDigitAfterName,
  scoreResult,
  cleanTitleName,
} from '../src/providers/tmdbBridge';
import {
  episodeFromTitle,
  pickOpenHostHit,
  queryEchoRatio,
  secondsFromText,
  selectOpenHostHit,
  shortVerdict,
} from '../src/providers/arabic/gates';
import { readFileSync } from 'node:fs';
import {
  arabicShowName,
  catalogFromRows,
  episodesFromTitles,
  mergeCatalogs,
} from '../src/providers/arabic/ytCatalog';
import {
  mergeDiscoveredEpisodes,
  synthesizeEpisodes,
  youtubeEpisodeStill,
} from '../src/utils/episodeFallback';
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
  // v3.7.8 — THE USER'S ORDER, verbatim: «دائماً الأولوية بالبحث عرب سيد،
  // بعدها ديلي موشن، بعدها يوتيوب» — each lane strictly alone, one wave each.
  ok('dailymotion wave 2', strategyWaveFor(provider('dailymotion'), true) === 2);
  ok('youtube wave 3 (last resort)', strategyWaveFor(provider('youtube'), true) === 3);
  ok(
    'the priority order is real (arabseed < dailymotion < youtube)',
    (strategyWaveFor(provider('arabseed'), true) ?? 9) <
      (strategyWaveFor(provider('dailymotion'), true) ?? 9) &&
      (strategyWaveFor(provider('dailymotion'), true) ?? 9) <
        (strategyWaveFor(provider('youtube'), true) ?? 9),
  );
  ok('mycima skipped for arabic', strategyWaveFor(provider('mycima'), true) === null);
  ok('vidrock skipped for arabic', strategyWaveFor(provider('vidrock'), true) === null);
  ok(
    'embed skipped for arabic',
    strategyWaveFor(provider('embed:rive'), true) === null,
  );
  ok(
    'embed wave 2 for foreign',
    strategyWaveFor(provider('embed:vidsrc'), false) === 2,
  );
  ok(
    'embed-server kind routed by kind, not id',
    strategyWaveFor(
      { ...provider('ext-1'), kind: 'embed-server' } as Provider,
      false,
    ) === 2,
  );
  ok(
    'each embed server lands in wave 2 (foreign only)',
    ['vidlink', 'videasy', 'cinejoy', 'vidfast', 'cinesrc', 'screenscape'].every(
      (id) =>
        strategyWaveFor(provider(`embed:${id}`), false) === 2 &&
        strategyWaveFor(provider(`embed:${id}`), true) === null,
    ),
  );
  // v3.6.0 — the open hosts (Archive/Rutube/OK) run BEFORE the embed
  // fleet: they are the lanes that answered in the field.
  ok(
    'open hosts skipped for arabic',
    ['open:archive', 'open:rutube', 'open:okru'].every(
      (id) => strategyWaveFor(provider(id), true) === null,
    ),
  );
  ok(
    'open hosts wave 3 for foreign',
    strategyWaveFor(provider('open:archive'), false) === 3,
  );
  ok(
    'foreign: open hosts run after embeds',
    (strategyWaveFor(provider('open:archive'), false) ?? 9) >
      (strategyWaveFor(provider('embed:rive'), false) ?? 0),
  );
  ok('flq skipped for arabic', strategyWaveFor(provider('fq:rive'), true) === null);
  ok('vidrock wave 1 for foreign', strategyWaveFor(provider('vidrock'), false) === 1);
  ok('arabseed skipped for foreign', strategyWaveFor(provider('arabseed'), false) === null);
  ok('youtube skipped for foreign', strategyWaveFor(provider('youtube'), false) === null);
  ok('mycima skipped for foreign', strategyWaveFor(provider('mycima'), false) === null);
  ok('youtube search-only budget 20s (v4.2.0)', providerTimeoutMs(provider('youtube')) === 20_000);
  ok('dailymotion budget 60s', providerTimeoutMs(provider('dailymotion')) === 60_000);
  ok(
    'arabseed budget 60s (CF solve headroom, v3.8.0)',
    providerTimeoutMs(provider('arabseed')) === 60_000,
  );
  ok('display name arabseed', providerDisplayName('arabseed') === 'عرب سيد');
  ok('display name embed', providerDisplayName('embed:rive') === 'rive');
  ok('display name override wins', providerDisplayName('x', 'مخصص') === 'مخصص');
});

// ------------------------------------- 3b. same-name different-production
// The field report: the Syrian «كسر الخواطر» played the Gulf series of the
// same name. Title rules can never separate two identical titles — the
// year and the declared cast can.
block('same-name disambiguation', () => {
  const syrian = tvMeta({
    title: 'كسر الخواطر',
    year: 2022,
    season: 1,
    castNames: ['عباس النوري', 'سلافة معمار'],
  });
  const gulf = {
    title: 'مسلسل كسر الخواطر 2015 بطولة عبدالعزيز جاسم',
    url: 'https://example.com/kasr-2015',
    year: 2015,
  };
  const syrianEntry = {
    title: 'مسلسل كسر الخواطر 2022 بطولة عباس النوري',
    url: 'https://example.com/kasr-2022',
    year: 2022,
  };
  ok('Gulf production rejected for S1', scoreResult(gulf, syrian, 'كسر الخواطر') === 0);
  ok(
    'Syrian production accepted',
    scoreResult(syrianEntry, syrian, 'كسر الخواطر') > 0,
  );
  // Later seasons stay exempt: a long-runner legitimately lists a later
  // air year for season 13, so the year guard must not fire there.
  ok(
    'later season not year-gated',
    scoreResult(
      { title: 'مسلسل كسر الخواطر الحلقة 4', url: 'https://example.com/a', year: 2015 },
      tvMeta({ title: 'كسر الخواطر', year: 2022, season: 13, episode: 4 }),
      'كسر الخواطر',
    ) > 0,
  );
  // A declared cast that shares nobody with TMDB is a different ensemble.
  const named = tvMeta({
    title: 'كسر الخواطر',
    year: 2022,
    season: 2,
    castNames: ['عباس النوري', 'سلافة معمار', 'أمل عرفة'],
  });
  ok(
    'foreign cast penalised',
    scoreResult(
      { title: 'مسلسل كسر الخواطر 2022 بطولة فلان الفلاني', url: 'https://example.com/b', year: 2022 },
      named,
      'كسر الخواطر',
    ) === 0,
  );
});

// ------------------------------------------------ 3c. upload search names
// v3.6.0 — TMDB alt titles arrive polluted («… | هارون»); a search name
// that no upload carries costs a whole host lane.
block('cleanTitleName', () => {
  ok(
    'pipe suffix dropped',
    JSON.stringify(cleanTitleName('كثير من الحب كثير من العنف | هارون')) ===
      JSON.stringify(['كثير من الحب كثير من العنف']),
  );
  ok(
    'dash suffix dropped',
    cleanTitleName('أهل الراية - الموسم الأول').includes('أهل الراية'),
  );
  ok('bare title kept', cleanTitleName('Crystal').join() === 'Crystal');
  ok(
    'episode marker stripped from a name',
    cleanTitleName('مسلسل بقعة ضوء الحلقة 12').join() === 'مسلسل بقعة ضوء',
  );
  ok('empty survives', cleanTitleName('   ').length === 0);
});

// ------------------------------------------ 3d. open-host (Archive/OK/Ru) gate
block('open host gate', () => {
  const meta = tvMeta({
    title: 'باب الحارة',
    arabicTitle: 'باب الحارة',
    year: 2006,
    season: 1,
    episode: 2,
    castNames: ['عباس النوري', 'سامر المصري', 'وائل شرف'],
  });
  const hit = (over: Record<string, unknown>) => ({
    id: '1',
    title: 'باب الحارة الحلقة 2',
    channel: 'archive',
    durationSec: 2400,
    ...over,
  });
  ok('episode accepted', pickOpenHostHit([hit({})], meta) != null);
  ok(
    'wrong episode rejected',
    pickOpenHostHit([hit({ title: 'باب الحارة الحلقة 3' })], meta) == null,
  );
  ok(
    'short clip rejected',
    pickOpenHostHit([hit({ durationSec: 120 })], meta) == null,
  );
  ok(
    'different show rejected',
    pickOpenHostHit([hit({ title: 'ليالي الحلمية الحلقة 2' })], meta) == null,
  );
  ok(
    'dubbed rejected for arabic origin',
    pickOpenHostHit([hit({ title: 'باب الحارة الحلقة 2 مدبلج' })], meta) == null,
  );
  ok(
    'conflicting year rejected',
    pickOpenHostHit([hit({ title: 'باب الحارة 2019 الحلقة 2' })], meta) == null,
  );
  ok(
    'season marker mismatch rejected',
    pickOpenHostHit(
      [hit({ title: 'باب الحارة الجزء 3 الحلقة 2' })],
      { ...meta, season: 1 },
    ) == null,
  );
  ok(
    'picks the first passing hit among rejects',
    pickOpenHostHit(
      [
        hit({ id: 'a', title: 'باب الحارة الحلقة 5' }),
        hit({ id: 'b' }),
      ],
      meta,
    )?.id === 'b',
  );
  ok('duration mm:ss', secondsFromText('(1:02:03)') === 3723);
  ok('duration m:ss', secondsFromText('[42:10]') === 2530);
  ok('duration absent', secondsFromText('باب الحارة') === null);

  // v3.6.3 — the open hosts do not speak Arabic only: the reference
  // report was 120 Rutube hits refused because «серия 1» was unreadable.
  ok('episode رУсский', episodeFromTitle('ورود في تربة مالحة серия 1') === 1);
  ok('episode RU reverse', episodeFromTitle('Серия 3 — ورود') === 3);
  ok('episode EN', episodeFromTitle('Roses in salty soil Episode 2') === 2);
  ok('episode TR', episodeFromTitle('ورود في تربة مالحة 4. Bölüm') === 4);
  ok('episode Arabic still wins', episodeFromTitle('ورود في تربة مالحة الحلقة 7') === 7);
  ok('episode absent', episodeFromTitle('ورود في تربة مالحة') === null);
  ok(
    'foreign episode satisfies the gate',
    pickOpenHostHit(
      [
        {
          id: 'ru1',
          title: 'ورود في تربة مالحة серия 1',
          channel: 'rutube',
          durationSec: 2400,
        },
      ],
      tvMeta({ title: 'ورود في تربة مالحة', arabicTitle: 'ورود في تربة مالحة', season: 1, episode: 1 }),
    )?.id === 'ru1',
  );

  // v3.6.3 — the refusal REASONS must be countable (the report's X-ray).
  const asTv = tvMeta({ title: 'باب الحارة', arabicTitle: 'باب الحارة', season: 1, episode: 2 });
  const selection = selectOpenHostHit(
    [
      { id: '1', title: 'ليالي الحلمية الحلقة 2', channel: 'x', durationSec: 2400 },
      { id: '2', title: 'باب الحارة الحلقة 5', channel: 'x', durationSec: 2400 },
      { id: '3', title: 'باب الحارة الحلقة 2', channel: 'x', durationSec: 60 },
    ],
    asTv,
  );
  ok('no pick when every hit fails', selection.hit === null);
  ok('name reject counted', (selection.rejects.name ?? 0) === 1);
  ok('episode reject counted', (selection.rejects.episode ?? 0) === 1);
  ok('duration reject counted', (selection.rejects.duration ?? 0) === 1);
  ok('sample captured', selection.sample === 'ليالي الحلمية الحلقة 2');
  // v3.6.2 — failure CLASSES must stay distinguishable in one line.
  ok('net verdict', shortVerdict(new Error('Network request failed')) === 'net');
  ok('http verdict', shortVerdict(new Error('http=403')) === 'http=403');
  ok('json verdict', shortVerdict(new Error('json(<html')) === 'json(<html');
  ok('unknown verdict', shortVerdict(null) === 'null');
});

// --------------------------------------------- 3e. fleet WIRING (structural)
// v3.6.1 — the v3.6.0 release shipped open hosts that never ran: the
// registry awaited them in a Promise.all and dropped the result. Unit
// tests of the strategy table could not see that, so this block reads the
// registry source itself. A provider that is declared but not wired is
// the same as a provider that does not exist.
block('fleet wiring', () => {
  const registry = readFileSync('src/providers/registry.ts', 'utf8');
  ok('registry imports the open hosts', registry.includes('getOpenHostProviders'));
  ok(
    'registry calls the open-host factory',
    /getOpenHostProviders\(\)/.test(registry),
  );
  ok(
    'fleet groups are flattened into the list',
    registry.includes('groups.flat()'),
  );
  ok(
    'the flat list reaches applyOverrides',
    /applyOverrides\(\s*\[\.\.\.allProviders, \.\.\.groups\.flat\(\)\]/.test(
      registry,
    ),
  );

  const openSrc = readFileSync('src/providers/arabic/openHosts.ts', 'utf8');
  const ids = Array.from(openSrc.matchAll(/id:\s*'(open:[^']+)'/g)).map(
    (match) => match[1],
  );
  ok('three open hosts are declared', ids.length >= 3);
  ok(
    'every declared open host has a wave (foreign)',
    ids.every((id) => strategyWaveFor(provider(id), false) === 3),
  );
});

// ----------------------------------------- 3f. query echo (mirror-parsing block removed with the lane in v4.0.0)
block('query echo', () => {
  // v3.7.0 — "the host did not search" vs "the host has nothing".
  ok(
    'echo high for real results',
    queryEchoRatio(['ورود في تربة مالحة الحلقة 1', 'ورود في تربة مالحة 2'], 'ورود في تربة مالحة الحلقة 1') > 0.9,
  );
  ok(
    'echo zero for a trending page',
    queryEchoRatio(['Телеканал Беларусь 1', 'Новости'], 'ورود في تربة مالحة الحلقة 1') === 0,
  );
  ok('echo empty list', queryEchoRatio([], 'x') === 0);
});

// ------------------------------------------- 3g. YouTube episode discovery
// v3.7.3 — TMDB's partial seasons (بقعة ضوء: two seasons of a thirty-year
// run) are completed from the titles YouTube actually carries.
block('episode discovery', () => {
  const s1 = tvMeta({
    title: 'أهل الراية',
    arabicTitle: 'أهل الراية',
    season: 1,
    episode: 1,
  });
  const found = episodesFromTitles(
    [
      'Ahel El Raya S1 EP 1 | أهل الراية ج1 الحلقة 1',
      'مسلسل أهل الراية الحلقة 2 كاملة',
      '#مسلسل #أهل_الراية الجزء الأول الحلقة 31',
      'أهل الراية الحلقة 2', // duplicate number
      'لقاء أبو الحسن بابنته قطر الندى - أهل الراية', // no episode number
      'مسلسل أهل الراية الحلقة 5 | إعلان', // promo: correctly refused
      'مسلسل آخر الحلقة 7', // other show
    ],
    s1,
  );
  ok('numbers found', JSON.stringify(found) === JSON.stringify([1, 2, 31]));
  ok(
    'a clean episode-5 upload counts',
    episodesFromTitles(['مسلسل أهل الراية الحلقة 5'], s1).join() === '5',
  );
  ok('no episode, no entry', episodesFromTitles(['أهل الراية كواليس'], s1).length === 0);
  ok('other show ignored', episodesFromTitles(['مسلسل آخر الحلقة 3'], s1).length === 0);

  // Season > 1 needs a positive season signal — an unmarked upload is
  // ambiguous (S1 re-uploads are the classic wrong-season trap).
  const s2 = tvMeta({
    title: 'أهل الراية',
    arabicTitle: 'أهل الراية',
    season: 2,
    episode: 1,
  });
  ok(
    'season 2 ignores unmarked uploads',
    episodesFromTitles(['أهل الراية الحلقة 4'], s2).length === 0,
  );
  ok(
    'season 2 accepts an explicit marker',
    JSON.stringify(
      episodesFromTitles(['مسلسل أهل الراية الموسم 2 الحلقة 4'], s2),
    ) === JSON.stringify([4]),
  );
  ok(
    'season 2 accepts the sequel-digit marker',
    JSON.stringify(episodesFromTitles(['أهل الراية 2 الحلقة 6'], s2)) ===
      JSON.stringify([6]),
  );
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

// ------------------------------------------------- v3.7.4 (mirror probe)
// v4.0.0 — the mirror lane (and its isMediaResponse probe helper) was
// removed with ytMirrors.ts; the link-health probing in the app has its
// own checks.

// ------------------------------------------------- v3.7.5 (YouTube catalog)
{
  // Every title below is a REAL mirror search row (captured 2026-12-11).
  const show = (title: string, season = 1): TmdbMeta => ({
    tmdbId: 1,
    title,
    arabicTitle: title,
    mediaType: 'tv',
    season,
    episode: 1,
  });
  const rows = (list: Array<[string, string, number]>) =>
    list.map(([title, videoId, lengthSeconds]) => ({
      type: 'video',
      title,
      videoId,
      lengthSeconds,
    }));

  const shefon = catalogFromRows(
    rows([
      ['مسلسل شيفون ـ الحلقة 1 الأولى كاملة HD ـ Shefon', 'V_1nkUxThZg', 2813],
      ['مسلسل شيفون ـ الحلقة 2 الثانية كاملة HD ـ Shefon', '3WiDJAiw_dg', 2760],
      ['اخدها على بيت فاضي ليعلمها الحب - مسلسل شيفون', '_TvVzacmqbM', 371],
    ]),
    show('شيفون'),
  );
  ok('catalog: شيفون episode 1 (tatweel + HD + latin name)', shefon.some((e) => e.number === 1));
  ok('catalog: شيفون episode 2', shefon.some((e) => e.number === 2));
  ok('catalog: promos under 10 min are refused', !shefon.some((e) => e.videoId === '_TvVzacmqbM'));
  ok('catalog: the upload title is the episode name',
    shefon.find((e) => e.number === 1)?.title.startsWith('مسلسل شيفون ـ الحلقة 1') === true);

  // «بكرًا أحلى» (tanween) vs YouTube «بكرا احلى» — the spelling drift the
  // field report suspected.
  const bokra = catalogFromRows(
    rows([
      ['مسلسل بكرا احلى الحلقة 1 الأولى بطولة سلاف فواخرجي', 'pgFFUs9-uco', 2767],
      ['مسلسل بكرا احلى الحلقة 27 السابعة والعشرون الاخيرة', 'lpal3G7VUgE', 2760],
      ['أغنية بكرا أحلى - يازمن مالو أمان', 'RfPpB_JQjkg', 183],
    ]),
    show('بكرًا أحلى'),
  );
  ok('catalog: tanween name drift matches', bokra.some((e) => e.number === 1));
  ok('catalog: last episode found (27)', bokra.some((e) => e.number === 27));
  ok('catalog: songs are refused', !bokra.some((e) => e.videoId === 'RfPpB_JQjkg'));

  // Seasons inside one catalog: بقعة ضوء S1 and S3 uploads coexist.
  const spotlight = catalogFromRows(
    rows([
      ['مسلسل بقعة ضوء  الجزء 3  الحلقة الاولي -  Spot Light Ep1   S3', 'xkKtB6VpjpM', 2504],
      ['بقعة ضوء الجزء الأول - الحلقة الاولى', 'x2pcu18', 1677],
    ]),
    show('بقعة ضوء', 3),
  );
  ok('catalog: «الجزء 3» attributed to season 3',
    spotlight.some((e) => e.season === 3 && e.number === 1));
  ok('catalog: «الجزء الأول» stays season 1',
    spotlight.some((e) => e.season === 1 && e.number === 1));

  const ahl = catalogFromRows(
    rows([
      ['#مسلسل #أهل_الراية الجزء الأول الحلقة 31', 'kikYjS1vtMw', 2140],
      ['مسلسل أهل الراية الجزء الثاني الحلقة 6', 'x3sf18y', 2355],
    ]),
    show('أهل الراية', 2),
  );
  ok('catalog: hashtag+underscore title parses', ahl.some((e) => e.season === 1 && e.number === 31));
  ok('catalog: «الجزء الثاني» attributed to season 2',
    ahl.some((e) => e.season === 2 && e.number === 6));

  // The merge: real titles, TMDB rows untouched, no invented numbers.
  const tmdbRow = {
    id: 1,
    episode_number: 1,
    season_number: 1,
    name: 'الحلقة الأولى — TMDB',
    overview: '',
    still_path: '/still.jpg',
  };
  const merged = mergeDiscoveredEpisodes(
    1,
    1,
    [tmdbRow],
    [
      { number: 1, title: 'مسلسل شيفون ـ الحلقة 1 الأولى كاملة HD' },
      { number: 2, title: 'مسلسل شيفون ـ الحلقة 2 الثانية كاملة HD' },
      { number: 10, title: 'مسلسل شيفون ـ الحلقة 10 العاشرة' },
    ],
  );
  ok('merge: TMDB row keeps its curated name', merged[0].name === tmdbRow.name);
  ok('merge: discovered row carries the YouTube title',
    merged.find((e) => e.episode_number === 2)?.name === 'مسلسل شيفون ـ الحلقة 2 الثانية كاملة HD');
  ok('merge: no phantom episodes are invented', merged.length === 3);
  ok('merge: rows stay ordered', merged.map((e) => e.episode_number).join() === '1,2,10');
}

// ------------------------------------------------- v3.7.6 (names + noise)
{
  ok('name: Arabic picked over English', arabicShowName('Bakran Ahla', 'بكرا أحلى') === 'بكرا أحلى');
  ok('name: null when nothing is Arabic', arabicShowName('Spotlight', null) === null);
  ok('name: first Arabic wins', arabicShowName('شيفون', 'بكرا أحلى') === 'شيفون');

  const show = (title: string, season = 1): TmdbMeta => ({
    tmdbId: 1,
    title,
    arabicTitle: title,
    mediaType: 'tv',
    season,
    episode: 1,
  });

  // The شيفون report: only the promo surfaced. It must not.
  const noisy = catalogFromRows(
    [
      { type: 'video', title: 'مسلسل شيفون ـ الحلقة 1 الأولى كاملة HD', videoId: 'ep1', lengthSeconds: 2813 },
      { type: 'video', title: 'إعلان مسلسل شيفون الحلقة 2', videoId: 'promo', lengthSeconds: 0 },
      { type: 'video', title: 'مقدمة مسلسل شيفون 1', videoId: 'intro', lengthSeconds: 0 },
    ],
    show('شيفون'),
  );
  ok('catalog: promo/intro rows refused even without a runtime',
    noisy.length === 1 && noisy[0].videoId === 'ep1');

  // Seasons above 10 have an ordinal spelling too.
  const s11 = catalogFromRows(
    [{ type: 'video', title: 'مسلسل بقعة ضوء الجزء الحادي عشر الحلقة 1', videoId: 's11e1', lengthSeconds: 1800 }],
    show('بقعة ضوء', 11),
  );
  ok('catalog: «الجزء الحادي عشر» is season 11', s11.some((e) => e.season === 11 && e.number === 1));
}

// ------------------------------------------------- v3.7.7 (the report fix)
{
  // The «Roses in salty soil» report, distilled: the enrichment merge
  // must REPLACE a Latin arabicTitle, never preserve it with `??`.
  const titles = {
    arabic: 'ورود في تربة مالحة',
    english: 'Roses in salty soil',
    original: 'ورود في تربة مالحة',
    originalLanguage: 'ar',
    seasonName: null,
    alternatives: [],
    castNames: [],
  } as const;
  const poisoned: TmdbMeta = {
    tmdbId: 326997,
    title: 'Roses in salty soil',
    arabicTitle: 'Roses in salty soil',
    mediaType: 'tv',
    season: 1,
    episode: 1,
  };
  const healed = mergeScriptAwareTitles(poisoned, titles);
  ok('merge: Latin arabicTitle replaced by the real Arabic name',
    healed.arabicTitle === 'ورود في تربة مالحة');
  ok('merge: Arabic arabicTitle survives untouched',
    mergeScriptAwareTitles(
      { ...poisoned, arabicTitle: 'ورود في تربة مالحة' },
      titles,
    ).arabicTitle === 'ورود في تربة مالحة');
  ok('merge: fill-the-gap semantics kept for originalTitle',
    healed.originalTitle === 'ورود في تربة مالحة');
  ok('merge: nothing better fetched → incumbent kept',
    mergeScriptAwareTitles(poisoned, {
      arabic: null,
      english: null,
      original: null,
      originalLanguage: null,
      seasonName: null,
      alternatives: [],
      castNames: [],
    }).arabicTitle === 'Roses in salty soil');
  ok('names: healed list leads Arabic-script',
    /[\u0600-\u06FF]/.test(nameCandidates(healed)[0] ?? ''));

  // Discovered episodes carry the upload's own thumbnail so the picker
  // rows are no longer the image-less ones («صور الحلقات كي لا تبقى فارغة»).
  const withThumbs = mergeDiscoveredEpisodes(
    1,
    3,
    [],
    [
      { number: 1, title: 'مسلسل شيفون ـ الحلقة 1 الأولى كاملة HD', videoId: 'shfE1vId01' },
      { number: 2, title: 'مسلسل شيفون ـ الحلقة 2', videoId: 'shfE2vId02' },
    ],
  );
  ok('episodes: discovered row 1 carries the YouTube still',
    withThumbs[0]?.still_path === 'https://i.ytimg.com/vi/shfE1vId01/hqdefault.jpg');
  ok('episodes: discovered row 2 carries the YouTube still',
    withThumbs[1]?.still_path === 'https://i.ytimg.com/vi/shfE2vId02/hqdefault.jpg');
  ok('episodes: rows without a video id stay image-less',
    mergeDiscoveredEpisodes(1, 2, [], [{ number: 1, title: 'X' }])[0]
      ?.still_path === null);
  ok('episodes: TMDB rows keep their own still (never overwritten)',
    mergeDiscoveredEpisodes(
      1,
      3,
      [{
        id: 1,
        episode_number: 1,
        season_number: 1,
        name: 'الحلقة 1',
        overview: '',
        still_path: '/abc.jpg',
      }],
      [{ number: 1, title: 'مسلسل شيفون ـ الحلقة 1', videoId: 'v' }],
    )[0]?.still_path === '/abc.jpg');
  ok('still: youtubeEpisodeStill is the hqdefault URL',
    youtubeEpisodeStill('dQw4w9WgXcQ') ===
      'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
}

// ---------------------------------------------- v3.9.0 (the integration pass)
{
  // The ورود في تربة مالحة live audit, distilled: TMDB lists 25 rows,
  // every name a «الحلقة N» placeholder and every still null, while the
  // discovery proves real uploads (with thumbnails) for 19 of them. The
  // row TMDB left incomplete must LEARN from the proof — the picker's
  // images are the whole point («كي لا تبقى فارغة»).
  const placeholderRow = (n: number, still: string | null = null) => ({
    id: n,
    episode_number: n,
    season_number: 1,
    name: `الحلقة ${n}`,
    overview: '',
    still_path: still,
  });
  const enriched = mergeDiscoveredEpisodes(
    1,
    3,
    [placeholderRow(1), placeholderRow(2)],
    [
      { number: 1, title: 'ورود في تربة مالحة الحلقة ١', videoId: 'roseE1' },
      { number: 2, title: 'ورود في تربة مالحة الحلقة ٢', videoId: 'roseE2' },
    ],
  );
  ok('v390: a still-less placeholder row takes the YouTube thumbnail',
    enriched.find((e) => e.episode_number === 1)?.still_path ===
      'https://i.ytimg.com/vi/roseE1/hqdefault.jpg');
  ok('v390: the placeholder NAME survives (localized, not replaced)',
    enriched.find((e) => e.episode_number === 1)?.name === 'الحلقة 1');
  ok('v390: enrichment keeps the row id and order stable',
    enriched.find((e) => e.episode_number === 2)?.id === 2 &&
      enriched.map((e) => e.episode_number).join() === '1,2,3');

  // A REAL name with NO still (بقعة ضوء S1: 29 named rows, 0 stilled) is
  // exactly as image-less — the still is filled, the name never touched.
  const namedRow = {
    id: 7,
    episode_number: 7,
    season_number: 1,
    name: 'الوديعة',
    overview: '',
    still_path: null as string | null,
  };
  const named = mergeDiscoveredEpisodes(1, 7, [namedRow], [
    { number: 7, title: 'مسلسل بقعة ضوء الحلقة 7', videoId: 'spotE7' },
  ]);
  ok('v390: a real name keeps its name and gains the still',
    named.find((e) => e.episode_number === 7)?.name === 'الوديعة' &&
      named.find((e) => e.episode_number === 7)?.still_path ===
        'https://i.ytimg.com/vi/spotE7/hqdefault.jpg');

  // A row with BOTH a real name and a real still learns nothing (and a
  // discovery without a videoId has no thumbnail to give).
  ok('v390: a complete row is untouched',
    mergeDiscoveredEpisodes(
      1, 1,
      [{ ...namedRow, still_path: '/x.jpg' }],
      [{ number: 7, title: 'whatever', videoId: 'v' }],
    ).find((e) => e.episode_number === 7)?.still_path === '/x.jpg');
  ok('v390: a still-less row with no videoId in the proof stays as-is',
    mergeDiscoveredEpisodes(
      1, 1, [placeholderRow(1)], [{ number: 1, title: 'no id here' }],
    )[0]?.still_path === null);

  // The season-aware catalog merge: per season:number the LONGER upload
  // wins, and nothing is dropped.
  const mergedCatalog = mergeCatalogs(
    [
      { season: 3, number: 1, title: 'half', videoId: 'a', seconds: 900 },
      { season: 3, number: 2, title: 'full-old', videoId: 'b', seconds: 2700 },
    ],
    [
      { season: 3, number: 1, title: 'full-new', videoId: 'c', seconds: 2400 },
      { season: 3, number: 5, title: 'fresh', videoId: 'd', seconds: 1500 },
    ],
  );
  ok('v390: catalog merge keeps the longer upload per episode',
    mergedCatalog.find((e) => e.season === 3 && e.number === 1)?.title === 'full-new' &&
      mergedCatalog.find((e) => e.season === 3 && e.number === 2)?.title === 'full-old');
  ok('v390: catalog merge grows the union',
    mergedCatalog.length === 3 &&
      !!mergedCatalog.find((e) => e.season === 3 && e.number === 5));
}

// --------------------------------------------- v3.9.1 nsig URL helpers + start-low
import {
  applySolvedFormatN,
  applySolvedManifestN,
  formatNChallenge,
  manifestNChallenge,
  streamNChallenges,
} from '../src/providers/arabic/ytNsig';
import { EJS_SOLVER_CORE_JS, EJS_SOLVER_LIB_JS } from '../src/providers/arabic/ytEjsSolver';
import { parsePlayerResponse, playerJsUrlOf } from '../src/providers/arabic/ytWatch';
import { orderForStart, sortLinks } from '../src/providers/registry';
import type { ExtractorLink } from '../src/providers/types';
import { readFileSync } from 'fs';
import { resolve as resolvePath } from 'path';

const link = (over: Partial<ExtractorLink>): ExtractorLink => ({
  source: 'arabseed',
  name: 'x',
  url: 'https://cdn.example/file.mp4',
  type: 'mp4',
  quality: 480,
  language: 'ar',
  ...over,
} as ExtractorLink);

block('nsig URL helpers (v3.9.1)', () => {
  const manifest =
    'https://manifest.googlevideo.com/api/manifest/hls_playlist/expire/1234/ei/xyz/ip/1.2.3.4/source/youtube/n/0yJ2xKq3zS4yV6wA7B/sparams/expire,ip,mm,mn,ms,mv,mvi,pl,n/file/index.m3u8?c=WEB&cvrm=US';
  ok('manifest challenge read', manifestNChallenge(manifest) === '0yJ2xKq3zS4yV6wA7B');
  const solved = applySolvedManifestN(
    manifest,
    '0yJ2xKq3zS4yV6wA7B',
    '14c_OGCObF4kM2n6',
  );
  ok(
    'manifest n substituted in place',
    solved.includes('/n/14c_OGCObF4kM2n6/') &&
      !solved.includes('/n/0yJ2xKq3zS4yV6wA7B/'),
  );
  ok('manifest suffix + query preserved',
    solved.endsWith('/file/index.m3u8?c=WEB&cvrm=US'));
  ok('non-n manifest is untouched',
    manifestNChallenge('https://x.example/file/index.m3u8') === null);

  const format =
    'https://rr5---sn-abc.googlevideo.com/videoplayback?expire=1234&n=Zx9zKq2vTs&id=o-ABC&source=youtube';
  ok('format challenge read', formatNChallenge(format) === 'Zx9zKq2vTs');
  const solvedFormat = applySolvedFormatN(format, 'ib3AspWpc21Ta');
  ok('format n replaced', solvedFormat.includes('n=ib3AspWpc21Ta') &&
    !solvedFormat.includes('n=Zx9zKq2vTs'));
  ok('format other params preserved', solvedFormat.includes('id=o-ABC'));

  ok('stream challenges deduped',
    streamNChallenges({
      hlsUrl: manifest,
      mp4Url: format,
    }).length === 2);
  ok('stream without challenges is empty',
    streamNChallenges({ mp4Url: 'https://x.example/file.mp4' }).length === 0);
});

block('vendored EJS solver modules (v3.9.2)', () => {
  // The solver now ships as REAL module files (no eval, no WebView):
  // the generated files must carry the exports AND the rewired require
  // bridge, and the vendored string sources remain the regeneration
  // source of truth.
  ok('lib source is the full bundle (var lib IIFE)',
    EJS_SOLVER_LIB_JS.length > 100_000 && EJS_SOLVER_LIB_JS.includes('var lib='));
  ok('core source is the solver entry (var jsc IIFE)',
    EJS_SOLVER_CORE_JS.length > 5_000 && EJS_SOLVER_CORE_JS.includes('var jsc='));

  const dir = resolvePath(__dirname, '../src/providers/arabic');
  const libFile = readFileSync(resolvePath(dir, 'ejs-lib.js'), 'utf8');
  const coreFile = readFileSync(resolvePath(dir, 'ejs-core.js'), 'utf8');
  ok('ejs-lib.js module exports lib', libFile.includes('module.exports = lib;'));
  ok('ejs-core.js module exports jsc', coreFile.includes('module.exports = jsc;'));
  ok('ejs-core.js require bridge rewired to the injected global',
    coreFile.includes('globalThis.__flickEjsRequire'));
  ok('ejs-core.js carries NO bare require( call for Metro to resolve',
    !/[^._a-zA-Z0-9$]require\(/.test(coreFile));
  ok('the generated modules match the vendored sources',
    libFile.startsWith('/*!') && libFile.includes('var lib=(()=>') &&
      coreFile.includes('var jsc=(()=>'));
});

block('watch-page parser (v3.9.2)', () => {
  // The brace-matching ytInitialPlayerResponse reader on a minified
  // page shape (nested braces + quoted braces inside strings).
  const pr = parsePlayerResponse(
    `<script>ytInitialPlayerResponse = {"playabilityStatus":{"status":"OK"},` +
      `"streamingData":{"formats":[{"itag":18,"mimeType":"video/mp4; codecs=\\"avc1\\"","qualityLabel":"360p","signatureCipher":"url%3Dhttps%253A%252F%252Frr1.googlevideo.com%252Fvideoplayback%253Fid%253Do-1%26n%3Dchlng&s=SIGVAL&sp=sig"}]}};</script>`,
  );
  ok('player response parsed', pr?.playabilityStatus?.status === 'OK');
  ok('muxed format read with cipher',
    pr?.streamingData?.formats?.[0]?.itag === 18 &&
      pr?.streamingData?.formats?.[0]?.signatureCipher?.includes('SIGVAL'));
  // The tricky fixture is BUILT, not hand-escaped: JSON.stringify emits
  // exactly the escapes a real page carries (quotes and braces inside the
  // reason string), so the scanner's string-awareness is what's under
  // test — not the author's escaping.
  const trickyPage = `ytInitialPlayerResponse = ${JSON.stringify({
    playabilityStatus: {
      status: 'LOGIN_REQUIRED',
      reason: '{"a": "}"…',
    },
  })};`;
  ok('braces+escapes inside strings do not break the scanner',
    parsePlayerResponse(trickyPage)?.playabilityStatus?.status ===
      'LOGIN_REQUIRED');
  ok('absent player response is null',
    parsePlayerResponse('<html>nothing here</html>') === null);

  const page = `<div>ytcfg.set({"PLAYER_JS_URL":"/s/player/b6fad11a/player_es6_tcl.vflset/ar_EG/base.js","other":1});</div>`;
  ok('player bundle URL read + absolutized',
    playerJsUrlOf(page) ===
      'https://www.youtube.com/s/player/b6fad11a/player_es6_tcl.vflset/ar_EG/base.js');
  ok('protocol-relative player URL handled',
    playerJsUrlOf('{"PLAYER_JS_URL":"//s.ytimg.com/x.js"}') === 'https://s.ytimg.com/x.js');
  ok('page without player URL is null', playerJsUrlOf('<p></p>') === null);
});

block('start-low ordering (v3.9.1)', () => {
  const links: ExtractorLink[] = [
    // A SIGNED (volatile) 1080p — the token-ish `token=` param is what
    // isVolatileLink keys on, not the source name.
    link({
      quality: 1080,
      source: 'wecima-ss',
      url: 'https://a.example/1080.mp4?token=xyz',
    }),
    link({ quality: 720, url: 'https://a.example/720.mp4' }),
    link({ quality: 480, url: 'https://a.example/480.mp4' }),
    link({
      quality: 0,
      type: 'hls',
      url: 'https://a.example/master.m3u8',
    }),
  ];
  const started = orderForStart(links, 'ar');
  // Stable-before-volatile → 720/480 first; ascending quality → 480 then
  // 720; the Auto master (0) sinks below every concrete rung; volatile
  // 1080 sinks below every stable link.
  ok('lowest quality leads the start ladder',
    started[0]?.quality === 480 && started[1]?.quality === 720);
  ok('the Auto master sinks below concrete rungs', started[2]?.quality === 0);
  ok('volatile sinks last even at 1080', started[3]?.quality === 1080);
  // Display order stays quality-DESC for the sheets/drawer.
  const display = sortLinks(links, 'ar');
  ok('display order lists 720 above 480',
    display.findIndex((l) => l.quality === 720) <
      display.findIndex((l) => l.quality === 480));
});

// ------------------------------------------------- v4.0.0 traditional fetch
import { formatsToYtStream } from '../src/providers/arabic/ytLegacy';
import { attachPotToStream } from '../src/providers/arabic/ytLegacy';
block('v4.0.0 traditional-fetch stream shape', () => {
  // A realistic streamingData answer: two muxed mp4 rungs, out of order
  // (the call sites hand over PRE-FILTERED video/mp4 rows only — the
  // webm/video-only rows never reach the builder).
  const stream = formatsToYtStream('https://manifest.example/master.m3u8', [
    { url: 'https://rr/720.mp4', itag: 22, mimeType: 'video/mp4; codecs="avc1"', qualityLabel: '720p' },
    { url: 'https://rr/360.mp4', itag: 18, mimeType: 'video/mp4; codecs="avc1"', qualityLabel: '360p' },
  ]);
  ok('rungs ascend', (stream.formats?.map((f) => f.quality) ?? []).join() === '360,720');
  ok('best rung is the mp4Url', stream.mp4Url === 'https://rr/720.mp4');
  ok('best quality drives mp4Quality', stream.mp4Quality === 720);
  ok('hls carried through', stream.hlsUrl === 'https://manifest.example/master.m3u8');
  ok('a label-less rung defaults to 360',
    formatsToYtStream(undefined, [{ url: 'https://rr/x.mp4' }]).formats?.[0]?.quality === 360);
  // The engine emission contract: one link per rung means the start-low
  // ladder and the drawer both see every quality.
  ok('no-run answer keeps hls only',
    formatsToYtStream('https://manifest.example/master.m3u8', []).formats?.length === 0);
  // The pot query param contract (unchanged from v2.6.44, re-pinned).
  const armed = attachPotToStream(
    {
      hls: 'https://manifest.googlevideo.com/api/manifest/hls_variant/n/N/master/file/index.m3u8?abc=1',
      formats: [{ url: 'https://rr/360.mp4', itag: 18, mimeType: 'video/mp4' }],
    },
    'POT_TOKEN',
  );
  ok('progressive gets the pot query param', armed.formats[0]?.url.includes('pot=POT_TOKEN'));
  ok('hls gets the pot path segment', armed.hls?.includes('/pot/POT_TOKEN/') === true);
});

// ----------------------------------------------------------------- summary
console.log(
  `\n${checks - failures}/${checks} checks green${failures ? ` — ${failures} FAILED` : ''}`,
);
if (failures) process.exit(1);

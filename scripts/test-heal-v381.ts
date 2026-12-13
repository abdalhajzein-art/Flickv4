/**
 * v3.8.1 — healMistypedMovie regression (offline, TMDB mocked).
 *
 * The عمر الفاروق field report: «انت جلبت الحلقات الخاصة بعمر ٢٠١٣ لداخل
 * بوستر المسلسل عمر ٢٠٠٧» — the v3.8.0 heal flipped movie 1618029
 * «الفاروق عمر» (2013) to its "TV twin" 202897 «الفاروق عمر بن الخطاب»
 * (2007, a CHILDREN'S CLAY-ANIMATION series). The v3.8.1 heal must:
 *
 *   1. عمر — REJECT the 2007 twin (6y apart, Drama/History vs
 *      Animation/Family) and keep the movie's OWN identity in a series
 *      walk: mediaType 'tv', SAME tmdbId 1618029, the movie's own
 *      enriched names («الفاروق عمر»).
 *   2. A TRUE twin (runtime-0 movie + a same-name/same-genre/same-year
 *      series) still flips to the twin.
 *   3. A real feature (runtime 110) stays untouched.
 *   4. A mistyped movie TMDB has NO series entry for at all (شامر
 *      إشماعيب's class) also gains the self-identity series walk.
 *
 * Run: npx tsx scripts/test-heal-v381.ts
 */

/* The http.ts module is replaced BEFORE tmdbBridge loads so every TMDB
 * call answers from the fixture table below (same require.cache trick the
 * live diagnostics use for async-storage). */
interface MovieFixture {
  ar: string;
  en: string;
  runtime: number;
  genres: Array<{ id: number; name: string }>;
  twins: Array<{
    id: number;
    name: string;
    year: string;
    genres: Array<{ id: number; name: string }>;
  }>;
}

const MOVIES: Record<number, MovieFixture> = {
  1618029: {
    ar: 'الفاروق عمر',
    en: 'Farouk Omar',
    runtime: 0,
    genres: [
      { id: 18, name: 'Drama' },
      { id: 36, name: 'History' },
    ],
    twins: [
      {
        id: 202897,
        name: 'الفاروق عمر بن الخطاب',
        year: '2007-01-01',
        genres: [
          { id: 16, name: 'Animation' },
          { id: 10751, name: 'Family' },
        ],
      },
    ],
  },
  999001: {
    ar: 'قصة الفاروق',
    en: 'Farouk Story',
    runtime: 0,
    genres: [{ id: 18, name: 'Drama' }],
    twins: [
      {
        id: 999002,
        name: 'قصة الفاروق الكاملة',
        year: '2012-01-01',
        genres: [{ id: 18, name: 'Drama' }],
      },
    ],
  },
  999003: {
    ar: 'فيلم حقيقي',
    en: 'A Real Movie',
    runtime: 110,
    genres: [{ id: 18, name: 'Drama' }],
    twins: [
      {
        id: 999004,
        name: 'فيلم حقيقي',
        year: '2013-01-01',
        genres: [{ id: 18, name: 'Drama' }],
      },
    ],
  },
  999005: {
    ar: 'شامر إشماعيب',
    en: 'Shamer Ishmaib',
    runtime: 0,
    genres: [{ id: 18, name: 'Drama' }],
    twins: [],
  },
};

const httpShim = {
  httpJson: async (url: string): Promise<unknown> => {
    const movieMatch = /\/movie\/(\d+)/.exec(url);
    if (movieMatch) {
      const fixture = MOVIES[Number(movieMatch[1])];
      if (!fixture) return null;
      if (url.includes('alternative_titles')) return { titles: [] };
      if (url.includes('translations')) return { translations: [] };
      if (url.includes('language=ar')) {
        return {
          title: fixture.ar,
          original_title: fixture.ar,
          original_language: 'ar',
        };
      }
      return {
        title: fixture.en,
        original_title: fixture.ar,
        original_language: 'ar',
        runtime: fixture.runtime,
        genres: fixture.genres,
      };
    }
    const tvSearch = /\/search\/tv/.exec(url);
    if (tvSearch) {
      // Map every movie's fixture query to ITS twins: the probe name is
      // the movie's Arabic name — return all fixtures' twins is wrong;
      // match by the encoded query carrying the movie's ar name.
      for (const [id, fixture] of Object.entries(MOVIES)) {
        if (url.includes(encodeURIComponent(fixture.ar))) {
          return {
            results: fixture.twins.map((t) => ({
              id: t.id,
              name: t.name,
              original_name: t.name,
              first_air_date: t.year,
            })),
          };
        }
      }
      return { results: [] };
    }
    const tvDetail = /\/tv\/(\d+)/.exec(url);
    if (tvDetail) {
      for (const fixture of Object.values(MOVIES)) {
        const twin = fixture.twins.find((t) => t.id === Number(tvDetail[1]));
        if (twin) return { genres: twin.genres };
      }
      return null;
    }
    return null;
  },
  http: async () => ({ ok: false, status: 0, text: '' }),
  httpGet: async () => ({ ok: false, status: 0, text: '', url: '' }),
  hydrateCookieJar: async () => undefined,
  PROVIDER_UA: 'test-ua',
  solveCloudflare: async () => false,
};

const httpPath = require.resolve('../src/providers/http');
require.cache[httpPath] = {
  id: httpPath,
  filename: httpPath,
  loaded: true,
  exports: httpShim,
} as unknown as (typeof require.cache)[string];

const { healMistypedMovie } =
  require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');

interface Case {
  label: string;
  tmdbId: number;
  expect: 'self' | 'flip' | 'untouched';
  expectTmdbId?: number;
}

const CASES: Case[] = [
  {
    label: 'عمر الفاروق 2013 — the 2007 clay twin must be REJECTED',
    tmdbId: 1618029,
    expect: 'self',
    expectTmdbId: 1618029,
  },
  {
    label: 'TRUE twin (same year window, same genre) — the flip still works',
    tmdbId: 999001,
    expect: 'flip',
    expectTmdbId: 999002,
  },
  { label: 'a real feature (runtime 110) — untouched', tmdbId: 999003, expect: 'untouched' },
  {
    label: 'شامر إشماعيب — no series entry at all — self-identity walk',
    tmdbId: 999005,
    expect: 'self',
    expectTmdbId: 999005,
  },
];

async function main() {
  let failures = 0;
  for (const c of CASES) {
    const fixture = MOVIES[c.tmdbId];
    const meta = {
      tmdbId: c.tmdbId,
      title: fixture.en,
      year: 2013,
      mediaType: 'movie' as const,
    };
    const healed = await healMistypedMovie(meta);
    const selfOk =
      healed.mediaType === 'tv' && healed.tmdbId === c.expectTmdbId && healed.season === 1;
    const flipOk =
      healed.mediaType === 'tv' && healed.tmdbId === c.expectTmdbId && healed.season === 1;
    const untouchedOk = healed.mediaType === 'movie' && healed.tmdbId === c.tmdbId;
    const ok =
      c.expect === 'self' ? selfOk : c.expect === 'flip' ? flipOk : untouchedOk;
    if (!ok) failures += 1;
    console.log(
      `${ok ? 'OK ' : 'FAIL'} — ${c.label}\n     → mediaType=${healed.mediaType} tmdbId=${healed.tmdbId} S${healed.season}E${healed.episode} arabicTitle=${healed.arabicTitle ?? '—'} (want ${c.expect}${c.expectTmdbId ? ` id=${c.expectTmdbId}` : ''})`,
    );
  }

  // The عمر self-identity meta must carry the movie's OWN names so the
  // lanes search «الفاروق عمر» — the enrichment inside the heal did it —
  // AND the rejected twin's fuller spelling as an ALT title (the matcher's
  // word-set pass matches عمر's uploads «مسلسل عمر بن الخطاب (الفاروق) -
  // الحلقة 1» against «الفاروق عمر بن الخطاب», never against the 2-word
  // movie name).
  const omar = await healMistypedMovie({
    tmdbId: 1618029,
    title: 'Farouk Omar',
    year: 2013,
    mediaType: 'movie',
  });
  const namesOk = omar.arabicTitle === 'الفاروق عمر' && omar.originalLanguage === 'ar';
  const altOk = (omar.altTitles ?? []).includes('الفاروق عمر بن الخطاب');
  if (!namesOk || !altOk) failures += 1;
  console.log(
    `${namesOk && altOk ? 'OK ' : 'FAIL'} — عمر self-identity: arabicTitle=«${omar.arabicTitle}» originalLanguage=${omar.originalLanguage} altTitles=${JSON.stringify(omar.altTitles ?? [])}`,
  );

  // The v3.8.0 regression guard: the word-set matcher accepts عمر's
  // uploads against the twin's FULLER spelling (the alt title the
  // self-identity heal carries) — that is what makes the walk find the
  // 2013 series' episodes under the movie's own poster.
  const { fallbackTitleMatches } =
    require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');
  const matchOk = fallbackTitleMatches(
    'مسلسل عمر بن الخطاب (الفاروق) - الحلقة 1',
    'الفاروق عمر بن الخطاب',
    { mediaType: 'tv', season: 1 },
  );
  if (!matchOk) failures += 1;
  console.log(
    `${matchOk ? 'OK ' : 'FAIL'} — word-set: «مسلسل عمر بن الخطاب (الفاروق) - الحلقة 1» vs «الفاروق عمر بن الخطاب» → ${matchOk}`,
  );

  console.log(failures ? `\n${failures} FAILURES` : '\nALL PASS');
  if (failures) process.exit(1);
}

main().catch((e) => {
  console.error('TEST FAILED', e);
  process.exit(1);
});

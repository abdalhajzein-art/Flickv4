/**
 * v3.1.1 REGRESSION SUITE — the golden-age reliability fixes.
 *
 * THE FIELD REPORT (screenshots 17:25–17:31, «هذه المسلسلات كلها لم
 * تعمل»): the classic Syrian dramas (ورود في تربة مالحة 2002, رجال تحت
 * الطربوش 2004, أحلام كبيرة 2004) exist NOWHERE on the Arab sites and
 * live on YouTube/official Dailymotion uploads — yet every resolution
 * landed on «No qualities available». Three verified roots, each fixed:
 *
 *   1. HINDI DIGITS («الحلقة ١»): channel مفتاح's whole ورود في تربة
 *      مالحة library titles episodes with Eastern Arabic digits —
 *      invisible to every ASCII-digit gate (live-audited: ep=null for
 *      all 20 uploads). toAsciiDigits is now the shared law
 *      (normalizeTitle + parseTitleHints + the year gate).
 *   2. THE SPACED COMPOUND ORDINAL («الخامسة و العشرون»): the
 *      longest-first dictionary match missed (the dictionary form is
 *      «الخامسة والعشرون»), the scan fell through to «الخامسة»=5, and
 *      an E5 request would accept the E25 FINALE — wrong content by
 *      misparse. The و is now glued the dictionary's way.
 *   3. THE SEARCH BURST: flipping episodes of a site-unsupported show
 *      re-fired the SAME site query once per flip — the burst that arms
 *      the sites' bot challenges («اشتغل شوية وبعدها بطل ينجح»). A
 *      definitive empty search is now cached for 5 minutes
 *      (searchCache.ts); a FAILED search (thrown) is never cached.
 *
 * Run: npx tsx --env-file=.env scripts/test-golden-v311.ts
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

import { providerForTest } from './helpers/providerForTest';
const {
  parseTitleHints,
  normalizeTitle,
  toAsciiDigits,
  findProviderMatches,
} = require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');
const { searchYouTubeInnertube } = require('../src/providers/arabic/youtube') as typeof import('../src/providers/arabic/youtube');
const { yearConflicts } = require('../src/providers/arabic/dailymotion') as typeof import('../src/providers/arabic/dailymotion');
const {
  resetSearchCache,
} = require('../src/providers/searchCache') as typeof import('../src/providers/searchCache');
const { fallbackTitleMatches } = require('../src/providers/tmdbBridge');

let failed = 0;
let passed = 0;
const check = (ok: boolean, why: string) => {
  if (ok) {
    passed++;
    console.log(`  ✓ ${why}`);
  } else {
    failed++;
    console.log(`  ✗ ${why}`);
  }
};

console.log('▶ الأرقام الهندية — «الحلقة ١» تصبح مقروءة لكل البوابات');
check(
  toAsciiDigits('الحلقة ١٥ | ٢٠٢٤') === 'الحلقة 15 | 2024',
  'toAsciiDigits يحوّل الهندية والفارسية',
);
check(
  parseTitleHints('ورود في تربة مالحة الحلقة ١').episode === 1,
  '«الحلقة ١» → الحلقة 1 (كانت null — مكتبة قناة مفتاح كاملة)',
);
check(
  parseTitleHints('ورود في تربة مالحة الحلقة ١٥').episode === 15,
  '«الحلقة ١٥» → 15',
);
check(
  parseTitleHints('مسلسل كسر الخواطر الحلقة ٣ الثالثة').episode === 3,
  '«الحلقة ٣ الثالثة» → 3',
);
check(
  yearConflicts('مسلسل X الحلقة ٢ ٢٠١٨', { year: 2025 } as never),
  'بوابة السنة تقرأ السنوات الهندية «٢٠١٨»',
);

console.log('▶ العدد المركب المتباعد — «الخامسة و العشرون» = 25 لا 5');
check(
  parseTitleHints('مسلسل أحلام كبيرة الحلقة الخامسة و العشرون').episode === 25,
  '«الخامسة و العشرون» (بفراغ) → 25 — كانت 5 (فخ المحتوى الخاطئ)',
);
check(
  parseTitleHints('مسلسل أحلام كبيرة الحلقة الخامسة والعشرون').episode === 25,
  '«الخامسة والعشرون» (ملزوقة) → 25 كما قبل',
);
check(
  parseTitleHints('مسلسل أحلام كبيرة الحلقة الثانية و العشرون').episode === 22,
  '«الثانية و العشرون» → 22',
);
check(
  parseTitleHints('مسلسل أحلام كبيرة الحلقة الحادية عشر').episode === 11,
  '«الحادية عشر» → 11 كما قبل',
);
check(
  parseTitleHints('مسلسل أهل الغرام الجزء الثاني ـ الحلقة 5').season === 2,
  'موسم «الجزء الثاني» ما زال 2 (لا انحدار)',
);
check(
  normalizeTitle('الحلقه ١') === 'الحلقه 1',
  'normalizeTitle يوحّد الأرقام في كل المطابقات',
);

console.log('▶ كاش البحث السلبي — الفارغ المؤكد يُتخطى، الفاشل يعيد');
async function cacheSuite(): Promise<void> {
  resetSearchCache();
  let emptyCalls = 0;
  const emptyProvider = providerForTest('empty-site', undefined, 'ar', async () => {
    emptyCalls++;
    return [];
  });
  const meta = {
    mediaType: 'tv',
    season: 1,
    arabicTitle: 'ورود في تربة مالحة',
    originalLanguage: 'ar',
  } as never;
  await findProviderMatches(meta, [emptyProvider]);
  await findProviderMatches(meta, [emptyProvider]);
  await findProviderMatches(meta, [emptyProvider]);
  check(
    emptyCalls === 1,
    `بحثٌ واحد فقط لثلاث محاولات لفارغ مؤكد (كانت ${emptyCalls} من 3)`,
  );

  let failingCalls = 0;
  const failingProvider = providerForTest('failing-site', undefined, 'ar', async () => {
    failingCalls++;
    throw new Error('challenge page');
  });
  await findProviderMatches(meta, [failingProvider]);
  await findProviderMatches(meta, [failingProvider]);
  check(
    failingCalls === 2,
    'البحث الفاشل (تحدٍ/شبكة) يُعاد دائماً — فراغه كذبة ولا يُكاش (كانت ' +
      `${failingCalls} من 2)`,
  );

  let hits = 0;
  const hitProvider = providerForTest('hit-site', undefined, 'ar', async (q) => {
    hits++;
    return [
      {
        title: String(q),
        url: `https://test.example/${hits}`,
      },
    ];
  });
  await findProviderMatches(meta, [hitProvider]);
  await findProviderMatches(meta, [hitProvider]);
  check(
    hits === 2,
    'النتائج الموجبة تُبحث دائماً — لا كاش للموجب (طرح جديد كل مرة)',
  );
}

console.log('▶ LIVE: مكتبة قناة مفتاح (ورود في تربة مالحة) تعبر البوابات');
async function liveMiftahSuite(): Promise<void> {
  const videos = await searchYouTubeInnertube('مسلسل ورود في تربة مالحة الحلقة 1');
  check(videos.length > 0, `البحث يجد ${videos.length} فيديو على السلك`);
  let survivors = 0;
  let hindiSurvivors = 0;
  for (const v of videos) {
    const durOk = v.durationSec >= 600 && v.durationSec <= 7200;
    if (!durOk) continue;
    const titleOk = fallbackTitleMatches(v.title, 'ورود في تربة مالحة', {
      mediaType: 'tv',
      season: 1,
    });
    if (!titleOk) continue;
    const ep = parseTitleHints(v.title).episode;
    if (ep === 1) {
      survivors++;
      if (/[٠-٩]/.test(v.title)) hindiSurvivors++;
    }
  }
  check(survivors >= 1, `${survivors} مرشح يعبر كل بوابات E1`);
  check(
    hindiSurvivors >= 1,
    `منها ${hindiSurvivors} مرشح بأرقام هندية — كان مرفوضاً كلياً قبل v3.1.1`,
  );
}

async function main(): Promise<void> {
  await cacheSuite();
  await liveMiftahSuite();
  console.log(
    failed === 0
      ? `\n▶ النتيجة: ${passed} ناجح، 0 فاشل — كل شيء سليم.`
      : `\n▶ النتيجة: ${passed} ناجح، ${failed} فاشل — يوجد خلل!`,
  );
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('SUITE FAILED', e);
  process.exit(1);
});

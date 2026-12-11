/**
 * v3.1.0 REGRESSION SUITE — the sticky source chain + the Dailymotion
 * content-integrity gates.
 *
 * THE FIELD REPORT (live-audited from this sandbox, 2026-12-11): the
 * user's مسلسل ليل (TMDB 308689, ar, 2025-12-28) played correctly from
 * عرب سيد on E1/E7, but every later episode's AUTO-PLAY flipped to a
 * Dailymotion 720p link of a DIFFERENT show — a Turkish-dubbed series
 * whose spam channel (owner x2dabzs, «مسلسل فضيلة وبناتها الجزء الثاني
 * مدبلج عربي») titles EVERY episode «مسلسل ليل الحلقه (N» and therefore
 * passed every name/episode/duration gate. Two laws fix it:
 *
 *   1. THE DUB GATE — an Arabic-ORIGINAL show is never a مدبلج upload;
 *      a مدبلج title/channel for an Arabic-origin request is other
 *      content by definition. Foreign-origin shows keep their dubs.
 *   2. THE STICKY SOURCE MEMORY — the source already serving a series
 *      leads every later episode's auto-play and failover walk (the
 *      player pins per show; manual picks re-pin).
 *
 * Sections:
 *   ▶ The dub gate (pure)        ▶ The year gate (pure)
 *   ▶ The pin store (pure)       ▶ The pin ordering + hold law (pure)
 *   ▶ LIVE: ليل E2/E8 → ZERO dailymotion links (was the spam channel)
 *   ▶ LIVE: عائلتي وأنا E24 (official verified uploads) still emits
 *
 * Run: npx tsx scripts/test-source-chain-v310.ts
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

const { dailymotionProvider, isWrongContentDub, yearConflicts } = require('../src/providers/arabic/dailymotion') as typeof import('../src/providers/arabic/dailymotion');
const {
  pinSource,
  getPinnedSource,
  clearSourcePin,
  resetSourceMemory,
  pinPreferredOrder,
  shouldHoldForPinnedSource,
} = require('../src/providers/sourceMemory') as typeof import('../src/providers/sourceMemory');
import type { ExtractorLink } from '../src/providers/types';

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

/** The ليل meta exactly as the engine enriches it from TMDB 308689. */
const laylMeta = {
  tmdbId: 308689,
  title: 'Layl',
  arabicTitle: 'ليل',
  originalTitle: 'ليل',
  originalLanguage: 'ar',
  year: 2025,
  mediaType: 'tv' as const,
  season: 1,
};

const link = (source: string, quality: number, url: string): ExtractorLink =>
  ({
    source,
    name: source,
    url,
    type: 'mp4',
    quality,
    language: 'ar',
  }) as ExtractorLink;

console.log('▶ بوابة المدبلج — المحتوى العربي الأصلي لا يكون مدبلجاً أبداً');
const spamChannel = 'مسلسل فضيلة وبناتها الجزء الثاني مدبلج عربي';
check(
  isWrongContentDub('مسلسل ليل الحلقه الثامنه (8', spamChannel, laylMeta as never),
  'قناة مدبلج + طلب عربي أصلي (ليل) = رفض',
);
check(
  isWrongContentDub('مسلسل ليل مدبلج الحلقة 8', 'قناة عادية', laylMeta as never),
  'مدبلج في العنوان + طلب عربي أصلي = رفض',
);
check(
  !isWrongContentDub('مسلسل ليل الحلقة 8', 'Toumeh Art Production', laylMeta as never),
  'عنوان وقناة نظيفين + طلب عربي أصلي = مقبول',
);
check(
  !isWrongContentDub('مسلسل فضيلة وبناتها الحلقة 8 مدبلج', 'مسلسلات مدبلجة', {
    ...laylMeta,
    originalLanguage: 'tr',
  } as never),
  'مدبلج + طلب أجنبي (تركي) = مقبول — الدبلجة منتجهم الأصلي',
);
check(
  !isWrongContentDub('مسلسل مدبلج الحلقة 8', 'قناة مدبلجة', {
    ...laylMeta,
    originalLanguage: null,
  } as never),
  'غياب لغة الأصل (إثراء فاشل) = البوابة صامتة، لا حجب زائد',
);

console.log('▶ بوابة السنة — سنة متناقضة في العنوان = عمل آخر بحرص');
check(
  !yearConflicts('مسلسل ليل الحلقة 2 2024', { year: 2025 } as never),
  'سنة 2024 لطلب 2025 (±1) = مقبول — المواسم المتأخرة تزيح السنة',
);
check(
  !yearConflicts('مسلسل ليل الحلقة 2 2026', { year: 2025 } as never),
  'سنة 2026 لطلب 2025 (±1) = مقبول',
);
check(
  !yearConflicts('مسلسل ليل الحلقة 2 2025', { year: 2025 } as never),
  'نفس السنة = مقبول',
);
check(
  yearConflicts('مسلسل ليل الحلقة 2 2018', { year: 2025 } as never),
  'سنة 2018 لطلب 2025 = رفض',
);
check(
  !yearConflicts('مسلسل ليل الحلقة 12', { year: 2025 } as never),
  'لا سنة في العنوان = مقبول',
);
check(
  !yearConflicts('مسلسل ليل الحلقة 2 2018', {} as never),
  'لا سنة في الطلب = البوابة صامتة',
);

console.log('▶ مخزن التثبيت — تثبيت، قراءة، إعادة تثبيت، مسح');
resetSourceMemory();
pinSource(308689, 'arabseed');
check(getPinnedSource(308689) === 'arabseed', 'التثبيت ثم القراءة');
pinSource(308689, 'dailymotion');
check(getPinnedSource(308689) === 'dailymotion', 'إعادة التثبيت تغيّر المصدر (اختيار المستخدم يفوز)');
pinSource(999999, '');
check(getPinnedSource(999999) === null, 'مصدر فارغ = لا تثبيت');
clearSourcePin(308689);
check(getPinnedSource(308689) === null, 'المسح يُنسي العرض');
pinSource(308689, 'arabseed');
resetSourceMemory();
check(getPinnedSource(308689) === null, 'reset يُنسي كل شيء (اختبارات فقط)');

console.log('▶ ترتيب التثبيت — روابط المصدر المثبّت تتقدم الكشف');
const mixed = [
  link('dailymotion', 720, 'dm-a'),
  link('arabseed', 480, 'as-a'),
  link('mycima', 720, 'mc-a'),
  link('arabseed', 360, 'as-b'),
];
const pinnedFirst = pinPreferredOrder(mixed, 'arabseed');
check(
  pinnedFirst.map((l) => l.url).join(',') === 'as-a,as-b,dm-a,mc-a' &&
    pinPreferredOrder(mixed, null).every((l, i) => l === mixed[i]),
  'المثبّت أولاً ثم الباقي بترتيبه؛ بلا تثبيت = الترتيب كما هو',
);
check(
  pinPreferredOrder(mixed, 'youtube').every((l, i) => l === mixed[i]),
  'مصدر مثبّت بلا روابط = القائمة كما هي',
);

console.log('▶ قانون الانتظار — hold للمصدر المثبّت وهو يبحث فقط');
const prog = (providerId: string, status: string) => [{ providerId, status }];
check(
  !shouldHoldForPinnedSource(mixed, null, prog('arabseed', 'searching')),
  'لا تثبيت = لا انتظار',
);
check(
  !shouldHoldForPinnedSource(mixed, 'arabseed', prog('arabseed', 'searching')),
  'المثبّت لديه روابط = اكشفها فوراً',
);
check(
  shouldHoldForPinnedSource([], 'arabseed', prog('arabseed', 'searching')),
  'المثبّت يبحث ولا روابط بعد = انتظر (لا ترمِ النرد)',
);
check(
  shouldHoldForPinnedSource([], 'arabseed', prog('arabseed', 'resolving')),
  'المثبّت يحلّ = انتظر',
);
check(
  !shouldHoldForPinnedSource([], 'arabseed', prog('arabseed', 'done')),
  'المثبّت انتهى بلا روابط = تابع بالترتيب العادي',
);
check(
  !shouldHoldForPinnedSource([], 'arabseed', prog('dailymotion', 'searching')),
  'المثبّت خارج الموجة (مثلاً حارة السيرفرات لمحتوى عربي) = لا انتظار أبدياً',
);

console.log('▶ LIVE: ليل E2/E8 — قناة المدبلج المزيفة يجب أن تُرفض على السلك');
async function runLayl(episode: number): Promise<ExtractorLink[]> {
  const out: ExtractorLink[] = [];
  await dailymotionProvider.resolveTmdb(
    { ...laylMeta, episode } as never,
    (l: ExtractorLink) => out.push(l),
  );
  return out;
}

async function main(): Promise<void> {
  const e2 = await runLayl(2);
  check(
    e2.length === 0,
    `ليل S1E2 → صفر روابط Dailymotion (كانت قناة فضيلة وبناتها المزيفة تعطي 720p)`,
  );
  const e8 = await runLayl(8);
  check(
    e8.length === 0,
    `ليل S1E8 → صفر روابط Dailymotion (نفس القناة المزيفة)`,
  );

  console.log('▶ LIVE: عائلتي وأنا E24 — الرفع الرسمي الموثّق يبقى يعمل');
  const aelati: ExtractorLink[] = [];
  await dailymotionProvider.resolveTmdb(
    {
      tmdbId: 115551,
      title: 'عائلتي وأنا',
      arabicTitle: 'عائلتي وأنا',
      originalTitle: 'عائلتي وأنا',
      originalLanguage: 'ar',
      year: 2000,
      mediaType: 'tv',
      season: 1,
      episode: 24,
    } as never,
    (l: ExtractorLink) => aelati.push(l),
  );
  check(
    aelati.length > 0,
    `عائلتي وأنا S1E24 → ${aelati.length} رابط/روابط (Future Cinema الرسمية — لا حجب زائد)`,
  );
  aelati.forEach((l) => console.log(`     ${l.quality}p «${l.name}»`));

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

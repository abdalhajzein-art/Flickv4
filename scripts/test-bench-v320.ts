/**
 * v3.2.0 REGRESSION SUITE — the mass-benchmark root causes.
 *
 * THE FIELD REPORT (بخمس ارواح «يبدأ عرب سيد ثم يفشل فوراً», ليل
 * متقطع, ورود في تربة مالحة «لا مصادر» رغم 3.1.1) met the 29-show
 * mass benchmark (scripts/bench-matrix-v320.ts). Four roots, all
 * live-audited from this sandbox and a real Chromium:
 *
 *   1. EXTRACTOR SHADOWING: the shape-greedy JW-family extractors claim
 *      vidara.to URLs and, being EARLIER in the registry, win the
 *      first-match race — parse the React shell — and emit NOTHING. The
 *      whole «سيرفر 1» lane of عرب سيد was silently dead, leaving the
 *      single native cdn.makeup link a one-point-of-failure. Fix:
 *      vidaraExtractor runs BEFORE the JW family (findExtractor must
 *      return the vidara extractor itself — an identity check).
 *   2. THE SLASH IN /e/<code>: VIDARA_PATH_RE expected the code glued
 *      to `e`; the live shape carries a slash → the filecode never
 *      captured, extract returned silently. Covered by the live test.
 *   3. VOE MIRROR DOMAINS: the live «سيرفر 3» hosts rotate
 *      (bysezejataos.com AND bysezejatas.com observed) — matches must
 *      cover them (content-shape gates stay the real guard).
 *   4. THE YOUTUBE PLAYER CALL: the mint is healthy (real-Chromium
 *      audit: PO token mints end-to-end in <5s) but /player acceptance
 *      is network-reputation-scoped (LOGIN_REQUIRED from a datacenter
 *      IP even with a valid token). One refusal must not end the
 *      resolution: potPlayerJs now replays the same PO token through
 *      the innertube client ladder (WEB → TVHTML5_SIMPLY_EMBEDDED →
 *      MWEB) before giving up.
 *
 * Run: npx tsx --env-file=.env scripts/test-bench-v320.ts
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

const { findExtractor } = require('../src/providers/extractors') as typeof import('../src/providers/extractors');
const { vidaraExtractor } = require('../src/providers/extractors/vidara') as typeof import('../src/providers/extractors/vidara');
const { voeExtractor } = require('../src/providers/extractors/voe') as typeof import('../src/providers/extractors/voe');
const { byseExtractor } = require('../src/providers/extractors/byse') as typeof import('../src/providers/extractors/byse');
const { arabseedProvider } = require('../src/providers/arabic/arabseed');
const { potPlayerJs } = require('../src/providers/arabic/youtubePot');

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

async function main(): Promise<void> {
  console.log('▶ إصلاح التظليل — vidara قبل عائلة JW');
  const dispatched = findExtractor('https://vidara.to/e/2ezkDsPaQuzXh');
  check(
    dispatched === vidaraExtractor,
    'findExtractor(vidara.to) يرجع مستخرج vidara نفسه (كان يرجع JW جشع ينبعث منه صفر روابط)',
  );
  check(
    findExtractor('https://bysezejataos.com/e/ckzkyw6vj82d') === byseExtractor,
    'findExtractor(bysezejataos.com) يرجع مستخرج byse (v3.2.1 — ملكية نطاقات الـ SPA)',
  );

  console.log('▶ مرايا voe الحية');
  check(!voeExtractor.matches('https://bysezejataos.com/e/abc123defg'), 'bysezejataos.com لم يعد من voe (SPA — يملكه byse)');
  check(byseExtractor.matches('https://bysezejataos.com/e/abc123defg'), 'bysezejataos.com يطابق byse (المرآة الحية)');
  check(byseExtractor.matches('https://bysezejatas.com/e/abc123defg'), 'bysezejatas.com يطابق byse (التهجئة الثانية)');
  check(voeExtractor.matches('https://voe.sx/e/abc123defg'), 'voe.sx كما قبل');
  check(voeExtractor.matches('https://voe-unblock.com/e/abc123defg'), 'voe-unblock كما قبل');
  check(!voeExtractor.matches('https://example.com/e/abc123defg'), 'نطاق أجنبي لا يطابق');

  console.log('▶ سلسلة عملاء يوتيوب في نداء المشغل');
  const js = potPlayerJs('JzIIbG79gSk');
  check(js.includes('TVHTML5_SIMPLY_EMBEDDED_PLAYER'), 'العميل TVHTML5_SIMPLY_EMBEDDED موجود في السلسلة');
  check(js.includes("'MWEB'"), 'العميل MWEB موجود في السلسلة');
  check(js.includes("'WEB'"), 'العميل WEB أولاً كما قبل');
  try {
    new Function(js);
    check(true, 'JS المولّد صحيح الصياغة');
  } catch {
    check(false, 'JS المولّد صحيح الصياغة');
  }

  console.log('▶ LIVE: سيرفرات عرب سيد البديلة تنبعث (بخمس ارواح)');
  const results = await arabseedProvider.search('بخمس ارواح');
  const series = results.find((r: { episodes?: unknown[] }) => (r.episodes?.length ?? 0) > 5) ?? results[0];
  const sources: string[] = [];
  await arabseedProvider.loadLinks(series.url, (link: { source: string }) => {
    sources.push(link.source);
  });
  check(sources.length >= 2, `انبعث ${sources.length} سيرفرات (كان رابطاً واحداً فقط — فشل «يبدأ ثم ينقطع» بلا fallback)`);
  check(
    sources.filter((s) => s === 'vidara').length >= 1,
    'سيرفر vidara (سيرفر 1) ينبعث — كان ميتاً صامتاً',
  );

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

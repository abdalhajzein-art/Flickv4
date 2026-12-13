/**
 * v3.2.1 REGRESSION SUITE — the Byse (سيرفر 3) SPA extractor.
 *
 * The user's field report (screenshots 2026-12-11 23:35): ليل E1 shows
 * "No qualities available" with ONE dead native entry — while its watch
 * page offers FOUR servers. Root cause for the third server: the
 * bysezejataos/bysezejatas hosts ship a React/Vite SPA (raw HTML has no
 * sources), and the v3.2.0 fix had (wrongly) routed them to the classic
 * voe extractor, whose marker scan can never match an SPA page.
 *
 * Reverse-engineered live from the SPA's own bundles and proven on the
 * wire: GET /api/videos/<code>/ (same origin as /e/) serves the AES-256-
 * GCM-encrypted playback configuration PUBLICLY — key_parts, iv and
 * payload all in the response. The extractor decrypts with @noble/
 * ciphers (already a dependency — the same library the SPA bundles).
 *
 * Run: npx tsx --env-file=.env scripts/test-byse-v321.ts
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

const { findExtractor } = require('../src/providers/extractors');
const { byseExtractor } = require('../src/providers/extractors/byse');
const { arabseedProvider } = require('../src/providers/arabic/arabseed');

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
  console.log('▶ التوجيه — byse يملك نطاقات الـ SPA');
  check(
    findExtractor('https://bysezejataos.com/e/ux0huyzhvkb8') === byseExtractor,
    'findExtractor يوجّه bysezejataos إلى مستخرج byse',
  );
  check(
    findExtractor('https://bysezejatas.com/e/ux0huyzhvkb8') === byseExtractor,
    'findExtractor يوجّه bysezejatas (التهجئة الثانية) إلى byse',
  );

  console.log('▶ LIVE: فك تشفير تهيئة تشغيل ليل E1 من سيرفر 3');
  const emitted: { name: string; quality: number; url: string; type: string }[] = [];
  await byseExtractor.extract(
    'https://bysezejataos.com/e/ux0huyzhvkb8',
    'https://m.myseed.tv/',
    (link: { name: string; quality: number; url: string; type: string }) => {
      emitted.push(link);
      console.log(`    · انبعث: «${link.name}» [${link.type}] ${link.url.slice(0, 90)}`);
    },
  );
  check(emitted.length >= 1, `انبعث ${emitted.length} مصدر (كان صفراً — سيرفر 3 ميت صامت)`);
  const hls = emitted.find((l) => l.type === 'hls' || l.url.includes('.m3u8'));
  check(!!hls, 'مصدر HLS موجود');
  check(!!hls && hls.quality >= 480, `جودة عالية (${hls?.quality}p — ليل E1 بـ1080p حياً)`);

  console.log('▶ LIVE: صفحة ليل E1 الكاملة عبر عرب سيد');
  const links: string[] = [];
  await arabseedProvider.loadLinks(
    'https://m.myseed.tv/%d9%85%d8%b3%d9%84%d8%b3%d9%84-%d9%84%d9%8a%d9%84-%d8%a7%d9%84%d8%ad%d9%84%d9%82%d8%a9-1-%d8%a7%d9%84%d8%a7%d9%88%d9%84%d9%89/',
    (link: { source: string }) => {
      links.push(link.source);
    },
  );
  console.log(`    المصادر: ${links.join('، ')}`);
  check(
    links.filter((s) => s === 'byse').length >= 1,
    'سيرفر byse (سيرفر 3) ينبعث من صفحة ليل E1 — بديل حقيقي عن cdn.makeup',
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

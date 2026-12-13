/**
 * v3.3.0 REGRESSION SUITE — the FOCUS strategy, LIVE end-to-end.
 *
 * The user's directive (2026-12-12): stop the 13-provider breadth-first
 * swarm. Arabic originals run EXACTLY the three proven-stable lanes
 * (عرب سيد وتفريعاته + Dailymotion, جسر يوتيوب as the last resort);
 * foreign content runs vidrock ALONE. This suite proves the routing on
 * the REAL engine — the participant roster of resolveAllLinks must be
 * exactly the focused set, and ليل must still resolve healthy.
 *
 * Run: npx tsx --env-file=.env scripts/test-focus-v330.ts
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

const { resolveAllLinks } = require('../src/providers/registry');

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

const roster = (progress: { providerId: string }[]): string[] =>
  [...progress].map((p) => p.providerId).sort();

async function main(): Promise<void> {
  console.log('▶ LIVE: محتوى عربي — ليل E10 (التوريد يجب أن يكون الثلاثة فقط)');
  const layl = await resolveAllLinks(
    {
      tmdbId: 308689,
      title: 'Layl',
      arabicTitle: 'ليل',
      originalTitle: 'ليل',
      originalLanguage: 'ar',
      year: 2025,
      mediaType: 'tv',
      season: 1,
      episode: 10,
    },
    { userLang: 'ar' },
  );
  console.log(
    `    المشاركون: ${roster(layl.progress).join('، ')} | روابط: ${layl.links.length}`,
  );
  check(
    JSON.stringify(roster(layl.progress)) ===
      JSON.stringify(['arabseed', 'dailymotion', 'youtube']),
    'المشاركون بالضبط: عرب سيد + ديلي موشن + جسر يوتيوب (لا mycima ولا embed ولا غيرهم)',
  );
  check(layl.links.length >= 1, `انبعث ${layl.links.length} رابط — ليل تعمل عبر الممرات المركزة`);

  console.log('▶ LIVE: محتوى أجنبي — Inception (vidrock وحده)');
  const foreign = await resolveAllLinks(
    {
      tmdbId: 27205,
      title: 'Inception',
      englishTitle: 'Inception',
      originalTitle: 'Inception',
      originalLanguage: 'en',
      year: 2010,
      mediaType: 'movie',
    },
    { userLang: 'en' },
  );
  console.log(
    `    المشاركون: ${roster(foreign.progress).join('، ')} | روابط: ${foreign.links.length}`,
  );
  // SANDBOX ARTIFACT (measured 2026-12-12): vidrock's Cloudflare blocks
  // Node/undici's TLS fingerprint with a "Just a moment…" 403 while
  // curl AND python-urllib get 200 with identical headers — the device
  // (RN fetch = OkHttp, a third fingerprint) passes and the WebView
  // solver is the backstop. Links may legitimately be 0 HERE while the
  // lane works on devices; the roster is the assertion that matters.
  // v3.8.0: the roster law follows the v3.5.0 strategy — foreign runs
  // vidrock (wave 1) + the embed fleet (wave 2) + the open hosts (wave
  // 3); what must NEVER appear is any Arabic lane or YouTube.
  const foreignRoster = roster(foreign.progress);
  check(
    foreignRoster.includes('vidrock') &&
      foreignRoster.every((id) =>
        id.startsWith('embed:')
          ? true
          : id.startsWith('open:')
            ? true
            : id === 'vidrock',
      ) &&
      !foreignRoster.includes('arabseed') &&
      !foreignRoster.includes('dailymotion') &&
      !foreignRoster.includes('youtube') &&
      !foreignRoster.includes('mycima'),
    'المشاركون بالضبط: vidrock + سرب embed + المواقع المفتوحة — لا مواقع عربية ولا يوتيوب',
  );

  console.log('▶ LIVE: meta غير مُثراة — التوجيه الاحتياطي للممرات العربية (قانون لا ضياع)');
  const unenriched = await resolveAllLinks(
    {
      tmdbId: 308689,
      title: 'Layl',
      mediaType: 'tv',
      season: 1,
      episode: 10,
    },
    { userLang: 'ar' },
  );
  // Enrichment normally fills the language during the walk; the roster
  // check below is about which lanes the walk OPENED with. With the
  // fallback the Arabic fleet participates from the very start.
  console.log(
    `    المشاركون: ${roster(unenriched.progress).join('، ')}`,
  );
  check(
    roster(unenriched.progress).includes('arabseed') &&
      roster(unenriched.progress).includes('dailymotion'),
    'الممرات العربية موجودة (fallback شغّال — الفيلم الأجنبي/العربي غير المُثرى لا يضيع)',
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

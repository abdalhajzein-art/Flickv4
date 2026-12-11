/**
 * v3.1.0 LIVE DIAGNOSTIC — the ليل wrong-content field report.
 *
 * The user's screenshots: مسلسل ليل (TMDB 308689, aired 2025-12-28, Arabic
 * original) plays correctly from عرب سيد (E1/E7), but switching to another
 * episode (E8) auto-lands on DAILYMOTION and plays DIFFERENT content —
 * while pressing the عرب سيد chip plays the correct episode.
 *
 * TMDB's look-alike set (live 2026-12-11): ليل البنفسج (2026-02-18),
 * ليل أم البنات (2023), ليل الخائفين (1994), ليل خرمس (2026-11-04).
 * Dailymotion's search for «مسلسل ليل الحلقة 2» is DOMINATED by ليل
 * البنفسج uploads (live-verified from this sandbox).
 *
 * This script runs the REAL provider gates against the REAL wire to find
 * which Dailymotion candidates the CURRENT gates accept for ليل S1E1/E2/E8
 * — the exact entry point of the wrong content.
 *
 * Run: npx tsx scripts/diag-layl-v310.ts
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

const { dailymotionProvider, searchDailymotion, searchDailymotionChannels, SPLIT_PART_RE } =
  require('../src/providers/arabic/dailymotion') as typeof import('../src/providers/arabic/dailymotion');
const { fallbackTitleMatches, parseTitleHints } = require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');

const LAYL_META = {
  tmdbId: 308689,
  title: 'Layl',
  arabicTitle: 'ليل',
  originalTitle: 'ليل',
  originalLanguage: 'ar',
  year: 2025,
  mediaType: 'tv' as const,
  season: 1,
};

const CLIP_NOISE =
  /شارة|أغنيه|اغنيه|أغنية|استعراض|مقتطف|لقطات|تقرير|مقابلة|بودكاست|رأي|تحليل|إعلان|اعلان|مقطع|كليب/i;

const gateTrace = (title: string, episode: number) => {
  const hints = parseTitleHints(title);
  const titleOk = fallbackTitleMatches(title, 'ليل', { mediaType: 'tv', season: 1 });
  const epOk = hints.episode === episode;
  const durOk = true; // caller prints duration separately
  return { hints, titleOk, epOk, durOk };
};

async function dumpQuery(query: string, episode: number): Promise<void> {
  console.log(`\n==== QUERY «${query}» (episode ${episode}) ====`);
  const videos = await searchDailymotion(query);
  console.log(`   ${videos.length} results`);
  let pass = 0;
  for (const v of videos.slice(0, 50)) {
    const g = gateTrace(v.title, episode);
    const durOk = v.duration >= 600 && v.duration <= 7200;
    const clip = CLIP_NOISE.test(v.title);
    const split = SPLIT_PART_RE.test(v.title);
    const accepted = g.titleOk && g.epOk && durOk && !clip && !split;
    if (accepted) {
      pass += 1;
      console.log(
        `   ✅ ACCEPTED [${v.duration}s v=${v.verified}] ${v.channel} :: ${v.title}`,
      );
    }
  }
  if (!pass) console.log('   (no candidate passes every gate)');
  console.log(`   → ${pass} would be emitted (MAX_EMITTED=2)`);
}

async function main() {
  console.log('### 1) The episode-query pass (digit + ordinal queries) ###');
  await dumpQuery('مسلسل ليل الحلقة 2', 2);
  await dumpQuery('مسلسل ليل الحلقة 8', 8);
  await dumpQuery('مسلسل ليل الحلقة 1', 1);

  console.log('\n### 2) The channel-catalog sweep (broad «مسلسل ليل») ###');
  const broad = await searchDailymotionChannels('مسلسل ليل');
  const hitsByOwner = new Map<string, { channel: string; hits: number; titles: string[] }>();
  for (const v of broad) {
    if (!fallbackTitleMatches(v.title, 'ليل', { mediaType: 'tv', season: 1 })) continue;
    const cur = hitsByOwner.get(v.ownerId);
    if (cur) {
      cur.hits++;
      cur.titles.push(v.title);
    } else {
      hitsByOwner.set(v.ownerId, { channel: v.channel, hits: 1, titles: [v.title] });
    }
  }
  console.log(`   ${broad.length} broad results, ${hitsByOwner.size} owners pass the containment gate`);
  for (const [ownerId, h] of [...hitsByOwner.entries()]
    .filter(([, h]) => h.hits >= 2)
    .slice(0, 8)) {
    console.log(`   👤 owner ${ownerId} (${h.channel}) — ${h.hits} hits:`);
    h.titles.slice(0, 6).forEach((t) => console.log(`        · ${t}`));
  }

  console.log('\n### 3) The full provider run — what resolveTmdb EMITS ###');
  for (const ep of [1, 2, 8]) {
    const links: { source: string; name: string; quality: number; url: string }[] = [];
    const before = Date.now();
    await dailymotionProvider.resolveTmdb(
      { ...LAYL_META, episode: ep } as never,
      (l: { source: string; name: string; quality: number; url: string }) => {
        links.push({ source: l.source, name: l.name, quality: l.quality, url: l.url });
      },
    );
    console.log(`\n   ليل S1E${ep} → ${links.length} link(s) [${((Date.now() - before) / 1000).toFixed(1)}s]`);
    links.forEach((l) => console.log(`     ${l.source} ${l.quality}p «${l.name}» ${l.url.slice(0, 70)}`));
  }
}

main().catch((e) => {
  console.error('DIAG FAILED', e);
  process.exit(1);
});

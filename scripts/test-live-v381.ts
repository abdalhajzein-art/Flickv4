/**
 * v3.8.1 LIVE regression — the عمر الفاروق dilemma end-to-end + the ليل
 * volatile-link order, on the real network (no TMDB key needed):
 *
 *   1. عمر discovery: does «الفاروق عمر» (as a movie-shaped series) light
 *      up an episode catalog now — via the YouTube lanes or the new
 *      Dailymotion lane 3?
 *   2. The DM lane alone (searchDailymotion + catalogFromRows): the proof
 *      that lane 3 carries عمر's 30 episodes.
 *   3. The 2013 walk END-TO-END: dailymotion.resolveTmdb with the healed
 *      self-identity meta (movie id, movie names, twin alt title) —
 *      links for E1 without any poster flip.
 *   4. ليل: after the v3.8.1 sort law, the tolerant cdn.makeup 480p must
 *      outrank the short-TTL byse 1080p in auto-play order.
 */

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
        this.responseText = text.slice(0, 300000);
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
// @ts-expect-error runtime shim
globalThis.XMLHttpRequest = FetchXhr;
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asShim,
} as unknown as (typeof require.cache)[string];

const { discoverShowCatalog, catalogFromRows, resetCatalogCache } =
  require('../src/providers/arabic/ytCatalog') as typeof import('../src/providers/arabic/ytCatalog');
const { searchDailymotion, dailymotionProvider } =
  require('../src/providers/arabic/dailymotion') as typeof import('../src/providers/arabic/dailymotion');
const { arabseedProvider, getArabseedTrace } =
  require('../src/providers/arabic/arabseed') as typeof import('../src/providers/arabic/arabseed');
const { findProviderMatches, resolveWatchUrl } =
  require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');
const { sortLinks } =
  require('../src/providers/registry') as typeof import('../src/providers/registry');

async function main() {
  // ── 1) عمر discovery (the DETAIL PAGE's flow, v3.8.1: the healed
  // spellings ride in as altTitles exactly as DetailScreen now passes
  // them — useHealedMovieNames → discoveryAltTitles) ─────────────────
  console.log('═══ 1) discoverShowCatalog(الفاروق عمر + healed alts) ═══');
  resetCatalogCache();
  const omarMeta = {
    tmdbId: 1618029,
    title: 'الفاروق عمر',
    arabicTitle: 'الفاروق عمر',
    originalTitle: 'الفاروق عمر',
    originalLanguage: 'ar',
    mediaType: 'tv' as const,
    season: 1,
    episode: 1,
    year: 2013,
    altTitles: ['الفاروق عمر بن الخطاب'],
  };
  const started = Date.now();
  const catalog = await discoverShowCatalog(omarMeta);
  console.log(
    `   → ${catalog.length} حلقة (${((Date.now() - started) / 1000).toFixed(1)}s)`,
  );
  catalog.slice(0, 4).forEach((e) =>
    console.log(`     · S${e.season}E${e.number} «${e.title.slice(0, 60)}»`),
  );
  const last = catalog[catalog.length - 1];
  if (last) console.log(`     · … وأخيرًا S${last.season}E${last.number}`);

  // ── 2) the DM lane alone ────────────────────────────────────────────
  console.log('\n═══ 2) Dailymotion lane alone (searchDailymotion + catalogFromRows) ═══');
  const rows = await searchDailymotion('مسلسل الفاروق عمر الحلقة');
  console.log(`   DM search rows: ${rows.length}`);
  const dmCatalog = catalogFromRows(
    rows.map((v) => ({
      type: 'video' as const,
      videoId: v.id,
      title: v.title,
      lengthSeconds: v.duration,
      author: v.channel,
    })),
    omarMeta,
  );
  console.log(`   → catalogFromRows: ${dmCatalog.length} حلقة`);
  dmCatalog.slice(0, 3).forEach((e) =>
    console.log(`     · S${e.season}E${e.number} «${e.title.slice(0, 60)}» ${e.seconds}s`),
  );

  // ── 3) the 2013 walk END-TO-END under the movie's own identity ──────
  console.log('\n═══ 3) dailymotion.resolveTmdb(healed عمر meta) ═══');
  const healed = {
    ...omarMeta,
    altTitles: ['الفاروق عمر بن الخطاب'],
  };
  const links: { source: string; name: string; quality: number; url: string }[] = [];
  await dailymotionProvider.resolveTmdb(healed, (l) =>
    links.push({ source: l.source, name: l.name, quality: l.quality, url: l.url }),
  );
  console.log(`   → ${links.length} رابط (تحت هوية فيلم 2013 نفسه — لا قلب للبوستر)`);
  links.slice(0, 4).forEach((l) =>
    console.log(`     · ${l.source} ${l.quality}p «${l.name.slice(0, 40)}» ${l.url.slice(0, 70)}`),
  );

  // ── 4) ليل — the volatile order law ────────────────────────────────
  console.log('\n═══ 4) ليل S1E1 — sortLinks بعد قانون v3.8.1 ═══');
  const layl = {
    tmdbId: 308689,
    title: 'Layl',
    arabicTitle: 'ليل',
    originalTitle: 'ليل',
    originalLanguage: 'ar',
    year: 2025,
    mediaType: 'tv' as const,
    season: 1,
    episode: 1,
  };
  const matches = await findProviderMatches(layl, [arabseedProvider]);
  const watch = matches.length ? await resolveWatchUrl(matches[0], layl) : null;
  const laylLinks: Parameters<typeof sortLinks>[0] = [];
  if (watch) {
    await arabseedProvider.loadLinks(watch.url, (l) => laylLinks.push(l));
  }
  const trace = getArabseedTrace();
  console.log(
    `   arabseed trace: search=${trace?.search} lane=${trace?.lane} watch=${trace?.watch} links=${trace?.links}`,
  );
  const ordered = sortLinks(laylLinks, 'ar');
  console.log(`   روابط خام (${laylLinks.length}) ← بعد الترتيب:`);
  ordered.forEach((l, i) =>
    console.log(
      `     ${i + 1}. ${l.source} ${l.quality}p ${l.type} ${/\.m3u8[^#]*[?&](t|token)=/i.test(l.url) ? '⚠ tokenized-HLS' : 'مستقر'}`,
    ),
  );
  const firstStable = ordered.find(
    (l) => !/\.m3u8[^#]*[?&](t|token)=/i.test(l.url) && !/[?&](s|sig|signature|token|exp|expires)=/i.test(l.url),
  );
  const byseFirst = ordered[0]?.source === 'byse';
  const pass = !byseFirst && !!firstStable;
  console.log(
    `${pass ? 'OK ' : 'FAIL'} — أول اختيار تلقائي: ${ordered[0]?.source} ${ordered[0]?.quality}p (المستقر ${firstStable?.source} ${firstStable?.quality}p يسبق التوكن القصير)`,
  );
  if (!pass) process.exitCode = 1;
}

main().catch((e) => {
  console.error('TEST FAILED', e);
  process.exit(1);
});

/**
 * v3.9.0 diag — wave 2 (Dailymotion) for the CLASSICS the user named:
 * does dailymotion.resolveTmdb actually emit playable links where
 * عرب سيد carries nothing? شيفون (official Bana channel), بقعة ضوء,
 * أهل الراية, بكرا أحلى, ورود في تربة مالحة.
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
  removeItem: async (k: string) => asStore.delete(k),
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

const { dailymotionProvider } =
  require('../src/providers/arabic/dailymotion') as typeof import('../src/providers/arabic/dailymotion');
const { youtubeProvider, getYoutubeTrace } =
  require('../src/providers/arabic/youtube') as typeof import('../src/providers/arabic/youtube');

const CASES: Array<{
  label: string;
  meta: Record<string, unknown>;
}> = [
  {
    label: 'شيفون S1E1 (فيلم مغلوط على TMDB — القناة الرسمية على DM)',
    meta: {
      tmdbId: 1368966,
      title: 'شيفون',
      arabicTitle: 'شيفون',
      originalTitle: 'شيفون',
      originalLanguage: 'ar',
      year: 2011,
      mediaType: 'movie',
      season: 1,
      episode: 1,
    },
  },
  {
    label: 'بقعة ضوء S3E13 (موسم فارغ على TMDB)',
    meta: {
      tmdbId: 196426,
      title: 'بقعة ضوء',
      arabicTitle: 'بقعة ضوء',
      originalTitle: 'بقعة ضوء',
      originalLanguage: 'ar',
      year: 2001,
      mediaType: 'tv',
      season: 3,
      episode: 13,
    },
  },
  {
    label: 'أهل الراية S1E1',
    meta: {
      tmdbId: 80809,
      title: 'أهل الراية',
      arabicTitle: 'أهل الراية',
      originalTitle: 'أهل الراية',
      originalLanguage: 'ar',
      year: 2008,
      mediaType: 'tv',
      season: 1,
      episode: 1,
    },
  },
  {
    label: 'بكرا أحلى S1E1',
    meta: {
      tmdbId: 114259,
      title: 'بكرا أحلى',
      arabicTitle: 'بكرا أحلى',
      originalTitle: 'بكرا أحلى',
      originalLanguage: 'ar',
      year: 2005,
      mediaType: 'tv',
      season: 1,
      episode: 1,
    },
  },
  {
    label: 'ورود في تربة مالحة S1E1',
    meta: {
      tmdbId: 326997,
      title: 'ورود في تربة مالحة',
      arabicTitle: 'ورود في تربة مالحة',
      originalTitle: 'ورود في تربة مالحة',
      originalLanguage: 'ar',
      year: 2002,
      mediaType: 'tv',
      season: 1,
      episode: 1,
    },
  },
];

async function main() {
  for (const testCase of CASES) {
    console.log(`\n═══ ${testCase.label} ═══`);
    const dmLinks: Array<{ source: string; type: string; quality: number; name?: string }> = [];
    const t0 = Date.now();
    try {
      await dailymotionProvider.resolveTmdb(
        testCase.meta as never,
        (l: never) => dmLinks.push(l as never),
      );
    } catch (e) {
      console.log(`   DM threw: ${String(e).slice(0, 80)}`);
    }
    console.log(
      `   الموجة 2 (DM): ${dmLinks.length} رابط [${((Date.now() - t0) / 1000).toFixed(1)}s]`,
    );
    dmLinks.slice(0, 4).forEach((l) =>
      console.log(`     · ${l.source}/${l.type}/${l.quality || 'auto'}p «${String(l.name ?? '').slice(0, 48)}»`),
    );

    const ytLinks: unknown[] = [];
    const t1 = Date.now();
    try {
      await youtubeProvider.resolveTmdb(testCase.meta as never, (l: never) =>
        ytLinks.push(l),
      );
    } catch {
      // lane refused — expected from a datacenter IP
    }
    const trace = getYoutubeTrace();
    console.log(
      `   الموجة 3 (YouTube): ${ytLinks.length} رابط [${((Date.now() - t1) / 1000).toFixed(1)}s]` +
        (trace
          ? ` — search=${trace.results} matched=${trace.matched} extractOk=${trace.extractOk} mint=${String(trace.mint).slice(0, 40)}`
          : ''),
    );
    ytLinks.slice(0, 3).forEach((l) => console.log(`     · ${JSON.stringify(l).slice(0, 110)}`));
  }
}

main().catch((e) => {
  console.error('DIAG FAILED', e);
  process.exit(1);
});

/**
 * v3.8.2 diag part 2 — لماذا صفر روابط لورود؟
 * Focus: dailymotion.resolveTmdb + youtube.resolveTmdb for ورود S1E1,
 * with FULL traces + the DM search rows the gates see.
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

const { dailymotionProvider, searchDailymotion, extractDailymotionStream } =
  require('../src/providers/arabic/dailymotion') as typeof import('../src/providers/arabic/dailymotion');
const { youtubeProvider, getYoutubeTrace } =
  require('../src/providers/arabic/youtube') as typeof import('../src/providers/arabic/youtube');
const { nameCandidates } =
  require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');

async function main() {
  const meta = {
    tmdbId: 326997,
    title: 'Roses in salty soil',
    arabicTitle: 'ورود في تربة مالحة',
    originalTitle: 'ورود في تربة مالحة',
    originalLanguage: 'ar',
    year: 2002,
    mediaType: 'tv' as const,
    season: 1,
    episode: 1,
  };

  console.log('═══ 1) DM search rows for the engine queries ═══');
  const names = nameCandidates(meta as never);
  console.log(`   name candidates: ${names.join(' | ')}`);
  for (const q of [
    'مسلسل ورود في تربة مالحة الحلقة 1',
    'ورود في تربة مالحة الحلقة 1',
  ]) {
    const rows = await searchDailymotion(q);
    console.log(`\n   استعلام «${q}» → ${rows.length} صف`);
    for (const r of rows.slice(0, 12)) {
      console.log(
        `     · «${r.title}» ${Math.round(r.duration / 60)}د ${r.verified ? '✓' : '—'} ${r.channel} ${r.id}`,
      );
    }
  }

  console.log('\n═══ 2) dailymotion.resolveTmdb (the wave-2 lane as the app runs it) ═══');
  const dmLinks: unknown[] = [];
  await dailymotionProvider.resolveTmdb(meta as never, (l) => dmLinks.push(l));
  console.log(`   → ${dmLinks.length} روابط`);
  dmLinks.forEach((l) => console.log(`   · ${JSON.stringify(l).slice(0, 150)}`));

  // If ANY candidate id exists, try the stream extraction directly.
  const rows = await searchDailymotion('مسلسل ورود في تربة مالحة الحلقة 1');
  for (const r of rows.slice(0, 3)) {
    const s = await extractDailymotionStream(r.id);
    console.log(
      `   استخراج ${r.id}: ${s ? `${s.hlsUrl ? 'hls ' : ''}${s.mp4Url ? 'mp4 ' : ''}` : 'null'}`,
    );
    if (s?.hlsUrl) console.log(`     ${s.hlsUrl.slice(0, 110)}`);
  }

  console.log('\n═══ 3) youtube.resolveTmdb (the wave-3 lane) ═══');
  const ytLinks: unknown[] = [];
  const started = Date.now();
  await youtubeProvider.resolveTmdb(meta as never, (l) => ytLinks.push(l));
  console.log(`   → ${ytLinks.length} روابط (${((Date.now() - started) / 1000).toFixed(0)}s)`);
  const t = getYoutubeTrace();
  if (t) {
    console.log('   trace fields:');
    for (const [k, v] of Object.entries(t)) {
      if (Array.isArray(v)) console.log(`     ${k}: ${v.length}`);
      else console.log(`     ${k}: ${String(v).slice(0, 120)}`);
    }
  }
}

main().catch((e) => {
  console.error('DIAG FAILED', e);
  process.exit(1);
});

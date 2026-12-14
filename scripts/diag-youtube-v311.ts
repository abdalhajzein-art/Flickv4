/**
 * v3.1.1 FIELD DIAGNOSTIC — the YouTube wave's honesty check.
 *
 * The user asks: «هل مزود يوتيوب يعمل بصدق؟» — several golden-age shows
 * (ورود في تربة مالحة 2002…) exist on NO wave-1 source, so YouTube's
 * wave-2 is their only lane. This script runs the REAL search lanes
 * (innertube + HTML) and the REAL title/episode gates for each failing
 * show, then attempts the TOKENLESS extraction lane on the best survivor
 * — tracing exactly where the chain stops. The on-device BotGuard mint
 * (lane 3) cannot run in this headless sandbox; on a device it is the
 * definitive lane. What this script proves: whether search+MATCHING
 * (the part that must work everywhere) finds the uploads at all.
 *
 * Run: npx tsx --env-file=.env scripts/diag-youtube-v311.ts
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

const {
  searchYouTube,
  searchYouTubeInnertube,
  extractYouTubeStream,
} = require('../src/providers/arabic/youtube') as typeof import('../src/providers/arabic/youtube');
const { fallbackTitleMatches, parseTitleHints } = require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');

const SHOWS: Array<{ label: string; showName: string; episode: number }> = [
  { label: 'ورود في تربة مالحة (2002) E1', showName: 'ورود في تربة مالحة', episode: 1 },
  { label: 'رجال تحت الطربوش (2004) E1', showName: 'رجال تحت الطربوش', episode: 1 },
  { label: 'أحلام كبيرة (2004) E1', showName: 'أحلام كبيرة', episode: 1 },
  { label: 'بخمس ارواح (2026) E1', showName: 'بخمس ارواح', episode: 1 },
  { label: 'ليل (2025) E2', showName: 'ليل', episode: 2 },
  { label: 'عائلتي وأنا (تحكم إيجابي) E1', showName: 'عائلتي وأنا', episode: 1 },
];

async function main(): Promise<void> {
  for (const s of SHOWS) {
    const query = `مسلسل ${s.showName} الحلقة ${s.episode}`;
    console.log(`\n== ${s.label} ==`);
    console.log(`   query: «${query}»`);

    const innertube = await searchYouTubeInnertube(query);
    console.log(`   innertube lane: ${innertube.length} videos`);
    const videos = innertube.length ? innertube : await searchYouTube(query);
    if (!videos.length) {
      console.log('   ✗ NO RESULTS AT ALL — the search lanes came back empty');
      continue;
    }
    // Run the real gates over every candidate, trace accept/reject.
    let survivors = 0;
    for (const v of videos.slice(0, 40)) {
      const durOk = v.durationSec >= 600 && v.durationSec <= 7200;
      const titleOk = fallbackTitleMatches(v.title, s.showName, {
        mediaType: 'tv',
        season: 1,
      });
      const hints = parseTitleHints(v.title);
      const epOk = hints.episode === s.episode;
      const accepted = durOk && titleOk && epOk;
      const mark = accepted ? '✅' : '· ';
      if (accepted || (durOk && titleOk)) {
        console.log(
          `   ${mark} [${v.durationSec}s] ${v.channel} :: ${v.title.slice(0, 70)} (ep=${hints.episode})`,
        );
      }
      if (accepted) survivors += 1;
    }
    if (!survivors) {
      console.log('   ✗ zero candidates pass every gate (duration + title + episode)');
    } else {
      // Try the tokenless extraction lane on the first survivor.
      const first = videos.find((v: { durationSec: number; title: string; videoId: string }) => {
        const durOk = v.durationSec >= 600 && v.durationSec <= 7200;
        const titleOk = fallbackTitleMatches(v.title, s.showName, { mediaType: 'tv', season: 1 });
        const epOk = parseTitleHints(v.title).episode === s.episode;
        return durOk && titleOk && epOk;
      });
      if (first) {
        console.log(`   → native-battery extraction attempt on ${first.videoId}...`);
        const stream = await extractYouTubeStream(first.videoId, {
          allowNative: true,
          allowWatch: false,
          allowPotServer: false,
          allowMint: false,
        });
        console.log(
          stream
            ? `     ✅ native battery OK: ${stream.mp4Quality}p ${stream.hlsUrl ? 'hls' : 'mp4'}`
            : '     · battery refused (expected for hard content — the DEVICE mint is the definitive lane)',
        );
      }
    }
  }
}

main().catch((e) => {
  console.error('DIAG FAILED', e);
  process.exit(1);
});

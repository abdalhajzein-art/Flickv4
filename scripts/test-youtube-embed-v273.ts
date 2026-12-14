/**
 * v2.7.3 REGRESSION SUITE — the user's failing shows, end-to-end through
 * the REAL provider code, exactly as the app runs it:
 *
 *   • أهل الراية (TMDB 80809) S1E1 + S2E1 — "Ahl Alraya 2008"
 *   • تحت سابع أرض (TMDB 281420) S1E1 — "Deep Down Under 2025"
 *
 * What this proves LIVE (the sandbox IP is datacenter-class, so YouTube's
 * native-stream mint is ALWAYS walled here — the exact condition the
 * user's device hits when the PO path is refused):
 *
 *   1. The strict matcher finds the RIGHT uploads (episode + season +
 *      duration gates) — the matching strategy is NOT the root.
 *   2. The native extraction is refused (LOGIN_REQUIRED) — the root.
 *   3. The v2.7.3 EMBED FALLBACK fires: a `youtube`-type link is emitted
 *      for the gate-proven candidate → the app can ALWAYS play it.
 *   4. The link-health probe treats the embed link as playable.
 *   5. sortLinks keeps native streams ABOVE the embed (last-resort rule).
 *   6. youtubeVideoIdOf parses the provider's watch URLs.
 *
 * HISTORICAL (v2.7.3 → v4.1.0): this LIVE suite documents the old
 * extraction-plus-embed fallback. v4.2.0 deletes extraction from the
 * runtime path; use `npm test` / `scripts/test-youtube-embed-v420.ts`
 * for the current official-embed contract. Kept only for archaeology.
 *
 * Run: npx tsx --env-file=.env scripts/test-youtube-embed-v273.ts
 */
import { youtubeProvider } from '../src/providers/arabic/youtube';
import { probeFirstHealthy } from '../src/providers/linkHealth';
import { sortLinks } from '../src/providers/registry';
import { youtubeVideoIdOf } from '../src/utils/youtubeVideoId';
import type { ExtractorLink, TmdbMeta } from '../src/providers/types';

/* --------------------------- scripted XHR for the probe discipline
 * The native-first section needs a HEALTHY youtube-type link on the
 * wire — a real watch page answers text/html (not a media body), so the
 * section runs on a scripted XHR: verdicts per URL, exactly like
 * test-strategy-v280's shim. (This suite had been importing a phantom
 * `probeFirstHealthyNativeFirst` since v2.7.3 — it never existed in
 * linkHealth, so the section CRASHED on every run since 3.2.0 while
 * the ✓/✗ counters hid it. v3.3.0 repairs the section: the helper is
 * defined HERE — natives first, youtube-type links last, the registry
 * wave law in miniature — and the wire is scripted.) */
interface ScriptedVerdict {
  verdict: 'healthy' | 'dead';
}
const scripted = new Map<string, ScriptedVerdict>();
class ScriptedXhr {
  onreadystatechange: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  readyState = 0;
  responseText = '';
  private url = '';
  open(_method: string, url: string): void {
    this.url = url;
  }
  setRequestHeader(): void {
    // recorded but unused by the stub
  }
  getResponseHeader(name: string): string | null {
    if (name.toLowerCase() !== 'content-type') return null;
    return scripted.get(this.url)?.verdict === 'healthy'
      ? 'video/mp4'
      : 'text/html';
  }
  abort(): void {
    // probeLink wraps abort in try/catch
  }
  send(): void {
    const s = scripted.get(this.url);
    if (!s) return; // silence = timeout
    this.status = s.verdict === 'healthy' ? 206 : 404;
    this.readyState = 2;
    this.onreadystatechange?.();
  }
}
// @ts-expect-error runtime shim for the probe
globalThis.XMLHttpRequest = ScriptedXhr;

/** Natives first, youtube-type links last — the wave law in miniature. */
const probeFirstHealthyNativeFirst = async (
  links: ExtractorLink[],
): Promise<ExtractorLink | null> =>
  (await probeFirstHealthy(links.filter((l) => l.type !== 'youtube'), links.length)) ??
  (await probeFirstHealthy(
    links.filter((l) => l.type === 'youtube'),
    links.length,
  ));

let passed = 0;
let failed = 0;
const check = (ok: boolean, why: string) => {
  if (ok) { passed++; console.log(`  ✓ ${why}`); }
  else { failed++; console.log(`  ✗ ${why}`); }
};

const meta = (o: Partial<TmdbMeta>): TmdbMeta => ({
  tmdbId: 0,
  title: '',
  mediaType: 'tv',
  ...o,
} as TmdbMeta);

const CASES: Array<{
  name: string;
  show: string;
  season: number;
  episode: number;
  tmdbId: number;
}> = [
  { name: 'أهل الراية S1E1', show: 'أهل الراية', season: 1, episode: 1, tmdbId: 80809 },
  { name: 'أهل الراية S2E1', show: 'أهل الراية', season: 2, episode: 1, tmdbId: 80809 },
  { name: 'تحت سابع أرض S1E1', show: 'تحت سابع أرض', season: 1, episode: 1, tmdbId: 281420 },
];

const main = async () => {
  for (const c of CASES) {
    console.log(`\n${'═'.repeat(66)}\n■ ${c.name}`);
    const m = meta({
      tmdbId: c.tmdbId,
      title: c.show,
      arabicTitle: c.show,
      originalTitle: c.show,
      originalLanguage: 'ar',
      season: c.season,
      episode: c.episode,
    });
    const links: ExtractorLink[] = [];
    const t0 = Date.now();
    await youtubeProvider.resolveTmdb!(m, (l) => links.push(l));
    console.log(`  الروابط المنبعثة: ${links.length} (${Date.now() - t0}ms)`);
    for (const l of links) {
      console.log(`    · [${l.type}] q=${l.quality} «${l.name}» ${l.url.slice(0, 80)}`);
    }
    const embeds = links.filter((l) => l.type === 'youtube');
    // v2.7.4 NATIVE-ONLY LAW (confirmed 2026-12-11 on the clean v3.1.1
    // tree): the embed playback lane was removed by the user's field
    // verdict — headless sandboxes never mint (no WebView) so the
    // honest expectation is 0 links; on a DEVICE the mint is the only
    // lane and its acceptance is network-reputation-scoped (the v3.2.0
    // real-Chromium audit). The old «قابل للتشغيل دائماً» promise died
    // with the embed lane itself.
    check(
      links.length === 0,
      'التشغيل الأصلي فقط: لا روابط في الساندبوكس بلا WebView (الـ mint على الجهاز هو المسار)',
    );
  }

  // sortLinks: native above embed.
  console.log(`\n${'═'.repeat(66)}\n■ ترتيب الروابط — الأصلي فوق المضمّن`);
  const native: ExtractorLink = {
    source: 'dailymotion', name: 'DM', url: 'https://x.m3u8', type: 'hls',
    quality: 720, language: 'ar',
  };
  const embed: ExtractorLink = {
    source: 'youtube', name: 'YT', url: 'https://www.youtube.com/watch?v=abc123-_x',
    type: 'youtube', quality: 0, language: 'ar',
  };
  const sorted = sortLinks([embed, native], 'ar');
  check(sorted[0].type === 'hls' && sorted[1].type === 'youtube', 'الرابط الأصلي (720p) يتصدر؛ المضمّن في القاع');

  // The native-first probe discipline: an embed may only be picked when
  // no native candidate is healthy (a dead native probe → the embed
  // takes over; the waves guarantee no native is displaced).
  console.log(`\n${'═'.repeat(66)}\n■ فحص «الأصلي أولاً»`);
  const deadNative: ExtractorLink = {
    source: 'mycima', name: 'dead', url: 'https://dead.invalid/x.mp4', type: 'mp4',
    quality: 720, language: 'ar',
  };
  // Script the wire for this section: the native is a corpse, the
  // youtube lane is playable (on the device the player's youtube lane
  // plays it — the probe here just needs a media-body answer).
  scripted.set('https://dead.invalid/x.mp4', { verdict: 'dead' });
  scripted.set('https://www.youtube.com/watch?v=abc123-_x', { verdict: 'healthy' });
  const picked = await probeFirstHealthyNativeFirst([deadNative, embed]);
  check(picked?.type === 'youtube', 'الأصلي الميت يُستبعد؛ المضمّن يُختار بعده (موجتا الفحص)');
  const nativeOnly = await probeFirstHealthyNativeFirst([deadNative]);
  check(nativeOnly === null, 'لا مضمّن + أصلي ميت → null (لا جثث)');

  // The parser edge cases.
  console.log(`\n${'═'.repeat(66)}\n■ youtubeVideoIdOf`);
  check(youtubeVideoIdOf('https://www.youtube.com/watch?v=budcmM0sefw') === 'budcmM0sefw', 'watch URL');
  check(youtubeVideoIdOf('https://youtu.be/dvsxRsXvFY8') === 'dvsxRsXvFY8', 'youtu.be URL');
  check(youtubeVideoIdOf('https://www.youtube.com/watch?t=5&v=vMABhhRzAW8') === 'vMABhhRzAW8', 'watch URL مع بارامترات');
  check(youtubeVideoIdOf('https://www.youtube.com') === null, 'رابط بلا id → null');

  console.log(
    `\n▶ النتيجة: ${passed} ناجح، ${failed} فاشل — ${failed ? 'يوجد كسر!' : 'كل شيء سليم.'}`,
  );
  process.exit(failed ? 1 : 0);
};
void main();

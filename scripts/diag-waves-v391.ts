/**
 * v3.9.1 FIELD DIAGNOSTIC — the user's exact two shows, the exact waves:
 *
 *   أهل الراية (2008) S1 E1-E3   ·   ورود في تربة مالحة (2002) S1 E1-E2
 *
 * The user's report: «القضية يوتيوب يفشل، مع ان المشغل ترى انه يحاول
 * تشغيله لكن يفشل» — the player visibly tries the YouTube link and fails.
 * That sentence splits the pipeline in two halves with very different
 * suspects:
 *
 *   A) the SEARCH+MATCH+EXTRACT half (find the upload, mint a URL);
 *   B) the PLAYBACK half (that URL, fetched with the player's own
 *      headers — linkHeaders() injects the mobile-Chrome UA — has to
 *      actually serve media bytes to the native player).
 *
 * This harness runs the REAL app modules over the live wire for both
 * halves and prints the verdict per episode. In Node the BotGuard mint
 * cannot run (no WebView) — on the user's phone it is lane 4; what this
 * script proves is everything AROUND the mint: whether search finds the
 * uploads, whether the gates accept them, what the tokenless/mirror
 * lanes answer, and — the half the previous simulations never lit —
 * whether the RETURNED URL actually serves media bytes to a client that
 * presents the app's own playback headers.
 *
 * Run: npx tsx scripts/diag-waves-v391.ts
 */

// ───────────────────────────── Node shims (the diag-roses precedent) ──
const asStore = new Map<string, string>();
const asShim = {
  getItem: async (k: string) => asStore.get(k) ?? null,
  setItem: async (k: string, v: string) => {
    asStore.set(k, v);
  },
  removeItem: async (k: string) => asStore.delete(k),
};
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asShim,
} as unknown as (typeof require.cache)[string];

// ───────────────────────────── the app's REAL modules ──
const {
  searchYouTube,
  extractYouTubeStream,
  newYtLaneBudget,
  getYoutubeTrace,
} = require('../src/providers/arabic/youtube') as typeof import('../src/providers/arabic/youtube');
const {
  fallbackTitleMatches,
  parseTitleHints,
  nameCandidates,
} = require('../src/providers/tmdbBridge') as typeof import('../src/providers/tmdbBridge');
const {
  yearConflicts,
} = require('../src/providers/arabic/gates') as typeof import('../src/providers/arabic/gates');
const {
  linkHeaders,
} = require('../src/providers/types') as typeof import('../src/providers/types');

/** The player's own playback verdict: a ranged GET with EXACTLY the
 *  headers the native player presents (linkHeaders → mobile-Chrome UA). */
const playbackVerdict = async (
  url: string,
): Promise<{ code: number; media: string | null; head: string }> => {
  try {
    const res = await fetch(url, {
      headers: { ...linkHeaders({ url } as never), Range: 'bytes=0-2047' },
      redirect: 'follow',
      signal: AbortSignal.timeout(15_000),
    });
    const ctype = res.headers.get('content-type') ?? '';
    const head = (await res.text().catch(() => '')).slice(0, 80);
    return { code: res.status, media: ctype, head };
  } catch (e) {
    return {
      code: -1,
      media: null,
      head: e instanceof Error ? e.message.slice(0, 80) : String(e).slice(0, 80),
    };
  }
};

interface Meta {
  show: string;
  aliases: string[];
  season: number;
  episode: number;
  year: number;
}

const SHOWS: Meta[] = [
  { show: 'أهل الراية', aliases: [], season: 1, episode: 1, year: 2008 },
  { show: 'أهل الراية', aliases: [], season: 1, episode: 2, year: 2008 },
  { show: 'أهل الراية', aliases: [], season: 1, episode: 3, year: 2008 },
  { show: 'ورود في تربة مالحة', aliases: [], season: 1, episode: 1, year: 2002 },
  { show: 'ورود في تربة مالحة', aliases: [], season: 1, episode: 2, year: 2002 },
];

async function main(): Promise<void> {
  for (const meta of SHOWS) {
    const tag = `${meta.show} S${meta.season}E${meta.episode}`;
    console.log(`\n■■■ ${tag} (${meta.year}) ■■■`);
    const query = `مسلسل ${meta.show} الحلقة ${meta.episode}`;
    console.log(`   query: «${query}»`);

    // ── half A: search + gates over the live lanes ──
    let videos;
    try {
      videos = await searchYouTube(query, { allowWebView: false });
    } catch (e) {
      console.log(`   ✗ search lane threw: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    console.log(`   search: ${videos.length} results`);
    const survivors = videos.filter(
      (v) =>
        v.durationSec >= 600 &&
        v.durationSec <= 7200 &&
        fallbackTitleMatches(v.title, meta.show, {
          mediaType: 'tv',
          season: meta.season,
        }) &&
        !yearConflicts(v.title, { year: meta.year } as never) &&
        parseTitleHints(v.title).episode === meta.episode,
    );
    console.log(`   gates: ${survivors.length} accepted`);
    for (const v of survivors.slice(0, 3)) {
      console.log(
        `     · [${v.durationSec}s] ${v.channel} :: ${v.title.slice(0, 60)} → id=${v.videoId}`,
      );
    }
    if (!survivors.length) {
      console.log('   ✗ NO accepted candidates — the gates are the wall');
      continue;
    }

    // ── half A: the REAL extraction lane chain (no mint in Node) ──
    const lanes = newYtLaneBudget();
    const candidate = survivors[0];
    console.log(`   extracting ${candidate.videoId} …`);
    const stream = await extractYouTubeStream(candidate.videoId, lanes);
    const trace = getYoutubeTrace();
    if (trace) {
      console.log(
        `   trace: tokenless=${trace.tokenless} mirror=${trace.mirror} potServer=${trace.potServer}`,
      );
    }
    if (!stream) {
      console.log('   ✗ extraction: NO STREAM from any Node-reachable lane');
      console.log('     (on the phone the BotGuard mint is the lane that follows)');
      continue;
    }

    // ── half B: the playback verdict on the EXACT emitted URL ──
    const target = stream.mp4Url ?? stream.hlsUrl;
    const kind = stream.hlsUrl ? 'HLS' : 'MP4';
    console.log(`   ✓ lane answered: ${kind} q=${stream.mp4Quality}`);
    console.log(`   playback verdict on the emitted URL:`);
    const v1 = await playbackVerdict(target!);
    console.log(
      `     · player headers → HTTP ${v1.code} ${v1.media ?? ''} ${v1.head.replace(/\s+/g, ' ').slice(0, 60)}`,
    );
    // The control: the SAME URL with no UA at all (the raw client).
    try {
      const raw = await fetch(target!, {
        headers: { Range: 'bytes=0-2047' },
        redirect: 'follow',
        signal: AbortSignal.timeout(15_000),
      });
      console.log(
        `     · bare headers  → HTTP ${raw.status} ${raw.headers.get('content-type') ?? ''}`,
      );
    } catch (e) {
      console.log(`     · bare headers  → threw ${e instanceof Error ? e.message : e}`);
    }
  }
  console.log('\n(done)');
}

void main();

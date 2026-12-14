/**
 * v4.1.0 LIVE REGRESSION — THE NATIVE BATTERY + THE REVIVED MINT ORDER.
 *
 * Runs the production extractYouTubeStream (the full lane chain:
 * native battery → watch page → on-device mint → pot server) against:
 *   1. an unrestricted reference video — MUST produce byte-playable
 *      streams through the ANDROID/IOS/ANDROID_VR battery (Range probe
 *      = 200/206); this is the lane every unflagged upload takes;
 *   2. the GVS-flagged official episode (ورود في تربة مالحة E1) —
 *      reports each lane's honest verdict. From a datacenter IP every
 *      client answers LOGIN_REQUIRED (the bot wall — the phone's mobile
 *      network is the mint lane's real audience); on the phone the
 *      expected chain is ok-no-streams@battery → watch ok-no-formats →
 *      mint ok:IOS+hls.
 *
 * HISTORICAL (v4.1.0): since v4.2.0 the lane below lives in the DORMANT
 * `ytLegacy.ts` module; the app never calls it. This live script remains
 * an archaeology/diagnostic tool only — not part of `npm test`.
 *
 * Run: npx tsx scripts/test-youtube-v401.ts [videoId]
 */

// The async-storage shim (the repo's standard Node harness dance).
const asStore = new Map<string, string>();
const asShim = {
  getItem: async (k: string) => asStore.get(k) ?? null,
  setItem: async (k: string, v: string) => asStore.set(k, v),
  removeItem: async (k: string) => asStore.delete(k),
};
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asShim,
} as unknown as (typeof require.cache)[string];

import {
  extractYouTubeStream,
  getYoutubeLaneDiagnostics,
} from '../src/providers/arabic/ytLegacy';

const probe = async (url: string): Promise<string> => {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Range: 'bytes=0-2047',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(20_000),
    });
    const bytes = res.status === 206 || res.status === 200
      ? (await res.arrayBuffer()).byteLength
      : 0;
    return `HTTP ${res.status} (${bytes}B) ${res.headers.get('content-type') ?? ''}`;
  } catch (e) {
    return `threw: ${e instanceof Error ? e.message : e}`;
  }
};

async function main(): Promise<void> {
  const cases: Array<{ id: string; label: string; mustPlay: boolean }> = [
    { id: 'dQw4w9WgXcQ', label: 'unrestricted reference video', mustPlay: true },
    { id: 'pCUJqqLxDzQ', label: 'ورود في تربة مالحة — الحلقة ١ (GVS-flagged class)', mustPlay: false },
    ...(process.argv[2] ? [{ id: process.argv[2], label: 'requested id', mustPlay: true }] : []),
  ];
  let failures = 0;
  for (const c of cases) {
    console.log(`\n■ ${c.label} (${c.id})`);
    const t0 = Date.now();
    const stream = await extractYouTubeStream(c.id);
    const dt = Date.now() - t0;
    const lanes = getYoutubeLaneDiagnostics();
    console.log(`  ${dt}ms → hls=${!!stream?.hlsUrl} rungs=${stream?.formats?.length ?? 0}`);
    console.log(
      `  battery: ${lanes.battery ?? '-'} | watch: ${lanes.watch ?? '-'} | mint: ${lanes.mint ?? '-'}`,
    );
    if (!stream) {
      console.log(
        c.mustPlay
          ? '  ✗ FAIL: no stream from any lane'
          : '  (refused from this IP — the phone network is the mint lane\'s audience)',
      );
      if (c.mustPlay) failures += 1;
      continue;
    }
    for (const rung of stream.formats ?? []) {
      console.log(`  rung ${rung.itag} ${rung.quality}p`);
    }
    // The lowest rung must serve real bytes (the muxed ladder the player
    // starts on; the HLS master, when present, is probed too).
    const lowest = stream.formats?.[0];
    if (lowest) {
      const verdict = await probe(lowest.url);
      console.log(`  probe (lowest rung): ${verdict}`);
      if (c.mustPlay && !/HTTP (206|200)/.test(verdict)) failures += 1;
    }
    if (stream.hlsUrl) {
      const verdict = await probe(stream.hlsUrl);
      console.log(`  probe (hls master): ${verdict}`);
      if (c.mustPlay && !/HTTP (206|200)/.test(verdict)) failures += 1;
    }
  }
  if (failures) {
    console.log(`\n${failures} FAILURE(S)`);
    process.exit(1);
  }
  console.log('\nPASS — the v4.1.0 lane chain fetches and plays.');
}
void main();

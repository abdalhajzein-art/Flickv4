/**
 * v4.7.0 OFFLINE REGRESSION — the polish & honesty gate.
 *
 * The field report this gate pins (2026-12-15):
 *
 *   «التطبيق احيانا اشعر بارتباكاته و احيانا كراش عند انشاء غرفة او
 *    تشغيل فيديو معين بداخلها… احيانا بطء جلب محتويات تبويب يوتيوب و
 *    تبويب التلفزيون… لا يتماشى مع بطء شبكة الانترنت لدي… حالات الـ
 *    pip… اساليب التزامن مع الضيف لا ادري ان انت مضبوطة بصدق او لا
 *    خصوصا لو انا والضيف نتحكم بنفس الوقت… لو شغلت فلم من احد
 *    السيرفرات لا يتم التحميل للامام بل يحمل بقدر المشاهدة»
 *
 * Every fix in the v4.7.0 pass has a row here:
 *   1. THE CUSHION LAW — maxBufferMs = min×4 (5-min cap) + a 10 s
 *      back-buffer, so pausing genuinely loads ahead (the YouTube-style
 *      cushion) while the live cache law survives untouched.
 *   2. THE RENDER-CRASH FIREWALL — the app ships an ErrorBoundary (it
 *      shipped with none: any render throw killed the process).
 *   3. THE ETAG POLL — the 1 Hz room poll sends If-None-Match and honors
 *      304 (an idle room stops re-downloading tens of KB every second).
 *   4. THE SERVER TIMELINE — clocks are written with {'.sv':'timestamp'}
 *      and every reader converts through the measured skew, so two
 *      devices with different clocks stay honest about "now".
 *   5. THE CONTROL-SEEK CLOBBER FIX — a granted guest's seek arms the
 *      host's playhead exactly like a local seek, so the host's next
 *      heartbeat can no longer yank the room backward.
 *   6. THE YOUTUBE PROGRESSIVE RACE — the first lane to yield a stream
 *      starts playback; the deep merge keeps deepening the failover
 *      cache, and one fresh re-resolve answers a burned list.
 *   7. THE KIOSK COOLDOWN — a failed trending kiosk poisons the attempt
 *      for 30 minutes (the serial wait was the tab's slowest chunk).
 *   8. STALE-WHILE-REVALIDATE — an expired-but-recent live index serves
 *      instantly while the network refresh continues in the background.
 *   9. THE POSTPONED SWEEPER + its cheap shallow pre-probe.
 *
 * Run: npm test
 */

// The repo's standard Node harness dance: AsyncStorage must be shimmed
// BEFORE any provider module (http.ts) is required.
const asStore = new Map<string, string>();
const asShim = {
  getItem: async (k: string) => asStore.get(k) ?? null,
  setItem: async (k: string, v: string) => void asStore.set(k, v),
  removeItem: async (k: string) => void asStore.delete(k),
};
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asShim,
} as unknown as (typeof require.cache)[string];

// protocol.ts → i18n → react-native. RN's Flow-typed index.js cannot be
// loaded by Node/esbuild; the property-multiplying stub keeps the import
// graph loadable (same trick as scripts/test-room-v330.ts).
const rnPath = require.resolve('react-native');
require.cache[rnPath] = {
  id: rnPath,
  filename: rnPath,
  loaded: true,
  exports: new Proxy(
    {},
    {
      get: () => () => ({
        addEventListener: () => ({ remove: () => {} }),
        removeEventListener: () => {},
      }),
    },
  ),
} as unknown as (typeof require.cache)[string];

import { readFileSync } from 'node:fs';
// App modules load through RUNTIME require() — the require.cache stubs
// above must be in place first (the same order every suite in this repo
// uses; a static import would let the bundler parse react-native's
// Flow-typed entry before the stub exists).
const { predictedHostTime } = require('../src/party/protocol');
const { FirebasePartyClient } = require('../src/party/FirebasePartyClient');
const { mergeNativeStreams } = require('../src/providers/arabic/youtubeNative');
const { toAndroidBufferConfig } = require('../src/utils/playerBufferConfig');
type NativeYoutubeStream = {
  url: string;
  type: 'hls' | 'mp4';
  quality: number;
  via: 'newpipe' | 'invidious' | 'piped' | 'pot-server' | 'innertube' | 'on-device-mint';
  headers?: Record<string, string>;
};

let checks = 0;
let failures = 0;
const ok = (label: string, cond: boolean): void => {
  checks += 1;
  if (!cond) failures += 1;
  console.log(`${cond ? '✓' : '✗'} ${label}`);
};
const read = (p: string): string =>
  readFileSync(require('path').join(__dirname, '..', p), 'utf8');

const stream = (
  url: string,
  via: NativeYoutubeStream['via'],
): NativeYoutubeStream => ({
  url,
  type: 'mp4',
  quality: 720,
  via,
});

async function main(): Promise<void> {
  // ------------------------------------------------ 1. the cushion law
  console.log('\n1) THE CUSHION LAW — pause → genuinely loads ahead');
  {
    const vod = toAndroidBufferConfig(30);
    ok(
      'VOD maxBufferMs = min×4 (a 60 s cushion on the 30 s setting… wait, 30 s → 120 s)',
      vod.maxBufferMs === 120_000,
    );
    ok(
      'VOD keeps a 10 s BACK buffer (quick rewinds stop re-hitting the CDN)',
      vod.backBufferDurationMs === 10_000,
    );
    ok('VOD keeps the 200 MB disk cache', vod.cacheSizeMB === 200);
    ok(
      'the 600 s setting caps the cushion at 5 minutes (RAM stays bounded)',
      toAndroidBufferConfig(600).maxBufferMs === 300_000,
    );
    ok(
      'the 10 s setting keeps the 50 s floor',
      toAndroidBufferConfig(10).maxBufferMs === 50_000,
    );
    const live = toAndroidBufferConfig(30, true);
    ok(
      'LIVE strips the disk cache (the frozen-broadcast law survives)',
      live.cacheSizeMB === 0,
    );
    ok(
      'the load-control equality law survives (live numbers == VOD numbers)',
      live.minBufferMs === vod.minBufferMs &&
        live.maxBufferMs === vod.maxBufferMs &&
        live.bufferForPlaybackMs === vod.bufferForPlaybackMs &&
        live.bufferForPlaybackAfterRebufferMs === vod.bufferForPlaybackAfterRebufferMs &&
        live.backBufferDurationMs === vod.backBufferDurationMs,
    );
  }

  // -------------------------------------- 2. the render-crash firewall
  console.log('\n2) THE RENDER-CRASH FIREWALL — no more process-killing throws');
  {
    const app = read('App.tsx');
    const boundary = read('src/components/AppErrorBoundary.tsx');
    ok('App wraps the tree in <AppErrorBoundary>', app.includes('<AppErrorBoundary>'));
    ok(
      'the boundary lives INSIDE the providers (rooms/downloads survive)',
      app.indexOf('<AppErrorBoundary>') > app.indexOf('<WatchPartyProvider>'),
    );
    ok(
      'the boundary catches (getDerivedStateFromError + componentDidCatch)',
      boundary.includes('getDerivedStateFromError') &&
        boundary.includes('componentDidCatch'),
    );
    ok(
      'the boundary keeps a bounded on-device crash log',
      boundary.includes('appendCrashLog') && boundary.includes('CRASH_LOG_MAX'),
    );
    ok(
      'the recovery card speaks Arabic (the app\'s original voice)',
      boundary.includes("t('app.crashTitle')") &&
        read('src/i18n/index.tsx').includes("'app.crashTitle'"),
    );
  }

  // --------------------------------------------------- 3. the ETag poll
  console.log('\n3) THE ETAG POLL — an idle room costs one tiny round trip');
  {
    const client = new FirebasePartyClient('https://test-project.firebaseio.com');
    const now = Date.now();
    const member = (id: string, role: 'host' | 'guest') => ({
      displayName: id,
      kind: 'player',
      role,
      canControl: role === 'host',
      buffering: false,
      joinedAt: now - 60_000,
      lastSeen: now,
    });
    const snapshot = {
      meta: { name: 'سينما الجمعة', createdAt: now - 120_000 },
      hostId: 'host',
      content: { tmdbId: 1, mediaType: 'movie', title: 'فيلم' },
      clock: { positionSeconds: 300, paused: false, updatedAt: now - 1_000 },
      members: {
        host: member('host', 'host'),
        me: member('me', 'guest'),
      },
    };
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const originalFetch = globalThis.fetch;
    let n = 0;
    globalThis.fetch = (async (url: unknown, init?: { headers?: Record<string, string> }) => {
      n += 1;
      calls.push({ url: String(url), headers: init?.headers ?? {} });
      if (n === 1) {
        return {
          ok: true,
          status: 200,
          url: String(url),
          headers: { get: (k: string) => (k.toLowerCase() === 'etag' ? 'ETAG-1' : null) },
          text: async () => JSON.stringify(snapshot),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 304,
        url: String(url),
        headers: { get: (k: string) => (k.toLowerCase() === 'etag' ? 'ETAG-1' : null) },
        text: async () => '',
      } as unknown as Response;
    }) as typeof fetch;

    const inner = client as unknown as {
      code: string | null;
      memberId: string | null;
      stopped: boolean;
      roomEtag: string | null;
      lastSnapshot: unknown;
      poll: () => Promise<void>;
    };
    inner.code = 'ROOMKEY';
    inner.memberId = 'me';
    inner.stopped = false;
    await inner.poll();
    ok(
      'the first poll asks for an ETag (X-Firebase-ETag: true)',
      calls[0]?.headers['X-Firebase-ETag'] === 'true',
    );
    ok('the first poll stored the ETag', inner.roomEtag === 'ETAG-1');
    ok('the first poll parsed the snapshot', inner.lastSnapshot != null);
    await inner.poll();
    ok(
      'the second poll is CONDITIONAL (If-None-Match carries the ETag)',
      calls[1]?.headers['If-None-Match'] === 'ETAG-1',
    );
    ok(
      'a 304 keeps the last snapshot (no re-parse, no churn)',
      inner.lastSnapshot != null,
    );
    ok(
      'a 304 never downloads a body (the room poll is free while idle)',
      calls.length === 2,
    );
    globalThis.fetch = originalFetch;
    (client as unknown as { disconnect: () => void }).disconnect();
  }

  // -------------------------------------------- 4. the server timeline
  console.log('\n4) THE SERVER TIMELINE — clocks no longer trust any handset');
  {
    const src = read('src/party/FirebasePartyClient.ts');
    ok(
      "clocks ride the server's timestamp on the wire ({'.sv':'timestamp'})",
      src.includes("updatedAt: { '.sv': 'timestamp' } as unknown as number"),
    );
    ok(
      'the local mirror survives for bigMove + the away-host extrapolation',
      src.includes('this.lastClockWrite = clock;'),
    );
    ok(
      'an unresolved server-timestamp clock never leaks NaN into a reader (buildRoom sanitizes)',
      src.includes('typeof snap.clock.updatedAt === \'number\'') ||
        src.includes('typeof snap.clock.updatedAt === "number"'),
    );
    // Skew measurement — REAL client, synthetic echoes.
    const client = new FirebasePartyClient('https://test-project.firebaseio.com');
    const inner = client as unknown as {
      code: string | null;
      memberId: string | null;
      stopped: boolean;
      lastPresenceWriteAt: number;
      serverSkewMs: number;
      skewConfident: boolean;
      handleSnapshot: (snap: unknown) => void;
      getServerSkewMs: () => number;
    };
    inner.code = 'ROOMKEY';
    inner.memberId = 'me';
    inner.stopped = false;
    const now = Date.now();
    const snap = (serverLastSeen: number, clockAt: number) => ({
      meta: { name: 'r', createdAt: clockAt - 60_000 },
      hostId: 'host',
      content: { tmdbId: 1, mediaType: 'movie', title: 't' },
      clock: { positionSeconds: 0, paused: true, updatedAt: clockAt },
      members: {
        host: { displayName: 'h', kind: 'player', role: 'host', canControl: true, buffering: false, joinedAt: clockAt, lastSeen: now },
        me: { displayName: 'm', kind: 'player', role: 'guest', canControl: false, buffering: false, joinedAt: clockAt, lastSeen: serverLastSeen },
      },
    });
    // Device clock 10 s BEHIND the server: the same real instant reads
    // 10 s earlier locally than the server's stamp of it.
    inner.lastPresenceWriteAt = now;
    inner.handleSnapshot(snap(now + 10_000, now));
    ok(
      'the first presence echo measures the raw skew (+10 s)',
      inner.getServerSkewMs() === 10_000,
    );
    // A second echo EMA-smooths toward the new sample (0.7/0.3).
    inner.lastPresenceWriteAt = now - 1_000;
    inner.handleSnapshot(snap(now + 8_000, now + 1));
    ok(
      'later echoes EMA-smooth the skew',
      inner.getServerSkewMs() === Math.round(10_000 * 0.7 + 9_000 * 0.3),
    );
    // The honest reading: predictedHostTime with the corrected "now".
    const clock = { positionSeconds: 100, paused: false, updatedAt: now };
    const deviceNow = now + 5_000; // 5 s after the write, per this device
    const predictedNaive = predictedHostTime(clock, deviceNow);
    const predictedHonest = predictedHostTime(
      clock,
      deviceNow + inner.getServerSkewMs(),
    );
    ok(
      'skew-corrected prediction erases the handset drift (naive = honest − skew/1000)',
      Math.abs(
        predictedNaive - (predictedHonest - inner.getServerSkewMs() / 1000),
      ) < 0.001,
    );
    (client as unknown as { disconnect: () => void }).disconnect();
  }

  // -------------------------------------- 5. the control-seek clobber fix
  console.log('\n5) THE CONTROL-SEEK CLOBBER FIX — simultaneous control is honest');
  {
    const pc = read('src/components/player/PlayerCore.tsx');
    ok(
      "the host's control-seek ARMS the playhead like a local seek (armUserSeek)",
      /msg\.action === 'seek'[\s\S]{0,900}armUserSeek\(target\)/.test(pc),
    );
    ok(
      'the control-seek echoes the SAME target it armed',
      /armUserSeek\(target\);\s*\n\s*sendParty\(\{ type: 'seek', positionSeconds: target \}\)/.test(
        pc,
      ),
    );
    ok(
      'the bare-seek regression is gone (no more seekTo(msg.positionSeconds) + stale heartbeat)',
      !pc.includes('seekTo(msg.positionSeconds);'),
    );
    ok(
      'the guest follow converts device time through the measured skew',
      pc.includes('Date.now() + getServerSkewMs()'),
    );
    ok(
      'RoomScreen resumes through the same server timeline',
      read('src/screens/RoomScreen.tsx').includes('Date.now() + getServerSkewMs()'),
    );
  }

  // ------------------------- 6. the YouTube progressive race + one re-resolve
  console.log('\n6) YOUTUBE — first lane wins; one fresh re-resolve before despair');
  {
    const src = read('src/providers/arabic/youtubeNative.ts');
    ok(
      'the race resolves on the FIRST lane that yields (progressive law)',
      src.includes('PROGRESSIVE RESOLUTION') && src.includes('settled = true;'),
    );
    ok(
      'the deep merge still deepens the module cache in the background',
      src.includes('mergeNativeStreams') && src.includes('cache.set(id, { streams: merged, at: Date.now() })'),
    );
    // The pure merge law itself.
    const np = [stream('https://a/1', 'newpipe'), stream('https://a/2', 'newpipe')];
    const inv = stream('https://b/1', 'invidious');
    const dup = stream('https://a/1', 'piped');
    const merged = mergeNativeStreams([np, inv, dup, null]);
    ok(
      'the merge preserves lane priority (newpipe first, fleet after)',
      merged[0]?.url === 'https://a/1' && merged[2]?.url === 'https://b/1',
    );
    ok(
      'the merge de-duplicates by URL across lanes',
      merged.length === 3 && !merged.some((s, i) => merged.indexOf(s) !== i),
    );
    ok(
      'the merge drops non-http and null entries',
      mergeNativeStreams([null, [stream('file://x', 'newpipe')]]).length === 0,
    );
    const pc = read('src/components/player/PlayerCore.tsx');
    ok(
      'a burned YouTube list gets ONE fresh re-resolve (cache cleared, lanes re-raced)',
      pc.includes('youtubeReResolvedRef') && pc.includes('clearYoutubeNativeCache()'),
    );
    ok(
      'the re-resolve is one-shot per videoId (no resolve loop)',
      /youtubeReResolvedRef\.current = false;/.test(pc) &&
        /!youtubeReResolvedRef\.current/.test(pc),
    );
  }

  // ------------------------------------------------- 7. the kiosk cooldown
  console.log('\n7) THE KIOSK COOLDOWN — the gated trending feed stops taxing the tab');
  {
    const src = read('src/providers/arabic/youtubeDiscover.ts');
    ok(
      'a failed kiosk poisons the attempt for 30 minutes',
      src.includes('KIOSK_COOLDOWN_MS = 30 * 60 * 1000') &&
        src.includes('kioskGatedUntil = Date.now() + KIOSK_COOLDOWN_MS'),
    );
    ok(
      'the gate skips the attempt inside the cooldown window',
      src.includes('Date.now() >= kioskGatedUntil'),
    );
    ok(
      'the kiosk leash stays short (2.5 s, never a stall)',
      src.includes('Math.min(timeoutMs, 2_500)'),
    );
  }

  // -------------------------------------- 8. stale-while-revalidate (TV)
  console.log('\n8) STALE-WHILE-REVALIDATE — the TV tab paints what it already has');
  {
    const src = read('src/services/LiveTVService.ts');
    ok(
      'the SWR grace is 3 days (a recent expired list serves instantly)',
      src.includes('STALE_SERVE_MS = 3 * 24 * 60 * 60 * 1000'),
    );
    ok(
      'a served-stale country kicks the guarded background refresh',
      src.includes('refreshCountryInBackground') &&
        src.includes('void refreshCountryInBackground(country);'),
    );
    ok(
      'the global index follows the same law',
      src.includes('refreshGlobalInBackground') &&
        src.includes('void refreshGlobalInBackground();'),
    );
    ok(
      'beyond the grace the honest network-first path remains',
      src.includes('Date.now() - staleAt < STALE_SERVE_MS'),
    );
  }

  // ---------------------------------------------- 9. the postponed sweeper
  console.log('\n9) THE POSTPONED SWEEPER — the janitor waits for the first play');
  {
    const src = read('src/party/FirebasePartyClient.ts');
    ok(
      'the sweep is postponed 30 s after connect',
      src.includes('SWEEP_DELAY_MS = 30_000') && src.includes('this.scheduleSweep();'),
    );
    ok(
      'the sweep deep-fetches only after a cheap shallow probe',
      src.includes("'GET',\n        'parties?shallow=true',") ||
        src.includes("parties?shallow=true"),
    );
    ok(
      'an empty database answers the shallow probe and skips the tree fetch',
      src.includes('if (!shallow || !Object.keys(shallow).length) return;'),
    );
  }

  // ------------------------------------------------ 10. the chip + recovery
  console.log('\n10) THE HONEST SLOW-SOURCE CHIP + the suite chain');
  {
    const pc = read('src/components/player/PlayerCore.tsx');
    ok(
      'the fill-rate measurement exists (EMA over playableDuration ticks)',
      pc.includes('fillRateRef') && pc.includes('fill.ema < 1.05'),
    );
    ok(
      'the chip requires ≥20 samples and a playing, non-live stream',
      pc.includes('fill.samples >= 20') && pc.includes('!isLiveIdentityRef.current'),
    );
    ok(
      'the chip offers the next server when one exists (one-tap switch)',
      pc.includes('slowSourceAlt') &&
        pc.includes('engineServers.find((g) => !g.active)'),
    );
    ok(
      'the i18n carries the chip (ar + en)',
      read('src/i18n/index.tsx').includes("'pc.slowSource'"),
    );
    ok(
      'this suite is in the npm test chain',
      read('package.json').includes('test-polish-v470.ts'),
    );
  }

  console.log(
    `\n${checks - failures}/${checks} checks passed` +
      (failures ? ` — ${failures} FAILING` : ''),
  );
  if (failures) process.exit(1);
}

void main();

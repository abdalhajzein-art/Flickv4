/**
 * v4.7.2 REGRESSION SUITE — the room clock carry-over + the honest start
 * («بيوصل الفيديو لكن ما بيبدأ» / «حلقة جديدة تبدأ من حيث توقفت
 * السابقة» / «اقتراحات يوتيوب تشتغل أول مرة بس»).
 *
 * Root cause (traced in FirebasePartyClient.ts): an 'episode'/'content'
 * switch parks the room clock at 0, but the OUTGOING player stays mounted
 * until the content echo comes back (poll latency + network RTT) — and its
 * 2 s heartbeats keep writing the OLD episode's position OVER the parked
 * clock. The next PlayerCore mount then inherited the stale number:
 *   • the new episode started where the old one was, or
 *   • past its end entirely — the video loaded, the first frame showed,
 *     and the playhead never moved («بيوصل الفيديو لكن ما بيبدأ»).
 * The away-host extrapolation made it worse: it read `lastClockWrite`
 * (still the old episode's PLAYING clock — the park went through
 * patchRoom, not writeClock) and resurrected the old position during the
 * resolution window.
 *
 * The fix has three layers; this suite pins each on the REAL code:
 *
 *   1. BEHAVIORAL — the actual FirebasePartyClient: an episode/content
 *      park updates lastClockWrite (paused ⇒ nothing extrapolates) and
 *      heartbeats within 2.5 s of a park (the outgoing player's zombie
 *      beats) are DROPPED; real beats land again once the muzzle expires.
 *   2. RoomScreen's episode drawer resets the local player IMMEDIATELY
 *      (the outgoing player unmounts in the same commit — its beats stop
 *      at the source; the content echo re-runs resetPlayback harmlessly).
 *   3. PlayerCore clamps EVERY resume/join target to the loaded media:
 *      a foreign clock never seeks this video past its own end — the
 *      mount-time resume, the guest join-sync and the guest clock-follow
 *      all obey the law. Plus: a PAUSED player never flags buffering (the
 *      waiting-for-guests deadlock).
 *   4. The room picker's YouTube suggestions RESTORE after a typed-then-
 *      emptied search and a failed/empty feed is RETRYABLE (the
 *      «بتشتغل بس أول مرة بعدها بتعذر» report).
 *
 * Run: npx tsx scripts/test-clock-v472.ts
 */

import fs from 'node:fs';
import path from 'node:path';

// The repo's standard Node harness dance (see test-live-tv-v460.ts):
// protocol.ts → i18n → react-native. RN's Flow-typed index.js cannot be
// loaded by Node, so the module is shimmed BEFORE the real client is
// required.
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

const { FirebasePartyClient } = require('../src/party/FirebasePartyClient');

const read = (rel: string): string =>
  fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

let checks = 0;
let failures = 0;
const ok = (label: string, pass: boolean) => {
  checks += 1;
  if (pass) {
    console.log(`PASS | ${label}`);
  } else {
    failures += 1;
    console.log(`  ✗ ${label}`);
  }
};

const main = async (): Promise<void> => {
  // ───────────────────────────────────────────────────────────────────
  console.log(
    '\n[1] THE ZOMBIE-BEAT MUZZLE — the real FirebasePartyClient, stubbed wire',
  );

  // Controllable clock so the 2.5 s muzzle can be expired deterministically.
  const realNow = Date.now.bind(Date);
  let nowOverride: number | null = null;
  Date.now = () => (nowOverride != null ? nowOverride : realNow());

  const client = new FirebasePartyClient('https://example.invalid');
  const anyClient = client as unknown as {
    code: string | null;
    memberId: string | null;
    isHost: boolean;
    lastClockWrite: { positionSeconds: number; paused: boolean } | null;
    clockParkedAt: number;
    patchRoom: (u: Record<string, unknown>) => Promise<void>;
    handleSend: (msg: Record<string, unknown>) => Promise<void>;
  };
  anyClient.code = 'TEST';
  anyClient.memberId = 'host1';
  anyClient.isHost = true;
  const clockPatches: { positionSeconds: number; paused: boolean }[] = [];
  anyClient.patchRoom = async (u) => {
    const clock = u.clock as
      | { positionSeconds: number; paused: boolean }
      | undefined;
    if (clock) clockPatches.push(clock);
  };

  // A healthy old-episode heartbeat: position 1200 s, playing — it lands.
  await anyClient.handleSend({
    type: 'heartbeat',
    positionSeconds: 1200,
    paused: false,
  });
  ok(
    'pre-switch heartbeat lands on the wire',
    clockPatches.length === 1 && clockPatches[0].positionSeconds === 1200,
  );
  ok(
    'pre-switch heartbeat is the local clock mirror',
    anyClient.lastClockWrite?.positionSeconds === 1200 &&
      anyClient.lastClockWrite?.paused === false,
  );

  // The episode switch: the park must land at 0/paused on the WIRE…
  await anyClient.handleSend({ type: 'episode', season: 1, episode: 2 });
  const parkPatch = clockPatches[clockPatches.length - 1];
  ok(
    "episode switch parks the room's clock at 0 (paused)",
    parkPatch.positionSeconds === 0 && parkPatch.paused === true,
  );
  // …AND in the LOCAL mirror (the extrapolation reads this — a parked clock
  // is paused by definition, so nothing resurrects the old position).
  ok(
    'episode switch parks the LOCAL lastClockWrite mirror (paused)',
    anyClient.lastClockWrite?.positionSeconds === 0 &&
      anyClient.lastClockWrite?.paused === true,
  );

  // The outgoing player's zombie beats during the echo window: DROPPED.
  const patchesBefore = clockPatches.length;
  await anyClient.handleSend({
    type: 'heartbeat',
    positionSeconds: 1204,
    paused: false,
  });
  ok(
    'zombie heartbeat inside the 2.5 s muzzle writes NOTHING',
    clockPatches.length === patchesBefore,
  );
  ok(
    'the zombie beat cannot touch the parked mirror',
    anyClient.lastClockWrite?.positionSeconds === 0 &&
      anyClient.lastClockWrite?.paused === true,
  );

  // The muzzle expires: the NEW player's real beats land again.
  nowOverride = (anyClient.clockParkedAt ?? 0) + 3_000;
  await anyClient.handleSend({
    type: 'heartbeat',
    positionSeconds: 3,
    paused: false,
  });
  ok(
    'a real heartbeat lands once the muzzle expired',
    clockPatches.length === patchesBefore + 1 &&
      clockPatches[clockPatches.length - 1].positionSeconds === 3,
  );

  // The content picker's switch carries the SAME park law.
  await anyClient.handleSend({
    type: 'content',
    content: {
      mediaType: 'movie',
      tmdbId: 42,
      title: 'Another movie',
      posterPath: null,
    },
  });
  ok(
    "content switch parks the room's clock at 0 (paused)",
    anyClient.lastClockWrite?.positionSeconds === 0 &&
      anyClient.lastClockWrite?.paused === true,
  );
  const parkedBefore = clockPatches.length;
  await anyClient.handleSend({
    type: 'heartbeat',
    positionSeconds: 3,
    paused: false,
  });
  ok(
    'the content-switch muzzle drops its zombie beats too',
    clockPatches.length === parkedBefore,
  );
  Date.now = realNow;

  // ───────────────────────────────────────────────────────────────────
  console.log('\n[2] THE ROOM DRAWER — the old player unmounts IMMEDIATELY');

  const roomSrc = read('src/screens/RoomScreen.tsx');
  const drawer = roomSrc.slice(
    roomSrc.indexOf('const handleSelectEpisode'),
    roomSrc.indexOf('const handleSelectEpisode') + 1_500,
  );
  ok(
    "the room's episode drawer resets playback BEFORE sending the switch",
    drawer.includes('resetPlayback();') &&
      drawer.indexOf('resetPlayback();') <
        drawer.indexOf("sendParty({ type: 'episode'"),
  );

  // ───────────────────────────────────────────────────────────────────
  console.log('\n[3] THE STALE-TARGET CLAMP — PlayerCore obeys the media');

  const core = read('src/components/player/PlayerCore.tsx');
  ok(
    'mount-time resume: a target past the tail starts over, one near it clamps',
    core.includes(
      'resumeFrom > (e.duration ?? 0) + 5 ? 0 : Math.min(resumeFrom, tail)',
    ),
  );
  ok(
    'guest join-sync: the pending target clamps to the loaded duration',
    core.includes('Math.min(pending, Math.max(0, dur - 2))'),
  );
  ok(
    'guest clock-follow: the live target clamps to the loaded duration',
    core.includes('Math.min(target, Math.max(0, dur - 2))'),
  );
  ok(
    'a PAUSED player never flags buffering (the waiting-for-guests deadlock)',
    core.includes('if (pausedRef.current && e.isBuffering)'),
  );

  // ───────────────────────────────────────────────────────────────────
  console.log('\n[4] THE PICKER — suggestions restore + retry');

  const picker = read('src/components/party/RoomContentPicker.tsx');
  ok(
    'the loaded trending rows are kept for the restore',
    picker.includes('trendingRowsRef'),
  );
  ok(
    'an emptied query RESTORES the suggestion feed (no dead failure state)',
    picker.includes('setVideos(trendingRowsRef.current)'),
  );
  ok(
    'a failed/empty suggestion feed is retryable (one tap re-arms the fetch)',
    picker.includes('!ytHasQuery && trendingLoaded && !videos.length') &&
      picker
        .slice(picker.indexOf('!ytHasQuery && trendingLoaded && !videos.length'))
        .includes('setTrendingLoaded(false)'),
  );
  ok(
    "i18n carries the picker's retry label (ar + en)",
    read('src/i18n/index.tsx').includes("'yt.retry'"),
  );

  console.log(
    `\n${checks - failures}/${checks} checks passed` +
      (failures ? ` — ${failures} FAILING` : ''),
  );
  if (failures) process.exit(1);
};

void main().catch((e) => {
  console.error('SUITE CRASHED:', e);
  process.exit(1);
});

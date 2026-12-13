/**
 * v3.3.0 REGRESSION SUITE — the watch-party NEW-EPISODE position reset.
 *
 * The reported room bug: «لو شغلت حلقة جديدة بتبدأ الجديدة من نفس نقطة
 * الوومن الواصلة اله الحلقة يلي قبلها» — every new episode started at the
 * previous episode's position.
 *
 * Root cause (traced in RoomScreen.tsx): `playerResumeFrom` is
 * `Math.max(resumeRef.current, predictedHostTime(clock))`. The protocol
 * already parks the room clock at 0 on an episode/title switch (the
 * 'episode'/'content' handlers in FirebasePartyClient), but
 * `resumeRef` — the position carrier for link FAILOVER — survived every
 * reset, so the FIRST mount of the new episode inherited the old
 * episode's position exactly. v3.3.0 resets resumeRef inside
 * resetPlayback (which applyContent calls on every episode change);
 * only link failover re-populates it (tryNextLink).
 *
 * This suite pins the two protocol invariants the fix depends on, on
 * the REAL client code (no mocks of engine logic):
 *
 *   1. An 'episode' message patches the room clock to position 0 —
 *      host-side, through the real dispatch (rtdb seam captured).
 *   2. predictedHostTime semantics: a PARKED (paused) clock at 0
 *      yields 0 (never extrapolates), a paused clock at 25 yields 25,
 *      a playing clock extrapolates by wall time.
 *   3. The RoomScreen source carries the resumeRef reset in
 *      resetPlayback — the one-line fix itself (grep-pinned so a
 *      regression can't slip back in silently).
 *
 * Run: npx tsx scripts/test-room-v330.ts
 */

import { readFileSync } from 'node:fs';

/* --------------------------- react-native stub (the i18n chain)
 * FirebasePartyClient → @/src/i18n → react-native. RN's Flow-typed
 * index.js cannot run under Node/esbuild; a property-multiplying stub
 * pre-seeded in require.cache keeps the import graph loadable —
 * identical trick to the AsyncStorage shims in the other suites. */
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

const {
  predictedHostTime,
} = require('../src/party/protocol');
const {
  FirebasePartyClient,
} = require('../src/party/FirebasePartyClient');

let failed = 0;
let passed = 0;
const expect = (label: string, got: unknown, want: unknown) => {
  const ok = got === want;
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${label} => ${String(got)} (want ${String(want)})`);
};

async function main(): Promise<void> {
  /* ------------------------------------------- 1. episode → clock parked at 0 */
  console.log('\n--- 1. EPISODE SWITCH PARKS THE ROOM CLOCK AT 0 ---');
  const client = new FirebasePartyClient(
    'https://test-project.firebaseio.com',
  ) as unknown as {
    code: string | null;
    memberId: string | null;
    isHost: boolean;
    rtdb: (
      method: string,
      path: string,
      body?: unknown,
    ) => Promise<unknown>;
    send: (msg: unknown) => void;
  };
  const patches: { path: string; body: Record<string, unknown> }[] = [];
  client.rtdb = async (method, path, body) => {
    if (method === 'PATCH') {
      patches.push({ path, body: body as Record<string, unknown> });
    }
    return null;
  };
  client.code = 'TESTROOM';
  client.memberId = 'member-1';
  client.isHost = true;
  client.send({ type: 'episode', season: 1, episode: 10 });
  await new Promise((r) => setTimeout(r, 50));
  const episodePatch = patches.find((p) => 'clock' in p.body);
  expect('episode switch wrote a patch', !!episodePatch, true);
  const clock = episodePatch?.body.clock as
    | { positionSeconds: number; paused: boolean }
    | undefined;
  expect('clock parked at position 0', clock?.positionSeconds, 0);
  expect('clock parked paused', clock?.paused, true);
  expect(
    'content/episode carried the new episode',
    (episodePatch?.body as Record<string, unknown>)['content/episode'],
    10,
  );
  expect('source cleared for re-resolution', (episodePatch?.body as Record<string, unknown>).source, null);

  /* ------------------------------------------- 2. predictedHostTime semantics */
  console.log('\n--- 2. predictedHostTime SEMANTICS ---');
  const t0 = Date.now();
  expect(
    'parked clock at 0 stays 0 (never extrapolates)',
    predictedHostTime({ positionSeconds: 0, paused: true, updatedAt: t0 - 120_000 }, t0),
    0,
  );
  expect(
    'parked clock at 25 stays 25',
    predictedHostTime({ positionSeconds: 25, paused: true, updatedAt: t0 - 120_000 }, t0),
    25,
  );
  expect(
    'playing clock extrapolates by wall time (120s → +120)',
    predictedHostTime({ positionSeconds: 100, paused: false, updatedAt: t0 - 120_000 }, t0),
    220,
  );

  /* ------------------------------------------- 3. the resumeRef reset (source) */
  console.log('\n--- 3. ROOMSCREEN resumeRef RESET (the fix itself) ---');
  const roomScreen = readFileSync(
    require.resolve('../src/screens/RoomScreen'),
    'utf8',
  );
  expect(
    'resetPlayback body zeroes resumeRef',
    /const resetPlayback = useCallback\(\(\) => \{[\s\S]{0,900}?resumeRef\.current = 0;/.test(
      roomScreen,
    ),
    true,
  );
  expect(
    'resumeRef declared exactly once',
    roomScreen.match(/const resumeRef = useRef/g)?.length ?? 0,
    1,
  );

  console.log(
    `\n${failed ? `${failed} FAILED` : 'ALL PASSED'} (${passed} checks)`,
  );
  process.exit(failed ? 1 : 0);
}

void main();

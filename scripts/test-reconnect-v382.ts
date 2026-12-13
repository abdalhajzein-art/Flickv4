/**
 * v3.8.2 offline regression — THE FAILOVER LAWS (src/providers/failover.ts).
 *
 * The field report: «الموجات ال ٣ ما عم يشتغلوا حتى لو وجدوا المحتوى…
 * حتى لو العمل اشتغل ما بينتقدم بيمشي او بيقلب السيرفر» — the walk burned
 * probe TIMEOUTS like deaths, flipped servers for stalls a fresh connection
 * answers, and a trickle rebuffer froze the player forever. Every law that
 * changes that behaviour has a row here:
 *
 *   1. reconnectDecision — same-link reconnect before any server flip.
 *   2. burnPlan / blindPickDue — definitive-only burning + the blind
 *      slow-network pick.
 *   3. rebufferTerminal — the continuous-rebuffer terminal.
 *   4. The walk SIMULATION — the full law sequence (stall → reconnect →
 *      re-stall → walk → corpses burned → tail probed), the exact order
 *      the PlayerScreen laws now execute.
 */

import {
  RECONNECT_CAP,
  REBUFFER_TERMINAL_SEC,
  blindPickDue,
  burnPlan,
  reconnectDecision,
  rebufferTerminal,
} from '../src/providers/failover';
import type { ProbeVerdict } from '../src/providers/linkHealth';

let failures = 0;
const check = (name: string, got: unknown, want: unknown): void => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures += 1;
  console.log(`${ok ? '✓' : '✗'} ${name}`);
  if (!ok) console.log(`    got  ${JSON.stringify(got)}\n    want ${JSON.stringify(want)}`);
};

// ── 1) reconnectDecision ────────────────────────────────────────────────
console.log('═══ 1) LAW 1 — the same-link reconnect decision ═══');

// A live link that stalled at playback: probe says alive → reconnect,
// NOT a server flip (the reported «بيقلب السيرفر» loop).
check(
  'stalled link, probe ALIVE → reconnect',
  reconnectDecision({ ok: true, reason: 'ok' }, 0),
  'reconnect',
);
// The slow-network signature: the probe itself timed out (unknown, not
// dead) → a fresh connection is still the right first answer.
check(
  'stalled link, probe TIMEOUT → reconnect',
  reconnectDecision({ ok: false, reason: 'timeout' }, 0),
  'reconnect',
);
// A definitive corpse (4xx/HTML) → the walk. No reconnect can revive it.
check(
  'stalled link, probe DEAD → walk',
  reconnectDecision({ ok: false, reason: 'dead' }, 0),
  'walk',
);
// The reconnect budget is spent (the fresh connection stalled the same
// way) → the walk takes over.
check(
  'stalled link, probe ALIVE but budget spent → walk',
  reconnectDecision({ ok: true, reason: 'ok' }, RECONNECT_CAP),
  'walk',
);
check('RECONNECT_CAP is exactly one', RECONNECT_CAP, 1);

// ── 2) burnPlan / blindPickDue ──────────────────────────────────────────
console.log('\n═══ 2) LAW 2 + 3 — definitive-only burning / blind pick ═══');

const v = (reason: ProbeVerdict['reason']): ProbeVerdict =>
  reason === 'ok' ? { ok: true, reason } : { ok: false, reason };

check(
  'two corpses + two timeouts → only the corpses burn',
  burnPlan([v('dead'), v('timeout'), v('dead'), v('timeout')]),
  { burn: [0, 2], allTimedOut: false },
);
check(
  'all four timeouts → nothing burns, blind pick due',
  burnPlan([v('timeout'), v('timeout'), v('timeout'), v('timeout')]),
  { burn: [], allTimedOut: true },
);
check(
  'all dead → everything burns, no blind pick',
  burnPlan([v('dead'), v('dead')]),
  { burn: [0, 1], allTimedOut: false },
);
check('empty round → no blind pick', blindPickDue([]), false);
check('all timeouts → blind pick', blindPickDue([v('timeout'), v('timeout')]), true);
check('any definitive → no blind pick', blindPickDue([v('timeout'), v('dead')]), false);

// ── 3) rebufferTerminal ─────────────────────────────────────────────────
console.log('\n═══ 3) LAW 4 — the continuous-rebuffer terminal ═══');

check('REBUFFER_TERMINAL_SEC is 30', REBUFFER_TERMINAL_SEC, 30);
// The trickle: 30s of continuous rebuffer over a frozen playhead.
check('trickle 30s frozen → terminal', rebufferTerminal(false, 30), true);
check('trickle 29s frozen → not yet', rebufferTerminal(false, 29), false);
// Ordinary breathing: the playhead moved at least once.
check('rebuffer with advancing playhead → never terminal', rebufferTerminal(true, 300), false);

// ── 4) the walk simulation ─────────────────────────────────────────────
console.log('\n═══ 4) the failover SIMULATION (the law sequence) ═══');

/**
 * Mirrors the PlayerScreen laws on a tiny state machine: the same
 * sequence the screen executes, one row per field scenario.
 */
interface SimLink { id: string; url: string }
const simulate = (
  links: SimLink[],
  verdictsFor: (url: string, round: number) => ProbeVerdict,
): { log: string[]; final: string } => {
  const log: string[] = [];
  const failed = new Set<string>();
  const retries = new Map<string, number>();
  let current = links[0];
  let round = 0;
  let guard = 0;

  while (guard++ < 12) {
    round += 1;
    const verdict = verdictsFor(current.url, round);
    const used = retries.get(current.id) ?? 0;
    const action = reconnectDecision(verdict, used);
    if (action === 'reconnect') {
      retries.set(current.id, used + 1);
      log.push(`reconnect:${current.id}`);
      continue;
    }
    // The walk (LAW 2 + LAW 3) over the remaining candidates.
    failed.add(current.id);
    log.push(`burn:${current.id}`);
    const remaining = links.filter((l) => !failed.has(l.id));
    if (!remaining.length) {
      log.push('rescue');
      return { log, final: 'rescue' };
    }
    const probed = remaining.slice(0, 4);
    const verdicts = probed.map((l) => verdictsFor(l.url, round));
    if (verdicts.some((x) => x.reason === 'ok')) {
      const winner = probed[verdicts.findIndex((x) => x.reason === 'ok')];
      current = winner;
      log.push(`play:${winner.id}`);
      return { log, final: `playing:${winner.id}` };
    }
    const { burn, allTimedOut } = burnPlan(verdicts);
    if (allTimedOut) {
      // LAW 3 — the blind slow-network pick.
      log.push(`blind:${probed[0].id}`);
      return { log, final: `blind-playing:${probed[0].id}` };
    }
    burn.forEach((idx) => failed.add(probed[idx].id));
    log.push(`burn:${probed.filter((_, i) => burn.includes(i)).map((l) => l.id).join('+')}`);
    const stillLeft = links.filter((l) => !failed.has(l.id));
    if (!stillLeft.length) {
      log.push('rescue');
      return { log, final: 'rescue' };
    }
    current = stillLeft[0];
  }
  return { log, final: 'loop-guard' };
};

// Scenario A — the field report's healthy chain: a stall on a LIVE link.
// Old behaviour: server flip immediately. New: one reconnect (the probe
// says alive), then — the link keeps stalling — the walk, and the OTHER
// link is a corpse too (this scenario's verdict fn), so the rescue ends it.
const a = simulate(
  [
    { id: 'myseed480', url: 'https://cdn.makeup/video.mp4' },
    { id: 'byse1080', url: 'https://byse/master.m3u8' },
  ],
  (url) => {
    if (url.includes('cdn.makeup')) {
      // Alive every time it's probed — the live link from the wire audit.
      return { ok: true, reason: 'ok' };
    }
    return { ok: false, reason: 'dead' };
  },
);
check(
  'A: live link stalls → reconnect once, then the walk (byse is a corpse here)',
  a,
  {
    log: ['reconnect:myseed480', 'burn:myseed480', 'burn:byse1080', 'rescue'],
    final: 'rescue',
  },
);
console.log(`    sequence: ${a.log.join(' → ')} (final: ${a.final})`);
check(
  'A: the live link got its reconnect BEFORE any burn',
  a.log[0],
  'reconnect:myseed480',
);

// Scenario B — the congested walk: every candidate's probe times out.
// Old behaviour: burn all → rescue → «لا مصادر». New: the blind pick.
const b = simulate(
  [
    { id: 'myseed480', url: 'https://cdn.makeup/video.mp4' },
    { id: 'byse1080', url: 'https://byse/master.m3u8' },
    { id: 'dmHls', url: 'https://dm/manifest.m3u8' },
  ],
  () => ({ ok: false, reason: 'timeout' }),
);
check(
  'B: all-timeout round → the blind pick, nothing burned',
  b,
  { log: ['reconnect:myseed480', 'burn:myseed480', 'blind:byse1080'], final: 'blind-playing:byse1080' },
);

// Scenario C — corpses among candidates: only the definitive ones burn.
const c = simulate(
  [
    { id: 'myseed480', url: 'https://cdn.makeup/video.mp4' },
    { id: 'vidmolyDead', url: 'https://vidmoly/dead' },
    { id: 'voeDead', url: 'https://voe/dead' },
    { id: 'up4fun502', url: 'https://up4fun/dead' },
    { id: 'dmAlive', url: 'https://dm/manifest.m3u8' },
  ],
  (url) => {
    if (url.includes('cdn.makeup')) return { ok: false, reason: 'dead' };
    if (url.includes('dm/manifest')) return { ok: true, reason: 'ok' };
    return { ok: false, reason: 'dead' };
  },
);
check(
  'C: corpse current link → walk; the live dm link plays immediately',
  c,
  {
    log: ['burn:myseed480', 'play:dmAlive'],
    final: 'playing:dmAlive',
  },
);

// Scenario D — the token death (v3.8.1's byse class): the current link's
// probe answers definitively dead → no reconnect, straight to the walk.
const d = simulate(
  [
    { id: 'byse1080', url: 'https://byse/expired.m3u8' },
    { id: 'myseed480', url: 'https://cdn.makeup/video.mp4' },
  ],
  (url) => {
    if (url.includes('byse')) return { ok: false, reason: 'dead' };
    return { ok: true, reason: 'ok' };
  },
);
check(
  'D: definitive corpse → no reconnect, straight to the walk',
  d.log[0],
  'burn:byse1080',
);
check('D: the stable link plays', d.final, 'playing:myseed480');

console.log(
  `\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURES`}`,
);
process.exit(failures === 0 ? 0 : 1);

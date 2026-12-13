/**
 * THE v3.8.2 FAILOVER LAWS — pure decision tables, no HTTP, no React.
 *
 * The field report (2026-12-13): «الموجات ال ٣ ما عم يشتغلوا حتى لو وجدو
 * المحتوى، لا يوتيوب ولا ديلي موشن ولا عرب سيد يعني حتى لو العمل اشتغل
 * ما بينتقدم بيمشي او بيقلب السيرفر» — the three waves find the content,
 * playback even starts, but the playhead never advances and the app either
 * limps or flips the server over and over.
 *
 * The live wire audit (scripts/diag-waves-v382.ts, run the same day the
 * report landed) proved the chain healthy from a clean network: ليل E1
 * resolves 2 arabseed links in 7.7s, the auto-play pick is the stable
 * cdn.makeup 480p (the v3.8.1 ordering law holds) and it answers
 * 200/206 at t=0 / +1MB / +20MB / +10s / +25s / +45s in 44-64ms per
 * request. What the device network does to those same CDNs is the whole
 * story — and the app's answers to a slow path were all wrong:
 *
 *   1. A link that STARTS then stalls (the playhead frozen while the CDN
 *      trickles) was flipped away at 12s — a SERVER flip for what is
 *      usually a dead TCP connection on a live CDN, so the next link
 *      pays the same slow path and dies the same death («بيمشي او بيقلب
 *      السيرفر»).
 *   2. The walk's probe burns treated 4.5s TIMEOUTS exactly like
 *      definitive 4xx/5xx deaths, so a congested network burned the
 *      whole list, re-resolved, burned the fresh tokens, and landed on
 *      «لا مصادر» while every link was alive («حتى لو وجدوا المحتوى»).
 *   3. A link that keeps ExoPlayer in a CONTINUOUS rebuffer (trickle
 *      too thin to ever fill bufferForPlaybackMs) froze the player at
 *      0:00 FOREVER: the stall watchdog correctly refuses to call a
 *      buffering player stalled (the v2.6.45 law), but nothing ever
 *      bounds the rebuffer itself.
 *
 * These tables decide the app's answers. They are pure on purpose:
 * every law here has a row in scripts/test-reconnect-v382.ts.
 */

import type { ProbeVerdict } from './linkHealth';

/**
 * LAW 1 — THE SAME-LINK RECONNECT. A playback failure on a link whose
 * URL still serves bytes (or whose probe merely TIMED OUT — unknown, not
 * dead) remounts the SAME link once before any server flip: a fresh
 * ExoPlayer instance opens fresh TCP connections to the CDN, and a dead
 * connection on a live CDN is the commonest congested-path stall there
 * is. Only a DEFINITIVE dead verdict (4xx/5xx/HTML) walks to the next
 * source — that link is a corpse no reconnect can revive.
 *
 * One reconnect per link per playback session (RECONNECT_CAP): if the
 * fresh connection stalls the same way, the path itself is the problem
 * and the walk takes over.
 */
export const RECONNECT_CAP = 1;

export const reconnectDecision = (
  verdict: ProbeVerdict,
  retries: number,
): 'reconnect' | 'walk' =>
  verdict.reason === 'dead' || retries >= RECONNECT_CAP ? 'walk' : 'reconnect';

/**
 * LAW 2 — DEFINITIVE-ONLY BURNING. After a probe round answers nothing
 * healthy, only the candidates whose verdict is DEFINITIVELY dead may be
 * burned (dropped from the walk). A timeout is "unknown" — the v2.8.0
 * cache law, finally honoured by the walk too.
 *
 * `allTimedOut` marks the pure slow-network signature: a non-empty round
 * where EVERY verdict timed out — the probe cannot verdict on this
 * network at all, while the search pages demonstrably loaded. The caller
 * answers it with the blind law (LAW 3) instead of the burn cascade.
 */
export const burnPlan = (
  verdicts: ProbeVerdict[],
): { burn: number[]; allTimedOut: boolean } => {
  const burn: number[] = [];
  let timeouts = 0;
  verdicts.forEach((v, i) => {
    if (v.reason === 'dead') burn.push(i);
    else if (v.reason === 'timeout') timeouts += 1;
  });
  return {
    burn,
    allTimedOut: verdicts.length > 0 && timeouts === verdicts.length,
  };
};

/**
 * LAW 3 — THE BLIND SLOW-NETWORK PICK. When a probe round is ALL
 * timeouts (nothing definitive anywhere), the honest move is to PLAY the
 * first candidate instead of burning the list: the search network works,
 * the probe is the bottleneck, and the reconnect law (LAW 1) plus the
 * player watchdogs remain the safety net if the blind pick stalls.
 * Burning everything the probe cannot verdict is how a fully-alive list
 * ended at «لا مصادر» in the field report.
 */
export const blindPickDue = (verdicts: ProbeVerdict[]): boolean =>
  burnPlan(verdicts).allTimedOut;

/**
 * LAW 4 — THE CONTINUOUS-REBUFFER TERMINAL. The stall watchdog (v2.6.45)
 * rightly ignores a player that is BUFFERING: a frozen playhead during
 * ExoPlayer-reported rebuffer is a slow network, not a dead link. But a
 * rebuffer that NEVER ends with a playhead that never once advanced is
 * the trickle signature (a path so thin the buffer can never fill) — the
 * field report's «حتى لو العمل اشتغل ما بينتقدم» frozen-forever-at-0:00
 * screenshot class. After REBUFFER_TERMINAL_SEC of continuous rebuffer
 * with zero playhead movement, the player reports a failure and the
 * reconnect law answers it: a fresh connection is exactly what a
 * black-holed transfer needs — and if it trickles again, the walk takes
 * over on the second failure.
 *
 * Any playhead advance (media flowed) or any buffering end resets the
 * clock: ordinary mid-episode rebuffers between advancing playback are
 * the network's normal breathing and stay unpunished.
 */
export const REBUFFER_TERMINAL_SEC = 30;

export const rebufferTerminal = (
  playheadAdvanced: boolean,
  rebufferSeconds: number,
): boolean => !playheadAdvanced && rebufferSeconds >= REBUFFER_TERMINAL_SEC;

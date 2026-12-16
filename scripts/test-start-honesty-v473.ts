/**
 * v4.7.3 REGRESSION SUITE — the playback-start honesty (the universal
 * frozen-at-0:00 class: «شوف الصورة، السيك بار بيضل صفر سواء شغلت فيديو،
 * فيلم، يوتيوب، قناة تلفزيون، اي شي و من اي مكان» / «الفيديو ذاته
 * لا يتقدم في اي نوع فيديو في التطبيق»).
 *
 * Root cause (two native truths desynced): react-native-video's
 * setPlayWhenReady(true) GATED the play on a granted audio-focus
 * request — `if (this.hasAudioFocus) player.setPlayWhenReady(true);` —
 * so a DENIED request (API 31+ backgrounded request, an OEM audio
 * manager, another focus holder) silently swallowed the play: ExoPlayer
 * parsed the media, rendered the first frame, kept buffering ahead
 * (paused players buffer!), and never advanced. No error, no spinner,
 * every play toggle re-entering the same swallowed path — while the JS
 * `paused` stayed false, so the transport rendered the PAUSE icon over
 * a frozen video (the exact screenshot: 0:00 / 2:30, buffered bar ahead,
 * no spinner, ⏸). The same desync opens mid-playback on
 * AUDIOFOCUS_LOSS (another app steals the audio) — a native pause the
 * app never mirrored into JS.
 *
 * The fix has two layers; this suite pins each on the REAL code:
 *
 *   1. NATIVE — the patch: a denied focus request NEVER swallows the
 *      play command; playback starts and the OS dispatches
 *      AUDIOFOCUS_LOSS if the player truly must pause.
 *   2. JS — the honest focus-loss mirror: the focus event arms a ~3 s
 *      confirm; a focus gain or a resumed isPlaying cancels it; expiry
 *      mirrors the native truth (setPaused(true)) ONLY when the player
 *      is genuinely parked (not playing, not rebuffering, not
 *      user-paused, not in PiP), and the timer never fires into an
 *      unmounted player.
 *
 * Run: npx tsx scripts/test-start-honesty-v473.ts
 */

import fs from 'node:fs';
import path from 'node:path';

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
    '\n[1] THE NATIVE PATCH — a denied focus request never swallows play',
  );

  const patch = read('patches/react-native-video+6.19.2.patch');

  ok(
    'the patch touches ReactExoplayerView.setPlayWhenReady',
    patch.includes('ReactExoplayerView.java'),
  );
  ok(
    'the stock focus gate (`if (this.hasAudioFocus) {`) is REMOVED',
    patch.includes('-            if (this.hasAudioFocus) {') &&
      patch.includes('-                player.setPlayWhenReady(true);') &&
      patch.includes('-            }'),
  );
  ok(
    'the play is issued UNCONDITIONALLY after the (still honest) request',
    patch.includes('+            player.setPlayWhenReady(true);') &&
      patch.includes('this.hasAudioFocus = requestAudioFocus();'),
  );
  ok(
    'the play-unconditionally law is annotated as the v4.7.3 fix',
    patch.includes('FLICK PATCH (v4.7.3)') &&
      patch.includes('SILENTLY SWALLOW THE PLAY COMMAND'),
  );
  ok(
    'the v4.5.2 PiP dismissal-always-pauses hunk survived the regen',
    patch.includes('FLICK PATCH (v4.5.2)') &&
      patch.includes('view.setPausedModifier(true)'),
  );

  // ───────────────────────────────────────────────────────────────────
  console.log(
    '\n[2] THE HONEST MIRROR — PlayerCore hears the focus the native side loses',
  );

  const core = read('src/components/player/PlayerCore.tsx');

  ok(
    'the <Video> wires onAudioFocusChanged (the app is no longer blind)',
    core.includes('onAudioFocusChanged={onAudioFocusChanged}'),
  );
  const focusHandler = core.slice(
    core.indexOf('const onAudioFocusChanged'),
    core.indexOf('const onAudioFocusChanged') + 1_400,
  );
  ok(
    'the mirror exists at all',
    focusHandler.includes('OnAudioFocusChangedData') &&
      focusHandler.includes('hasAudioFocus'),
  );
  ok(
    'focus GAIN cancels a pending confirm (the dip recovered)',
    focusHandler.indexOf('if (e.hasAudioFocus)') <
      focusHandler.indexOf('clearFocusConfirm();'),
  );
  ok(
    'a user-paused player / a PiP session is never mirrored over',
    focusHandler.includes('if (pausedRef.current || pipActiveRef.current) return;') &&
      focusHandler.lastIndexOf('if (pausedRef.current || pipActiveRef.current) return;') >
        focusHandler.indexOf('setTimeout'),
  );
  ok(
    'the confirm expires ONLY if the native player is genuinely parked',
    focusHandler.includes(
      'if (nativePlayingRef.current || bufferingRef.current) return;',
    ) &&
      focusHandler.indexOf(
        'if (nativePlayingRef.current || bufferingRef.current) return;',
      ) > focusHandler.indexOf('setTimeout'),
  );
  ok(
    'expiry mirrors the native truth honestly (setPaused(true))',
    focusHandler.includes('setPaused(true);') &&
      focusHandler.indexOf('setPaused(true);') > focusHandler.indexOf('setTimeout'),
  );
  ok(
    'the confirm window is ~3 s (a transient dip outlives it)',
    focusHandler.includes('}, 3_000);'),
  );
  ok(
    'the native truth (isPlaying) is tracked from the playback events',
    core.includes('nativePlayingRef.current = !!e.isPlaying;'),
  );
  const stateHandler = core.slice(
    core.indexOf('const onPlaybackStateChanged'),
    core.indexOf('const onPlaybackStateChanged') + 3_000,
  );
  ok(
    'a resumed isPlaying disarms the pending focus confirm',
    stateHandler.includes('nativePlayingRef.current = !!e.isPlaying;') &&
      stateHandler.indexOf('clearFocusConfirm();') >
        stateHandler.indexOf('// Playing again: cancel any pending pause-confirm'),
  );
  ok(
    "the confirm timer never fires into an unmounted player",
    core.includes('useEffect(() => clearFocusConfirm, [clearFocusConfirm]);'),
  );

  // ───────────────────────────────────────────────────────────────────
  console.log(
    '\n[3] RELEASE GATE — the same-push rule (version.txt == package.json == CHANGELOG)',
  );

  const versionTxt = read('version.txt').trim();
  const pkgVersion = JSON.parse(read('package.json')).version as string;
  const changelog = read('CHANGELOG.md');
  const newestChangelog = (changelog.match(/^## (\d+\.\d+\.\d+)/m) ?? [
    '',
    'none',
  ])[1] as string;

  ok(
    `version.txt (${versionTxt}) == package.json (${pkgVersion})`,
    versionTxt === pkgVersion,
  );
  ok(
    `CHANGELOG's newest section (${newestChangelog}) matches both`,
    newestChangelog === versionTxt && versionTxt === '4.7.3',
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

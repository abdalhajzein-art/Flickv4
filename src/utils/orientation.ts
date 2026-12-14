import { AppState } from 'react-native';
import * as ScreenOrientation from 'expo-screen-orientation';
import { isTablet } from '@/src/utils/responsive';

/** Phones hard-lock orientation; tablets stay free. */
export const shouldLockOrientation = (): boolean => !isTablet();

export const lockPortrait = async (): Promise<void> => {
  if (!shouldLockOrientation()) return;
  try {
    await ScreenOrientation.lockAsync(
      ScreenOrientation.OrientationLock.PORTRAIT_UP,
    );
  } catch {
    // Ignore — some environments (simulators) reject locks.
  }
};

export const lockLandscape = async (): Promise<void> => {
  if (!shouldLockOrientation()) return;
  try {
    // EITHER landscape side — the sensor picks. A one-sided lock
    // (`LANDSCAPE_LEFT`) with a device held the other way round fights the
    // user 180°; `LANDSCAPE` lets Android settle without flipping back.
    await ScreenOrientation.lockAsync(
      ScreenOrientation.OrientationLock.LANDSCAPE,
    );
  } catch {
    // Ignore.
  }
};

/** Landscape orientations (either side). */
const isLandscapeOrientation = (
  o: ScreenOrientation.Orientation,
): boolean =>
  o === ScreenOrientation.Orientation.LANDSCAPE_LEFT ||
  o === ScreenOrientation.Orientation.LANDSCAPE_RIGHT;

/**
 * Hard-force landscape for the video player on every form factor (phones,
 * tablets, and — where applicable — anything that isn't web). Unlike
 * `lockLandscape`, this ignores the phone-only gate so the player is always
 * landscape as requested.
 *
 * The lock is VERIFIED and retried: some Android OEMs drop a
 * setRequestedOrientation issued mid-layout-storm (entering fullscreen
 * relayouts the whole screen), which left the player portrait or made it
 * flip landscape→portrait. Re-checking after the dust settles keeps the
 * outcome deterministic.
 *
 * CANCELLATION: the retry loop outlives the screen that started it —
 * backing out DURING the player's startup used to cancel the unmount
 * restore and then re-lock landscape app-wide, leaving the whole app
 * stuck sideways. `isCancelled` is checked between awaits and right
 * after each lock: a cancelled caller stops retrying, and a late lock
 * that landed after the unmount restore is immediately undone.
 */
export const forceLandscape = async (
  isCancelled?: () => boolean,
): Promise<void> => {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (isCancelled?.()) return;
    try {
      // EITHER-side landscape (see `lockLandscape`) — a one-sided lock
      // is the classic cause of the "flip landscape → portrait →
      // landscape…" loop while fullscreen: the OS reports the other
      // side, a self-heal listener sees a "wrong" orientation and
      // re-locks, and the cycle repeats forever.
      await ScreenOrientation.lockAsync(
        ScreenOrientation.OrientationLock.LANDSCAPE,
      );
      // Cancellation arrived while the lock was in flight: the unmount
      // cleanup may have restored portrait BEFORE this lock landed —
      // undo it so a dead screen can't leave the whole app landscape.
      if (isCancelled?.()) {
        await restoreOrientation();
        return;
      }
      const orientation = await ScreenOrientation.getOrientationAsync();
      if (isCancelled?.()) {
        await restoreOrientation();
        return;
      }
      if (isLandscapeOrientation(orientation)) return;
    } catch {
      // Ignore — some environments (simulators) reject locks.
      return;
    }
    await new Promise((r) => setTimeout(r, 350));
  }
};

/**
 * Restore the app's default orientation after leaving the player: portrait on
 * phones, free rotation (`DEFAULT`) on tablets/TV.
 */
export const restoreOrientation = async (): Promise<void> => {
  try {
    if (shouldLockOrientation()) {
      await ScreenOrientation.lockAsync(
        ScreenOrientation.OrientationLock.PORTRAIT_UP,
      );
    } else {
      await ScreenOrientation.unlockAsync();
    }
  } catch {
    // Ignore.
  }
};

/**
 * Restore the app-default orientation AND wait for Android to actually
 * apply it (the lock above only makes the request). Used before popping a
 * landscape player screen: navigating while the window is still in
 * landscape metrics renders the destination tab at landscape dimensions
 * for a frame or two — the user sees it "zoomed" (wide, oversized layout)
 * until the rotation settles. Restoring first, then navigating, makes the
 * next screen land already-correct with no residual transform.
 *
 * The wait is a short poll (up to ~3 tries × 120 ms) rather than the old
 * single blind 120 ms sleep: on slower OEM rotation pipelines a fixed
 * sleep sometimes fired before the window metrics flipped, and the
 * destination still rendered zoomed for a moment. If the orientation
 * never reports portrait (or the calls throw), we navigate anyway — a
 * slightly-early pop is far better than never popping.
 */
export const restoreOrientationThen = async (
  then: () => void,
): Promise<void> => {
  await restoreOrientation();
  if (!shouldLockOrientation()) {
    // Tablets rotate freely — no metrics change to wait for.
    then();
    return;
  }
  // v4.5.2 — BACKGROUND FAST-PATH: the PiP-dismissal room exit pops while
  // the app is backgrounded, and RN freezes JS timers the whole time the
  // host activity is paused — the wait-poll's setTimeout calls below would
  // never fire until the user returns to the app, stranding the room
  // screen mounted (streaming on) for the entire backgrounded session.
  // Nothing is visible to reflow at stale metrics, so navigate NOW; the
  // rotation settles unseen and the unmount cleanup repeats the restore.
  if (AppState.currentState !== 'active') {
    then();
    return;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const current = await ScreenOrientation.getOrientationAsync();
      const portrait =
        current === ScreenOrientation.Orientation.PORTRAIT_UP ||
        current === ScreenOrientation.Orientation.PORTRAIT_DOWN;
      if (portrait) break;
    } catch {
      // Ignore — navigate rather than hang.
      break;
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  then();
};

/**
 * Subscribe to orientation changes. Invokes `onPortrait` when the device
 * reports a portrait orientation. Returns an unsubscribe fn.
 */
export const addPortraitListener = (
  onPortrait: () => void,
): (() => void) => {
  if (!shouldLockOrientation()) return () => {};

  const sub = ScreenOrientation.addOrientationChangeListener((event) => {
    const o = event.orientationInfo.orientation;
    if (
      o === ScreenOrientation.Orientation.PORTRAIT_UP ||
      o === ScreenOrientation.Orientation.PORTRAIT_DOWN
    ) {
      onPortrait();
    }
  });

  return () => {
    ScreenOrientation.removeOrientationChangeListener(sub);
  };
};

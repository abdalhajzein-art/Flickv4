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

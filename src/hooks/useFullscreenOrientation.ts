import { useEffect, useRef } from 'react';
import * as ScreenOrientation from 'expo-screen-orientation';
import { forceLandscape, lockPortrait } from '@/src/utils/orientation';

/**
 * One deterministic owner for "this surface is currently fullscreen
 * landscape" — used by BOTH the standalone PlayerScreen and the room's
 * embedded player, which previously each hand-rolled the same dance
 * (lock + verified retry + self-heal listener + collapse restore) with
 * subtly different bugs.
 *
 * While `active`:
 *  - locks landscape immediately (verified + retried by `forceLandscape`);
 *  - SELF-HEALS: some Android OEM layers re-apply a portrait orientation
 *    some moments after our lock (ROM rotation services, PiP transition
 *    bookkeeping), which used to drop the expanded player back to
 *    vertical on its own. ANY portrait report while active re-asserts the
 *    landscape lock — one shared re-lock at a time (a guard + in-flight
 *    promise prevent the overlapping-relock wobble loop).
 *
 * On deactivate/unmount: re-locks the app-default (portrait on phones)
 * and the optional `then` runs AFTER the restore request was issued —
 * `restoreOrientationThen` semantics (callers that must navigate only
 * after the rotation actually settled should still use that directly).
 *
 * `active` changing at runtime (the room's expand/collapse toggle) is
 * fully supported: the cleanup of the previous run restores portrait, the
 * next run locks landscape again — no double locks, no stuck states.
 */
export const useFullscreenOrientation = (
  active: boolean,
  onDeactivated?: () => void,
): void => {
  // Keep the latest callback without re-running the effect on identity
  // changes (the room passes an inline toggleFullscreen).
  const onDeactivatedRef = useRef(onDeactivated);
  onDeactivatedRef.current = onDeactivated;

  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    const isCancelled = () => cancelled;
    void forceLandscape(isCancelled);

    // SELF-HEAL (debounced): see the doc comment above.
    let healInFlight: Promise<void> | null = null;
    const sub = ScreenOrientation.addOrientationChangeListener((event) => {
      const o = event.orientationInfo.orientation;
      if (
        o === ScreenOrientation.Orientation.PORTRAIT_UP ||
        o === ScreenOrientation.Orientation.PORTRAIT_DOWN
      ) {
        if (healInFlight) return;
        healInFlight = forceLandscape(isCancelled).finally(() => {
          healInFlight = null;
        });
      }
    });

    return () => {
      cancelled = true;
      sub.remove();
      // Collapse/unmount: deterministically back to the vertical app.
      void lockPortrait();
      onDeactivatedRef.current?.();
    };
  }, [active]);
};

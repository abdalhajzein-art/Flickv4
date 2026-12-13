import { useEffect, useState } from 'react';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '@/src/navigation/types';

/**
 * True once the native-stack push transition that revealed THIS screen has
 * actually finished animating (or a safety fallback elapsed).
 *
 * WHY THIS EXISTS — `InteractionManager.runAfterInteractions` is USELESS for
 * this (verified against @react-navigation/native-stack 7.x and
 * react-native-screens 4.x: neither package ever calls
 * `InteractionManager.createInteractionHandle`): native-stack transitions
 * run entirely on the UI thread and register NO JS interactions, so
 * `runAfterInteractions` callbacks fire on the very next tick — DURING the
 * slide. Deferring heavy mount work (network fetches, big setState commits)
 * behind it was a silent no-op, and any response that landed inside the
 * ~350 ms animation window re-rendered the screen mid-slide — the reported
 * intermittent "slide hesitates then continues".
 *
 * The REAL signal is the screen's own `transitionEnd` event
 * (`{ data: { closing: boolean } }` — `closing` is true when this screen is
 * being popped, false when it finished being revealed). A fallback timer
 * guards the exotic paths where no transition runs at all (animations
 * disabled, already-settled re-mount) so the screen can never stall on its
 * data.
 */
export const useTransitionSettled = (
  navigation: NativeStackNavigationProp<RootStackParamList>,
  fallbackMs = 600,
): boolean => {
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      setSettled(true);
    };

    const unsubscribe = navigation.addListener('transitionEnd', (e) => {
      // `closing` covers the POP direction (this screen leaving) — the
      // reveal direction is the one that means "the push settled".
      if (!e.data.closing) finish();
    });

    // Safety net: normally the real event lands at ~350 ms; if it never
    // fires, unblock the screen's data after the fallback instead of
    // stalling forever.
    const timer = setTimeout(finish, fallbackMs);

    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [navigation, fallbackMs]);

  return settled;
};

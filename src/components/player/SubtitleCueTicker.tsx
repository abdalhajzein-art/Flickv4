import { memo, useEffect, useRef, useState } from 'react';
import { SubtitleOverlay } from '@/src/components/player/SubtitleOverlay';
import type { SubtitleCue } from '@/src/utils/subtitles';

interface SubtitleCueTickerProps {
  /** Live playhead REF (the isolation pattern — see ProgressTicker): the
   *  cue lookup polls this ref on its own interval so cue changes repaint
   *  ONLY this layer; the parent never re-renders for subtitle ticks. */
  timeRef: { current: number };
  /** Callback that resolves the active cue for a playhead position. */
  cueAt: (time: number) => SubtitleCue | null;
  /** Live sync offset (seconds) for the current track. */
  offsetSeconds: number;
  /** SubtitleOverlay pass-throughs. */
  controlsVisible: boolean;
  compact: boolean;
  pipActive: boolean;
}

/**
 * THE v2.6.8 SUBTITLE REGRESSION FIX.
 *
 * PlayerCore's `onProgress` intentionally stopped calling setState (the
 * "laggy controls" isolation fix — per-second ticks now flow through
 * `currentTimeRef` and the scrubber's own ProgressTicker re-renders alone).
 * The side effect: the `currentTime` STATE only updates on one-shot seeks
 * (resume / guest join-sync / sidecar reload), so it FREEZES mid-playback —
 * and the component-mode subtitle lookup
 * `cueAt(currentTime - offsetSeconds)` read that frozen value. Captions
 * appeared for the first seconds after a seek, then never changed again:
 * exactly the reported "subtitles don't show on the players".
 *
 * This ticker restores cue updates WITHOUT giving back the parent-wide
 * per-second re-render: it polls the same `timeRef` the player keeps fresh,
 * looks the cue up on its own interval, and re-renders ONLY the overlay
 * layer (memoized, one Text node) when the resolved cue actually changes.
 * 250ms keeps cue switches visually instant while staying off the
 * per-tick state churn path entirely.
 */
const SubtitleCueTickerImpl = ({
  timeRef,
  cueAt,
  offsetSeconds,
  controlsVisible,
  compact,
  pipActive,
}: SubtitleCueTickerProps) => {
  const [cueText, setCueText] = useState<string | null>(null);
  // Last text actually painted — guards the setState so an unchanged cue
  // (the overwhelmingly common case across ticks) bails out without
  // scheduling any re-render at all.
  const paintedRef = useRef<string | null>(null);

  useEffect(() => {
    const tick = () => {
      const cue = cueAt(timeRef.current - offsetSeconds);
      const next = cue?.text ?? null;
      if (next !== paintedRef.current) {
        paintedRef.current = next;
        setCueText(next);
      }
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [timeRef, cueAt, offsetSeconds]);

  return (
    <SubtitleOverlay
      text={cueText}
      controlsVisible={controlsVisible}
      compact={compact}
      pipActive={pipActive}
    />
  );
};

export const SubtitleCueTicker = memo(SubtitleCueTickerImpl);

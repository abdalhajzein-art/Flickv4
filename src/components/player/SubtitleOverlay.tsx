import { Box } from '@/components/ui/box';
import { Text } from '@/components/ui/text';
import { useSubtitleSettings } from '@/src/hooks/useSubtitleSettings';

/** Compact caption size for Android activity-level PiP (shared with native). */
export const PIP_SUBTITLE_FONT_SIZE = 2;

interface SubtitleOverlayProps {
  text: string | null;
  /** Lift cues above visible controls when they're shown. */
  controlsVisible?: boolean;
  /** The room's small 16:9 box — scale paddings down so cues don't land on
   * the center control row or the progress bar. */
  compact?: boolean;
  /**
   * Reposition captions for the tiny Picture-in-Picture window.
   *
   * NOTE: On iOS, AVKit's PiP window shows only the native video surface, so
   * this React Native overlay cannot render inside the PiP mini window. On
   * Android, react-native-video enters activity-level PiP and this overlay
   * is drawn scaled down inside the mini window (readability depends on the
   * user's fontSize setting).
   */
  pipActive?: boolean;
}

export const SubtitleOverlay = ({
  text,
  controlsVisible = false,
  compact = false,
  pipActive = false,
}: SubtitleOverlayProps) => {
  const { settings } = useSubtitleSettings();

  if (!text) return null;

  const bgAlpha = Math.round(settings.backgroundOpacity * 255)
    .toString(16)
    .padStart(2, '0');
  const backgroundColor = `${settings.backgroundColor}${bgAlpha}`;

  // In PiP the window is tiny and there are no controls to sit above, so
  // hug the bottom with a small padding and a compact font. Otherwise,
  // respect controls + the user's size setting. The fullscreen paddings
  // (96/40) would land a cue on the compact box's center control row, so
  // the room box uses its own smaller offsets.
  const bottom = pipActive
    ? 8
    : compact
      ? controlsVisible
        ? 48
        : 16
      : controlsVisible
        ? 96
        : 40;
  const horizontalPadding = pipActive ? 'px-2' : compact ? 'px-3' : 'px-8';
  const fontSize = pipActive
    ? Math.min(PIP_SUBTITLE_FONT_SIZE, settings.fontSize)
    : settings.fontSize;

  return (
    <Box
      pointerEvents="none"
      className={`absolute left-0 right-0 items-center ${horizontalPadding}`}
      style={{ bottom }}
    >
      <Box
        className={`max-w-full rounded-md ${pipActive ? 'px-1.5 py-0.5' : 'px-3 py-1.5'}`}
        style={{ backgroundColor }}
      >
        <Text
          className="text-center"
          style={{
            color: settings.textColor,
            fontSize,
            fontWeight: settings.bold ? '700' : '400',
            ...(settings.textShadow
              ? {
                  textShadowColor: 'rgba(0,0,0,0.85)',
                  textShadowOffset: { width: 0, height: 1 },
                  textShadowRadius: pipActive ? 1 : 3,
                }
              : null),
          }}
        >
          {text}
        </Text>
      </Box>
    </Box>
  );
};

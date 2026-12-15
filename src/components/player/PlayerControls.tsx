import { memo, useEffect, useState } from 'react';
import { useLanguage } from '@/src/i18n';
import { Pressable, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import {
  ArrowLeft,
  ListVideo,
  Maximize2,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  MessageCircle,
  Settings2,
  Sun,
  Users,
  Volume2,
} from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Text } from '@/components/ui/text';
import { Heading } from '@/components/ui/heading';
import { Icon } from '@/components/ui/icon';
import { Center } from '@/components/ui/center';
import { Focusable } from '@/src/components/Focusable';
import { PlayerReactionPicker } from '@/src/components/party/PlayerReactionPicker';
import { ProgressBar } from '@/src/components/player/ProgressBar';
import { VerticalSlider } from '@/src/components/player/VerticalSlider';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import { formatTime } from '@/src/utils/formatTime';

interface PlayerControlsProps {
  title: string;
  subtitle?: string;
  playing: boolean;
  currentTime: number;
  duration: number;
  /** Buffered fraction 0..1 rendered behind the played fill. */
  buffered?: number;
  onOverlayPress: () => void;
  /**
   * Back/exit. Optional — omitted for embedded (compact) players where
   * the host screen owns navigation.
   */
  onBack?: () => void;
  onTogglePlay: () => void;
  onSeekBy: (seconds: number) => void;
  onScrub: (value: number) => void;
  onScrubEnd: (value: number) => void;
  /** When provided, shows an Episodes button (TV only). */
  onOpenEpisodes?: () => void;
  /** Live TV: hide seek, scrub, and duration (no DVR). */
  isLive?: boolean;
  /** When provided, shows the consolidated Settings button (quality,
   * aspect, speed, subtitles — see `PlayerSettingsDrawer`). */
  onOpenSettings?: () => void;
  /** Highlights the Settings button when any of its settings are non-
   * default (speed ≠ 1x, subtitles on, quality not Auto, aspect changed). */
  settingsActive?: boolean;
  /** When provided, shows a Picture-in-Picture button. */
  onEnterPip?: () => void;
  /**
   * Compact mode: the same player tools rendered inside the watch-party
   * room's small 16:9 box — smaller chrome, same buttons (settings, PiP,
   * fullscreen toggle, play/seek).
   */
  compact?: boolean;
  /** Current expand state (only meaningful when embedded). */
  fullscreen?: boolean;
  /** Expands / collapses an embedded player. */
  onToggleFullscreen?: () => void;
  /** Watch-party room NAME shown as a chip. */
  partyName?: string;
  partyLocked?: boolean;
  onOpenParty?: () => void;
  onOpenChat?: () => void;
  onSelectReaction?: (emoji: string) => void;
  /** Device media volume 0..1 (system volume when available). */
  volume: number;
  onVolumeChange: (value: number) => void;
  /**
   * Session brightness 0..1. When omitted (API unavailable), the brightness
   * slider is hidden.
   */
  brightness?: number;
  onBrightnessChange?: (value: number) => void;
  /**
   * Live playhead REF (the isolation pattern — see ProgressTicker): when
   * provided, the scrubber/time row reads the playhead from this ref and
   * ticks on its own interval, so the parent does not re-render every
   * second. `currentTime` is then only used for the initial paint.
   */
  timeRef?: { current: number };
}

const ControlButton = ({
  icon,
  onPress,
  size = 'xl',
  compact = false,
  hasTVPreferredFocus,
}: {
  icon: typeof Play;
  onPress: () => void;
  size?: 'lg' | 'xl';
  compact?: boolean;
  hasTVPreferredFocus?: boolean;
}) => (
  <Focusable
    onPress={onPress}
    hasTVPreferredFocus={hasTVPreferredFocus}
    className={`rounded-full bg-background/40 ${compact ? 'p-2' : 'p-4'}`}
    focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
  >
    <Icon
      as={icon}
      size={compact ? 'sm' : size}
      className="text-foreground"
    />
  </Focusable>
);

/**
 * Self-ticking progress readout: owns the 1 Hz "current time" display so
 * the parent does NOT re-render every second just to move the scrubber.
 * The parent passes a REF holding the live playhead (updated by
 * onProgress without setState) plus the duration; this component polls
 * the ref on an interval while mounted (i.e. while the controls are
 * visible) and re-renders only itself. Scrub preview is LOCAL: dragging
 * freezes the readout at the finger position exactly like before.
 */
const ProgressTicker = memo(function ProgressTicker({
  timeRef,
  duration,
  buffered = 0,
  onScrub,
  onScrubEnd,
  compact = false,
}: {
  timeRef: { current: number };
  duration: number;
  buffered?: number;
  onScrub: (value: number) => void;
  onScrubEnd: (value: number) => void;
  compact?: boolean;
}) {
  const [now, setNow] = useState(() => timeRef.current);
  const [scrubPreview, setScrubPreview] = useState<number | null>(null);

  useEffect(() => {
    // While the controls are visible, tick at 1 Hz reading the ref — the
    // parent's render is untouched. When the controls hide, this whole
    // component unmounts and the interval dies with it.
    setNow(timeRef.current);
    const timer = setInterval(() => {
      setNow((prev) => {
        const next = timeRef.current;
        // Avoid a pointless re-render when the player is paused.
        return Math.abs(next - prev) > 0.01 ? next : prev;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [timeRef, duration]);

  const displayTime = scrubPreview != null ? scrubPreview * duration : now;
  const progress = duration > 0 ? displayTime / duration : 0;

  return (
    <VStack space={compact ? 'xs' : 'sm'} className={compact ? 'px-3 pb-0.5' : 'px-10 pb-1'}>
      <ProgressBar
        progress={progress}
        buffered={buffered}
        onScrub={(v) => {
          setScrubPreview(v);
          onScrub(v);
        }}
        onScrubEnd={(v) => {
          setScrubPreview(null);
          onScrubEnd(v);
        }}
        compact={compact}
      />
      <HStack className="justify-between">
        <Text size={compact ? '2xs' : 'xs'} className="text-foreground">
          {formatTime(displayTime)}
        </Text>
        <Text
          size={compact ? '2xs' : 'xs'}
          className="text-muted-foreground"
        >
          {formatTime(duration)}
        </Text>
      </HStack>
    </VStack>
  );
});

export const PlayerControls = ({
  title,
  subtitle,
  playing,
  currentTime,
  duration,
  buffered = 0,
  onOverlayPress,
  onBack,
  onTogglePlay,
  onSeekBy,
  onScrub,
  onScrubEnd,
  onOpenEpisodes,
  isLive,
  onOpenSettings,
  settingsActive,
  onEnterPip,
  compact = false,
  fullscreen = true,
  onToggleFullscreen,
  partyName,
  partyLocked,
  onOpenParty,
  onOpenChat,
  onSelectReaction,
  volume,
  onVolumeChange,
  brightness,
  onBrightnessChange,
  timeRef,
}: PlayerControlsProps) => {
  const { tt } = useLanguage();
  const showBrightness =
    !compact &&
    brightness != null &&
    typeof onBrightnessChange === 'function';
  const iconSize = compact ? 'sm' : 'lg';

  return (
    <Box className="absolute inset-0">
      <Pressable style={StyleSheet.absoluteFill} onPress={onOverlayPress}>
        <LinearGradient
          colors={[
            compact ? 'rgba(0,0,0,0.6)' : 'rgba(0,0,0,0.7)',
            'transparent',
            compact ? 'rgba(0,0,0,0.75)' : 'rgba(0,0,0,0.8)',
          ]}
          style={StyleSheet.absoluteFill}
        />
      </Pressable>

      <HStack
        space="sm"
        className={`items-center ${compact ? 'px-2 pt-1.5' : 'px-8 pt-6'}`}
      >
        {onBack && (
          <Focusable
            onPress={onBack}
            className="rounded-full bg-background/40 p-2"
            focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
          >
            <Icon
              as={ArrowLeft}
              size={iconSize}
              className="text-foreground"
            />
          </Focusable>
        )}
        <VStack className="min-w-0 flex-1">
          <HStack space="xs" className="items-center">
            {/* v4.6.1 — the live broadcast's badge: a small anchored chip
                NEXT TO THE TITLE (the one place a LIVE indicator belongs in
                a player — never a floater lost in the letterbox black). */}
            {isLive ? (
              <Box
                className={`flex-row items-center gap-1 rounded bg-destructive ${
                  compact ? 'px-1 py-0' : 'px-1.5 py-0.5'
                }`}
                accessibilityLabel="LIVE"
              >
                <Box className="h-1.5 w-1.5 rounded-full bg-white" />
                <Text size="2xs" bold className="text-white">
                  LIVE
                </Text>
              </Box>
            ) : null}
            <Heading
              size={compact ? 'xs' : 'md'}
              className="min-w-0 flex-1 shrink text-foreground"
              numberOfLines={compact ? 1 : 2}
            >
              {title}
            </Heading>
          </HStack>
          {!compact && !!subtitle && (
            <Text size="xs" className="text-muted-foreground">
              {subtitle}
              {partyLocked ? tt('pc.hostClock') : ''}
            </Text>
          )}
          {!compact && partyLocked && !subtitle && (
            <Text size="xs" className="text-muted-foreground">
              {tt('pc.lockedHint')}
            </Text>
          )}
        </VStack>
        {!compact && onOpenParty && partyName ? (
          <Focusable
            onPress={onOpenParty}
            className="rounded-full bg-primary px-3 py-1"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <Text size="xs" bold className="text-primary-foreground">
              {partyName}
            </Text>
          </Focusable>
        ) : !compact && onOpenParty ? (
          <Focusable
            onPress={onOpenParty}
            className="rounded-full bg-background/40 p-2"
            focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
          >
            <Icon as={Users} size="lg" className="text-foreground" />
          </Focusable>
        ) : null}
        {!compact && onOpenChat && (
          <Focusable
            onPress={onOpenChat}
            className="rounded-full bg-background/40 p-2"
            focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
          >
            <Icon as={MessageCircle} size="lg" className="text-foreground" />
          </Focusable>
        )}
        {onOpenEpisodes && (
          <Focusable
            onPress={onOpenEpisodes}
            className={`rounded-full bg-background/40 ${compact ? 'p-1.5' : 'p-2'}`}
            focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
          >
            <Icon as={ListVideo} size={iconSize} className="text-foreground" />
          </Focusable>
        )}
        {onOpenSettings && (
          <Focusable
            onPress={onOpenSettings}
            className={`rounded-full bg-background/40 ${compact ? 'p-1.5' : 'p-2'}`}
            focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
          >
            <Icon as={Settings2} size={iconSize} className="text-foreground" />
          </Focusable>
        )}
        {onEnterPip && (
          <Focusable
            onPress={onEnterPip}
            className={`rounded-full bg-background/40 ${compact ? 'p-1.5' : 'p-2'}`}
            focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
          >
            <Icon
              as={PictureInPicture2}
              size={iconSize}
              className="text-foreground"
            />
          </Focusable>
        )}
        {onToggleFullscreen && (
          <Focusable
            onPress={onToggleFullscreen}
            className={`rounded-full bg-background/40 ${compact ? 'p-1.5' : 'p-2'}`}
            focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
            accessibilityLabel={
              fullscreen ? tt('pc.portraitHint') : tt('pc.fullscreenHint')
            }
          >
            <Icon
              as={fullscreen ? Minimize2 : Maximize2}
              size={iconSize}
              className="text-foreground"
            />
          </Focusable>
        )}
      </HStack>

      <Box className="flex-1" pointerEvents="none" />
      <Center className="absolute inset-0" pointerEvents="box-none">
        {/* A guest without control follows the host — dim the transport
            so it's clear their taps won't move the stream. */}
        <HStack
          space={compact ? 'lg' : '4xl'}
          className={`items-center ${partyLocked ? 'opacity-40' : ''}`}
        >
          {isLive ? null : (
            <ControlButton
              icon={RotateCcw}
              onPress={() => onSeekBy(-10)}
              compact={compact}
            />
          )}
          <ControlButton
            icon={playing ? Pause : Play}
            onPress={onTogglePlay}
            compact={compact}
            hasTVPreferredFocus
          />
          {isLive ? null : (
            <ControlButton
              icon={RotateCw}
              onPress={() => onSeekBy(10)}
              compact={compact}
            />
          )}
        </HStack>
      </Center>

      {showBrightness && (
        <Box className="absolute bottom-30 left-12 z-10" pointerEvents="box-none">
          <VerticalSlider
            value={brightness}
            onChange={onBrightnessChange}
            icon={Sun}
          />
        </Box>
      )}

      {!compact && (
        <Box
          className="absolute bottom-30 right-12 z-10"
          pointerEvents="box-none"
        >
          <VerticalSlider
            value={volume}
            onChange={onVolumeChange}
            icon={Volume2}
          />
        </Box>
      )}

      {isLive ? null : timeRef ? (
        <ProgressTicker
          timeRef={timeRef}
          duration={duration}
          buffered={buffered}
          onScrub={onScrub}
          onScrubEnd={onScrubEnd}
          compact={compact}
        />
      ) : (
        <VStack space={compact ? 'xs' : 'sm'} className={compact ? 'px-3 pb-0.5' : 'px-10 pb-1'}>
          {onSelectReaction && !compact ? (
            <Box className="items-center">
              <PlayerReactionPicker onSelect={onSelectReaction} />
            </Box>
          ) : null}
          <ProgressBar
            progress={duration > 0 ? currentTime / duration : 0}
            buffered={buffered}
            onScrub={onScrub}
            onScrubEnd={onScrubEnd}
            compact={compact}
          />
          <HStack className="justify-between">
            <Text size={compact ? '2xs' : 'xs'} className="text-foreground">
              {formatTime(currentTime)}
            </Text>
            <Text
              size={compact ? '2xs' : 'xs'}
              className="text-muted-foreground"
            >
              {formatTime(duration)}
            </Text>
          </HStack>
        </VStack>
      )}
    </Box>
  );
};

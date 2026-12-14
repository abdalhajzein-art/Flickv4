import { memo } from 'react';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Text } from '@/components/ui/text';
import { Image } from '@/components/ui/image';
import { Focusable } from '@/src/components/Focusable';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import type { YoutubeVideoSummary } from '@/src/providers/arabic/youtubeDiscover';

/** Compact "1.2M"-style view count for card subtitles. */
export const youtubeViewCountLabel = (count: number): string => {
  if (count < 1000) return String(count);
  if (count < 1_000_000) {
    const k = count / 1000;
    return `${k >= 100 ? Math.round(k) : Math.round(k * 10) / 10}K`;
  }
  const m = count / 1_000_000;
  return `${m >= 100 ? Math.round(m) : Math.round(m * 10) / 10}M`;
};

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 215 → "3:35"; 3671 → "1:01:11"; 0 → "" (live rows carry no duration). */
export const youtubeDurationLabel = (durationSec: number): string => {
  if (durationSec <= 0) return '';
  const h = Math.floor(durationSec / 3600);
  const m = Math.floor((durationSec % 3600) / 60);
  const s = durationSec % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
};

interface YouTubeVideoCardProps {
  video: YoutubeVideoSummary;
  onPress: (video: YoutubeVideoSummary) => void;
}

/**
 * One landscape YouTube row card — 16:9 thumbnail with a duration badge,
 * title and channel. Shared by the YouTube tab's grid and the in-room
 * picker's YouTube mode (v4.5.0).
 */
export const YouTubeVideoCard = memo(
  ({ video, onPress }: YouTubeVideoCardProps) => {
    const duration = youtubeDurationLabel(video.durationSec);
    return (
      <Focusable
        onPress={() => onPress(video)}
        /* px-1.5 gives every card a 12px gutter to its neighbor column
         * (the v4.5.0 card had NO horizontal margin — the two columns'
         * titles/channels ran into each other) while the touch target
         * still spans the full column width. */
        className="mb-4 flex-1 rounded-lg px-1.5"
        focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
      >
        <Box className="relative aspect-video w-full overflow-hidden rounded-lg border border-border bg-muted">
          <Image
            source={{ uri: video.thumbnailUrl }}
            alt={video.title}
            resizeMode="cover"
            className="h-full w-full"
          />
          {duration ? (
            <Box
              className="absolute bottom-1 right-1 rounded bg-black/80 px-1.5 py-0.5"
              accessibilityLabel={duration}
            >
              <Text size="2xs" bold className="text-white">
                {duration}
              </Text>
            </Box>
          ) : null}
          {video.live ? (
            <Box className="absolute left-1 top-1 rounded bg-destructive px-1.5 py-0.5">
              <Text size="2xs" bold className="text-white">
                LIVE
              </Text>
            </Box>
          ) : null}
        </Box>
        <VStack className="mt-2">
          <Text size="xs" bold numberOfLines={2} className="text-foreground">
            {video.title}
          </Text>
          <HStack space="xs" className="mt-0.5 items-center">
            <Text
              size="2xs"
              numberOfLines={1}
              className="flex-1 text-muted-foreground"
            >
              {video.channel}
            </Text>
            {typeof video.viewCount === 'number' && video.viewCount > 0 ? (
              <Text size="2xs" className="text-muted-foreground">
                · {youtubeViewCountLabel(video.viewCount)}
              </Text>
            ) : null}
          </HStack>
        </VStack>
      </Focusable>
    );
  },
);

YouTubeVideoCard.displayName = 'YouTubeVideoCard';

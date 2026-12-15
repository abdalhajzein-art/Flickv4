import { memo } from 'react';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Text } from '@/components/ui/text';
import { Image } from '@/components/ui/image';
import { Star } from 'lucide-react-native';
import { Focusable } from '@/src/components/Focusable';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import type { LiveChannel } from '@/src/services/livePlaylist';

interface LiveChannelCardProps {
  channel: LiveChannel;
  onPress: (channel: LiveChannel) => void;
  /** The star toggle shown on the TV tab's grid (omit in the room picker). */
  favorite?: boolean;
  onToggleFavorite?: (channel: LiveChannel) => void;
}

/**
 * One live-channel tile (v4.6.0) — the station's logo on a 16:9 dark card
 * with a red LIVE badge, the channel name and its category. Shared by the
 * TV tab's grid and the in-room picker's TV mode.
 */
export const LiveChannelCard = memo(
  ({ channel, onPress, favorite, onToggleFavorite }: LiveChannelCardProps) => (
    <Focusable
      onPress={() => onPress(channel)}
      className="mb-4 flex-1 rounded-lg px-1.5"
      focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
    >
      <Box className="relative aspect-video w-full items-center justify-center overflow-hidden rounded-lg border border-border bg-black">
        {channel.logo ? (
          <Image
            source={{ uri: channel.logo }}
            alt={channel.name}
            resizeMode="contain"
            className="h-full w-full"
          />
        ) : (
          <Text size="lg" bold className="px-2 text-center text-muted-foreground">
            {channel.name.slice(0, 18)}
          </Text>
        )}
        <Box
          className="absolute left-1 top-1 flex-row items-center gap-1 rounded bg-destructive px-1.5 py-0.5"
          accessibilityLabel="LIVE"
        >
          <Box className="h-1.5 w-1.5 rounded-full bg-white" />
          <Text size="2xs" bold className="text-white">
            LIVE
          </Text>
        </Box>
        {onToggleFavorite ? (
          <Box
            className="absolute right-1 top-1"
            accessible
            accessibilityLabel={favorite ? 'unfavorite' : 'favorite'}
          >
            <Focusable
              onPress={() => onToggleFavorite(channel)}
              className="rounded-full bg-black/70 p-1.5"
              focusedClassName="border-2 border-primary"
            >
              <Star
                size={14}
                color={favorite ? '#E50914' : '#8c8c8c'}
                fill={favorite ? '#E50914' : 'none'}
              />
            </Focusable>
          </Box>
        ) : null}
      </Box>
      <VStack className="mt-2">
        <Text size="xs" bold numberOfLines={1} className="text-foreground">
          {channel.name}
        </Text>
        <HStack space="xs" className="mt-0.5 items-center">
          {channel.group ? (
            <Text size="2xs" numberOfLines={1} className="text-muted-foreground">
              {channel.group}
            </Text>
          ) : null}
          {channel.feeds.length > 1 ? (
            <Text size="2xs" className="text-muted-foreground">
              · ×{channel.feeds.length}
            </Text>
          ) : null}
        </HStack>
      </VStack>
    </Focusable>
  ),
);

LiveChannelCard.displayName = 'LiveChannelCard';

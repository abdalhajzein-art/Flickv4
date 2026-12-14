import { useState } from 'react';
import { Modal, Pressable, StyleSheet } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Play, RotateCcw, Users } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { Heading } from '@/components/ui/heading';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Focusable } from '@/src/components/Focusable';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import { useLanguage } from '@/src/i18n';
import { PartyLobbyModal } from '@/src/components/party/PartyLobbyModal';
import {
  partyContentFromItem,
  partyContentFromYoutube,
} from '@/src/party/content';
import type { ContinueWatchingEntry } from '@/src/hooks/useContinueWatching';
import { youtubeIdentityOf, type MediaItem } from '@/src/types';
import type { RootStackParamList } from '@/src/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** 731 → "12:11"; 3971 → "1:06:11". */
export const formatProgressClock = (totalSeconds: number): string => {
  const total = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

/** Options handed to the parent for the SOLO path — `resumeFrom` is
 *  undefined when starting over from the beginning. */
export interface WatchModeSoloOptions {
  resumeFrom?: number;
  season?: number;
  episode?: number;
}

interface WatchModeSheetProps {
  visible: boolean;
  item: MediaItem;
  title: string;
  /** The saved progress row (position/season/episode). The sheet is only
   *  ever opened when one exists — that's the whole point: every playback
   *  of a title with progress asks again instead of silently resuming. */
  entry: ContinueWatchingEntry | null;
  onClose: () => void;
  /** Navigate to the SOLO player — the parent owns navigation params. */
  onSolo: (opts: WatchModeSoloOptions) => void;
}

/**
 * "How do you want to watch?" — one shared sheet for every playback entry
 * point of a title that has saved progress. Asking up front fixes two
 * logical flaws in one place:
 *
 *   - a Continue Watching card used to ALWAYS open the solo player, never
 *     offering the room option again;
 *   - a title with progress used to resume from the last position with no
 *     way to start over.
 *
 * Two axes, four actions: resume/restart × solo/room. The ROOM path is
 * fully self-contained: it opens the party lobby with the content and
 * initial clock already set (resume keeps the saved position), so it
 * works from any screen inside the navigator.
 */
export const WatchModeSheet = ({
  visible,
  item,
  title,
  entry,
  onClose,
  onSolo,
}: WatchModeSheetProps) => {
  const navigation = useNavigation<Nav>();
  const { tt } = useLanguage();
  // `resume` keeps the saved position; `over` restarts from the beginning.
  const [lobbyMode, setLobbyMode] = useState<'resume' | 'over'>('resume');
  const [lobbyOpen, setLobbyOpen] = useState(false);

  const openRoom = (mode: 'resume' | 'over') => {
    if (!entry) return;
    setLobbyMode(mode);
    setLobbyOpen(true);
  };

  const closeAll = () => {
    setLobbyOpen(false);
    onClose();
  };

  const renderRow = (
    key: string,
    icon: typeof Play,
    label: string,
    sublabel: string | undefined,
    onPress: () => void,
    primary = false,
    focus = false,
  ) => (
    <Focusable
      key={key}
      onPress={onPress}
      hasTVPreferredFocus={focus}
      className={`w-full flex-row items-center gap-3 rounded-xl border px-4 py-3 ${
        primary
          ? 'border-primary/60 bg-primary/10'
          : 'border-border bg-background/40'
      }`}
      focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
    >
      <Icon as={icon} size="sm" className={primary ? 'text-primary' : 'text-muted-foreground'} />
      <VStack className="flex-1">
        <Text bold={primary} className={primary ? 'text-foreground' : 'text-foreground'}>
          {label}
        </Text>
        {!!sublabel && (
          <Text size="xs" className="text-muted-foreground">
            {sublabel}
          </Text>
        )}
      </VStack>
    </Focusable>
  );

  const at = entry ? formatProgressClock(entry.position) : '0:00';

  return (
    <>
      <Modal
        visible={visible && !lobbyOpen}
        transparent
        animationType="fade"
        onRequestClose={onClose}
      >
        {/* Scrim closes on outside tap; the inner card swallows taps. */}
        <Pressable
          style={StyleSheet.absoluteFill}
          className="bg-background/80"
          onPress={onClose}
        >
          <Box className="flex-1 items-center justify-center px-6">
            <Pressable className="w-full max-w-sm rounded-2xl bg-card p-5" onPress={() => {}}>
              <VStack space="xs">
                <Heading size="md" bold className="text-foreground" numberOfLines={2}>
                  {title}
                </Heading>
                <Text size="sm" className="text-muted-foreground">
                  {entry
                    ? tt('watchmode.stoppedAt', { at }) +
                      (entry.season != null && entry.episode != null
                        ? tt('watchmode.seasonEpisodeAt', {
                            s: entry.season,
                            e: entry.episode,
                          })
                        : '')
                    : tt('watchmode.howTo')}
                </Text>

                <Text size="xs" bold className="mt-4 text-muted-foreground">
                  {tt('watchmode.resumeGroup')}
                </Text>
                <VStack space="sm">
                  {renderRow(
                    'resume-solo',
                    Play,
                    tt('watchmode.resumeSolo', { at }),
                    undefined,
                    () => {
                      if (!entry) return;
                      onClose();
                      onSolo({
                        resumeFrom: entry.position,
                        season: entry.season,
                        episode: entry.episode,
                      });
                    },
                    true,
                    true,
                  )}
                  {renderRow(
                    'resume-room',
                    Users,
                    tt('watchmode.resumeRoom', { at }),
                    undefined,
                    () => openRoom('resume'),
                  )}
                </VStack>

                <Text size="xs" bold className="mt-4 text-muted-foreground">
                  {tt('watchmode.overGroup')}
                </Text>
                <VStack space="sm">
                  {renderRow('over-solo', RotateCcw, tt('watchmode.overSolo'), undefined, () => {
                    onClose();
                    onSolo({});
                  })}
                  {renderRow('over-room', Users, tt('watchmode.overRoom'), undefined, () =>
                    openRoom('over'),
                  )}
                </VStack>
              </VStack>
            </Pressable>
          </Box>
        </Pressable>
      </Modal>

      {/* The ROOM path: lobby with the content pre-attached and the clock
       *  seeded at the saved position (or 0 for start-over). v4.5.2 — a
       *  YouTube row must re-enter through its stored upload identity:
       *  partyContentFromItem would hand the room a tmdbId-0 movie whose
       *  by-title scrape dead-ends (the «ارتباك عند المتابعة جماعي»
       *  report); partyContentFromYoutube keeps every member resolving
       * the same upload natively. */}
      {lobbyOpen && (
        <PartyLobbyModal
          visible={lobbyOpen}
          content={(() => {
            // v4.5.2 — a YouTube row re-enters through its stored upload
            // identity: partyContentFromItem would hand the room a tmdbId-0
            // movie whose by-title scrape dead-ends (the «ارتباك عند
            // المتابعة جماعي» report); partyContentFromYoutube keeps every
            // member resolving the same upload natively.
            const yt = youtubeIdentityOf(item);
            return yt
              ? partyContentFromYoutube({
                  videoId: yt.videoId,
                  title: yt.title,
                  channel: yt.channel ?? undefined,
                  durationSec: yt.durationSec,
                })
              : partyContentFromItem(item, entry?.season, entry?.episode);
          })()}
          clock={{
            positionSeconds: lobbyMode === 'resume' ? (entry?.position ?? 0) : 0,
            paused: true,
            updatedAt: Date.now(),
          }}
          onPlayTogether={() => {
            setLobbyOpen(false);
            onClose();
            navigation.navigate('Room', {});
          }}
          onClose={closeAll}
        />
      )}
    </>
  );
};

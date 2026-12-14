import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Keyboard,
  Modal,
  Pressable,
  RefreshControl,
  StyleSheet,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Play, Search, SquarePlay as SquarePlayIcon, Users, X } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Heading } from '@/components/ui/heading';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Image } from '@/components/ui/image';
import { Input, InputField, InputIcon, InputSlot } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Button, ButtonText } from '@/components/ui/button';
import { Focusable } from '@/src/components/Focusable';
import { useDebounce } from '@/src/hooks/useDebounce';
import { useDeviceKind } from '@/src/hooks/useDeviceKind';
import { useWatchParty } from '@/src/hooks/useWatchParty';
import { useLanguage } from '@/src/i18n';
import { PARTY_DISPLAY_NAME_MAX } from '@/src/party/displayName';
import {
  roomNameError,
  roomPasswordError,
  ROOM_NAME_MAX,
} from '@/src/party/protocol';
import { partyContentFromYoutube } from '@/src/party/content';
import {
  clearYoutubeDiscoveryCaches,
  searchYoutubeVideos,
  youtubeTrending,
  type YoutubeVideoSummary,
} from '@/src/providers/arabic/youtubeDiscover';
import {
  YouTubeVideoCard,
  youtubeDurationLabel,
} from '@/src/components/youtube/YouTubeVideoCard';
import { youtubeIdentityUri } from '@/src/utils/youtubeVideoId';
import type { MediaItem } from '@/src/types';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import type { RootStackParamList } from '@/src/navigation/types';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** The synthetic MediaItem a direct-source YouTube playback mounts with —
 *  PlayerCore needs an item; id 0 carries no TMDB identity. */
const youtubePlayerItem = (video: YoutubeVideoSummary): MediaItem => ({
  id: 0,
  title: video.title,
  overview: '',
  poster_path: null,
  backdrop_path: null,
  release_date: undefined,
  media_type: 'movie',
});

/**
 * v4.5.0 — the YouTube tab: search + trending on the NewPipeExtractor
 * engine (see `youtubeDiscover.ts`), one tap from either solo playback or
 * a synced watch-party room. EVERY playback stays a native
 * `flick-youtube://watch/<videoId>` identity resolved inside the ONE
 * <Video> player — no WebView, so the room clock never changes shape.
 */
export const YouTubeScreen = () => {
  const { tt } = useLanguage();
  const navigation = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const deviceKind = useDeviceKind();
  const {
    enabled: partyEnabled,
    createRoom,
    displayName,
    setDisplayName,
  } = useWatchParty();

  const [query, setQuery] = useState('');
  const debounced = useDebounce(query, 450);
  const [trending, setTrending] = useState<YoutubeVideoSummary[]>([]);
  const [trendingLoading, setTrendingLoading] = useState(true);
  const [results, setResults] = useState<YoutubeVideoSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // The card the action sheet is open for (null = closed).
  const [sheetVideo, setSheetVideo] = useState<YoutubeVideoSummary | null>(null);
  // The room-creation form for the sheet's video.
  const [roomFormOpen, setRoomFormOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState(displayName);
  const [roomName, setRoomName] = useState('');
  const [roomPassword, setRoomPassword] = useState('');
  const [roomBusy, setRoomBusy] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);

  useEffect(() => {
    setNameDraft(displayName);
  }, [displayName]);

  const hasQuery = debounced.trim().length >= 2;
  const data = hasQuery ? results : trending;

  // Trending loads once (and on retry/pull-to-refresh).
  useEffect(() => {
    let cancelled = false;
    setTrendingLoading(true);
    setError(null);
    void youtubeTrending(10_000)
      .then((rows) => {
        if (cancelled) return;
        setTrending(rows);
      })
      .catch(() => {
        // Keep the friendly error only when there is nothing to show.
        if (!cancelled && !trending.length) setError(tt('yt.error'));
      })
      .finally(() => {
        if (!cancelled) setTrendingLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  // Debounced search.
  useEffect(() => {
    const q = debounced.trim();
    if (q.length < 2) {
      setResults([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void searchYoutubeVideos(q, 9_000)
      .then((rows) => {
        if (cancelled) return;
        setResults(rows);
      })
      .catch(() => {
        if (!cancelled) setError(tt('yt.error'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [debounced, tt]);

  const refresh = useCallback(() => {
    clearYoutubeDiscoveryCaches();
    setAttempt((n) => n + 1);
  }, []);

  const openSheet = useCallback((video: YoutubeVideoSummary) => {
    Keyboard.dismiss();
    setSheetVideo(video);
  }, []);

  /** «شاهد الآن» — the solo player on the video's own identity URI. */
  const watchNow = useCallback(
    (video: YoutubeVideoSummary) => {
      setSheetVideo(null);
      let directSource: string;
      try {
        directSource = youtubeIdentityUri(video.videoId, {
          title: video.title,
          channel: video.channel,
          durationSec: video.durationSec || undefined,
        });
      } catch {
        return;
      }
      navigation.navigate('Player', {
        item: youtubePlayerItem(video),
        title: video.title,
        directSource,
        youtube: {
          videoId: video.videoId,
          title: video.title,
          channel: video.channel,
          durationSec: video.durationSec || undefined,
        },
      });
    },
    [navigation],
  );

  /** «غرفة مشاهدة» — open the create-room form prefilled for the video. */
  const openRoomForm = useCallback(() => {
    if (!sheetVideo) return;
    setRoomName(sheetVideo.title.slice(0, ROOM_NAME_MAX).trim());
    setRoomPassword('');
    setRoomError(null);
    setRoomFormOpen(true);
  }, [sheetVideo]);

  const createRoomForVideo = useCallback(async () => {
    if (!sheetVideo || roomBusy) return;
    const invalidName = roomNameError(roomName);
    if (invalidName) {
      setRoomError(invalidName);
      return;
    }
    const invalidPassword = roomPasswordError(roomPassword);
    if (invalidPassword) {
      setRoomError(invalidPassword);
      return;
    }
    setRoomBusy(true);
    setRoomError(null);
    try {
      await setDisplayName(nameDraft);
      await createRoom({
        name: roomName.trim(),
        password: roomPassword.trim(),
        content: partyContentFromYoutube(sheetVideo),
      });
      setRoomFormOpen(false);
      setSheetVideo(null);
      navigation.navigate('Room', {});
    } catch (e) {
      setRoomError(
        e instanceof Error ? e.message : tt('rooms.err.create'),
      );
    } finally {
      setRoomBusy(false);
    }
  }, [
    sheetVideo,
    roomBusy,
    roomName,
    roomPassword,
    nameDraft,
    setDisplayName,
    createRoom,
    navigation,
    tt,
  ]);

  const renderCard = useCallback(
    ({ item }: { item: YoutubeVideoSummary }) => (
      <YouTubeVideoCard video={item} onPress={openSheet} />
    ),
    [openSheet],
  );

  const columns = deviceKind === 'tablet' ? 3 : 2;
  const showSpinner = loading || (trendingLoading && !hasQuery);
  const showError = !loading && !trendingLoading && error != null;

  return (
    <Box
      className="flex-1 bg-background"
      style={{ paddingTop: insets.top + 8, paddingHorizontal: 16 }}
    >
      {/* heading + search bar */}
      <HStack space="xs" className="mb-2 items-center">
        <Icon as={SquarePlayIcon} size="lg" className="text-destructive" />
        <Heading size="xl" bold className="text-foreground">
          {tt('yt.heading')}
        </Heading>
      </HStack>
      <Input className="mb-4 h-12 rounded-full bg-card">
        <InputSlot className="pl-3">
          <InputIcon as={Search} className="text-muted-foreground" />
        </InputSlot>
        <InputField
          placeholder={tt('yt.searchPlaceholder')}
          value={query}
          onChangeText={setQuery}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          onSubmitEditing={() => Keyboard.dismiss()}
          className="text-foreground"
        />
        {query.length > 0 ? (
          <InputSlot className="pr-3">
            <Pressable
              onPress={() => {
                setQuery('');
                setResults([]);
              }}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={tt('search.clear')}
            >
              <Icon as={X} size="sm" className="text-muted-foreground" />
            </Pressable>
          </InputSlot>
        ) : null}
      </Input>

      {showSpinner ? (
        <Box className="flex-1 items-center justify-center">
          <Spinner size="large" color="#E50914" />
        </Box>
      ) : null}

      {showError ? (
        <VStack className="flex-1 items-center justify-center px-6">
          <Icon
            as={SquarePlayIcon}
            size="xl"
            className="mb-3 text-muted-foreground"
          />
          <Text className="mb-4 text-center text-muted-foreground">
            {error}
          </Text>
          <Button onPress={refresh} accessibilityLabel={tt('yt.retry')}>
            <ButtonText>{tt('yt.retry')}</ButtonText>
          </Button>
        </VStack>
      ) : null}

      {!showSpinner && !showError ? (
        <FlatList
          /* RN invariant: a live FlatList whose numColumns changes (a
           * foldable unfolding switches phone↔tablet) throws and kills
           * release builds — key on the column count to remount instead. */
          key={columns}
          data={data}
          keyExtractor={(v) => v.videoId}
          numColumns={columns}
          contentContainerStyle={{ paddingBottom: 32 }}
          renderItem={renderCard}
          refreshControl={
            hasQuery ? undefined : (
              <RefreshControl
                refreshing={trendingLoading && trending.length > 0}
                onRefresh={refresh}
                tintColor="#E50914"
                colors={['#E50914']}
              />
            )
          }
          ListHeaderComponent={
            !hasQuery && data.length ? (
              <Text size="sm" bold className="mb-2 text-muted-foreground">
                {tt('yt.trending')}
              </Text>
            ) : null
          }
          ListEmptyComponent={
            <Box className="w-full items-center pt-10">
              <Icon as={Search} size="xl" className="text-muted-foreground" />
              <Text className="mt-3 text-muted-foreground">
                {hasQuery ? tt('yt.noResults') : tt('yt.trendingEmpty')}
              </Text>
            </Box>
          }
        />
      ) : null}

      {/* ------------------------- video action sheet ---------------------- */}
      <Modal
        visible={!!sheetVideo}
        transparent
        animationType="fade"
        onRequestClose={() => setSheetVideo(null)}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          className="items-center justify-center bg-black/70 px-6"
          onPress={() => setSheetVideo(null)}
        >
          <Pressable
            className="w-full max-w-md rounded-2xl bg-card p-5"
            onPress={() => {}}
          >
            {sheetVideo ? (
              <VStack space="sm">
                <Box className="relative aspect-video w-full overflow-hidden rounded-xl bg-muted">
                  <Image
                    source={{ uri: sheetVideo.thumbnailUrl }}
                    alt={sheetVideo.title}
                    resizeMode="cover"
                    className="h-full w-full"
                  />
                  {youtubeDurationLabel(sheetVideo.durationSec) ? (
                    <Box className="absolute bottom-2 right-2 rounded bg-black/80 px-1.5 py-0.5">
                      <Text size="xs" bold className="text-white">
                        {youtubeDurationLabel(sheetVideo.durationSec)}
                      </Text>
                    </Box>
                  ) : null}
                </Box>
                <Heading size="md" bold className="text-foreground">
                  {sheetVideo.title}
                </Heading>
                <Text size="sm" className="text-muted-foreground">
                  {sheetVideo.channel}
                </Text>

                <Focusable
                  onPress={() => watchNow(sheetVideo)}
                  className="mt-2 w-full flex-row items-center justify-center gap-2 rounded-lg bg-primary px-4 py-3"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <Icon as={Play} size="sm" className="text-primary-foreground" />
                  <Text bold className="text-primary-foreground">
                    {tt('yt.watchNow')}
                  </Text>
                </Focusable>

                {partyEnabled ? (
                  <>
                    <Focusable
                      onPress={openRoomForm}
                      className="w-full flex-row items-center justify-center gap-2 rounded-lg border border-border px-4 py-3"
                      focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                    >
                      <Icon as={Users} size="sm" className="text-foreground" />
                      <Text bold className="text-foreground">
                        {tt('yt.watchTogether')}
                      </Text>
                    </Focusable>
                    <Text size="xs" className="text-center text-muted-foreground">
                      {tt('yt.roomIntro')}
                    </Text>
                  </>
                ) : null}
              </VStack>
            ) : null}
          </Pressable>
        </Pressable>
      </Modal>

      {/* --------------------------- create-room form ---------------------- */}
      <Modal
        visible={roomFormOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setRoomFormOpen(false)}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          className="items-center justify-center bg-black/70 px-6"
          onPress={() => setRoomFormOpen(false)}
        >
          <Pressable
            className="w-full max-w-md rounded-2xl bg-card p-5"
            onPress={() => {}}
          >
            <VStack space="md">
              <Heading size="lg" bold className="text-foreground">
                {tt('yt.watchTogether')}
              </Heading>
              {sheetVideo ? (
                <HStack space="xs" className="items-center">
                  <Box className="h-12 w-20 overflow-hidden rounded-md bg-muted">
                    <Image
                      source={{ uri: sheetVideo.thumbnailUrl }}
                      alt={sheetVideo.title}
                      resizeMode="cover"
                      className="h-full w-full"
                    />
                  </Box>
                  <Text size="sm" numberOfLines={2} className="flex-1 text-foreground">
                    {sheetVideo.title}
                  </Text>
                </HStack>
              ) : null}
              <VStack space="xs">
                <Text size="sm" className="text-muted-foreground">
                  {tt('rooms.yourName')}
                </Text>
                <Input>
                  <InputField
                    value={nameDraft}
                    onChangeText={setNameDraft}
                    placeholder={tt('rooms.nameHint')}
                    autoCorrect={false}
                    maxLength={PARTY_DISPLAY_NAME_MAX}
                    editable={!roomBusy}
                    returnKeyType="next"
                    onSubmitEditing={() => void createRoomForVideo()}
                  />
                </Input>
              </VStack>
              <VStack space="xs">
                <Text size="sm" className="text-muted-foreground">
                  {tt('rooms.roomName')}
                </Text>
                <Input>
                  <InputField
                    value={roomName}
                    onChangeText={setRoomName}
                    placeholder={tt('rooms.nameExample')}
                    autoCorrect={false}
                    maxLength={ROOM_NAME_MAX}
                    editable={!roomBusy}
                    returnKeyType="next"
                    onSubmitEditing={() => void createRoomForVideo()}
                  />
                </Input>
              </VStack>
              <VStack space="xs">
                <Text size="sm" className="text-muted-foreground">
                  {tt('rooms.passwordReq')}
                </Text>
                <Input>
                  <InputField
                    value={roomPassword}
                    onChangeText={setRoomPassword}
                    placeholder={tt('rooms.passHint')}
                    secureTextEntry
                    autoCorrect={false}
                    maxLength={64}
                    editable={!roomBusy}
                    returnKeyType="go"
                    onSubmitEditing={() => void createRoomForVideo()}
                  />
                </Input>
                <Text size="xs" className="text-muted-foreground">
                  {tt('rooms.passHelp')}
                </Text>
              </VStack>
              {roomError ? (
                <Text size="sm" className="text-destructive">
                  {roomError}
                </Text>
              ) : null}
              <HStack space="sm" className="justify-end">
                <Focusable
                  onPress={() => setRoomFormOpen(false)}
                  className="rounded-md border border-border px-4 py-2"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <Text className="text-foreground">{tt('rooms.cancel')}</Text>
                </Focusable>
                <Focusable
                  onPress={() => void createRoomForVideo()}
                  className="rounded-md bg-primary px-4 py-2"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <HStack space="xs" className="items-center">
                    {roomBusy ? <Spinner size="small" color="#ffffff" /> : null}
                    <Text bold className="text-primary-foreground">
                      {roomBusy ? tt('rooms.creating') : tt('rooms.createAction')}
                    </Text>
                  </HStack>
                </Focusable>
              </HStack>
            </VStack>
          </Pressable>
        </Pressable>
      </Modal>
    </Box>
  );
};

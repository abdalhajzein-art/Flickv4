import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Keyboard,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Play, Globe as GlobeIcon, Search, Star, Tv as TvIcon, Users, X } from 'lucide-react-native';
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
import { partyContentFromChannel } from '@/src/party/content';
import {
  clearCountryCache,
  clearGlobalCache,
  isLiveFavorite,
  loadCountryChannels,
  loadGlobalChannels,
  loadLiveFavorites,
  liveChannelIdentityUri,
  saveLiveFavorites,
  toggleLiveFavorite,
} from '@/src/services/LiveTVService';
import { filterLiveChannels } from '@/src/services/livePlaylist';
import type { LiveChannel } from '@/src/services/livePlaylist';
import {
  findLiveCountry,
  LIVE_COUNTRIES,
  LIVE_DEFAULT_COUNTRY,
  liveCountryName,
} from '@/src/constants/liveCountries';
import { LiveChannelCard } from '@/src/components/tv/LiveChannelCard';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import type { MediaItem } from '@/src/types';
import type { RootStackParamList } from '@/src/navigation/types';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** The synthetic MediaItem a live-channel playback mounts with — id 0
 *  carries no TMDB identity (the channel's own logo is the poster). */
const livePlayerItem = (channel: LiveChannel): MediaItem => ({
  id: 0,
  title: channel.name,
  overview: '',
  poster_path: channel.logo,
  backdrop_path: null,
  release_date: undefined,
  media_type: 'movie',
});

/** Country chip row key: 'fav' = favorites, 'all' = the global index,
 *  else a playlist country code. */
type RowKey = 'fav' | 'all' | string;

/**
 * v4.6.0 — the Live TV tab: free-to-air satellite channels by country
 * (the public iptv-org index), one tap from solo live playback or a
 * SYNCED watch-party room. Every playback stays a native
 * `flick-live://channel/<id>` identity resolved inside the ONE <Video>
 * player — the exact v4.5.0 YouTube law, so the room clock never
 * changes shape.
 */
export const LiveTVScreen = () => {
  const { tt, language } = useLanguage();
  const navigation = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const deviceKind = useDeviceKind();
  const {
    enabled: partyEnabled,
    createRoom,
    displayName,
    setDisplayName,
  } = useWatchParty();

  // 'fav' (favorites) or a country playlist code.
  const [row, setRow] = useState<RowKey>(LIVE_DEFAULT_COUNTRY);
  const [channels, setChannels] = useState<LiveChannel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const [favorites, setFavorites] = useState<LiveChannel[]>([]);
  const [query, setQuery] = useState('');
  const debounced = useDebounce(query, 350);

  // The channel the action sheet is open for (null = closed).
  const [sheetChannel, setSheetChannel] = useState<LiveChannel | null>(null);
  // The room-creation form for the sheet's channel.
  const [roomFormOpen, setRoomFormOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState(displayName);
  const [roomName, setRoomName] = useState('');
  const [roomPassword, setRoomPassword] = useState('');
  const [roomBusy, setRoomBusy] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);

  useEffect(() => {
    setNameDraft(displayName);
  }, [displayName]);

  // Favorites load once (and on every tab mount — cheap local read).
  useEffect(() => {
    let cancelled = false;
    void loadLiveFavorites().then((rows) => {
      if (!cancelled) setFavorites(rows);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // The selected row's channels. Favorites are local; a country fetches
  // its small playlist; 'all' fetches the GLOBAL index (~2.6 MB, cached)
  // — the only place the famous channels (MBC 1/3/4, Al Jazeera, LBC…)
  // are listed, because the country playlists are filtered subsets.
  useEffect(() => {
    if (row === 'fav') {
      setChannels(favorites);
      setLoading(false);
      setError(null);
      return;
    }
    const seq = ++loadSeqRef.current;
    let cancelled = false;
    setLoading(true);
    setError(null);
    const load =
      row === 'all'
        ? loadGlobalChannels()
        : loadCountryChannels(row);
    void load
      .then((rows) => {
        if (cancelled || seq !== loadSeqRef.current) return;
        setChannels(rows);
      })
      .catch(() => {
        if (!cancelled && seq === loadSeqRef.current) {
          setChannels([]);
          setError(tt('tv.error'));
        }
      })
      .finally(() => {
        if (!cancelled && seq === loadSeqRef.current) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row, attempt]);

  const refresh = useCallback(() => {
    if (row === 'fav') return;
    const clear =
      row === 'all' ? clearGlobalCache() : clearCountryCache(row);
    void clear.then(() => setAttempt((n) => n + 1));
  }, [row]);

  const toggleFavorite = useCallback(
    (channel: LiveChannel) => {
      setFavorites((prev) => {
        const next = toggleLiveFavorite(prev, channel);
        void saveLiveFavorites(next);
        return next;
      });
    },
    [],
  );

  const countryLabel = (code: string): string => {
    if (!code) return tt('tv.international');
    const entry = findLiveCountry(code);
    return entry ? liveCountryName(entry, language) : code.toUpperCase();
  };

  const visible = filterLiveChannels(channels, debounced);
  const searching = debounced.trim().length >= 2;
  const columns = deviceKind === 'tablet' ? 4 : 2;

  /** «شاهد الآن» — the solo player on the channel's identity URI. */
  const watchNow = useCallback(
    (channel: LiveChannel) => {
      setSheetChannel(null);
      navigation.navigate('Player', {
        item: livePlayerItem(channel),
        title: channel.name,
        directSource: liveChannelIdentityUri(channel),
        live: {
          channelId: channel.id,
          title: channel.name,
          country: channel.country,
          logo: channel.logo,
        },
      });
    },
    [navigation],
  );

  /** «غرفة مشاهدة» — open the create-room form prefilled for the channel. */
  const openRoomForm = useCallback(() => {
    if (!sheetChannel) return;
    setRoomName(`${sheetChannel.name} · ${countryLabel(sheetChannel.country)}`.slice(0, ROOM_NAME_MAX).trim());
    setRoomPassword('');
    setRoomError(null);
    setRoomFormOpen(true);
  }, [sheetChannel, language]);

  const createRoomForChannel = useCallback(async () => {
    if (!sheetChannel || roomBusy) return;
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
        content: partyContentFromChannel(sheetChannel),
      });
      setRoomFormOpen(false);
      setSheetChannel(null);
      navigation.navigate('Room', {});
    } catch (e) {
      setRoomError(
        e instanceof Error ? e.message : tt('rooms.err.create'),
      );
    } finally {
      setRoomBusy(false);
    }
  }, [
    sheetChannel,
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
    ({ item }: { item: LiveChannel }) => (
      <LiveChannelCard
        channel={item}
        onPress={setSheetChannel}
        favorite={isLiveFavorite(favorites, item.id)}
        onToggleFavorite={toggleFavorite}
      />
    ),
    [favorites, toggleFavorite],
  );

  const rowTitle =
    row === 'fav'
      ? tt('tv.favorites')
      : row === 'all'
        ? tt('tv.allCountries')
        : countryLabel(row);

  return (
    <Box
      className="flex-1 bg-background"
      style={{ paddingTop: insets.top + 8, paddingHorizontal: 16 }}
    >
      {/* heading + search bar */}
      <HStack space="xs" className="mb-2 items-center">
        <Icon as={TvIcon} size="lg" className="text-destructive" />
        <Heading size="xl" bold className="text-foreground">
          {tt('tv.heading')}
        </Heading>
      </HStack>
      <Input className="mb-3 h-12 rounded-full bg-card">
        <InputSlot className="pl-3">
          <InputIcon as={Search} className="text-muted-foreground" />
        </InputSlot>
        <InputField
          placeholder={tt('tv.searchPlaceholder')}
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

      {/* country chips — v4.6.1 LAYOUT LAW: a horizontal RN ScrollView's
       * built-in style carries flexGrow:1, so inside this column it used
       * to STEAL vertical space from the grid below and every chip
       * stretched into a giant capsule with its label pinned to the
       * border (the «التمدد وقطع الكلمة» report). grow-0 shrink-0 pins
       * the row to its content height; alignItems:center keeps each
       * chip at its natural size instead of stretching to the row. */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        className="mb-3 grow-0 shrink-0"
        contentContainerStyle={{ gap: 8, paddingRight: 8, alignItems: 'center' }}
      >
        <Focusable
          onPress={() => setRow('fav')}
          className={`flex-row items-center gap-1.5 rounded-full px-3.5 py-2 ${
            row === 'fav' ? 'bg-primary' : 'border border-border bg-card'
          }`}
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <Icon
            as={Star}
            size="xs"
            className={row === 'fav' ? 'text-primary-foreground' : 'text-muted-foreground'}
          />
          <Text
            size="xs"
            bold
            className={row === 'fav' ? 'text-primary-foreground' : 'text-foreground'}
          >
            {tt('tv.favorites')}
            {favorites.length ? ` (${favorites.length})` : ''}
          </Text>
        </Focusable>
        <Focusable
          onPress={() => setRow('all')}
          className={`flex-row items-center gap-1.5 rounded-full px-3.5 py-2 ${
            row === 'all' ? 'bg-primary' : 'border border-border bg-card'
          }`}
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <Icon
            as={GlobeIcon}
            size="xs"
            className={row === 'all' ? 'text-primary-foreground' : 'text-muted-foreground'}
          />
          <Text
            size="xs"
            bold
            className={row === 'all' ? 'text-primary-foreground' : 'text-foreground'}
          >
            {tt('tv.all')}
          </Text>
        </Focusable>
        {LIVE_COUNTRIES.map((country) => {
          const active = row === country.code;
          return (
            <Focusable
              key={country.code}
              onPress={() => setRow(country.code)}
              className={`flex-row items-center rounded-full px-3.5 py-2 ${
                active ? 'bg-primary' : 'border border-border bg-card'
              }`}
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <Text
                size="xs"
                bold
                className={active ? 'text-primary-foreground' : 'text-foreground'}
              >
                {liveCountryName(country, language)}
              </Text>
            </Focusable>
          );
        })}
      </ScrollView>

      {/* the row's grid */}
      {loading && row !== 'fav' ? (
        <Box className="flex-1 items-center justify-center">
          <Spinner size="large" color="#E50914" />
          <Text className="mt-3 text-muted-foreground">
            {tt('tv.loadingChannels')}
          </Text>
        </Box>
      ) : error != null ? (
        <VStack className="flex-1 items-center justify-center px-6">
          <Icon as={TvIcon} size="xl" className="mb-3 text-muted-foreground" />
          <Text className="mb-4 text-center text-muted-foreground">{error}</Text>
          <Button onPress={refresh} accessibilityLabel={tt('yt.retry')}>
            <ButtonText>{tt('yt.retry')}</ButtonText>
          </Button>
        </VStack>
      ) : (
        <FlatList
          /* RN invariant: a live FlatList whose numColumns changes (a
           * foldable unfolding switches phone↔tablet) throws — key on the
           * column count to remount instead. */
          key={columns}
          data={visible}
          keyExtractor={(ch) => ch.id}
          numColumns={columns}
          contentContainerStyle={{ paddingBottom: 32 }}
          renderItem={renderCard}
          refreshControl={
            row === 'fav' ? undefined : (
              <RefreshControl
                refreshing={false}
                onRefresh={refresh}
                tintColor="#E50914"
                colors={['#E50914']}
              />
            )
          }
          ListHeaderComponent={
            visible.length ? (
              <Box className="mb-2">
                <Text size="sm" bold className="text-muted-foreground">
                  {searching ? tt('tv.resultsIn', { row: rowTitle }) : rowTitle}
                </Text>
                {/* v4.6.1 — the country playlists are FILTERED SUBSETS: a
                    channel the user swears exists may simply live in a
                    DIFFERENT country's list (MBC 1 → الإمارات). When a
                    country search comes back thin, offer the global index
                    instead of leaving the user «عم ابحث بالتبويب الغلط». */}
                {searching && row !== 'all' && row !== 'fav' && visible.length <= 3 ? (
                  <Focusable
                    onPress={() => setRow('all')}
                    className="mt-2 self-start flex-row items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5"
                    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                  >
                    <Icon as={GlobeIcon} size="xs" className="text-primary" />
                    <Text size="2xs" bold className="text-foreground">
                      {tt('tv.searchAll')}
                    </Text>
                  </Focusable>
                ) : null}
              </Box>
            ) : null
          }
          ListEmptyComponent={
            !loading ? (
              <Box className="w-full items-center pt-10">
                <Icon
                  as={row === 'fav' ? Star : TvIcon}
                  size="xl"
                  className="text-muted-foreground"
                />
                <Text className="mt-3 text-center text-muted-foreground">
                  {row === 'fav'
                    ? tt('tv.favEmpty')
                    : searching
                      ? tt('tv.noResults')
                      : tt('tv.rowEmpty')}
                </Text>
                {searching && row !== 'all' && row !== 'fav' ? (
                  <Focusable
                    onPress={() => setRow('all')}
                    className="mt-4 flex-row items-center gap-1.5 rounded-full bg-primary px-4 py-2"
                    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                  >
                    <Icon as={GlobeIcon} size="xs" className="text-primary-foreground" />
                    <Text size="xs" bold className="text-primary-foreground">
                      {tt('tv.searchAll')}
                    </Text>
                  </Focusable>
                ) : null}
              </Box>
            ) : null
          }
        />
      )}

      {/* ------------------------ channel action sheet ---------------------- */}
      <Modal
        visible={!!sheetChannel}
        transparent
        animationType="fade"
        onRequestClose={() => setSheetChannel(null)}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          className="items-center justify-center bg-black/70 px-6"
          onPress={() => setSheetChannel(null)}
        >
          <Pressable
            className="w-full max-w-md rounded-2xl bg-card p-5"
            onPress={() => {}}
          >
            {sheetChannel ? (
              <VStack space="sm">
                <Box className="relative aspect-video w-full items-center justify-center overflow-hidden rounded-xl bg-black">
                  {sheetChannel.logo ? (
                    <Image
                      source={{ uri: sheetChannel.logo }}
                      alt={sheetChannel.name}
                      resizeMode="contain"
                      className="h-full w-full"
                    />
                  ) : (
                    <Text size="xl" bold className="text-muted-foreground">
                      {sheetChannel.name}
                    </Text>
                  )}
                  <Box className="absolute left-2 top-2 flex-row items-center gap-1 rounded bg-destructive px-1.5 py-0.5">
                    <Box className="h-1.5 w-1.5 rounded-full bg-white" />
                    <Text size="2xs" bold className="text-white">
                      LIVE
                    </Text>
                  </Box>
                </Box>
                <Heading size="md" bold className="text-foreground">
                  {sheetChannel.name}
                </Heading>
                <Text size="sm" className="text-muted-foreground">
                  {`${countryLabel(sheetChannel.country)}${
                    sheetChannel.group ? ` · ${sheetChannel.group}` : ''
                  }`}
                </Text>

                <Focusable
                  onPress={() => watchNow(sheetChannel)}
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
                      {tt('tv.roomIntro')}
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
              {sheetChannel ? (
                <HStack space="xs" className="items-center">
                  <Box className="h-12 w-20 items-center justify-center overflow-hidden rounded-md bg-black">
                    {sheetChannel.logo ? (
                      <Image
                        source={{ uri: sheetChannel.logo }}
                        alt={sheetChannel.name}
                        resizeMode="contain"
                        className="h-full w-full"
                      />
                    ) : (
                      <Text size="xs" bold className="text-muted-foreground">
                        {sheetChannel.name.slice(0, 12)}
                      </Text>
                    )}
                  </Box>
                  <Text size="sm" numberOfLines={2} className="flex-1 text-foreground">
                    {sheetChannel.name}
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
                    onSubmitEditing={() => void createRoomForChannel()}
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
                    onSubmitEditing={() => void createRoomForChannel()}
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
                    onSubmitEditing={() => void createRoomForChannel()}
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
                  onPress={() => void createRoomForChannel()}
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

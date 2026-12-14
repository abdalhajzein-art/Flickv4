import { useCallback, useMemo, useState } from 'react';
import { useWindowDimensions } from 'react-native';
import { RefreshControl } from 'react-native';
import Animated, {
  clamp,
  useAnimatedScrollHandler,
  useSharedValue,
} from 'react-native-reanimated';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Box } from '@/components/ui/box';
import { Button, ButtonText } from '@/components/ui/button';
import { Center } from '@/components/ui/center';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { VStack } from '@/components/ui/vstack';
import { AppHeader } from '@/src/components/AppHeader';
import { HeroCarousel } from '@/src/components/HeroCarousel';
import { ContentRow } from '@/src/components/ContentRow';
import { CatalogRow } from '@/src/components/CatalogRow';
import { BrowseChips } from '@/src/components/BrowseChips';
import { GenreGrid } from '@/src/components/GenreGrid';
import { useHomeData } from '@/src/hooks/useHomeData';
import { useMyList } from '@/src/hooks/useMyList';
import { useContinueWatching, type ContinueWatchingEntry } from '@/src/hooks/useContinueWatching';
import { useLanguage } from '@/src/i18n';
import {
  WatchModeSheet,
  type WatchModeSoloOptions,
} from '@/src/components/WatchModeSheet';
import { useDeviceKind } from '@/src/hooks/useDeviceKind';
import {
  getReleaseDate,
  getTitle,
  youtubeIdentityOf,
  type MediaItem,
} from '@/src/types';
import { getComingSoon } from '@/src/utils/comingSoon';
import { youtubeIdentityUri } from '@/src/utils/youtubeVideoId';
import type { RootStackParamList } from '@/src/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** Scroll distance (px) over which the sticky AppHeader fades from fully
 * transparent (over the hero) to a solid backdrop. */
const HEADER_FADE_DISTANCE = 140;

export const HomeScreen = () => {
  const navigation = useNavigation<Nav>();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const deviceKind = useDeviceKind();
  const { hero, rows, loading, error, refreshing, refresh } = useHomeData();
  const { items: myList, isInList, toggle } = useMyList();
  const { entries: continueWatching, remove: removeContinue } =
    useContinueWatching();
  const { tt } = useLanguage();

  // Row-scoped selection mode: long-pressing a card in "Continue Watching"
  // only affects that row (and same for "My List"). Users tap "Done" in the
  // header to exit selection mode without deleting anything.
  const [cwSelecting, setCwSelecting] = useState(false);
  const [myListSelecting, setMyListSelecting] = useState(false);

  // Drives the sticky AppHeader's fade-in backdrop + logo shrink as the hero
  // scrolls out of view — see AppHeader's `progress` prop.
  const headerProgress = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((event) => {
    headerProgress.value = clamp(
      event.contentOffset.y / HEADER_FADE_DISTANCE,
      0,
      1,
    );
  });

  // STABLE CALLBACKS (the home re-render storm): the Continue-Watching
  // context updates every ~5 s while a room's player is running (progress
  // saves), which re-renders this screen each time. Every function below
  // used to be a fresh closure per render, defeating any child memoization
  // — all rows/cards/hero re-rendered on every save, stealing JS-thread
  // time from the room. With stable identities + memoized children, those
  // re-renders now walk a cheap tree (only the one changed progress bar
  // actually re-renders).
  const openDetail = useCallback(
    (item: MediaItem) => navigation.navigate('Detail', { item }),
    [navigation],
  );

  // Every playback entry point of a title with saved progress asks again —
  // resume/restart × solo/room — instead of silently resuming the SOLO
  // player. Titles without progress keep the direct solo flow.
  const [modeSheet, setModeSheet] = useState<{
    item: MediaItem;
    entry: ContinueWatchingEntry;
  } | null>(null);

  const findProgress = useCallback(
    (item: MediaItem) =>
      continueWatching.find(
        (e) =>
          // v4.5.2 — YouTube rows share id 0: the upload's OWN identity is
          // the match (two different videos must never swap progress).
          youtubeIdentityOf(e.item)?.videoId ===
            youtubeIdentityOf(item)?.videoId &&
          e.item.id === item.id &&
          (e.item.media_type ?? 'movie') === (item.media_type ?? 'movie'),
      ),
    [continueWatching],
  );

  const play = useCallback(
    (item: MediaItem, resumeFrom?: number) => {
      if (resumeFrom == null) {
        const entry = findProgress(item);
        if (entry) {
          setModeSheet({ item, entry });
          return;
        }
      }
      navigation.navigate('Player', {
        item,
        title: getTitle(item),
        resumeFrom,
      });
    },
    [findProgress, navigation],
  );

  const playContinue = useCallback(
    (item: MediaItem) => {
      const entry = findProgress(item);
      if (!entry) {
        play(item);
        return;
      }
      setModeSheet({ item, entry });
    },
    [findProgress, play],
  );

  // The sheet's SOLO answer — For TV, hand the Player the watched
  // season/episode so it resumes that exact episode; movies resume from
  // `resumeFrom` (undefined when starting over). v4.5.2 — a YouTube row
  // resumes THROUGH its stored identity (directSource + youtube param):
  // the provider engine would otherwise run a dead by-title search for
  // content that was never scraped in the first place.
  const playSoloFromSheet = useCallback(
    (opts: WatchModeSoloOptions) => {
      if (!modeSheet) return;
      const yt = youtubeIdentityOf(modeSheet.item);
      navigation.navigate('Player', {
        item: modeSheet.item,
        title: getTitle(modeSheet.item),
        season: opts.season,
        episode: opts.episode,
        subtitle:
          opts.season != null && opts.episode != null
            ? `S${opts.season} E${opts.episode}`
            : undefined,
        resumeFrom: opts.resumeFrom,
        ...(yt
          ? {
              directSource: youtubeIdentityUri(yt.videoId, {
                title: yt.title,
                channel: yt.channel ?? undefined,
                durationSec: yt.durationSec || undefined,
              }),
              youtube: {
                videoId: yt.videoId,
                title: yt.title,
                channel: yt.channel,
                durationSec: yt.durationSec,
              },
            }
          : {}),
      });
    },
    [modeSheet, navigation],
  );

  const continueItems = useMemo(
    () => continueWatching.map((e) => e.item),
    [continueWatching],
  );
  const continueProgress = useCallback(
    (item: MediaItem) => {
      const entry = findProgress(item);
      if (!entry || entry.duration <= 0) return undefined;
      return entry.position / entry.duration;
    },
    [findProgress],
  );
  const continueCaption = useCallback(
    (item: MediaItem) => {
      if ((item.media_type ?? 'movie') !== 'tv') return undefined;
      const entry = findProgress(item);
      if (!entry || entry.season == null || entry.episode == null) return undefined;
      return `S${entry.season} E${entry.episode}`;
    },
    [findProgress],
  );

  // Trending / Popular endpoints only return `MediaItem` (no TMDB `status`)
  // so we detect "coming soon" purely from the release/first-air date here.
  // The Detail screen re-checks with `status` once details are fetched.
  const getHeroComingSoonLabel = useCallback(
    (item: MediaItem): string | undefined => {
      const c = getComingSoon({ releaseDate: getReleaseDate(item) });
      return c.comingSoon ? c.label : undefined;
    },
    [],
  );

  // ONE stable View-More handler for every catalog row (CatalogRow passes
  // the row back) — a fresh closure per row would defeat its memoization.
  const openRowViewMore = useCallback(
    (row: (typeof rows)[number]) =>
      navigation.navigate('ViewMore', { title: row.title, query: row.query }),
    [navigation],
  );

  if (loading) {
    return (
      <Center className="flex-1 bg-background">
        <Spinner size="large" color="#E50914" />
      </Center>
    );
  }

  if (error && !rows.length) {
    return (
      <Center className="flex-1 bg-background px-8">
        <VStack space="lg" className="items-center">
          <Text className="text-center text-muted-foreground">{error}</Text>
          <Button variant="outline" onPress={refresh} isDisabled={refreshing}>
            <ButtonText>{refreshing ? tt('home.retrying') : tt('home.tryAgain')}</ButtonText>
          </Button>
        </VStack>
      </Center>
    );
  }

  const heroHeight = height * 0.6;

  return (
    <Box className="flex-1 bg-background">
      <Animated.ScrollView
        showsVerticalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={refresh}
            tintColor="#E50914"
          />
        }
      >
        <Box className="relative">
          <HeroCarousel
            items={hero}
            deviceKind={deviceKind}
            height={heroHeight}
            width={width}
            isInList={isInList}
            // Direct reference (not a fresh closure) so the memoized
            // carousel bails out of unrelated re-renders.
            onPlay={play}
            onToggleList={toggle}
            onPress={openDetail}
            getComingSoonLabel={getHeroComingSoonLabel}
          />
        </Box>

        <Box className="mt-4">
          <BrowseChips
            deviceKind={deviceKind}
            onSelect={(title, query) =>
              navigation.navigate('ViewMore', { title, query })
            }
            onRegionPress={() => navigation.navigate('RegionSettings')}
          />

          <GenreGrid
            deviceKind={deviceKind}
            onSelect={(title, query) =>
              navigation.navigate('ViewMore', { title, query })
            }
          />

          {continueItems.length > 0 && (
            <ContentRow
              title={tt('home.continueWatching')}
              data={continueItems}
              deviceKind={deviceKind}
              screenWidth={width}
              onItemPress={playContinue}
              getProgress={continueProgress}
              getCaption={continueCaption}
              selectionEnabled={cwSelecting}
              onEnterSelection={() => setCwSelecting(true)}
              onExitSelection={() => setCwSelecting(false)}
              onConfirmDelete={(item) => removeContinue(item)}
              confirmTitle={tt('home.removeConfirm')}
            />
          )}

          {myList.length > 0 && (
            <ContentRow
              title="My List"
              data={myList}
              deviceKind={deviceKind}
              screenWidth={width}
              onItemPress={openDetail}
              selectionEnabled={myListSelecting}
              onEnterSelection={() => setMyListSelecting(true)}
              onExitSelection={() => setMyListSelecting(false)}
              onConfirmDelete={(item) => toggle(item)}
              confirmTitle={tt('row.removeMyListTitle')}
            />
          )}

          {rows.map((row) => (
            <CatalogRow
              key={row.id}
              row={row}
              deviceKind={deviceKind}
              screenWidth={width}
              onItemPress={openDetail}
              onViewMore={openRowViewMore}
            />
          ))}
        </Box>
        <Box style={{ height: insets.bottom + 16 }} />
      </Animated.ScrollView>

      <Box className="absolute left-0 right-0 top-0" pointerEvents="box-none">
        <AppHeader
          paddingHorizontal={16}
          progress={headerProgress}
          topInset={insets.top}
        />
      </Box>

      <WatchModeSheet
        visible={!!modeSheet}
        item={modeSheet?.item ?? continueWatching[0]?.item}
        title={modeSheet ? getTitle(modeSheet.item) : ''}
        entry={modeSheet?.entry ?? null}
        onClose={() => setModeSheet(null)}
        onSolo={playSoloFromSheet}
      />
    </Box>
  );
};

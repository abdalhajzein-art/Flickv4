import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, ScrollView, StyleSheet } from 'react-native';
import { Clapperboard, Globe as GlobeIcon, Search, SquarePlay, Tv as TvIcon, X } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { Heading } from '@/components/ui/heading';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Image } from '@/components/ui/image';
import { Input, InputField } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Focusable } from '@/src/components/Focusable';
import { useDebounce } from '@/src/hooks/useDebounce';
import { TMDBService } from '@/src/services/TMDBService';
import { t, useLanguage } from '@/src/i18n';
import {
  partyContentFromChannel,
  partyContentFromItem,
  partyContentFromYoutube,
} from '@/src/party/content';
import { resolveFirstAiredEpisode } from '@/src/hooks/useWatchNextRecommendation';
import { getReleaseDate, getTitle, type MediaItem } from '@/src/types';
import type { PartyContent } from '@/src/party/protocol';
import {
  searchYoutubeVideos,
  youtubeTrending,
  type YoutubeVideoSummary,
} from '@/src/providers/arabic/youtubeDiscover';
import { YouTubeVideoCard } from '@/src/components/youtube/YouTubeVideoCard';
import { LiveChannelCard } from '@/src/components/tv/LiveChannelCard';
import { loadCountryChannels, loadGlobalChannels } from '@/src/services/LiveTVService';
import { filterLiveChannels } from '@/src/services/livePlaylist';
import type { LiveChannel } from '@/src/services/livePlaylist';
import {
  LIVE_COUNTRIES,
  LIVE_DEFAULT_COUNTRY,
  liveCountryName,
} from '@/src/constants/liveCountries';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

type PickerMode = 'tmdb' | 'youtube' | 'live';

interface RoomContentPickerProps {
  visible: boolean;
  onClose: () => void;
  /** Called with a full party content payload (TV shows get their first aired episode). */
  onPick: (content: PartyContent) => void;
}

/**
 * The host's in-room content picker (v4.5.0 — two modes):
 *
 *  • «أفلام ومسلسلات» — the original TMDB search: pick a movie/show, TV
 *    shows auto-target their first aired episode.
 *  • «يوتيوب» — search YouTube itself (NewPipe lane first, the same
 *    discovery engine as the YouTube tab) and play ANY upload: a song, a
 *    different episode rip, a match highlight, whatever the room wants.
 *    The pick becomes a `youtube` PartyContent; RoomScreen turns it into
 *    the tiny `flick-youtube://watch/<id>` identity so every member
 *    watches the exact same upload on the shared clock.
 */
export const RoomContentPicker = ({
  visible,
  onClose,
  onPick,
}: RoomContentPickerProps) => {
  const { tt, language } = useLanguage();
  const [mode, setMode] = useState<PickerMode>('tmdb');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MediaItem[]>([]);
  const [videos, setVideos] = useState<YoutubeVideoSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trendingLoaded, setTrendingLoaded] = useState(false);
  // v4.7.2 — the loaded suggestion rows, kept so the feed RESTORES when
  // the search box empties. The old law cleared `videos` on an empty
  // query and never re-fetched (the trending effect's `trendingLoaded`
  // guard stayed true), so after any typed-then-deleted search the tab
  // showed the failure state («تعذر جلب المقترحات») forever — the
  // reported «بتشتغل بس أول مرة بعدها بتعذر».
  const trendingRowsRef = useRef<YoutubeVideoSummary[]>([]);

  // v4.6.0 — the live TV mode: one country at a time, its channels grid.
  // v4.6.1 — 'all' reads the GLOBAL index instead (the famous channels
  // are not in the filtered country playlists — MBC 1 lives in UAE's).
  const [liveCountry, setLiveCountry] = useState<string>(LIVE_DEFAULT_COUNTRY);
  const [liveChannels, setLiveChannels] = useState<LiveChannel[]>([]);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveLoaded, setLiveLoaded] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const debounced = useDebounce(query, 400);

  useEffect(() => {
    if (!visible) {
      setQuery('');
      setResults([]);
      setVideos([]);
      setError(null);
      setResolving(false);
      setLoading(false);
      setTrendingLoaded(false);
      trendingRowsRef.current = [];
      setLiveChannels([]);
      setLiveLoaded(false);
      setLiveError(null);
    }
  }, [visible]);

  // ---------------------------------------------------------------- youtube

  // Trending fills the YouTube mode's empty state (the tab's suggestion
  // feed, reused) — loaded once per picker open, before any typing.
  useEffect(() => {
    if (!visible || mode !== 'youtube' || trendingLoaded) return;
    let cancelled = false;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    void youtubeTrending(9_000)
      .then((rows) => {
        if (cancelled || seq !== requestSeqRef.current) return;
        trendingRowsRef.current = rows;
        setVideos(rows);
        setTrendingLoaded(true);
      })
      .catch(() => {
        if (!cancelled && seq === requestSeqRef.current) {
          setTrendingLoaded(true);
        }
      })
      .finally(() => {
        if (!cancelled && seq === requestSeqRef.current) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, mode, trendingLoaded]);

  useEffect(() => {
    const q = debounced.trim();
    if (!visible || mode !== 'youtube') return;
    if (q.length < 2) {
      // Back to the trending suggestions when the query empties —
      // v4.7.2: RESTORE the loaded rows instead of clearing to a dead
      // list (the trending effect never re-runs while trendingLoaded
      // is true, so an empty set here stranded the tab on the failure
      // message after the first search).
      setVideos(trendingRowsRef.current);
      return;
    }
    let cancelled = false;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    void searchYoutubeVideos(q, 9_000)
      .then((rows) => {
        if (cancelled || seq !== requestSeqRef.current) return;
        setVideos(rows);
        if (!rows.length) setError(null);
      })
      .catch(() => {
        if (!cancelled && seq === requestSeqRef.current) {
          setError(t('picker.err.search'));
        }
      })
      .finally(() => {
        if (!cancelled && seq === requestSeqRef.current) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [debounced, visible, mode]);

  const pickYoutube = useCallback(
    (video: YoutubeVideoSummary) => {
      if (resolving) return;
      setResolving(true);
      try {
        onPick(partyContentFromYoutube(video));
      } catch {
        setError(t('picker.err.prepare'));
      } finally {
        setResolving(false);
      }
    },
    [onPick, resolving],
  );

  // ------------------------------------------------------------------ live

  // The selected row's channels load once per (picker open, row): the TV
  // tab's shared cache makes repeat switches instant.
  useEffect(() => {
    if (!visible || mode !== 'live') return;
    const seq = ++requestSeqRef.current;
    let cancelled = false;
    setLiveLoading(true);
    setLiveError(null);
    const load =
      liveCountry === 'all'
        ? loadGlobalChannels()
        : loadCountryChannels(liveCountry);
    void load
      .then((rows) => {
        if (cancelled || seq !== requestSeqRef.current) return;
        setLiveChannels(rows);
        setLiveLoaded(true);
      })
      .catch(() => {
        if (!cancelled && seq === requestSeqRef.current) {
          setLiveChannels([]);
          setLiveLoaded(true);
          setLiveError(t('tv.error'));
        }
      })
      .finally(() => {
        if (!cancelled && seq === requestSeqRef.current) setLiveLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, mode, liveCountry]);

  const pickLive = useCallback(
    (channel: LiveChannel) => {
      if (resolving) return;
      setResolving(true);
      try {
        onPick(partyContentFromChannel(channel));
      } catch {
        setError(t('picker.err.prepare'));
      } finally {
        setResolving(false);
      }
    },
    [onPick, resolving],
  );

  // ------------------------------------------------------------------ tmdb

  useEffect(() => {
    const q = debounced.trim();
    if (!visible || mode !== 'tmdb') {
      setResults([]);
      return;
    }
    if (q.length < 2) {
      setResults([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    TMDBService.searchMulti(q)
      .then((res) => {
        if (cancelled) return;
        setResults(
          (res.results ?? []).filter(
            (r) => r.media_type === 'movie' || r.media_type === 'tv',
          ),
        );
      })
      .catch(() => {
        if (!cancelled) setError(t('picker.err.search'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [debounced, visible, mode]);

  const pick = useCallback(
    async (item: MediaItem) => {
      if (resolving) return;
      setResolving(true);
      setError(null);
      try {
        let season: number | undefined;
        let episode: number | undefined;
        if (item.media_type === 'tv') {
          const first = await resolveFirstAiredEpisode(item);
          if (!first) {
            setError(t('picker.err.noEpisode'));
            setResolving(false);
            return;
          }
          season = first.season;
          episode = first.episode.episode_number;
        }
        const details =
          item.media_type === 'tv'
            ? await TMDBService.getTVShowDetails(item.id)
            : await TMDBService.getMovieDetails(item.id);
        const full = { ...details, media_type: item.media_type } as MediaItem;
        onPick(partyContentFromItem(full, season, episode, null));
      } catch {
        setError(t('picker.err.prepare'));
      } finally {
        setResolving(false);
      }
    },
    [onPick, resolving],
  );

  // -------------------------------------------------------------- renderers

  const renderResult = useCallback(
    ({ item }: { item: MediaItem }) => {
      const poster = item.poster_path
        ? TMDBService.getImageUrl(item.poster_path, 'w500')
        : null;
      return (
        <Focusable
          onPress={() => void pick(item)}
          className="mr-1 mb-4 flex-1 rounded-lg"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <Box className="aspect-[2/3] w-full overflow-hidden rounded-lg border border-border bg-muted">
            {poster ? (
              <Image
                source={{ uri: poster }}
                alt={getTitle(item)}
                resizeMode="cover"
                className="h-full w-full"
              />
            ) : null}
          </Box>
          <Text size="xs" numberOfLines={1} className="text-foreground">
            {getTitle(item)}
          </Text>
          <HStack space="xs" className="items-center">
            <Text size="2xs" className="text-muted-foreground">
              {item.media_type === 'tv' ? tt('media.tv') : tt('media.movie')}
            </Text>
            <Text size="2xs" className="text-muted-foreground">
              {(getReleaseDate(item) || '').slice(0, 4)}
            </Text>
          </HStack>
        </Focusable>
      );
    },
    [pick, tt],
  );

  const renderVideo = useCallback(
    ({ item }: { item: YoutubeVideoSummary }) => (
      <YouTubeVideoCard video={item} onPress={pickYoutube} />
    ),
    [pickYoutube],
  );

  const renderLiveChannel = useCallback(
    ({ item }: { item: LiveChannel }) => (
      <LiveChannelCard channel={item} onPress={pickLive} />
    ),
    [pickLive],
  );

  const ytQuery = mode === 'youtube' ? debounced.trim() : '';
  const ytHasQuery = ytQuery.length >= 2;
  const liveQuery = mode === 'live' ? debounced.trim() : '';
  const liveVisible = filterLiveChannels(liveChannels, liveQuery);

  if (!visible) return null;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Box className="flex-1 bg-background/95">
        <Box className="flex-1 px-4 pt-14">
          <HStack className="mb-3 items-center justify-between">
            <Heading size="lg" bold className="text-foreground">
              {tt('picker.title')}
            </Heading>
            <Focusable
              onPress={onClose}
              className="rounded-full bg-background/40 p-2"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <Icon as={X} size="lg" className="text-foreground" />
            </Focusable>
          </HStack>

          {/* mode toggle: movies/shows ⟷ youtube ⟷ live tv */}
          <HStack className="mb-3 rounded-full border border-border bg-card p-1">
            {(
              [
                { key: 'tmdb', label: tt('picker.tabMovies'), icon: Clapperboard },
                { key: 'youtube', label: tt('picker.tabYoutube'), icon: SquarePlay },
                { key: 'live', label: tt('picker.tabLive'), icon: TvIcon },
              ] as const
            ).map((tab) => {
              const active = mode === tab.key;
              return (
                <Focusable
                  key={tab.key}
                  onPress={() => {
                    setMode(tab.key);
                    setError(null);
                    setLoading(false);
                  }}
                  className={`flex-1 flex-row items-center justify-center gap-1.5 rounded-full px-2 py-2 ${
                    active ? 'bg-primary' : ''
                  }`}
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <Icon
                    as={tab.icon}
                    size="sm"
                    className={active ? 'text-primary-foreground' : 'text-muted-foreground'}
                  />
                  <Text
                    size="xs"
                    bold
                    className={active ? 'text-primary-foreground' : 'text-muted-foreground'}
                  >
                    {tab.label}
                  </Text>
                </Focusable>
              );
            })}
          </HStack>

          <Input className="mb-3">
            <InputField
              value={query}
              onChangeText={setQuery}
              placeholder={
                mode === 'live'
                  ? tt('picker.livePlaceholder')
                  : mode === 'youtube'
                    ? tt('picker.youtubePlaceholder')
                    : tt('picker.placeholder')
              }
              placeholderTextColor="#8c8c8c"
              autoCorrect={false}
              returnKeyType="search"
            />
          </Input>

          {/* live TV mode: the row chips above the grid — 'all' first
              (the global index), then the countries. Same v4.6.1 layout
              law as the TV tab: grow-0 so the row never stretches. */}
          {mode === 'live' ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              className="mb-2 grow-0 shrink-0"
              contentContainerStyle={{ gap: 8, paddingRight: 8, alignItems: 'center' }}
            >
              <Focusable
                onPress={() => setLiveCountry('all')}
                className={`flex-row items-center gap-1 rounded-full px-3 py-1.5 ${
                  liveCountry === 'all'
                    ? 'bg-primary'
                    : 'border border-border bg-card'
                }`}
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                <Icon
                  as={GlobeIcon}
                  size="xs"
                  className={
                    liveCountry === 'all'
                      ? 'text-primary-foreground'
                      : 'text-muted-foreground'
                  }
                />
                <Text
                  size="2xs"
                  bold
                  className={
                    liveCountry === 'all'
                      ? 'text-primary-foreground'
                      : 'text-foreground'
                  }
                >
                  {tt('tv.all')}
                </Text>
              </Focusable>
              {LIVE_COUNTRIES.map((country) => {
                const active = liveCountry === country.code;
                return (
                  <Focusable
                    key={country.code}
                    onPress={() => setLiveCountry(country.code)}
                    className={`flex-row items-center rounded-full px-3 py-1.5 ${
                      active ? 'bg-primary' : 'border border-border bg-card'
                    }`}
                    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                  >
                    <Text
                      size="2xs"
                      bold
                      className={
                        active ? 'text-primary-foreground' : 'text-foreground'
                      }
                    >
                      {liveCountryName(country, language)}
                    </Text>
                  </Focusable>
                );
              })}
            </ScrollView>
          ) : null}

          {resolving ? (
            <Box className="flex-1 items-center justify-center">
              <Spinner size="large" color="#E50914" />
              <Text className="mt-3 text-muted-foreground">
                {tt('picker.preparing')}
              </Text>
            </Box>
          ) : mode === 'live' ? (
            <FlatList
              /* The live grid is 3-wide; the distinct key keeps it a
               * SEPARATE FlatList instance from the TMDB list (same RN
               * numColumns invariant as the two lists below). */
              key="live"
              data={liveVisible}
              keyExtractor={(ch) => ch.id}
              numColumns={3}
              contentContainerStyle={{ paddingBottom: 40 }}
              renderItem={renderLiveChannel}
              ListHeaderComponent={
                liveLoading ? (
                  <Box className="w-full py-4">
                    <ActivityIndicator color="#E50914" />
                  </Box>
                ) : null
              }
              ListEmptyComponent={
                !liveLoading ? (
                  <Box style={styles.empty} className="w-full items-center pt-10">
                    <Icon as={TvIcon} size="xl" className="text-muted-foreground" />
                    <Text className="mt-3 text-center text-muted-foreground">
                      {liveError
                        ? liveError
                        : liveLoaded
                          ? liveQuery
                            ? tt('picker.noResults')
                            : tt('picker.liveEmpty')
                          : tt('picker.liveHint')}
                    </Text>
                    {liveLoaded && liveQuery.length >= 2 && liveCountry !== 'all' ? (
                      <Focusable
                        onPress={() => setLiveCountry('all')}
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
              style={{ flex: 1 }}
            />
          ) : mode === 'youtube' ? (
            <FlatList
              /* RN invariant: changing numColumns on a LIVE list instance
               * throws and kills release builds — the distinct key remounts
               * the list when the mode (and column count) changes. */
              key="youtube"
              data={videos}
              keyExtractor={(v) => v.videoId}
              numColumns={2}
              contentContainerStyle={{ paddingBottom: 40 }}
              renderItem={renderVideo}
              ListHeaderComponent={
                loading ? (
                  <Box className="w-full py-4">
                    <ActivityIndicator color="#E50914" />
                  </Box>
                ) : !ytHasQuery && videos.length ? (
                  <Text size="sm" bold className="mb-2 text-muted-foreground">
                    {tt('yt.trending')}
                  </Text>
                ) : null
              }
              ListEmptyComponent={
                !loading ? (
                  <Box style={styles.empty} className="w-full items-center pt-10">
                    <Icon as={Search} size="xl" className="text-muted-foreground" />
                    <Text className="mt-3 text-muted-foreground">
                      {ytHasQuery
                        ? tt('picker.noResults')
                        : trendingLoaded
                          ? tt('yt.trendingEmpty')
                          : tt('picker.youtubeHint')}
                    </Text>
                    {/* v4.7.2 — a failed/empty suggestion feed is
                        RETRYABLE, not a dead end: one tap re-arms the
                        trending effect (the module cache only holds
                        non-empty results, so the retry genuinely
                        re-fetches). */}
                    {!ytHasQuery && trendingLoaded && !videos.length ? (
                      <Focusable
                        onPress={() => {
                          setTrendingLoaded(false);
                        }}
                        className="mt-4 rounded-full bg-primary px-4 py-2"
                        focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                      >
                        <Text size="xs" bold className="text-primary-foreground">
                          {tt('yt.retry')}
                        </Text>
                      </Focusable>
                    ) : null}
                  </Box>
                ) : null
              }
              ListFooterComponent={
                error ? (
                  <Text size="sm" className="w-full py-3 text-center text-destructive">
                    {error}
                  </Text>
                ) : null
              }
              style={{ flex: 1 }}
            />
          ) : (
            <FlatList
              /* Same invariant guard as the YouTube list above: the TMDB
               * grid is 3-wide; the key keeps it a SEPARATE instance. */
              key="tmdb"
              data={results}
              keyExtractor={(r) => `${r.media_type}-${r.id}`}
              numColumns={3}
              contentContainerStyle={{ paddingBottom: 40 }}
              renderItem={renderResult}
              ListHeaderComponent={
                loading ? (
                  <Box className="w-full py-4">
                    <ActivityIndicator color="#E50914" />
                  </Box>
                ) : null
              }
              ListEmptyComponent={
                !loading ? (
                  <Box style={styles.empty} className="w-full items-center pt-10">
                    <Icon as={Search} size="xl" className="text-muted-foreground" />
                    <Text className="mt-3 text-muted-foreground">
                      {query.trim().length < 2
                        ? tt('picker.typeHint')
                        : tt('picker.noResults')}
                    </Text>
                  </Box>
                ) : null
              }
              ListFooterComponent={
                error ? (
                  <Text size="sm" className="w-full py-3 text-center text-destructive">
                    {error}
                  </Text>
                ) : null
              }
              style={{ flex: 1 }}
            />
          )}
        </Box>
      </Box>
    </Modal>
  );
};

const styles = StyleSheet.create({
  empty: {
    alignItems: 'center',
  },
});

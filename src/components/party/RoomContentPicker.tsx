import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, StyleSheet } from 'react-native';
import { Clapperboard, Search, SquarePlay, X } from 'lucide-react-native';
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
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

type PickerMode = 'tmdb' | 'youtube';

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
  const { tt } = useLanguage();
  const [mode, setMode] = useState<PickerMode>('tmdb');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MediaItem[]>([]);
  const [videos, setVideos] = useState<YoutubeVideoSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trendingLoaded, setTrendingLoaded] = useState(false);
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
      // Back to the trending suggestions when the query empties.
      setVideos([]);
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

  const ytQuery = mode === 'youtube' ? debounced.trim() : '';
  const ytHasQuery = ytQuery.length >= 2;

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

          {/* mode toggle: movies/shows ⟷ youtube */}
          <HStack className="mb-3 rounded-full border border-border bg-card p-1">
            {(
              [
                { key: 'tmdb', label: tt('picker.tabMovies'), icon: Clapperboard },
                { key: 'youtube', label: tt('picker.tabYoutube'), icon: SquarePlay },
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
                  className={`flex-1 flex-row items-center justify-center gap-1.5 rounded-full px-3 py-2 ${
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
                mode === 'youtube'
                  ? tt('picker.youtubePlaceholder')
                  : tt('picker.placeholder')
              }
              placeholderTextColor="#8c8c8c"
              autoCorrect={false}
              returnKeyType="search"
            />
          </Input>

          {resolving ? (
            <Box className="flex-1 items-center justify-center">
              <Spinner size="large" color="#E50914" />
              <Text className="mt-3 text-muted-foreground">
                {tt('picker.preparing')}
              </Text>
            </Box>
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

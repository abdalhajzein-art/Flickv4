import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, StyleSheet } from 'react-native';
import { Search, X } from 'lucide-react-native';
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
import { partyContentFromItem } from '@/src/party/content';
import { resolveFirstAiredEpisode } from '@/src/hooks/useWatchNextRecommendation';
import { getReleaseDate, getTitle, type MediaItem } from '@/src/types';
import type { PartyContent } from '@/src/party/protocol';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

interface RoomContentPickerProps {
  visible: boolean;
  onClose: () => void;
  /** Called with a full party content payload (TV shows get their first aired episode). */
  onPick: (content: PartyContent) => void;
}

export const RoomContentPicker = ({
  visible,
  onClose,
  onPick,
}: RoomContentPickerProps) => {
  const { tt } = useLanguage();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const debounced = useDebounce(query, 400);

  useEffect(() => {
    if (!visible) {
      setQuery('');
      setResults([]);
      setError(null);
      setResolving(false);
    }
  }, [visible]);

  useEffect(() => {
    const q = debounced.trim();
    if (!visible || q.length < 2) {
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
  }, [debounced, visible]);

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
    [pick],
  );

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

          <Input className="mb-3">
            <InputField
              value={query}
              onChangeText={setQuery}
              placeholder={tt('picker.placeholder')}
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
          ) : (
            <FlatList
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

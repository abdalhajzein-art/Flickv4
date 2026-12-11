import { useCallback, useEffect, useState } from 'react';
import { FlatList, Keyboard, Pressable, useWindowDimensions } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useLanguage } from '@/src/i18n';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Search as SearchIcon, X as XIcon } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { Button, ButtonText } from '@/components/ui/button';
import { Center } from '@/components/ui/center';
import { Heading } from '@/components/ui/heading';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { Input, InputField, InputSlot, InputIcon } from '@/components/ui/input';
import { ContentCard } from '@/src/components/ContentCard';
import { TMDBService } from '@/src/services/TMDBService';
import { useDebounce } from '@/src/hooks/useDebounce';
import { useDeviceKind } from '@/src/hooks/useDeviceKind';
import {
  getGridColumns,
  getHorizontalPadding,
} from '@/src/utils/responsive';
import type { MediaItem } from '@/src/types';
import type { RootStackParamList } from '@/src/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** Alternate two lists so the trending grid mixes movies and TV shows. */
const interleave = <T,>(a: T[], b: T[]): T[] => {
  const out: T[] = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i += 1) {
    if (i < a.length) out.push(a[i]);
    if (i < b.length) out.push(b[i]);
  }
  return out;
};

export const SearchScreen = () => {
  const { tt } = useLanguage();
  const navigation = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const deviceKind = useDeviceKind();

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MediaItem[]>([]);
  const [trending, setTrending] = useState<MediaItem[]>([]);
  const [trendingLoading, setTrendingLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const debouncedQuery = useDebounce(query, 300);

  // Load trending movies + TV once for the empty-query state.
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      TMDBService.getTrendingMovies(),
      TMDBService.getTrendingTVShows(),
    ])
      .then(([movies, tv]) => {
        if (cancelled) return;
        const m: MediaItem[] = movies.results.map((i) => ({
          ...i,
          media_type: 'movie' as const,
        }));
        const t: MediaItem[] = tv.results.map((i) => ({
          ...i,
          media_type: 'tv' as const,
        }));
        setTrending(interleave<MediaItem>(m, t));
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setTrendingLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const term = debouncedQuery.trim();
    if (!term) {
      setResults([]);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    TMDBService.searchMulti(term)
      .then((res) => {
        if (!cancelled) setResults(res.results);
      })
      .catch(() => {
        // The raw transport error ("Network request failed", an HTTP code)
        // is developer noise in a user-facing screen — surface the friendly
        // catalog message instead and offer a retry.
        if (!cancelled) setError(tt('search.error'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // `attempt` is the retry trigger: bumping it re-runs the same query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQuery, attempt]);

  const retry = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  const clear = useCallback(() => {
    setQuery('');
    setResults([]);
    setError(null);
  }, []);

  const hasQuery = debouncedQuery.trim().length > 0;
  const showTrending = !hasQuery;
  const data = showTrending ? trending : results;

  const columns = getGridColumns(deviceKind);
  const padding = getHorizontalPadding(deviceKind);
  const gap = 12;
  const cardWidth = (width - padding * 2 - gap * (columns - 1)) / columns;

  const showSpinner = loading || (showTrending && trendingLoading);
  const showError = !loading && hasQuery && error != null;
  const showList = !showSpinner && !showError;

  return (
    <Box
      className="flex-1 bg-background"
      style={{ paddingTop: insets.top + 8, paddingHorizontal: padding }}
    >
      <Input className="mb-4 h-12 rounded-full bg-card">
        <InputSlot className="pl-3">
          <InputIcon as={SearchIcon} className="text-muted-foreground" />
        </InputSlot>
        <InputField
          placeholder={tt('search.placeholder')}
          value={query}
          onChangeText={setQuery}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          onSubmitEditing={() => Keyboard.dismiss()}
          accessibilityLabel={tt('search.fieldLabel')}
          className="text-foreground"
        />
        {query.length > 0 ? (
          <InputSlot className="pr-3">
            <Pressable
              onPress={clear}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={tt('search.clear')}
            >
              <Icon as={XIcon} size="sm" className="text-muted-foreground" />
            </Pressable>
          </InputSlot>
        ) : null}
      </Input>

      {showSpinner ? (
        <Center className="flex-1">
          <Spinner size="large" color="#E50914" />
        </Center>
      ) : null}

      {showError ? (
        <Center className="flex-1 px-6">
          <Text className="mb-4 text-center text-muted-foreground">
            {tt('search.error')}
          </Text>
          <Button onPress={retry} accessibilityLabel={tt('search.retry')}>
            <ButtonText>{tt('search.retry')}</ButtonText>
          </Button>
        </Center>
      ) : null}

      {showList ? (
        <FlatList
          data={data}
          key={columns}
          numColumns={columns}
          keyExtractor={(item) => `${item.media_type ?? ''}-${item.id}`}
          columnWrapperStyle={{ gap }}
          contentContainerStyle={{ gap, paddingBottom: insets.bottom + 16 }}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          ListHeaderComponent={
            showTrending && data.length ? (
              <Heading size="lg" className="mb-3 text-foreground">
                {tt('search.trending')}
              </Heading>
            ) : null
          }
          renderItem={({ item }) => (
            <ContentCard
              item={item}
              width={cardWidth}
              onPress={(i) => navigation.navigate('Detail', { item: i })}
            />
          )}
          ListEmptyComponent={
            hasQuery ? (
              <Center className="mt-20 px-6">
                <Text className="mb-2 text-center text-foreground">
                  {tt('search.noResults', { query: debouncedQuery.trim() })}
                </Text>
                <Text className="text-center text-sm text-muted-foreground">
                  {tt('search.noResultsHint')}
                </Text>
              </Center>
            ) : (
              <Center className="mt-20 px-6">
                <Text className="text-center text-muted-foreground">
                  {tt('search.hint')}
                </Text>
              </Center>
            )
          }
        />
      ) : null}
    </Box>
  );
};

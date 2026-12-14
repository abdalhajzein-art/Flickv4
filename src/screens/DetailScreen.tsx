import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  ImageBackground,
  Share,
  useWindowDimensions,
  type LayoutChangeEvent,
} from 'react-native';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  runOnJS,
} from 'react-native-reanimated';
import { useIsFocused } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import {
  AlertCircle,
  ArrowLeft,
  CalendarClock,
  Check,
  Download,
  Play,
  Plus,
  RefreshCw,
  Share2,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react-native';
import { CastSheet } from '@/src/components/CastSheet';
import { useDownloads } from '@/src/hooks/useDownloads';
import { useSubtitleSettings } from '@/src/hooks/useSubtitleSettings';
import { formatBytes } from '@/src/services/DownloadService';
import {
  SourcePickerSheet,
  type SourcePick,
} from '@/src/components/SourcePickerSheet';
import type { TmdbMeta } from '@/src/providers/types';
import type { PlaybackServer } from '@/src/hooks/useServers';
import { ensureDownloadPermissions } from '@/src/utils/downloadPermissions';
import { getComingSoon } from '@/src/utils/comingSoon';
import type { EpisodeDownloadState } from '@/src/components/SeasonEpisodePicker';
import { Box } from '@/components/ui/box';
import { Center } from '@/components/ui/center';
import { VStack } from '@/components/ui/vstack';
import { HStack } from '@/components/ui/hstack';
import { Heading } from '@/components/ui/heading';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Image } from '@/components/ui/image';
import { Spinner } from '@/components/ui/spinner';
import {
  Button,
  ButtonText,
  ButtonIcon,
  ButtonSpinner,
} from '@/components/ui/button';
import { TrailerWebView } from '@/src/components/TrailerWebView';
import { ContentCard } from '@/src/components/ContentCard';
import { getGridColumns } from '@/src/utils/responsive';
import { SeasonEpisodePicker } from '@/src/components/SeasonEpisodePicker';
import { Focusable } from '@/src/components/Focusable';
import {
  useDetailData,
  useHealedMovieNames,
  useSeasonEpisodes,
  useShowEpisodeCounts,
} from '@/src/hooks/useDetailData';
import { arabicShowName } from '@/src/providers/arabic/ytCatalog';
import { useTransitionSettled } from '@/src/hooks/useTransitionSettled';
import { useMyList } from '@/src/hooks/useMyList';
import { useDeviceKind } from '@/src/hooks/useDeviceKind';
import { TMDBService } from '@/src/services/TMDBService';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import {
  getReleaseDate,
  getTitle,
  isMovie,
  type Episode,
  type MediaItem,
  type Movie,
  type MovieDetails,
  type TVShowDetails,
  type VideoResult,
} from '@/src/types';
import { PartyLobbyModal } from '@/src/components/party/PartyLobbyModal';
import { WatchPartyIntroModal } from '@/src/components/party/WatchPartyIntroModal';
import { partyContentFromItem } from '@/src/party/content';
import { useWatchParty } from '@/src/hooks/useWatchParty';
import { useLanguage } from '@/src/i18n';
import {
  useContinueWatching,
  type ContinueWatchingEntry,
} from '@/src/hooks/useContinueWatching';
import {
  WatchModeSheet,
  type WatchModeSoloOptions,
} from '@/src/components/WatchModeSheet';
import type { RootStackScreenProps } from '@/src/navigation/types';

const AnimatedBox = Animated.createAnimatedComponent(Box);

export type Tab = 'episodes' | 'trailers' | 'similar';

export const DetailScreen = ({
  route,
  navigation,
}: RootStackScreenProps<'Detail'>) => {
  const { item } = route.params;
  const isFocused = useIsFocused();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const deviceKind = useDeviceKind();
  const movie = isMovie(item);
  // THE REAL SLIDE GATE: false while the slide_from_bottom push that
  // revealed this screen is still animating (see useTransitionSettled —
  // InteractionManager.runAfterInteractions was a silent no-op for
  // native-stack transitions). Every data fetch below waits for it, so
  // the slide animates over the skeleton with a JS-idle thread and no
  // response can re-render the tree mid-slide.
  const transitionSettled = useTransitionSettled(navigation);

  const {
    loading,
    error,
    details,
    trailerKey,
    videos,
    similar,
    seasons,
    cast,
    crew,
    certification,
    logoPath,
  } = useDetailData(item, transitionSettled);
  const { isInList, toggle } = useMyList();
  const { enqueue, getJobFor, resume, remove, pause } = useDownloads();
  const { settings: subtitleSettings } = useSubtitleSettings();

  const { enabled: partyEnabled, room: partyRoom } = useWatchParty();
  const { tt } = useLanguage();
  const { getProgress } = useContinueWatching();
  const [partyOpen, setPartyOpen] = useState(false);
  const [partyIntroOpen, setPartyIntroOpen] = useState(false);
  const [modeSheet, setModeSheet] = useState<ContinueWatchingEntry | null>(null);
  const [selectedSeason, setSelectedSeason] = useState<number | null>(null);
  const [tab, setTab] = useState<Tab>(movie ? 'trailers' : 'episodes');
  const [muted, setMuted] = useState(true);
  const [liked, setLiked] = useState(false);
  const [castSheetOpen, setCastSheetOpen] = useState(false);
  // Provider-engine download target: when set, the unified quality sheet is
  // open (download mode) — every provider's qualities in one flat list.
  const [providerDownloadTarget, setProviderDownloadTarget] = useState<{
    season?: number;
    episode?: number;
    title: string;
  } | null>(null);
  const [imdbId, setImdbId] = useState<string | null>(null);
  /**
   * Which season/episode is currently being resolved (WebView scrape phase,
   * before the job actually lands in DownloadService). `null` for movies /
   * when nothing is resolving. Lets us show a spinner on the correct
   * per-episode Download button in `SeasonEpisodePicker`.
   */
  const [resolvingEpisodeKey, setResolvingEpisodeKey] = useState<
    string | null
  >(null);
  // v3.7.3 — thin TMDB seasons are completed from YouTube; v3.7.5 — the
  // catalog is discovered ONCE per show and shared with the season picker
  // (the counts beside each season) and the in-player drawer.
  /**
   * v3.7.6 — the Arabic name is what YouTube's uploads are titled with. The
   * localized `getTitle` can be the English one, and passing that into the
   * catalog search matched nothing.
   */
  const rawNames = useMemo(() => {
    const anyItem = item as {
      title?: string;
      name?: string;
      original_name?: string;
      original_title?: string;
    };
    return [
      getTitle(item),
      anyItem.title,
      anyItem.name,
      anyItem.original_name,
      anyItem.original_title,
    ].filter((value): value is string => !!value && value.trim().length > 1);
  }, [item]);
  const showTitle = useMemo(
    () => arabicShowName(...rawNames) ?? getTitle(item),
    [rawNames, item],
  );
  const altTitles = useMemo(
    () => rawNames.filter((name) => name !== showTitle),
    [rawNames, showTitle],
  );
  // v3.8.1 — a movie's discovery rides the SAME heal the walk runs
  // (healMistypedMovie, cached per movie id): for a mistyped-movie
  // series it yields the fuller upload spellings («الفاروق عمر بن
  // الخطاب») the raw names never carry. The hooks below then match the
  // real episode rows (50 live DM rows, 0 matched before this).
  const healedMovieNames = useHealedMovieNames(
    !!movie,
    item.id,
    showTitle,
    altTitles,
    getReleaseDate(item)?.slice(0, 4) ?? null,
  );
  const discoveryAltTitles = useMemo(
    () => [...healedMovieNames, ...altTitles],
    [healedMovieNames, altTitles],
  );
  const { counts: youtubeCounts, extraSeasons } = useShowEpisodeCounts(
    item.id,
    showTitle,
    // v3.8.1 — the healed spellings LEAD the alt list (the عمر law:
    // the discovery must match «مسلسل عمر بن الخطاب (الفاروق) - الحلقة
    // N» so the 2013 movie page grows its Episodes tab under its OWN
    // poster). Movies only — TV items keep the plain alt set.
    discoveryAltTitles,
    // v3.7.8 — movies run it TOO: شيفون is a series TMDB mis-typed as a
    // 2011 film, and the episodes exist only on YouTube. The internal
    // Arabic-name gate keeps the cost off non-Arabic movies.
    transitionSettled,
  );

  /**
   * v3.7.8 — a MOVIE the YouTube discovery proves is really a SERIES
   * (≥2 titled, full-length episode uploads). شيفون's case exactly: TMDB
   * carries only the 2011 film entry, the series' episodes are on
   * YouTube under «مسلسل شيفون ـ الحلقة N» — the page now gains the
   * episodes tab instead of leaving the show episode-less.
   */
  const movieSeries = useMemo(
    () =>
      !!movie &&
      Object.values(youtubeCounts).reduce((sum, n) => sum + Math.max(n, 1), 0) >= 2,
    [movie, youtubeCounts],
  );

  /**
   * v3.7.5 — seasons YouTube knows and TMDB does not. «شيفون» has no season
   * rows at all in TMDB, so the picker drew nothing and the show looked
   * episode-less while every episode sat on YouTube.
   */
  const allSeasons = useMemo(() => {
    if (movie) {
      // v3.7.8 — a movie the discovery proved is a series: the season
      // list comes from the DISCOVERED counts alone (a movie meta has no
      // TMDB seasons at all — the useDetailData hook returns []).
      if (!movieSeries) return seasons;
      return Object.keys(youtubeCounts)
        .map(Number)
        .filter((season) => season > 0)
        .sort((a, b) => a - b)
        .map((season) => ({
          id: -(1000 + season),
          season_number: season,
          name: String(season),
          episode_count: youtubeCounts[season] ?? 0,
          poster_path: null,
        }));
    }
    if (!extraSeasons.length) return seasons;
    const known = new Set(seasons.map((season) => season.season_number));
    const missing = extraSeasons
      .filter((season) => !known.has(season))
      .map((season) => ({
        id: -(1000 + season),
        season_number: season,
        name: String(season),
        episode_count: youtubeCounts[season] ?? 0,
        poster_path: null,
      }));
    return missing.length
      ? [...seasons, ...missing].sort(
          (a, b) => a.season_number - b.season_number,
        )
      : seasons;
  }, [movie, movieSeries, seasons, extraSeasons, youtubeCounts]);

  // v3.4.1 — the season's `episode_count` completes the list when TMDB's
  // season payload is incomplete/empty (بقعة ضوء).
  const selectedSeasonCount = useMemo(
    () =>
      allSeasons.find((season) => season.season_number === selectedSeason)
        ?.episode_count ?? null,
    [allSeasons, selectedSeason],
  );
  const { episodes, loading: loadingEpisodes } = useSeasonEpisodes(
    item.id,
    selectedSeason,
    selectedSeasonCount,
    showTitle,
    discoveryAltTitles,
  );

  useEffect(() => {
    let cancelled = false;
    // DEFERRED (same reason as useDetailData): this request's response
    // landed mid-slide sometimes and its setState re-rendered the whole
    // tree during the push animation — another source of the reported
    // "slide hesitates before finishing". Gated on the REAL transition-end
    // signal now (InteractionManager never actually deferred it: native
    // stack transitions register no JS interactions).
    if (!transitionSettled) return;
    const request = movie
      ? TMDBService.getMovieExternalIds(item.id)
      : TMDBService.getTVExternalIds(item.id);
    request
      .then((res) => {
        if (!cancelled) setImdbId(res.imdb_id ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [item.id, movie, transitionSettled]);

  useEffect(() => {
    if (allSeasons.length && selectedSeason == null) {
      // v3.7.8 — covers the movieSeries case too (its seasons come from
      // the discovery, not TMDB).
      setSelectedSeason(allSeasons[0].season_number);
    }
  }, [movie, movieSeries, allSeasons, selectedSeason]);

  // v3.7.8 — شيفون's page opens on the trailer tab (it IS a movie in
  // TMDB); when the discovery lands and proves the series, land the user
  // on the episodes tab — the reason they opened the page. Runs once.
  useEffect(() => {
    if (movieSeries && tab === 'trailers') setTab('episodes');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [movieSeries]);

  const year = (() => {
    const d = getReleaseDate(item);
    return d ? new Date(d).getFullYear() : '';
  })();

  /**
   * Detect whether this title is still upcoming (future release date or a
   * TMDB status like "Planned" / "In Production" / etc). When true, the main
   * Play button is replaced with a disabled "Coming {date}" state and the
   * download affordance is hidden — there's nothing playable yet.
   */
  const coming = useMemo(
    () =>
      getComingSoon({
        releaseDate: getReleaseDate(item),
        status: (details as { status?: string } | null)?.status,
      }),
    [item, details],
  );

  const typeLabel = useMemo(() => {
    if (movie) return tt('media.movie');
    const tv = details as TVShowDetails | null;
    if (tv?.type === 'Miniseries' || tv?.number_of_seasons === 1) {
      return tt('media.limitedSeries');
    }
    return tt('media.tvSeries');
  }, [movie, details, tt]);

  const starring = useMemo(() => {
    const names = cast.slice(0, 4).map((c) => c.name);
    return names.join(', ');
  }, [cast]);

  const creators = useMemo(() => {
    if (!movie) {
      const tv = details as TVShowDetails | null;
      const fromCreated = tv?.created_by?.map((c) => c.name) ?? [];
      if (fromCreated.length) return fromCreated.slice(0, 3).join(', ');
    }
    return crew
      .filter((c) => c.job === 'Director' || c.job === 'Creator')
      .slice(0, 3)
      .map((c) => c.name)
      .join(', ');
  }, [movie, details, crew]);

  const firstEpisode = episodes[0];

  const play = (opts?: {
    season?: number;
    episode?: number;
    label?: string;
  }) => {
    // v3.7.8 — a movieSeries episode plays as TV: the discovered rows
    // belong to a SERIES («مسلسل شيفون ـ الحلقة N»), so the player must
    // build an episode-shaped meta — عرب سيد «شيفون الحلقة N», the
    // YouTube episode queries, the lot. A shallow clone in TVShow shape
    // is exactly that; everything else (id/overview/art) is real TMDB data.
    let playItem: MediaItem = item;
    if (movieSeries && opts?.season != null) {
      const movie = item as Movie;
      playItem = {
        ...movie,
        media_type: 'tv',
        name: movie.title,
        first_air_date: movie.release_date,
      };
    }
    navigation.navigate('Player', {
      item: playItem,
      title: opts?.label ?? getTitle(item),
      season: opts?.season,
      episode: opts?.episode,
      subtitle:
        opts?.season != null && opts?.episode != null
          ? `S${opts.season} E${opts.episode}`
          : undefined,
    });
  };

  // The MAIN play button asks again for titles with saved progress —
  // resume/restart × solo/room — instead of silently starting fresh or
  // silently resuming. The episode picker still plays the deliberately
  // chosen episode directly.
  const playDefault = () =>
    play(
      (!movie || movieSeries) && selectedSeason != null && firstEpisode
        ? {
            season: selectedSeason,
            episode: firstEpisode.episode_number,
            label: `${getTitle(item)} — ${firstEpisode.name}`,
          }
        : undefined,
    );

  const playMain = () => {
    const entry = getProgress(item);
    if (entry) {
      setModeSheet(entry);
      return;
    }
    playDefault();
  };

  const playSoloFromSheet = (opts: WatchModeSoloOptions) => {
    if (!modeSheet) return;
    setModeSheet(null);
    // Starting over keeps the main button's behavior (first episode of
    // the selected season for TV); resume lands on the saved episode.
    // Never re-enters playMain — the entry still exists, that would
    // just reopen the sheet.
    if (opts.resumeFrom == null) {
      playDefault();
      return;
    }
    navigation.navigate('Player', {
      item,
      title: getTitle(item),
      season: opts.season,
      episode: opts.episode,
      subtitle:
        opts.season != null && opts.episode != null
          ? `S${opts.season} E${opts.episode}`
          : undefined,
      resumeFrom: opts.resumeFrom,
    });
  };

  const onShare = async () => {
    try {
      await Share.share({
        message: tt('detail.shareMsg', { title: getTitle(item) }),
      });
    } catch {
      // ignored
    }
  };

  /**
   * Kick off a download by opening the unified quality sheet — every
   * provider's links, one flat quality-sorted list, one tap to start.
   */
  const beginDownload = useCallback(
    async (opts: { season?: number; episode?: number; title: string }) => {
      await ensureDownloadPermissions();
      if (opts.season != null && opts.episode != null) {
        setResolvingEpisodeKey(`s${opts.season}e${opts.episode}`);
      }
      setProviderDownloadTarget(opts);
    },
    [],
  );

  // TMDB metadata driving the provider download resolution.
  const providerDownloadMeta = useMemo<TmdbMeta | null>(() => {
    const target = providerDownloadTarget;
    if (!target) return null;
    const yearRaw = (getReleaseDate(item) || '').split('-')[0];
    return {
      tmdbId: item.id,
      imdbId,
      title: getTitle(item),
      year: yearRaw ? Number(yearRaw) : null,
      mediaType: movie ? 'movie' : 'tv',
      season: target.season,
      episode: target.episode,
    };
  }, [providerDownloadTarget, item, imdbId, movie]);

  /** User picked a link (and for HLS, an exact variant) to download. */
  const onPickProviderDownload = useCallback(
    (pick: SourcePick) => {
      const target = providerDownloadTarget;
      if (!target) return;
      const uri = pick.variant?.uri ?? pick.link.url;
      // v4.3.0 — a YouTube identity is stream-only until the native
      // resolver runs. The source sheet hides it in download mode; this
      // guard keeps any future caller from enqueueing a non-media URI.
      if (!uri || pick.link.type === 'youtube' || !/^https?:\/\//i.test(uri)) return;
      const qualityHeight = pick.variant
        ? pick.variant.height
        : pick.link.quality;
      const qualityLabel = pick.variant
        ? pick.variant.label
        : pick.link.quality > 0
          ? `${pick.link.quality}p`
          : tt('dl.bestAvailable');
      // A pseudo server purely for job bookkeeping — the engine passes the
      // pre-resolved URL + headers, so no scraper ever runs against it.
      const pseudoServer: PlaybackServer = {
        id: `provider:${pick.link.source}`,
        name: pick.link.source,
        url: '',
        builtIn: true,
      };
      void enqueue(item, {
        server: pseudoServer,
        qualityHeight,
        qualityLabel,
        season: target.season,
        episode: target.episode,
        title: target.title,
        streamUri: uri,
        kind: pick.link.type === 'hls' ? 'hls' : 'file',
        subtitleLanguage: subtitleSettings.defaultLanguage || undefined,
        imdbId,
        headers: pick.headers,
        // No source names on the download card either — the quality label
        // says everything the user needs (the "no servers" law).
        serverName: '',
      });
      setProviderDownloadTarget(null);
      setResolvingEpisodeKey(null);
    },
    [
      providerDownloadTarget,
      enqueue,
      item,
      imdbId,
      subtitleSettings.defaultLanguage,
      tt,
    ],
  );

  const onDownloadMovie = useCallback(() => {
    void beginDownload({ title: getTitle(item) });
  }, [beginDownload, item]);

  // Movie download state: a single active job per movie (keyed on qualityHeight
  // internally, but we only surface the first match to the user here).
  const movieJob = movie ? getJobFor(item) : undefined;
  const moviePct = movieJob
    ? movieJob.totalSegments > 0
      ? Math.round(
          (movieJob.completedSegments / movieJob.totalSegments) * 100,
        )
      : movieJob.totalBytes > 0
        ? Math.round((movieJob.bytesWritten / movieJob.totalBytes) * 100)
        : 0
    : 0;

  const onPauseMovie = useCallback(() => {
    if (movieJob) void pause(movieJob.id);
  }, [movieJob, pause]);

  const onResumeMovie = useCallback(() => {
    if (movieJob) void resume(movieJob.id);
  }, [movieJob, resume]);

  const onPlayLocalMovie = useCallback(() => {
    if (!movieJob) return;
    navigation.navigate('Player', {
      item,
      title: getTitle(item),
      localSourceId: movieJob.id,
    });
  }, [movieJob, item, navigation]);

  const onDeleteLocalMovie = useCallback(() => {
    if (!movieJob) return;
    Alert.alert(
      tt('detail.removeLocalTitle'),
      tt('detail.removeLocalBody', {
        title: getTitle(item),
        size: formatBytes(movieJob.bytesWritten),
      }),
      [
        { text: tt('settings.cancel'), style: 'cancel' },
        {
          text: tt('srv.delete'),
          style: 'destructive',
          onPress: () => {
            void remove(movieJob.id);
          },
        },
      ],
    );
  }, [movieJob, item, remove, tt]);

  const onDownloadEpisode = useCallback(
    (ep: Episode) => {
      const existing = getJobFor(item, ep.season_number, ep.episode_number);
      if (existing) {
        if (existing.status === 'paused' || existing.status === 'failed' || existing.status === 'queued') {
          void resume(existing.id);
          return;
        }
        if (existing.status === 'completed') {
          Alert.alert(
            tt('detail.downloadedTitle'),
            tt('detail.episodeSavedBody', {
              s: ep.season_number,
              e: ep.episode_number,
            }),
            [
              { text: tt('settings.cancel'), style: 'cancel' },
              {
                text: tt('srv.delete'),
                style: 'destructive',
                onPress: () => {
                  void remove(existing.id);
                },
              },
            ],
          );
          return;
        }
        // downloading / resolving — no-op tap.
        return;
      }
      void beginDownload({
        season: ep.season_number,
        episode: ep.episode_number,
        title: `${getTitle(item)} — S${ep.season_number} E${ep.episode_number}`,
      });
    },
    [beginDownload, getJobFor, item, resume, remove],
  );

  const episodeDownloadStatus = useCallback(
    (ep: Episode): EpisodeDownloadState | undefined => {
      // Show the resolving spinner while the WebViewScraper is still hunting
      // for a stream URL (before the job is even queued).
      if (
        resolvingEpisodeKey ===
        `s${ep.season_number}e${ep.episode_number}`
      ) {
        return { status: 'resolving' };
      }
      const job = getJobFor(item, ep.season_number, ep.episode_number);
      if (!job) return undefined;
      const progress =
        job.totalSegments > 0
          ? job.completedSegments / job.totalSegments
          : undefined;
      return { status: job.status, progress };
    },
    [getJobFor, item, resolvingEpisodeKey],
  );

  const heroHeight = deviceKind === 'phone' ? height * 0.30 : height * 0.30;
  const backdrop = TMDBService.getImageUrl(
    item.backdrop_path ?? item.poster_path,
    'w780',
  );
  const logoUrl = TMDBService.getImageUrl(logoPath, 'w500');
  const showTrailer = false;

  const youtubeVideos = videos.filter((v) => v.site === 'YouTube');

  // "More Like This" grid with infinite scroll. Seeded from page 1 (`similar`),
  // more pages are appended as the user scrolls to the bottom.
  const [similarItems, setSimilarItems] = useState<MediaItem[]>([]);
  const [similarPage, setSimilarPage] = useState(1);
  const [similarLoadingMore, setSimilarLoadingMore] = useState(false);
  const [similarHasMore, setSimilarHasMore] = useState(true);

  useEffect(() => {
    setSimilarItems(similar);
    setSimilarPage(1);
    setSimilarHasMore(similar.length > 0);
  }, [similar]);

  const loadMoreSimilar = useCallback(async () => {
    if (similarLoadingMore || !similarHasMore) return;
    setSimilarLoadingMore(true);
    const nextPage = similarPage + 1;
    try {
      let tagged: MediaItem[];
      let page: number;
      let totalPages: number;
      if (movie) {
        const res = await TMDBService.getSimilarMovies(item.id, nextPage);
        tagged = res.results.map((r) => ({ ...r, media_type: 'movie' as const }));
        page = res.page;
        totalPages = res.total_pages;
      } else {
        const res = await TMDBService.getSimilarTVShows(item.id, nextPage);
        tagged = res.results.map((r) => ({ ...r, media_type: 'tv' as const }));
        page = res.page;
        totalPages = res.total_pages;
      }
      setSimilarItems((prev) => {
        const seen = new Set(prev.map((p) => `${p.media_type}-${p.id}`));
        const fresh = tagged.filter((t) => !seen.has(`${t.media_type}-${t.id}`));
        return [...prev, ...fresh];
      });
      setSimilarPage(nextPage);
      setSimilarHasMore(page < totalPages);
    } catch {
      setSimilarHasMore(false);
    } finally {
      setSimilarLoadingMore(false);
    }
  }, [movie, item.id, similarPage, similarLoadingMore, similarHasMore]);

  const columns = getGridColumns(deviceKind);
  const gridPadding = 16;
  const gridGap = 12;
  const similarCardWidth =
    (width - gridPadding * 2 - gridGap * (columns - 1)) / columns;

  const handlePaginationScroll = useCallback(
    (offsetY: number, layoutHeight: number, contentHeight: number) => {
      if (tab !== 'similar') return;
      const distanceToEnd = contentHeight - (offsetY + layoutHeight);
      if (distanceToEnd < 400) loadMoreSimilar();
    },
    [tab, loadMoreSimilar],
  );

  // Sticky back button + scroll-revealed title header: `scrollY` mirrors the
  // ScrollView's offset, `titleY` is the (one-time, via onLayout) content
  // offset of the logo/title block below the hero — once `scrollY` passes
  // it, the sticky header's title fades in and gains a solid backdrop.
  const scrollY = useSharedValue(0);
  const titleY = useSharedValue(Number.MAX_SAFE_INTEGER);
  const onScroll = useAnimatedScrollHandler((event) => {
    scrollY.value = event.contentOffset.y;
    runOnJS(handlePaginationScroll)(
      event.contentOffset.y,
      event.layoutMeasurement.height,
      event.contentSize.height,
    );
  });
  const onTitleLayout = useCallback(
    (e: LayoutChangeEvent) => {
      titleY.value = e.nativeEvent.layout.y;
    },
    [titleY],
  );
  const headerProgressStyle = useAnimatedStyle(() => {
    const progress = interpolate(
      scrollY.value,
      [titleY.value - 40, titleY.value],
      [0, 1],
      Extrapolation.CLAMP,
    );
    return { opacity: progress };
  });
  const headerTitleStyle = useAnimatedStyle(() => {
    const progress = interpolate(
      scrollY.value,
      [titleY.value - 40, titleY.value],
      [0, 1],
      Extrapolation.CLAMP,
    );
    return {
      opacity: progress,
      transform: [{ translateY: interpolate(progress, [0, 1], [8, 0]) }],
    };
  });

  return (
    <Box className="flex-1 bg-background">
      <Animated.ScrollView
        showsVerticalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        {/* Hero */}
        <Box style={{ height: heroHeight }} className="w-full">
          {showTrailer ? (
            <TrailerWebView
              youtubeKey={trailerKey!}
              preview
              muted={muted}
            />
          ) : (
            <ImageBackground
              source={{ uri: backdrop }}
              resizeMode="cover"
              style={{ flex: 1 }}
            />
          )}
          <LinearGradient
            colors={['rgba(0,0,0,0.4)', 'transparent', 'rgba(0,0,0,1)']}
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              top: 0,
              bottom: 0,
            }}
            pointerEvents="none"
          />
          {showTrailer && (
            <Focusable
              onPress={() => setMuted((m) => !m)}
              className="absolute bottom-4 right-4 rounded-full bg-background/60 p-2"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <Icon
                as={muted ? VolumeX : Volume2}
                className="text-foreground"
              />
            </Focusable>
          )}
        </Box>

        {/* Metadata + actions */}
        <VStack space="md" className="-mt-8 px-4" onLayout={onTitleLayout}>
          {logoUrl ? (
            <Image
              source={{ uri: logoUrl }}
              alt={getTitle(item)}
              resizeMode="contain"
              className="h-20 w-50"
              style={{ width: '80%', alignSelf: 'flex-start' }}
            />
          ) : (
            <Heading size="3xl" bold className="text-foreground">
              {getTitle(item)}
            </Heading>
          )}

          <HStack space="sm" className="flex-wrap items-center">
            {!!year && (
              <Text size="sm" className="text-muted-foreground">
                {year}
              </Text>
            )}
            {!!certification && (
              <Box className="rounded-sm border border-muted-foreground px-1.5 py-0.5">
                <Text size="xs" className="text-muted-foreground">
                  {certification}
                </Text>
              </Box>
            )}
            <Text size="sm" className="text-muted-foreground">
              {typeLabel}
            </Text>
          </HStack>

          {/* <HStack space="sm" className="items-center">
            <Box className="items-center justify-center rounded-sm bg-primary px-1.5 py-1">
              <Text size="2xs" bold className="text-center text-primary-foreground">
                TOP{'\n'}10
              </Text>
            </Box>
            <Text bold className="text-foreground">
              {movie ? '#1 in Movies Today' : '#1 in TV Shows Today'}
            </Text>
          </HStack> */}

          {coming.comingSoon ? (
            <Button size="lg" className="w-full bg-secondary" isDisabled>
              <ButtonIcon
                as={CalendarClock}
                className="text-secondary-foreground"
              />
              <ButtonText className="text-secondary-foreground">
                {coming.label}
              </ButtonText>
            </Button>
          ) : (
            <Button
              size="lg"
              className="w-full bg-foreground"
              onPress={playMain}
            >
              <ButtonIcon as={Play} className="text-background" />
              <ButtonText className="text-background">{tt('detail.play')}</ButtonText>
            </Button>
          )}

          {movie && !coming.comingSoon && (
            <MovieDownloadButton
              status={movieJob?.status}
              progress={moviePct}
              resolving={!!providerDownloadTarget}
              onDownload={onDownloadMovie}
              onPause={onPauseMovie}
              onResume={onResumeMovie}
              onPlayLocal={onPlayLocalMovie}
              onDelete={onDeleteLocalMovie}
            />
          )}

          <Text className="text-foreground">
            {/* The freshly-fetched DETAILS are localized (the request
                carries the app language); the route item may be stale
                (saved continue-watching entries, an old-language home row).
                Prefer the localized fetch, fall back to the item. */}
            {(details && (details as MovieDetails | TVShowDetails).overview) ||
              item.overview}
          </Text>

          {!!starring && (
            <Text size="sm" className="text-muted-foreground">
              <Text size="sm" className="text-muted-foreground">
                {tt('detail.starring')}{' '}
              </Text>
              <Text size="sm" className="text-foreground">
                {starring}
              </Text>
              {cast.length > 4 ? (
                <Text
                  size="sm"
                  className="font-semibold text-primary"
                  onPress={() => setCastSheetOpen(true)}
                  suppressHighlighting
                >
                  {' '}
                  {tt('detail.moreCast')}
                </Text>
              ) : null}
            </Text>
          )}

          {!!creators && (
            <Text size="sm" className="text-muted-foreground">
              {movie ? tt('detail.director') : tt('detail.creators')}:{' '}
              <Text size="sm" className="text-foreground">
                {creators}
              </Text>
            </Text>
          )}

          <HStack className="mt-2 justify-around">
            <ActionIcon
              icon={isInList(item) ? Check : Plus}
              label={tt('detail.myList')}
              onPress={() => toggle(item)}
            />
            <ActionIcon icon={Share2} label={tt('detail.share')} onPress={onShare} />
            {partyEnabled && !coming.comingSoon && (
              <ActionIcon
                icon={Users}
                label={tt('detail.watchParty')}
                onPress={() =>
                  partyRoom ? setPartyOpen(true) : setPartyIntroOpen(true)
                }
              />
            )}
          </HStack>
        </VStack>

        {/* Tabs */}
        <HStack space="lg" className="mt-6 border-b border-border px-4">
          {(!movie || movieSeries) && (
            <TabButton
              label={tt('detail.episodes')}
              active={tab === 'episodes'}
              onPress={() => setTab('episodes')}
            />
          )}
          <TabButton
            label={tt('detail.trailersMore')}
            active={tab === 'trailers'}
            onPress={() => setTab('trailers')}
          />
          <TabButton
            label={tt('detail.moreLikeThis')}
            active={tab === 'similar'}
            onPress={() => setTab('similar')}
          />
        </HStack>

        <Box className="mt-4">
          {loading && (
            <Center className="py-10">
              <Spinner size="large" color="#E50914" />
            </Center>
          )}

          {!loading && error && (
            <Center className="py-10 px-8">
              <Text className="text-center text-muted-foreground">{error}</Text>
            </Center>
          )}

          {!loading && !error && tab === 'episodes' && (!movie || movieSeries) && (
            <SeasonEpisodePicker
              seasons={allSeasons}
              seasonCounts={youtubeCounts}
              selectedSeason={selectedSeason}
              onSelectSeason={setSelectedSeason}
              episodes={episodes}
              loadingEpisodes={loadingEpisodes}
              // v3.9.0 — the show's poster is the still-less row's last
              // resort («كي لا تبقى فارغة»): an episode neither TMDB nor
              // the YouTube discovery proved a still for renders the
              // poster instead of an empty card.
              fallbackStill={TMDBService.getImageUrl(
                item.poster_path,
                'w300',
              )}
              onPlayEpisode={(ep: Episode) =>
                play({
                  season: ep.season_number,
                  episode: ep.episode_number,
                  label: `${getTitle(item)} — ${ep.name}`,
                })
              }
              onDownloadEpisode={onDownloadEpisode}
              downloadStatusFor={episodeDownloadStatus}
            />
          )}

          {!loading && !error && tab === 'trailers' && (
            <TrailersTab videos={youtubeVideos} />
          )}

          {!loading && !error && tab === 'similar' && (
            <VStack space="md" style={{ paddingHorizontal: gridPadding }}>
              <Box className="flex-row flex-wrap" style={{ gap: gridGap }}>
                {similarItems.map((i) => (
                  <ContentCard
                    key={`${i.media_type ?? ''}-${i.id}`}
                    item={i}
                    width={similarCardWidth}
                    onPress={(picked) =>
                      navigation.push('Detail', { item: picked })
                    }
                  />
                ))}
              </Box>
              {similarItems.length === 0 && (
                <Center className="py-10 px-8">
                  <Text className="text-center text-muted-foreground">
                    {tt('detail.similarNone')}
                  </Text>
                </Center>
              )}
              {similarLoadingMore && (
                <Center className="py-4">
                  <Spinner color="#E50914" />
                </Center>
              )}
            </VStack>
          )}
        </Box>

        <Box style={{ height: insets.bottom + 24 }} />
      </Animated.ScrollView>

      {/* Sticky header: back button always pinned; title fades/slides in
          once the user scrolls past the logo/title block below the hero. */}
      <Box
        className="absolute left-0 right-0 top-0 z-50"
        pointerEvents="box-none"
      >
        <AnimatedBox
          className="absolute inset-0 border-b border-border bg-background"
          style={headerProgressStyle}
          pointerEvents="none"
        />
        <HStack
          className="items-center justify-between px-4 pb-3"
          style={{ paddingTop: insets.top + 8 }}
        >
          <Focusable
            onPress={() => navigation.goBack()}
            className="rounded-full bg-background/60 p-2"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <Icon as={ArrowLeft} className="text-foreground" />
          </Focusable>

          <AnimatedBox
            className="flex-1 items-center px-2"
            style={headerTitleStyle}
            pointerEvents="none"
          >
            {logoUrl ? (
              <Image
                source={{ uri: logoUrl }}
                alt={getTitle(item)}
                resizeMode="contain"
                className="h-8 w-32"
              />
            ) : (
              <Text
                size="md"
                bold
                numberOfLines={1}
                className="text-foreground"
              >
                {getTitle(item)}
              </Text>
            )}
          </AnimatedBox>

          <Box className="h-10 w-10" />
        </HStack>
      </Box>

      {/* Unified provider-source download sheet — every provider, every
          quality, one list. The legacy sheet below stays mounted for
          fallback but is no longer triggered by the download buttons. */}
      <SourcePickerSheet
        visible={!!providerDownloadTarget}
        meta={providerDownloadMeta}
        mode="download"
        title={providerDownloadTarget?.title}
        onPick={onPickProviderDownload}
        onClose={() => {
          setProviderDownloadTarget(null);
          setResolvingEpisodeKey(null);
        }}
      />
      <CastSheet
        visible={castSheetOpen}
        cast={cast}
        onClose={() => setCastSheetOpen(false)}
      />
      <WatchPartyIntroModal
        visible={partyIntroOpen}
        onContinue={() => {
          setPartyIntroOpen(false);
          setPartyOpen(true);
        }}
        onDismiss={() => setPartyIntroOpen(false)}
      />
      <PartyLobbyModal
        visible={partyOpen}
        content={
          partyOpen
            ? partyContentFromItem(
                item,
                movie ? undefined : selectedSeason ?? undefined,
                movie ? undefined : firstEpisode?.episode_number,
              )
            : null
        }
        onPlayTogether={() => {
          // The room was created with this title already attached — the
          // vertical Room screen resolves and plays it, chat below.
          setPartyOpen(false);
          navigation.navigate('Room', {});
        }}
        onClose={() => setPartyOpen(false)}
      />
      <WatchModeSheet
        visible={!!modeSheet}
        item={item}
        title={getTitle(item)}
        entry={modeSheet}
        onClose={() => setModeSheet(null)}
        onSolo={playSoloFromSheet}
      />
    </Box>
  );
};

const Badge = ({ label }: { label: string }) => (
  <Box className="rounded-sm border border-muted-foreground px-1 py-0.5">
    <Text size="2xs" className="text-muted-foreground">
      {label}
    </Text>
  </Box>
);

/**
 * Stateful "Download" button for movies. Morphs between:
 *   - idle          → tap to start
 *   - resolving     → spinner + "Finding stream…"
 *   - queued/downloading → progress % + tap to pause
 *   - paused        → tap to resume (progress fill retained)
 *   - completed     → tap to play offline (long-press to delete)
 *   - failed        → tap to retry
 *
 * The downloading / paused states render a semantic `bg-primary/25` fill
 * behind the button contents so the visual progress reads at a glance
 * without needing a separate progress bar row.
 */
export const MovieDownloadButton = ({
  status,
  progress,
  resolving,
  onDownload,
  onPause,
  onResume,
  onPlayLocal,
  onDelete,
}: {
  status?: 'queued' | 'resolving' | 'downloading' | 'paused' | 'completed' | 'failed';
  progress: number;
  resolving: boolean;
  onDownload: () => void;
  onPause: () => void;
  onResume: () => void;
  onPlayLocal: () => void;
  onDelete: () => void;
}) => {
  const { tt } = useLanguage();
  // Idle — no job at all.
  if (!status) {
    return (
      <Button
        size="lg"
        className="w-full bg-secondary"
        isDisabled={resolving}
        onPress={onDownload}
      >
        {resolving ? (
          <ButtonSpinner color="#E50914" />
        ) : (
          <ButtonIcon as={Download} className="text-secondary-foreground" />
        )}
        <ButtonText className="text-secondary-foreground">
          {resolving ? tt('detail.findingStream') : tt('detail.download')}
        </ButtonText>
      </Button>
    );
  }

  if (status === 'resolving' || status === 'queued') {
    return (
      <Button size="lg" className="w-full bg-secondary" isDisabled>
        <ButtonSpinner color="#E50914" />
        <ButtonText className="text-secondary-foreground">
          {tt('detail.preparingDownload')}
        </ButtonText>
      </Button>
    );
  }

  if (status === 'completed') {
    return (
      <Button
        size="lg"
        className="w-full bg-primary"
        onPress={onPlayLocal}
        onLongPress={onDelete}
      >
        <ButtonIcon as={Check} className="text-primary-foreground" />
        <ButtonText className="text-primary-foreground">
          {tt('detail.downloadedPlay')}
        </ButtonText>
      </Button>
    );
  }

  if (status === 'failed') {
    return (
      <Button size="lg" className="w-full bg-secondary" onPress={onResume}>
        <ButtonIcon as={AlertCircle} className="text-destructive" />
        <ButtonText className="text-secondary-foreground">
          {tt('detail.downloadFailedRetry')}
        </ButtonText>
      </Button>
    );
  }

  // downloading / paused — show fill + %
  const isDownloading = status === 'downloading';
  return (
    // `px-0`: the `lg` size variant bakes in `px-8` on the Button's own
    // root. React Native positions absolute children relative to the
    // PADDING edge (not the border edge), so a percentage-width fill living
    // directly inside that padded root would only ever span the button's
    // inner content box (minus 64px) — making e.g. "45%" visibly cover much
    // less than 45% of the button. Zeroing the root's padding and moving it
    // onto the inner content row instead lets the fill's percentage be
    // measured against the button's true full width.
    <Button
      size="lg"
      className="w-full overflow-hidden bg-secondary px-0"
      onPress={isDownloading ? onPause : onResume}
      onLongPress={onDelete}
    >
      {/* Semantic progress fill behind the button contents. */}
      <Box
        className="absolute bottom-0 left-0 top-0 bg-primary/25"
        style={{ width: `${Math.max(2, Math.min(100, progress))}%` }}
        pointerEvents="none"
      />
      <HStack space="sm" className="w-full items-center justify-center px-8">
        {isDownloading ? (
          <ButtonSpinner color="#E50914" />
        ) : (
          <ButtonIcon as={RefreshCw} className="text-secondary-foreground" />
        )}
        <ButtonText className="text-secondary-foreground">
          {isDownloading
            ? tt('detail.downloadingPause', { p: Math.round(progress) })
            : tt('detail.pausedResume', { p: Math.round(progress) })}
        </ButtonText>
      </HStack>
    </Button>
  );
};

export const ActionIcon = ({
  icon,
  label,
  onPress,
  active,
}: {
  icon: typeof Plus;
  label: string;
  onPress: () => void;
  active?: boolean;
}) => (
  <Focusable
    onPress={onPress}
    className="items-center rounded-md px-2"
    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
  >
    <VStack space="xs" className="items-center">
      <Icon
        as={icon}
        className={active ? 'text-primary' : 'text-foreground'}
      />
      <Text size="xs" className="text-muted-foreground">
        {label}
      </Text>
    </VStack>
  </Focusable>
);

export const TabButton = ({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) => (
  <Focusable
    onPress={onPress}
    className="rounded-md pb-3"
    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
  >
    <Text
      className={
        active
          ? 'border-b-2 border-primary font-semibold text-foreground'
          : 'text-muted-foreground'
      }
    >
      {label}
    </Text>
  </Focusable>
);

export const TrailersTab = ({ videos }: { videos: VideoResult[] }) => {
  if (!videos.length) {
    return (
      <Center className="py-10 px-8">
        <Text className="text-center text-muted-foreground">
          No trailers available.
        </Text>
      </Center>
    );
  }

  return (
    <VStack space="lg" className="px-4">
      {videos.slice(0, 6).map((v) => (
        <VStack key={v.id} space="sm">
          <Text className="text-foreground">{v.name}</Text>
          <Box className="h-48 w-full overflow-hidden rounded-md bg-card">
            <TrailerWebView youtubeKey={v.key} preview={false} muted={false} />
          </Box>
        </VStack>
      ))}
    </VStack>
  );
};

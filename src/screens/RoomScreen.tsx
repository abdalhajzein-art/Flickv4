import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useIsFocused } from '@react-navigation/native';
import {
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
} from 'react-native';
import {
  ChevronLeft,
  Clapperboard,
  ListVideo,
  Lock,
  LogOut,
  Maximize,
  MessageCircle,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Search,
  Send,
  Share2,
  Smile,
  Users,
  Video as VideoIcon,
  VideoOff,
  X,
} from 'lucide-react-native';
import Video, {
  type OnLoadData,
  type OnProgressData,
  type ReactVideoSource,
  type VideoRef,
} from 'react-native-video';
import { useKeepAwake } from 'expo-keep-awake';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Heading } from '@/components/ui/heading';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Image } from '@/components/ui/image';
import { Input, InputField } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Focusable } from '@/src/components/Focusable';
import { ProgressBar } from '@/src/components/player/ProgressBar';
import {
  WebViewScraper,
  type ExtractedStream,
} from '@/src/components/player/WebViewScraper';
import { RoomContentPicker } from '@/src/components/party/RoomContentPicker';
import {
  appendFloatingReaction,
  isPartyReaction,
  type FloatingReaction,
} from '@/src/components/party/partyReactions';
import { useServers } from '@/src/hooks/useServers';
import { useWatchParty } from '@/src/hooks/useWatchParty';
import { useSubtitleSettings } from '@/src/hooks/useSubtitleSettings';
import { useSubtitles } from '@/src/hooks/useSubtitles';
import { TMDBService } from '@/src/services/TMDBService';
import { playbackHeadersFor } from '@/src/services/playbackHeaders';
import {
  StreamflixService,
  isStreamflixServer,
} from '@/src/services/StreamflixService';
import {
  FLIXQUEST_SERVER_PREFIX,
  FlixQuestService,
  isFlixQuestServer,
} from '@/src/services/FlixQuestService';
import {
  PARTY_REACTIONS,
  PARTY_URI_MAX,
  isLobbyContent,
  isPartyStreamUri,
  partySourceKind,
  predictedHostTime,
  type PartyContent,
} from '@/src/party/protocol';
import {
  mediaItemFromPartyContent,
  partyContentFromItem,
} from '@/src/party/content';
import { saveRoomToHistory } from '@/src/party/roomHistory';
import { getReleaseDate, getTitle, type Episode, type MediaItem } from '@/src/types';
import { formatTime } from '@/src/utils/formatTime';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import type { RootStackScreenProps } from '@/src/navigation/types';

/**
 * The vertical watch-party room: player on top, chat below — the room's home.
 * Hosts pick a title from inside the room; guests join with the code and
 * follow the host's clock. "Fullscreen" pushes the existing landscape
 * Player for the full experience; backing out of it returns here.
 */
export const RoomScreen = ({
  route,
  navigation,
}: RootStackScreenProps<'Room'>) => {
  useKeepAwake('flick-room');
  const isFocused = useIsFocused();
  const {
    enabled,
    room,
    role,
    memberId,
    chat,
    displayName,
    send: sendParty,
    subscribe: subscribeParty,
    joinRoom,
    leaveRoom,
    error: partyError,
  } = useWatchParty();

  const codeParam = route.params?.code?.trim().toUpperCase();
  const [autoJoining, setAutoJoining] = useState(!!codeParam && !room);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState('');

  // Auto-join when pushed with a room code (deep link, history, join modal).
  useEffect(() => {
    if (!codeParam || room) return;
    let cancelled = false;
    setAutoJoining(true);
    joinRoom(codeParam, 'player', undefined)
      .catch((e) => {
        if (cancelled) return;
        const message = e instanceof Error ? e.message : '';
        if (/password/i.test(message)) setNeedsPassword(true);
        else setJoinError(message || 'تعذر الانضمام إلى الغرفة.');
      })
      .finally(() => {
        if (!cancelled) setAutoJoining(false);
      });
    return () => {
      cancelled = true;
    };
    // Join exactly once per mounted screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submitPassword = useCallback(async () => {
    if (!codeParam) return;
    setAutoJoining(true);
    setJoinError(null);
    try {
      await joinRoom(codeParam, 'player', password.trim() || undefined);
      setNeedsPassword(false);
      setPassword('');
    } catch (e) {
      setJoinError(
        e instanceof Error ? e.message : 'تعذر الانضمام إلى الغرفة.',
      );
    } finally {
      setAutoJoining(false);
    }
  }, [codeParam, joinRoom, password]);

  const content = room?.content;
  const lobby = isLobbyContent(content);
  const type: 'movie' | 'tv' = content?.mediaType === 'tv' ? 'tv' : 'movie';
  const season = content?.season;
  const episode = content?.episode;

  const { servers, activeServer, setActive } = useServers();
  const usingStreamflix = isStreamflixServer(activeServer);
  const usingFlixquest = isFlixQuestServer(activeServer);
  const usingRestResolver = usingStreamflix || usingFlixquest;

  const [item, setItem] = useState<MediaItem | null>(null);
  const [source, setSource] = useState<ReactVideoSource | null>(null);
  const [noSource, setNoSource] = useState(false);
  const [tryingName, setTryingName] = useState<string | null>(null);
  const resolvedRef = useRef(false);
  const [triedServerIds, setTriedServerIds] = useState<Set<string>>(new Set());
  const triedStreamflixRef = useRef<Set<string>>(new Set());
  const [imdbId, setImdbId] = useState<string | null>(null);

  const videoRef = useRef<VideoRef>(null);
  const [paused, setPaused] = useState(true);
  const pausedRef = useRef(true);
  pausedRef.current = paused;
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const didResumeRef = useRef(false);
  const waitingForGuestsRef = useRef(false);
  const controlsHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [scrubPreview, setScrubPreview] = useState<number | null>(null);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const [draft, setDraft] = useState('');
  const roomRef = useRef(room);
  roomRef.current = room;
  const roleRef = useRef(role);
  roleRef.current = role;

  // ---------------------------------------------------------------- content

  const resetPlayback = useCallback(() => {
    resolvedRef.current = false;
    setSource(null);
    setNoSource(false);
    setTryingName(null);
    setTriedServerIds(new Set());
    triedStreamflixRef.current = new Set();
    setImdbId(null);
    setPaused(true);
    setDuration(0);
    setCurrentTime(0);
    currentTimeRef.current = 0;
    durationRef.current = 0;
    didResumeRef.current = false;
  }, []);

  const applyContent = useCallback(
    async (next: PartyContent) => {
      if (isLobbyContent(next)) {
        setItem(null);
        resetPlayback();
        return;
      }
      resetPlayback();
      try {
        const media = await mediaItemFromPartyContent(next);
        setItem(media);
        if (next.mediaType === 'tv') {
          TMDBService.getTVExternalIds(next.tmdbId)
            .then((res) => setImdbId(res.imdb_id ?? null))
            .catch(() => {});
        } else {
          TMDBService.getMovieExternalIds(next.tmdbId)
            .then((res) => setImdbId(res.imdb_id ?? null))
            .catch(() => {});
        }
      } catch {
        setNoSource(true);
      }
    },
    [resetPlayback],
  );

  const contentKey = `${content?.tmdbId ?? 0}:${content?.season ?? ''}:${content?.episode ?? ''}`;
  useEffect(() => {
    if (!content) return;
    void applyContent(content);
    // Re-run only when the actual title/episode identity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contentKey]);

  // Remember the room on the Rooms tab's previous-rooms list.
  useEffect(() => {
    if (!room) return;
    void saveRoomToHistory(room.code, room.content, role === 'host', room.locked);
  }, [room?.code, contentKey, role]);

  // ------------------------------------------------------------- resolution

  const finish = useCallback((s: ReactVideoSource) => {
    if (resolvedRef.current) return;
    resolvedRef.current = true;
    setSource(s);
    setTryingName(null);
  }, []);

  const publishHostSource = useCallback(
    (url: string, kind?: 'hls' | 'file') => {
      if (roleRef.current !== 'host') return;
      if (usingStreamflix || usingFlixquest) {
        if (!/^https?:\/\//i.test(url)) return;
      } else if (!isPartyStreamUri(url)) {
        return;
      }
      const headers = playbackHeadersFor(activeServer);
      sendParty({
        type: 'source',
        uri: url.slice(0, PARTY_URI_MAX),
        kind: kind ?? partySourceKind(url),
        referer: headers.Referer.slice(0, PARTY_URI_MAX),
        origin: headers.Origin.slice(0, PARTY_URI_MAX),
      });
    },
    [sendParty, activeServer, usingStreamflix, usingFlixquest],
  );

  const tryNextServer = useCallback(
    (resumeFromSeconds: number) => {
      const updated = new Set(triedServerIds).add(activeServer.id);
      setTriedServerIds(updated);
      const next = servers.find((s) => !updated.has(s.id));
      if (!next) {
        setNoSource(true);
        return;
      }
      setActive(next.id);
      resolvedRef.current = false;
      setSource(null);
      setNoSource(false);
      didResumeRef.current = resumeFromSeconds > 1;
      currentTimeRef.current = resumeFromSeconds;
      setCurrentTime(resumeFromSeconds);
    },
    [triedServerIds, activeServer.id, servers, setActive],
  );

  const retryResolution = useCallback(() => {
    resolvedRef.current = false;
    setSource(null);
    setNoSource(false);
    setTriedServerIds(new Set());
    triedStreamflixRef.current = new Set();
    didResumeRef.current = false;
  }, []);

  const onScrapeError = useCallback(() => {
    if (!resolvedRef.current) tryNextServer(currentTimeRef.current);
  }, [tryNextServer]);

  const year = (getReleaseDate(item ?? ({} as MediaItem)) || '').split('-')[0];

  // REST resolvers (Streamflix / FlixQuest): list sources, try them in order.
  useEffect(() => {
    if (!item || lobby || source || noSource || !usingRestResolver) return;
    let cancelled = false;
    const run = async () => {
      try {
        const listed = usingFlixquest
          ? await FlixQuestService.listSources({
              providerId:
                activeServer.scraperProviderId ||
                activeServer.id.replace(FLIXQUEST_SERVER_PREFIX, ''),
              tmdbId: item.id,
              mediaType: type,
              season,
              episode,
            })
          : await StreamflixService.listSources({
              tmdbId: item.id,
              mediaType: type,
              season,
              episode,
              title: getTitle(item),
              year,
              imdbId,
            });
        if (cancelled || resolvedRef.current) return;
        if (!listed.length) {
          onScrapeError();
          return;
        }
        for (const candidate of listed) {
          if (cancelled || resolvedRef.current) return;
          if (triedStreamflixRef.current.has(candidate.id)) continue;
          setTryingName(candidate.name);
          const resolved = usingFlixquest
            ? candidate
            : await StreamflixService.resolveSource(candidate);
          if (cancelled || resolvedRef.current) return;
          if (resolved?.uri) {
            finish({
              uri: resolved.uri,
              type: resolved.kind === 'hls' ? 'm3u8' : undefined,
              headers: resolved.headers ?? playbackHeadersFor(activeServer),
            });
            publishHostSource(resolved.uri, resolved.kind);
            return;
          }
          triedStreamflixRef.current.add(candidate.id);
        }
        onScrapeError();
      } catch {
        if (!cancelled && !resolvedRef.current) onScrapeError();
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [
    item,
    lobby,
    source,
    noSource,
    usingRestResolver,
    usingFlixquest,
    activeServer,
    type,
    season,
    episode,
    year,
    imdbId,
    finish,
    onScrapeError,
    publishHostSource,
  ]);

  const onExtracted = useCallback(
    ({ videoUrl: url }: ExtractedStream) => {
      finish({
        uri: url,
        type: url.includes('.m3u8') ? 'm3u8' : undefined,
        headers: playbackHeadersFor(activeServer),
      });
      publishHostSource(url);
    },
    [finish, activeServer, publishHostSource],
  );

  // ----------------------------------------------------------------- clocks

  const showControls = useCallback(() => {
    setControlsVisible(true);
    if (controlsHideTimer.current) clearTimeout(controlsHideTimer.current);
    controlsHideTimer.current = setTimeout(() => {
      setControlsVisible(false);
    }, 3000);
  }, []);

  useEffect(() => {
    return () => {
      if (controlsHideTimer.current) clearTimeout(controlsHideTimer.current);
    };
  }, []);

  // Host: heartbeat the playhead to the room.
  useEffect(() => {
    if (role !== 'host') return;
    const id = setInterval(() => {
      sendParty({
        type: 'heartbeat',
        positionSeconds: currentTimeRef.current,
        paused: pausedRef.current,
      });
    }, 2000);
    return () => clearInterval(id);
  }, [role, sendParty]);

  // Host: pause while a guest is buffering (and resume when they catch up).
  useEffect(() => {
    if (role !== 'host' || !room) return;
    const waiting = room.members.some(
      (m) => m.buffering && m.id !== memberId,
    );
    if (waiting && !pausedRef.current) {
      waitingForGuestsRef.current = true;
      setPaused(true);
      sendParty({ type: 'pause', positionSeconds: currentTimeRef.current });
    } else if (!waiting && waitingForGuestsRef.current) {
      waitingForGuestsRef.current = false;
      setPaused(false);
      sendParty({ type: 'play', positionSeconds: currentTimeRef.current });
    }
  }, [role, room, memberId, sendParty]);

  // Clock sync + guest control requests.
  useEffect(() => {
    return subscribeParty((msg) => {
      if (msg.type === 'clock' && roleRef.current === 'guest') {
        setPaused(msg.clock.paused);
        const target = predictedHostTime(msg.clock);
        if (Math.abs(currentTimeRef.current - target) > 1.5) {
          videoRef.current?.seek(target);
          currentTimeRef.current = target;
          setCurrentTime(target);
        }
      }
      if (msg.type === 'control' && roleRef.current === 'host') {
        if (msg.action === 'play') {
          setPaused(false);
          sendParty({
            type: 'play',
            positionSeconds: currentTimeRef.current,
          });
        } else if (msg.action === 'pause') {
          setPaused(true);
          sendParty({
            type: 'pause',
            positionSeconds: currentTimeRef.current,
          });
        } else if (msg.action === 'seek' && msg.positionSeconds != null) {
          videoRef.current?.seek(msg.positionSeconds);
          sendParty({ type: 'seek', positionSeconds: msg.positionSeconds });
        }
      }
      if (msg.type === 'reaction') {
        enqueueReaction(msg.from, msg.emoji);
      }
    });
  }, [subscribeParty, sendParty]);

  // Pause whenever this screen loses focus (fullscreen player opened).
  useEffect(() => {
    if (!isFocused && !pausedRef.current) setPaused(true);
  }, [isFocused]);

  // Re-focus (back from fullscreen): catch up to the room clock.
  useEffect(() => {
    if (!isFocused || !source) return;
    const clock = roomRef.current?.clock;
    if (!clock) return;
    const target = predictedHostTime(clock);
    if (Math.abs(currentTimeRef.current - target) > 1.5) {
      videoRef.current?.seek(target);
      currentTimeRef.current = target;
      setCurrentTime(target);
    }
    setPaused(clock.paused);
    // Only on focus transitions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFocused]);

  // -------------------------------------------------------------- controls

  const togglePlay = useCallback(() => {
    showControls();
    if (role === 'guest') {
      sendParty({
        type: 'control',
        action: pausedRef.current ? 'play' : 'pause',
        positionSeconds: currentTimeRef.current,
      });
      return;
    }
    const next = !pausedRef.current;
    setPaused(next);
    if (role === 'host') {
      sendParty({
        type: next ? 'pause' : 'play',
        positionSeconds: currentTimeRef.current,
      });
    }
  }, [role, sendParty, showControls]);

  const seekTo = useCallback(
    (next: number) => {
      const clamped = Math.max(0, next);
      videoRef.current?.seek(clamped);
      currentTimeRef.current = clamped;
      setCurrentTime(clamped);
      showControls();
      if (role === 'guest') {
        sendParty({ type: 'control', action: 'seek', positionSeconds: clamped });
        return;
      }
      if (role === 'host') {
        sendParty({ type: 'seek', positionSeconds: clamped });
      }
    },
    [role, sendParty, showControls],
  );

  // ----------------------------------------------------------------- video

  const onLoad = useCallback(
    (e: OnLoadData) => {
      setDuration(e.duration);
      durationRef.current = e.duration;
      if (!didResumeRef.current) {
        didResumeRef.current = true;
        const clock = roomRef.current?.clock;
        if (clock) {
          const target = predictedHostTime(clock);
          if (target > 1) {
            videoRef.current?.seek(target);
            currentTimeRef.current = target;
            setCurrentTime(target);
          }
        }
      }
    },
    [],
  );

  const onProgress = useCallback((e: OnProgressData) => {
    currentTimeRef.current = e.currentTime;
    setCurrentTime(e.currentTime);
  }, []);

  const onBuffer = useCallback(
    (e: { isBuffering?: boolean }) => {
      if (!role) return;
      sendParty({ type: 'buffering', buffering: !!e.isBuffering });
    },
    [role, sendParty],
  );

  const onError = useCallback(() => {
    // Native playback of a resolved source failed — fail over like a
    // scrape error would.
    if (!resolvedRef.current) return;
    tryNextServer(currentTimeRef.current);
  }, [tryNextServer]);

  // -------------------------------------------------------------- subtitles

  const { settings: subtitleSettings } = useSubtitleSettings();
  const {
    cueAt,
    selectedId: subtitleSelectedId,
    selectTrack: selectSubtitleTrack,
    tracks: subtitleTracks,
  } = useSubtitles({
    tmdbId: item?.id ?? 0,
    season,
    episode,
    enabled: !!item && !lobby,
    loadCues: true,
    defaultLanguage: subtitleSettings.defaultLanguage,
    format: 'srt',
  });
  const subtitlesOn = subtitleSelectedId != null;
  const activeCue = cueAt(currentTime);

  // -------------------------------------------------------------- reactions

  const enqueueReaction = useCallback((from: string, emoji: string) => {
    if (!isPartyReaction(emoji)) return;
    setReactions((prev) => appendFloatingReaction(prev, { from, emoji }));
  }, []);

  useEffect(() => {
    if (reactions.length === 0) return;
    const timer = setTimeout(() => setReactions((prev) => prev.slice(1)), 2600);
    return () => clearTimeout(timer);
  }, [reactions]);

  const sendReaction = useCallback(
    (emoji: string) => {
      if (!isPartyReaction(emoji)) return;
      sendParty({ type: 'reaction', emoji });
      enqueueReaction(displayName, emoji);
      setReactionPickerOpen(false);
    },
    [sendParty, enqueueReaction, displayName],
  );

  // ------------------------------------------------------------------- chat

  const chatData = useMemo(() => [...chat].reverse(), [chat]);

  const sendDraft = useCallback(() => {
    const next = draft.trim();
    if (!next) return;
    sendParty({ type: 'chat', text: next });
    setDraft('');
  }, [draft, sendParty]);

  // ------------------------------------------------------------------ room

  const openPicker = useCallback(() => {
    if (roleRef.current === 'host') sendParty({ type: 'browse' });
    setPickerOpen(true);
  }, [sendParty]);

  const onPickContent = useCallback(
    (next: PartyContent) => {
      setPickerOpen(false);
      if (roleRef.current === 'host') sendParty({ type: 'content', content: next });
    },
    [sendParty],
  );

  const displayTitle = useMemo(() => {
    if (lobby || !content) return '';
    return season != null && episode != null
      ? `${content.title} — S${season} E${episode}`
      : content.title;
  }, [lobby, content, season, episode]);

  const openFullscreen = useCallback(() => {
    if (!item) return;
    const clock = roomRef.current?.clock;
    const resume = clock ? predictedHostTime(clock) : currentTimeRef.current;
    navigation.navigate('Player', {
      item,
      title: displayTitle || getTitle(item),
      season,
      episode,
      resumeFrom: resume > 1 ? resume : undefined,
      ...(season != null && episode != null
        ? { subtitle: `S${season} E${episode}` }
        : {}),
    });
  }, [item, displayTitle, season, episode, navigation]);

  const onShare = useCallback(async () => {
    if (!room) return;
    const link = `flick://party/${room.code}`;
    try {
      await Share.share({
        message: `انضم إلى غرفة المشاهدة في Flick — الكود ${room.code}\n${link}`,
      });
    } catch {
      // ignored
    }
  }, [room]);

  const handleLeave = useCallback(() => {
    leaveRoom();
    navigation.goBack();
  }, [leaveRoom, navigation]);

  // ------------------------------------------------------------ episodes UI

  const [seasons, setSeasons] = useState<
    { season_number: number; episode_count?: number }[]
  >([]);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [episodesSeason, setEpisodesSeason] = useState<number | null>(null);
  const [loadingEpisodes, setLoadingEpisodes] = useState(false);

  const openEpisodes = useCallback(async () => {
    if (!item || type !== 'tv') return;
    setEpisodesOpen(true);
    try {
      const details = await TMDBService.getTVShowDetails(item.id);
      const list = (details.seasons ?? [])
        .filter((s) => s.season_number > 0)
        .sort((a, b) => a.season_number - b.season_number);
      setSeasons(list);
      const start = list.find((s) => s.season_number === season) ?? list[0];
      if (start) {
        setEpisodesSeason(start.season_number);
        const data = await TMDBService.getSeasonDetails(
          item.id,
          start.season_number,
        );
        setEpisodes(data.episodes ?? []);
      }
    } catch {
      // leave lists empty
    }
  }, [item, type, season]);

  const selectEpisodesSeason = useCallback(
    async (seasonNumber: number) => {
      if (!item || episodesSeason === seasonNumber) return;
      setEpisodesSeason(seasonNumber);
      setEpisodes([]);
      setLoadingEpisodes(true);
      try {
        const data = await TMDBService.getSeasonDetails(item.id, seasonNumber);
        setEpisodes(data.episodes ?? []);
      } catch {
        // keep empty
      } finally {
        setLoadingEpisodes(false);
      }
    },
    [item, episodesSeason],
  );

  const pickEpisode = useCallback(
    (ep: Episode) => {
      if (!episodesSeason) return;
      setEpisodesOpen(false);
      if (roleRef.current === 'host' && episodesSeason != null) {
        if (episodesSeason === season && ep.episode_number === episode) return;
        sendParty({
          type: 'episode',
          season: episodesSeason,
          episode: ep.episode_number,
        });
      }
    },
    [episodesSeason, season, episode, sendParty],
  );

  // --------------------------------------------------------------- joining

  if (!enabled) {
    return (
      <Box className="flex-1 items-center justify-center bg-background px-8">
        <Icon as={Users} size="xl" className="mb-3 text-muted-foreground" />
        <Text bold className="text-foreground">
          الغرف غير مفعّلة
        </Text>
        <Text size="sm" className="mt-2 text-center text-muted-foreground">
          أضف EXPO_PUBLIC_WATCH_PARTY_URL في ملف .env لتشغيل الغرف.
        </Text>
        <Focusable
          onPress={() => navigation.goBack()}
          className="mt-5 rounded-md border border-border px-5 py-2"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <Text className="text-foreground">رجوع</Text>
        </Focusable>
      </Box>
    );
  }

  if (autoJoining) {
    return (
      <Box className="flex-1 items-center justify-center bg-background px-8">
        <Spinner size="large" color="#E50914" />
        <Text className="mt-4 text-muted-foreground">جاري الانضمام…</Text>
      </Box>
    );
  }

  if (needsPassword && !room) {
    return (
      <Box className="flex-1 justify-center bg-background px-6">
        <VStack space="md">
          <HStack space="sm" className="items-center">
            <Icon as={Lock} className="text-primary" />
            <Text bold size="lg" className="text-foreground">
              الغرفة محمية بكلمة مرور
            </Text>
          </HStack>
          <Input>
            <InputField
              value={password}
              onChangeText={setPassword}
              placeholder="كلمة مرور الغرفة"
              secureTextEntry
              autoCorrect={false}
              onSubmitEditing={() => void submitPassword()}
            />
          </Input>
          {!!joinError && (
            <Text size="sm" className="text-destructive">
              {joinError}
            </Text>
          )}
          <HStack space="sm" className="justify-end">
            <Focusable
              onPress={() => navigation.goBack()}
              className="rounded-md border border-border px-4 py-2"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <Text className="text-foreground">إلغاء</Text>
            </Focusable>
            <Focusable
              onPress={() => void submitPassword()}
              className="rounded-md bg-primary px-4 py-2"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <Text bold className="text-primary-foreground">
                دخول
              </Text>
            </Focusable>
          </HStack>
        </VStack>
      </Box>
    );
  }

  if (!room) {
    return (
      <Box className="flex-1 items-center justify-center bg-background px-8">
        <Icon as={Users} size="xl" className="mb-3 text-muted-foreground" />
        <Text bold className="text-foreground">
          {joinError ? joinError : 'انتهت الغرفة'}
        </Text>
        <Text size="sm" className="mt-2 text-center text-muted-foreground">
          {joinError
            ? 'تحقق من الكود وحاول مرة أخرى.'
            : 'المضيف أغلق الغرفة أو انقطع الاتصال.'}
        </Text>
        <Focusable
          onPress={() => navigation.goBack()}
          className="mt-5 rounded-md border border-border px-5 py-2"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <Text className="text-foreground">رجوع</Text>
        </Focusable>
      </Box>
    );
  }

  // ------------------------------------------------------------ main render

  const resolving =
    !lobby && !source && !noSource && (tryingName != null || item != null);
  const waitingForHost = role === 'guest' && (lobby || room.browsing);
  const poster = content?.posterPath
    ? TMDBService.getImageUrl(content.posterPath, 'w500')
    : null;

  const renderChatLine = ({ item: line }: { item: (typeof chat)[number] }) => (
    <Text size="sm" className="mb-1.5 text-foreground" style={styles.chatLine}>
      <Text size="sm" bold className="text-primary">
        {line.from}
      </Text>{' '}
      {line.text}
    </Text>
  );

  return (
    <Box className="flex-1 bg-background">
      {/* header: leave · code · share */}
      <HStack space="sm" className="items-center justify-between px-4 pb-1 pt-12">
        <Focusable
          onPress={handleLeave}
          className="flex-row items-center rounded-md border border-destructive/40 bg-destructive/10 px-3 py-1.5"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <Icon as={LogOut} size="sm" className="text-destructive" />
          <Text size="sm" bold className="text-destructive">
            خروج
          </Text>
        </Focusable>
        <VStack className="items-center">
          <HStack space="xs" className="items-center">
            {room.locked ? (
              <Icon as={Lock} size="sm" className="text-muted-foreground" />
            ) : null}
            <Heading size="xl" bold className="tracking-widest text-foreground">
              {room.code}
            </Heading>
          </HStack>
          <Text size="2xs" className="text-muted-foreground">
            {role === 'host' ? 'أنت المضيف' : 'أنت ضيف'}
          </Text>
        </VStack>
        <Focusable
          onPress={() => void onShare()}
          className="rounded-md border border-border px-3 py-2"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <Icon as={Share2} size="sm" className="text-foreground" />
        </Focusable>
      </HStack>

      <VStack className="flex-1">
        {/* ---------------------------- player zone ------------------------ */}
        <Box style={styles.playerBox} className="w-full overflow-hidden bg-black">
          {source ? (
            <>
              <Video
                ref={videoRef}
                source={source}
                style={StyleSheet.absoluteFill}
                resizeMode="contain"
                controls={false}
                paused={paused}
                progressUpdateInterval={500}
                onLoad={onLoad}
                onProgress={onProgress}
                onBuffer={onBuffer}
                onError={onError}
              />
              {/* floating reactions */}
              {reactions.length > 0 && (
                <HStack
                  space="xs"
                  className="absolute right-2 top-2 items-center rounded-full bg-black/60 px-2 py-1"
                  pointerEvents="none"
                >
                  {reactions
                    .slice(-6)
                    .map((r) => (
                      <Text key={r.id} size="sm">
                        {r.emoji}
                      </Text>
                    ))}
                </HStack>
              )}
              {/* subtitle cue */}
              {subtitlesOn && activeCue && (
                <Box
                  className="absolute inset-x-3 bottom-12 items-center"
                  pointerEvents="none"
                >
                  <Text
                    size="sm"
                    className="rounded bg-black/70 px-2 py-0.5 text-center text-white"
                  >
                    {activeCue.text}
                  </Text>
                </Box>
              )}
              {/* tap layer */}
              <Pressable
                style={StyleSheet.absoluteFill}
                onPress={() =>
                  controlsVisible ? setControlsVisible(false) : showControls()
                }
              />
              {controlsVisible && (
                <Box style={StyleSheet.absoluteFill} className="bg-black/30">
                  <Pressable
                    style={StyleSheet.absoluteFill}
                    onPress={togglePlay}
                  />
                  <HStack
                    className="absolute top-2 right-2 items-center"
                    space="xs"
                  >
                    {role === 'host' && (
                      <Focusable
                        onPress={openPicker}
                        className="rounded-full bg-background/50 p-2"
                        focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                      >
                        <Icon as={Search} size="sm" className="text-foreground" />
                      </Focusable>
                    )}
                    {type === 'tv' && role === 'host' && (
                      <Focusable
                        onPress={() => void openEpisodes()}
                        className="rounded-full bg-background/50 p-2"
                        focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                      >
                        <Icon as={ListVideo} size="sm" className="text-foreground" />
                      </Focusable>
                    )}
                    <Focusable
                      onPress={openFullscreen}
                      className="rounded-full bg-background/50 p-2"
                      focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                    >
                      <Icon as={Maximize} size="sm" className="text-foreground" />
                    </Focusable>
                  </HStack>
                  <HStack
                    space="4xl"
                    className="absolute inset-0 items-center justify-center"
                  >
                    <Focusable
                      onPress={() => seekTo(currentTimeRef.current - 10)}
                      className="rounded-full bg-background/40 p-3"
                      focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                    >
                      <Icon as={RotateCcw} className="text-foreground" />
                    </Focusable>
                    <Focusable
                      onPress={togglePlay}
                      className="rounded-full bg-background/40 p-4"
                      focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                    >
                      <Icon
                        as={paused ? Play : Pause}
                        size="xl"
                        className="text-foreground"
                      />
                    </Focusable>
                    <Focusable
                      onPress={() => seekTo(currentTimeRef.current + 10)}
                      className="rounded-full bg-background/40 p-3"
                      focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                    >
                      <Icon as={RotateCw} className="text-foreground" />
                    </Focusable>
                  </HStack>
                  <VStack space="xs" className="absolute inset-x-3 bottom-2">
                    <ProgressBar
                      progress={
                        duration > 0
                          ? (scrubPreview != null
                              ? scrubPreview * duration
                              : currentTime) / duration
                          : 0
                      }
                      onScrub={(v) => {
                        setScrubPreview(v);
                        showControls();
                      }}
                      onScrubEnd={(v) => {
                        seekTo(v * duration);
                        setScrubPreview(null);
                      }}
                    />
                    <HStack className="justify-between">
                      <Text size="2xs" className="text-foreground">
                        {formatTime(
                          scrubPreview != null
                            ? scrubPreview * duration
                            : currentTime,
                        )}
                      </Text>
                      <Text size="2xs" className="text-muted-foreground">
                        {formatTime(duration)}
                      </Text>
                    </HStack>
                  </VStack>
                </Box>
              )}
            </>
          ) : waitingForHost ? (
            <VStack className="flex-1 items-center justify-center px-6">
              <Spinner size="large" color="#E50914" />
              <Text bold className="mt-3 text-foreground">
                {room.browsing ? 'المضيف يختار محتوى…' : 'بانتظار اختيار المضيف'}
              </Text>
              <Text size="xs" className="mt-1 text-center text-muted-foreground">
                سيبدأ العرض تلقائياً عند اختيار الفيلم أو المسلسل.
              </Text>
            </VStack>
          ) : noSource ? (
            <VStack className="flex-1 items-center justify-center px-6">
              <Icon as={VideoOff} size="xl" className="text-muted-foreground" />
              <Text bold className="mt-3 text-foreground">
                لا يوجد رابط بث متاح
              </Text>
              <HStack space="sm" className="mt-4">
                <Focusable
                  onPress={retryResolution}
                  className="rounded-md bg-primary px-4 py-2"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <Text bold className="text-primary-foreground">
                    إعادة المحاولة
                  </Text>
                </Focusable>
                {role === 'host' && (
                  <Focusable
                    onPress={openPicker}
                    className="rounded-md border border-border px-4 py-2"
                    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                  >
                    <Text className="text-foreground">اختيار محتوى آخر</Text>
                  </Focusable>
                )}
              </HStack>
            </VStack>
          ) : lobby ? (
            <VStack className="flex-1 items-center justify-center px-6">
              <Focusable
                onPress={role === 'host' ? openPicker : undefined}
                className="mb-3 rounded-full bg-background/60 p-5"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                <Icon
                  as={role === 'host' ? Clapperboard : VideoIcon}
                  size="xl"
                  className={role === 'host' ? 'text-foreground' : 'text-muted-foreground'}
                />
              </Focusable>
              <Text bold size="lg" className="text-foreground">
                لا يوجد فيديو حالياً
              </Text>
              <Text size="sm" className="mt-1 text-center text-muted-foreground">
                {role === 'host'
                  ? 'اختر فيلماً أو مسلسلاً لمشاهدته مع أصدقائك'
                  : 'بانتظار أن يختار المضيف فيلماً أو مسلسلاً'}
              </Text>
            </VStack>
          ) : resolving ? (
            <VStack className="flex-1 items-center justify-center px-6">
              <Spinner size="large" color="#E50914" />
              <Text className="mt-3 text-muted-foreground">
                {tryingName ? `جاري التجربة عبر ${tryingName}…` : 'جاري إيجاد رابط البث…'}
              </Text>
              {triedServerIds.size > 0 && (
                <Text size="xs" className="mt-1 text-muted-foreground">
                  عبر {activeServer.name}
                </Text>
              )}
            </VStack>
          ) : null}
        </Box>

        {/* -------------------------- content bar -------------------------- */}
        <HStack space="sm" className="items-center px-3 py-2">
          <Box className="h-12 w-9 overflow-hidden rounded bg-muted">
            {poster ? (
              <Image
                source={{ uri: poster }}
                alt={content?.title ?? ''}
                resizeMode="cover"
                className="h-full w-full"
              />
            ) : null}
          </Box>
          <VStack className="min-w-0 flex-1">
            <Text bold numberOfLines={1} className="text-foreground">
              {lobby
                ? 'غرفة جديدة — جاهزة للدردشة'
                : (content?.title ?? '—')}
            </Text>
            {!lobby && (
              <Text size="xs" className="text-muted-foreground">
                {type === 'tv' && season != null && episode != null
                  ? `موسم ${season} · حلقة ${episode}`
                  : type === 'tv'
                    ? 'مسلسل'
                    : 'فيلم'}
                {' · ' + (activeServer?.name ?? '')}
              </Text>
            )}
          </VStack>
          {subtitlesOn && subtitleTracks.length > 0 && (
            <Focusable
              onPress={() => selectSubtitleTrack(null)}
              className="rounded-md border border-border px-2 py-1"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <Text size="2xs" bold className="text-foreground">
                CC
              </Text>
            </Focusable>
          )}
          {!subtitlesOn && subtitleTracks.length > 0 && (
            <Focusable
              onPress={() => {
                const preferred =
                  subtitleTracks.find(
                    (t) => t.language === subtitleSettings.defaultLanguage,
                  ) ?? subtitleTracks[0];
                selectSubtitleTrack(preferred.id);
              }}
              className="rounded-md border border-border px-2 py-1"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <Text size="2xs" className="text-muted-foreground">CC</Text>
            </Focusable>
          )}
          {role === 'host' && (
            <Focusable
              onPress={openPicker}
              className="rounded-md border border-border px-3 py-1"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <Text size="xs" className="text-foreground">
                {lobby ? 'اختيار' : 'تغيير'}
              </Text>
            </Focusable>
          )}
        </HStack>

        {/* -------------------------- members row -------------------------- */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 12, gap: 6 }}
        >
          {room.members.map((m) => (
            <HStack
              key={m.id}
              space="xs"
              className="items-center rounded-full border border-border px-3 py-1"
            >
              <Text size="xs" className="text-foreground">
                {m.displayName}
              </Text>
              {m.role === 'host' ? (
                <Text size="2xs" bold className="text-primary">
                  مضيف
                </Text>
              ) : null}
              {m.buffering ? (
                <Text size="2xs" className="text-muted-foreground">
                  …تحميل
                </Text>
              ) : null}
            </HStack>
          ))}
        </ScrollView>

        {/* ----------------------------- chat ------------------------------ */}
        <VStack className="mt-2 flex-1 border-t border-border">
          {chat.length === 0 ? (
            <VStack className="flex-1 items-center justify-center px-6">
              <Icon
                as={MessageCircle}
                size="xl"
                className="text-muted-foreground"
              />
              <Text bold className="mt-2 text-foreground">
                لا رسائل في هذه الجلسة بعد
              </Text>
              <Text size="xs" className="mt-1 text-muted-foreground">
                كن أول من يشارك رسالة
              </Text>
            </VStack>
          ) : (
            <FlatList
              inverted
              data={chatData}
              keyExtractor={(_, i) => `chat-${i}`}
              renderItem={renderChatLine}
              contentContainerStyle={{
                paddingHorizontal: 12,
                paddingVertical: 10,
              }}
            />
          )}
          <HStack space="sm" className="items-center px-3 pb-4 pt-2">
            <Focusable
              onPress={() => setReactionPickerOpen(true)}
              className="rounded-full border border-border p-2.5"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <Icon as={Smile} size="sm" className="text-muted-foreground" />
            </Focusable>
            <Box className="min-w-0 flex-1">
              <Input className="rounded-full">
                <InputField
                  value={draft}
                  onChangeText={setDraft}
                  placeholder="اكتب رسالة…"
                  placeholderTextColor="#8c8c8c"
                  maxLength={200}
                  returnKeyType="send"
                  onSubmitEditing={sendDraft}
                />
              </Input>
            </Box>
            <Focusable
              onPress={sendDraft}
              className="rounded-full bg-foreground p-2.5"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <Icon as={Send} size="sm" className="text-background" />
            </Focusable>
          </HStack>
        </VStack>
      </VStack>

      {/* Hidden stream resolver for WebView-based servers (self-hiding when
          not in debug mode — same pattern as PlayerScreen). */}
      {!usingRestResolver && item && !source && !noSource && !lobby && (
        <WebViewScraper
          key={`${item.id}-${season ?? 'm'}-${episode ?? 'm'}-${activeServer.id}`}
          server={activeServer}
          tmdbId={item.id}
          type={type}
          season={season}
          episode={episode}
          title={getTitle(item)}
          onDataExtracted={onExtracted}
          onError={onScrapeError}
          muted
          autoTap
          timeoutSeconds={activeServer.scraperTimeoutSeconds}
        />
      )}

      {partyError && (
        <Box
          className="absolute inset-x-4 top-2 z-50 rounded-md bg-destructive/90 px-3 py-2"
          pointerEvents="none"
        >
          <Text size="xs" className="text-white">
            {partyError}
          </Text>
        </Box>
      )}

      <RoomContentPicker
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onPick={onPickContent}
      />

      {reactionPickerOpen && (
        <Modal
          visible
          transparent
          animationType="fade"
          onRequestClose={() => setReactionPickerOpen(false)}
        >
          <Pressable
            style={StyleSheet.absoluteFill}
            className="bg-black/60"
            onPress={() => setReactionPickerOpen(false)}
          >
            <VStack
              className="absolute inset-x-6 bottom-24 rounded-2xl bg-card p-4"
              space="md"
            >
              <HStack className="items-center justify-between">
                <Text bold className="text-foreground">
                  إرسال تفاعل
                </Text>
                <Focusable
                  onPress={() => setReactionPickerOpen(false)}
                  className="rounded-full p-1"
                >
                  <Icon as={X} size="sm" className="text-muted-foreground" />
                </Focusable>
              </HStack>
              <HStack space="sm" className="flex-wrap">
                {PARTY_REACTIONS.map((emoji) => (
                  <Focusable
                    key={emoji}
                    onPress={() => sendReaction(emoji)}
                    className="rounded-full bg-background/60 p-3"
                    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                  >
                    <Text size="lg">{emoji}</Text>
                  </Focusable>
                ))}
              </HStack>
            </VStack>
          </Pressable>
        </Modal>
      )}

      {episodesOpen && (
        <Modal
          visible
          transparent
          animationType="fade"
          onRequestClose={() => setEpisodesOpen(false)}
        >
          <Pressable
            style={StyleSheet.absoluteFill}
            className="bg-black/70"
            onPress={() => setEpisodesOpen(false)}
          >
            <Box className="absolute inset-x-0 bottom-0 max-h-[70%] rounded-t-2xl bg-card px-4 pb-8 pt-4">
              <HStack className="mb-3 items-center justify-between">
                <Heading size="md" bold className="text-foreground">
                  الحلقات
                </Heading>
                <Focusable
                  onPress={() => setEpisodesOpen(false)}
                  className="rounded-full p-1"
                >
                  <Icon as={X} className="text-muted-foreground" />
                </Focusable>
              </HStack>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 8, paddingBottom: 8 }}
              >
                {seasons.map((s) => (
                  <Focusable
                    key={s.season_number}
                    onPress={() => void selectEpisodesSeason(s.season_number)}
                    className={`rounded-full px-3 py-1.5 ${
                      episodesSeason === s.season_number
                        ? 'bg-primary'
                        : 'border border-border'
                    }`}
                  >
                    <Text
                      size="xs"
                      bold
                      className={
                        episodesSeason === s.season_number
                          ? 'text-primary-foreground'
                          : 'text-foreground'
                      }
                    >
                      موسم {s.season_number}
                    </Text>
                  </Focusable>
                ))}
              </ScrollView>
              <ScrollView className="max-h-80">
                {loadingEpisodes ? (
                  <Box className="py-6">
                    <Spinner size="large" color="#E50914" />
                  </Box>
                ) : (
                  episodes.map((ep) => {
                    const active =
                      episodesSeason === season && ep.episode_number === episode;
                    return (
                      <Focusable
                        key={`${ep.season_number}-${ep.episode_number}`}
                        onPress={() => pickEpisode(ep)}
                        className={`mb-1 flex-row items-center justify-between rounded-lg px-3 py-3 ${
                          active ? 'bg-primary/20' : 'bg-background/60'
                        }`}
                      >
                        <VStack className="min-w-0 flex-1">
                          <Text numberOfLines={1} bold className="text-foreground">
                            {ep.episode_number}. {ep.name}
                          </Text>
                          <Text size="xs" className="text-muted-foreground">
                            {(ep.air_date || '').slice(0, 4)}
                          </Text>
                        </VStack>
                        {active ? (
                          <Text size="2xs" bold className="text-primary">
                            يُعرض الآن
                          </Text>
                        ) : (
                          <Icon
                            as={ChevronLeft}
                            size="sm"
                            className="text-muted-foreground"
                          />
                        )}
                      </Focusable>
                    );
                  })
                )}
              </ScrollView>
            </Box>
          </Pressable>
        </Modal>
      )}
    </Box>
  );
};

const styles = StyleSheet.create({
  playerBox: {
    aspectRatio: 16 / 9,
  },
  chatLine: {
    textAlign: 'right',
  },
});

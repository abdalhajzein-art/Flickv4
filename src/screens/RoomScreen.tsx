import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Clapperboard,
  Crown,
  Lock,
  LogOut,
  Send,
  Share2,
  Smile,
  Users,
  Video as VideoIcon,
  VideoOff,
  X,
} from 'lucide-react-native';
import type { ReactVideoSource } from 'react-native-video';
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
import { PlayerCore } from '@/src/components/player/PlayerCore';
import {
  WebViewScraper,
  type ExtractedStream,
} from '@/src/components/player/WebViewScraper';
import { RoomContentPicker } from '@/src/components/party/RoomContentPicker';
import { useServers } from '@/src/hooks/useServers';
import { useWatchParty } from '@/src/hooks/useWatchParty';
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
  isLobbyContent,
  isPartyReaction,
  predictedHostTime,
  type PartyContent,
} from '@/src/party/protocol';
import { mediaItemFromPartyContent } from '@/src/party/content';
import { saveRoomToHistory } from '@/src/party/roomHistory';
import { t, useLanguage } from '@/src/i18n';
import { PARTY_DISPLAY_NAME_MAX } from '@/src/party/displayName';
import { getReleaseDate, getTitle, type Episode, type MediaItem } from '@/src/types';
import * as ScreenOrientation from 'expo-screen-orientation';
import {
  forceLandscape,
  lockPortrait,
  restoreOrientation,
} from '@/src/utils/orientation';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import type { RootStackScreenProps } from '@/src/navigation/types';

const memberCountLabel = (n: number): string =>
  n === 1 ? t('room.online1') : n === 2 ? t('room.online2') : t('room.onlineN', { n });

/**
 * The vertical watch-party room: player on top, chat below — the room's
 * home. The player IS the full PlayerCore (same tools as the standalone
 * fullscreen player: quality, speed, aspect, subtitles, PiP, episodes),
 * embedded in a compact 16:9 box; its maximize button expands the SAME
 * player to fullscreen (no reload, no re-scraping — the instance just
 * grows), and PiP works from the small surface directly. Hosts pick a
 * title from inside the room; guests follow the host's clock.
 */
export const RoomScreen = ({
  route,
  navigation,
}: RootStackScreenProps<'Room'>) => {
  useKeepAwake('flick-room');
  const { tt } = useLanguage();
  const insets = useSafeAreaInsets();
  const {
    enabled,
    room,
    role,
    chat,
    displayName,
    setDisplayName,
    send: sendParty,
    joinRoom,
    leaveRoom,
    endRoom,
    grantControl,
    canControl,
    roomPassword,
    hostNotice,
    memberId,
    error: partyError,
  } = useWatchParty();

  const roomNameParam = route.params?.roomName?.trim();
  const roomPasswordParam = route.params?.roomPassword?.trim();
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  // Guest entry (deep link / shared invite): their name + the room's
  // password (prefilled when the invite link carries it).
  const [entryName, setEntryName] = useState(displayName);
  const [entryPassword, setEntryPassword] = useState(roomPasswordParam ?? '');

  useEffect(() => {
    setEntryName(displayName);
  }, [displayName]);

  /** Arrived via link with no room yet — show the entry sheet. */
  const needsEntry = !!roomNameParam && !room;

  const submitEntry = useCallback(async () => {
    if (!roomNameParam || joining) return;
    const name = entryName.trim();
    if (!name) {
      setJoinError(t('room.err.nameFirst'));
      return;
    }
    const password = entryPassword.trim();
    if (!password) {
      setJoinError(t('room.err.enterPass'));
      return;
    }
    setJoining(true);
    setJoinError(null);
    try {
      await setDisplayName(name);
      // The PASSWORD identifies the room — no room name needed.
      await joinRoom(password);
    } catch (e) {
      setJoinError(
        e instanceof Error ? e.message : t('room.err.joinRoom'),
      );
    } finally {
      setJoining(false);
    }
  }, [
    roomNameParam,
    joining,
    entryName,
    entryPassword,
    setDisplayName,
    joinRoom,
  ]);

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

  const [pickerOpen, setPickerOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [fullscreen, setFullscreen] = useState(false);

  // ---------------------------------------------------------------- content

  const resetPlayback = useCallback(() => {
    resolvedRef.current = false;
    setSource(null);
    setNoSource(false);
    setTryingName(null);
    setTriedServerIds(new Set());
    triedStreamflixRef.current = new Set();
    setImdbId(null);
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

  // Remember the room on the Rooms tab's previous-rooms list — every
  // device keeps its OWN history (host or guest) with the password it
  // used to get in, so the entry can re-enter.
  useEffect(() => {
    if (!room) return;
    if (!roomPassword) return;
    void saveRoomToHistory(
      room.name || room.code,
      room.content,
      role === 'host',
      roomPassword,
      room.locked,
    );
  }, [room?.code, contentKey, role, roomPassword]);

  // ------------------------------------------------------------- resolution

  const finish = useCallback((s: ReactVideoSource) => {
    if (resolvedRef.current) return;
    resolvedRef.current = true;
    setSource(s);
    setTryingName(null);
  }, []);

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
      // Keep the position so the rebuilt player resumes near it.
      resumeRef.current = Math.max(0, resumeFromSeconds);
    },
    [triedServerIds, activeServer.id, servers, setActive],
  );

  // Position to hand to the next PlayerCore mount (server failover or
  // content change) so playback continues instead of restarting.
  const resumeRef = useRef(0);

  const retryResolution = useCallback(() => {
    resolvedRef.current = false;
    setSource(null);
    setNoSource(false);
    setTriedServerIds(new Set());
    triedStreamflixRef.current = new Set();
    resumeRef.current = 0;
  }, []);

  const onScrapeError = useCallback(() => {
    if (!resolvedRef.current) tryNextServer(resumeRef.current);
  }, [tryNextServer]);

  const handleSelectServer = useCallback(
    (serverId: string, resumeFrom: number) => {
      if (serverId === activeServer.id) return;
      setActive(serverId);
      resolvedRef.current = false;
      setSource(null);
      setNoSource(false);
      setTriedServerIds(new Set());
      triedStreamflixRef.current = new Set();
      resumeRef.current = Math.max(0, resumeFrom);
    },
    [activeServer.id, setActive],
  );

  const onPlaybackFailed = useCallback(
    (resumeFrom: number) => {
      if (!resolvedRef.current) return;
      tryNextServer(resumeFrom);
    },
    [tryNextServer],
  );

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
  ]);

  const onExtracted = useCallback(
    ({ videoUrl: url }: ExtractedStream) => {
      finish({
        uri: url,
        type: url.includes('.m3u8') ? 'm3u8' : undefined,
        headers: playbackHeadersFor(activeServer),
      });
    },
    [finish, activeServer],
  );

  // -------------------------------------------------------- fullscreen mode

  // The vertical room is deterministic: always portrait on entry (phones),
  // free rotation restored when leaving the room.
  useEffect(() => {
    void lockPortrait();
    return () => {
      void restoreOrientation();
    };
  }, []);

  // Expanding rotates the video to landscape right away; collapsing locks
  // the vertical room back to portrait. Both transitions are deterministic —
  // no free-rotation drift in between. Cleanup also covers unmounting while
  // expanded, and `cancelled` stops any in-flight force retry from
  // re-locking landscape AFTER the collapse/unmount lock ran.
  useEffect(() => {
    if (!fullscreen) return undefined;
    let cancelled = false;
    const isCancelled = () => cancelled;
    void forceLandscape(isCancelled);
    // SELF-HEAL: a few Android OEM layers re-apply a portrait orientation
    // some moments after our lock (ROM rotation services, PiP transition
    // bookkeeping, saved-state restore), which made the expanded player
    // drop back to vertical on its own. While expanded, ANY portrait report
    // re-asserts the landscape lock — whatever knocked it over, the player
    // rights itself within a poll of the sensor.
    const sub = ScreenOrientation.addOrientationChangeListener((event) => {
      const o = event.orientationInfo.orientation;
      if (
        o === ScreenOrientation.Orientation.PORTRAIT_UP ||
        o === ScreenOrientation.Orientation.PORTRAIT_DOWN
      ) {
        void forceLandscape(isCancelled);
      }
    });
    return () => {
      cancelled = true;
      sub.remove();
      void lockPortrait();
    };
  }, [fullscreen]);

  const toggleFullscreen = useCallback(() => {
    setFullscreen((f) => !f);
  }, []);

  const displayTitle = useMemo(() => {
    if (lobby || !content) return '';
    return season != null && episode != null
      ? `${content.title} — S${season} E${episode}`
      : content.title;
  }, [lobby, content, season, episode]);

  /** Where the embedded player should start: the live room clock. */
  const playerResumeFrom = useMemo(() => {
    const clock = room?.clock;
    if (!clock) return resumeRef.current;
    return Math.max(resumeRef.current, predictedHostTime(clock));
    // Computed per PlayerCore mount (content/server change), not per tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, activeServer.id]);

  // ------------------------------------------------------------------- chat

  const chatData = useMemo(() => [...chat].reverse(), [chat]);

  const sendDraft = useCallback(() => {
    const next = draft.trim();
    if (!next) return;
    sendParty({ type: 'chat', text: next });
    setDraft('');
  }, [draft, sendParty]);

  const sendReaction = useCallback(
    (emoji: string) => {
      if (!isPartyReaction(emoji)) return;
      sendParty({ type: 'reaction', emoji });
      setReactionPickerOpen(false);
    },
    [sendParty],
  );

  // ------------------------------------------------------------------ room

  const openPicker = useCallback(() => {
    if (role === 'host') sendParty({ type: 'browse' });
    setPickerOpen(true);
  }, [role, sendParty]);

  const onPickContent = useCallback(
    (next: PartyContent) => {
      setPickerOpen(false);
      if (role === 'host') sendParty({ type: 'content', content: next });
    },
    [role, sendParty],
  );

  const onShare = useCallback(async () => {
    if (!room) return;
    // The invite carries the password — it IS the room's identity; the
    // recipient only types their own name.
    const link = `flick://party/${encodeURIComponent(room.name || room.code)}${
      roomPassword ? `?p=${encodeURIComponent(roomPassword)}` : ''
    }`;
    try {
      await Share.share({
        message: t('room.shareMsg', {
          name: room.name,
          password: roomPassword ?? '',
          link,
        }),
      });
    } catch {
      // ignored
    }
  }, [room, roomPassword]);

  const [leaveDialogOpen, setLeaveDialogOpen] = useState(false);

  /** The member who'd inherit the host seat if the host leaves normally
   *  (the longest-standing other member). */
  const hostHeir = useMemo(() => {
    if (!room) return null;
    return room.members.find((m) => m.id !== room.hostId) ?? null;
  }, [room]);

  const handleLeave = useCallback(() => {
    // Hosts choose explicitly: end the room for everyone, or hand it
    // over to the next member. Guests simply step out.
    if (role === 'host') {
      setLeaveDialogOpen(true);
      return;
    }
    leaveRoom();
    navigation.goBack();
  }, [role, leaveRoom, navigation]);

  const handleEndForEveryone = useCallback(() => {
    setLeaveDialogOpen(false);
    endRoom();
    navigation.goBack();
  }, [endRoom, navigation]);

  const handleLeaveWithTransfer = useCallback(() => {
    setLeaveDialogOpen(false);
    leaveRoom();
    navigation.goBack();
  }, [leaveRoom, navigation]);

  // Host picks episodes via PlayerCore's drawer → party episode switch.
  const handleSelectEpisode = useCallback(
    (_season: number, ep: Episode) => {
      sendParty({ type: 'episode', season: _season, episode: ep.episode_number });
    },
    [sendParty],
  );

  // --------------------------------------------------------------- joining

  if (!enabled) {
    return (
      <Box className="flex-1 items-center justify-center bg-background px-8">
        <Icon as={Users} size="xl" className="mb-3 text-muted-foreground" />
        <Text bold className="text-foreground">
          {tt('rooms.disabledShort')}
        </Text>
        <Text size="sm" className="mt-2 text-center text-muted-foreground">
          {tt('rooms.disabledHint')}
        </Text>
        <Focusable
          onPress={() => navigation.goBack()}
          className="mt-5 rounded-md border border-border px-5 py-2"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <Text className="text-foreground">{tt('room.back')}</Text>
        </Focusable>
      </Box>
    );
  }

  if (needsEntry) {
    return (
      <Box className="flex-1 justify-center bg-background px-6">
        <VStack space="md">
          <HStack space="sm" className="items-center">
            <Icon as={Lock} className="text-primary" />
            <VStack className="min-w-0 flex-1">
              <Text bold size="lg" className="text-foreground" numberOfLines={1}>
                {tt('room.roomQuote', { name: roomNameParam })}
              </Text>
              <Text size="xs" className="text-muted-foreground">
                {tt('room.enterCreds')}
              </Text>
            </VStack>
          </HStack>
          <VStack space="xs">
            <Text size="sm" className="text-muted-foreground">
              {tt('rooms.yourName')}
            </Text>
            <Input>
              <InputField
                value={entryName}
                onChangeText={setEntryName}
                placeholder={tt('rooms.nameHint')}
                autoCorrect={false}
                maxLength={PARTY_DISPLAY_NAME_MAX}
                editable={!joining}
                onSubmitEditing={() => void submitEntry()}
              />
            </Input>
          </VStack>
          <VStack space="xs">
            <Text size="sm" className="text-muted-foreground">
              {tt('room.passwordLabel')}
            </Text>
            <Input>
              <InputField
                value={entryPassword}
                onChangeText={setEntryPassword}
                placeholder={tt('rooms.passHostHint')}
                secureTextEntry
                autoCorrect={false}
                maxLength={64}
                editable={!joining}
                onSubmitEditing={() => void submitEntry()}
              />
            </Input>
          </VStack>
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
              <Text className="text-foreground">{tt('rooms.cancel')}</Text>
            </Focusable>
            <Focusable
              onPress={() => void submitEntry()}
              className="flex-row items-center gap-2 rounded-md bg-primary px-4 py-2"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              {joining ? <Spinner size="small" color="#ffffff" /> : null}
              <Text bold className="text-primary-foreground">
                {joining ? tt('rooms.joining') : tt('rooms.enter')}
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
          {joinError ? joinError : tt('room.ended')}
        </Text>
        <Text size="sm" className="mt-2 text-center text-muted-foreground">
          {joinError
            ? tt('room.err.checkName')
            : tt('room.err.hostClosed')}
        </Text>
        <Focusable
          onPress={() => navigation.goBack()}
          className="mt-5 rounded-md border border-border px-5 py-2"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <Text className="text-foreground">{tt('room.back')}</Text>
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
      {/* header: leave · room name · share (hidden while the embedded
          player is expanded — the player owns the whole screen then). */}
      {!fullscreen && (
        <HStack space="sm" className="items-center justify-between px-4 pb-1 pt-12">
        <Focusable
          onPress={handleLeave}
          className="flex-row items-center rounded-md border border-destructive/40 bg-destructive/10 px-3 py-1.5"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <Icon as={LogOut} size="sm" className="text-destructive" />
          <Text size="sm" bold className="text-destructive">
            {tt('room.leave')}
          </Text>
        </Focusable>
        <VStack className="items-center">
          <HStack space="xs" className="items-center">
            {room.locked ? (
              <Icon as={Lock} size="sm" className="text-muted-foreground" />
            ) : null}
            <Heading size="xl" bold className="max-w-56 text-foreground" numberOfLines={1}>
              {room.name || room.code}
            </Heading>
          </HStack>
          <Text size="2xs" className="text-muted-foreground">
            {role === 'host' ? tt('room.youHost') : tt('room.youGuest')} ·{' '}
            {memberCountLabel(room.members.length)}
          </Text>
        </VStack>
        <HStack space="xs" className="items-center">
          <Focusable
            onPress={() => setMembersOpen(true)}
            className="rounded-md border border-border px-3 py-2"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <HStack space="xs" className="items-center">
              <Icon as={Users} size="sm" className="text-foreground" />
              <Text size="xs" bold className="text-foreground">
                {room.members.length}
              </Text>
            </HStack>
          </Focusable>
          <Focusable
            onPress={() => void onShare()}
            className="rounded-md border border-border px-3 py-2"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <Icon as={Share2} size="sm" className="text-foreground" />
          </Focusable>
        </HStack>
      </HStack>
      )}

      <VStack className="flex-1">
        {/* ---------------------------- player zone ------------------------ */}
        {/* Same PlayerCore instance in both states — expanding just grows
            the box (header/chat unmount), so the video never reloads. */}
        <Box
          className={
            fullscreen
              ? 'w-full flex-1 overflow-hidden bg-black'
              : 'w-full overflow-hidden bg-black'
          }
          style={fullscreen ? undefined : styles.playerBox}
        >
          {source && item ? (
            <PlayerCore
              source={source}
              title={displayTitle || getTitle(item)}
              {...(season != null && episode != null
                ? { subtitle: `S${season} E${episode}` }
                : {})}
              item={item}
              season={season}
              episode={episode}
              imdbId={imdbId}
              resumeFrom={playerResumeFrom > 1 ? playerResumeFrom : undefined}
              onBack={fullscreen ? toggleFullscreen : undefined}
              onLeaveParty={handleLeave}
              onSelectEpisode={
                type === 'tv' && role === 'host' ? handleSelectEpisode : undefined
              }
              onSelectServer={handleSelectServer}
              onPlaybackFailed={onPlaybackFailed}
              compact={!fullscreen}
              fullscreen={fullscreen}
              onToggleFullscreen={toggleFullscreen}
            />
          ) : waitingForHost ? (
            <VStack className="flex-1 items-center justify-center px-6">
              <Spinner size="large" color="#E50914" />
              <Text bold className="mt-3 text-foreground">
                {room.browsing ? tt('room.browsing') : tt('room.waitingHost')}
              </Text>
              <Text size="xs" className="mt-1 text-center text-muted-foreground">
                {tt('room.autoStart')}
              </Text>
            </VStack>
          ) : noSource ? (
            <VStack className="flex-1 items-center justify-center px-6">
              <Icon as={VideoOff} size="xl" className="text-muted-foreground" />
              <Text bold className="mt-3 text-foreground">
                {tt('room.noStream')}
              </Text>
              <HStack space="sm" className="mt-4">
                <Focusable
                  onPress={retryResolution}
                  className="rounded-md bg-primary px-4 py-2"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <Text bold className="text-primary-foreground">
                    {tt('room.retry')}
                  </Text>
                </Focusable>
                {role === 'host' && (
                  <Focusable
                    onPress={openPicker}
                    className="rounded-md border border-border px-4 py-2"
                    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                  >
                    <Text className="text-foreground">{tt('room.pickOther')}</Text>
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
                {tt('room.noVideo')}
              </Text>
              <Text size="sm" className="mt-1 text-center text-muted-foreground">
                {role === 'host'
                  ? tt('room.hostPickHint')
                  : tt('room.guestPickHint')}
              </Text>
            </VStack>
          ) : resolving ? (
            <VStack className="flex-1 items-center justify-center px-6">
              <Spinner size="large" color="#E50914" />
              <Text className="mt-3 text-muted-foreground">
                {tryingName ? tt('room.tryingVia', { server: tryingName }) : tt('room.findingStream')}
              </Text>
              {triedServerIds.size > 0 && (
                <Text size="xs" className="mt-1 text-muted-foreground">
                  {tt('room.via', { server: activeServer.name })}
                </Text>
              )}
            </VStack>
          ) : null}
        </Box>

        {/* -------------------------- content bar -------------------------- */}
        {!fullscreen && (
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
                ? tt('room.newChatRoom')
                : (content?.title ?? '—')}
            </Text>
            {!lobby && (
              <Text size="xs" className="text-muted-foreground">
                {type === 'tv' && season != null && episode != null
                  ? tt('room.seasonEpisode', { s: season, e: episode })
                  : type === 'tv'
                    ? tt('media.tv')
                    : tt('media.movie')}
                {' · ' + (activeServer?.name ?? '')}
              </Text>
            )}
          </VStack>
          {role === 'host' && (
            <Focusable
              onPress={openPicker}
              className="rounded-md border border-border px-3 py-1"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <Text size="xs" className="text-foreground">
                {lobby ? tt('room.pick') : tt('room.change')}
              </Text>
            </Focusable>
          )}
        </HStack>
        )}

        {/* ----------------------------- chat ------------------------------ */}
        {!fullscreen && (
        <VStack className="mt-1 flex-1 border-t border-border">
          {chat.length === 0 ? (
            <VStack className="flex-1 items-center justify-center px-6">
              <Icon
                as={Users}
                size="xl"
                className="text-muted-foreground"
              />
              <Text bold className="mt-2 text-foreground">
                {tt('room.noMessages')}
              </Text>
              <Text size="xs" className="mt-1 text-muted-foreground">
                {tt('room.beFirst')}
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
          <HStack
            space="sm"
            className="items-center px-3 pt-2"
            style={{ paddingBottom: Math.max(insets.bottom, 10) }}
          >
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
                  placeholder={tt('room.chatPlaceholder')}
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
        )}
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

      {(partyError || hostNotice) && (
        <Box
          className={`absolute inset-x-4 top-2 z-50 rounded-md px-3 py-2 ${
            partyError ? 'bg-destructive/90' : 'bg-primary/90'
          }`}
          pointerEvents="none"
        >
          <Text size="xs" className="text-white">
            {partyError ?? hostNotice}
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
                  {tt('room.sendReaction')}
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

      {/* ------------------------- members sheet ------------------------ */}
      <Modal
        visible={membersOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setMembersOpen(false)}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          className="bg-black/70"
          onPress={() => setMembersOpen(false)}
        >
          <Box className="flex-1 items-center justify-center px-6">
            <Box className="w-full max-w-md rounded-2xl bg-card p-5">
              <HStack className="mb-4 items-center justify-between">
                <Heading size="lg" bold className="text-foreground">
                  {tt('room.membersWith', { n: room.members.length })}
                </Heading>
                <Focusable
                  onPress={() => setMembersOpen(false)}
                  className="rounded-full p-1"
                >
                  <Icon as={X} size="sm" className="text-muted-foreground" />
                </Focusable>
              </HStack>
              <VStack space="sm" className="max-h-96">
                <ScrollView>
                  {room.members.map((member) => {
                    const isMe = member.id === memberId;
                    const isHost = member.id === room.hostId;
                    return (
                      <HStack
                        key={member.id}
                        space="sm"
                        className="items-center rounded-xl border border-border px-3 py-2.5"
                      >
                        <VStack className="min-w-0 flex-1">
                          <Text bold numberOfLines={1} className="text-foreground">
                            {member.displayName}
                            {isMe ? tt('room.youSuffix') : ''}
                          </Text>
                          <HStack space="xs" className="mt-0.5 items-center">
                            {isHost ? (
                              <HStack space="xs" className="items-center">
                                <Icon as={Crown} size="xs" className="text-primary" />
                                <Text size="xs" className="text-primary">
                                  {tt('rooms.host')}
                                </Text>
                              </HStack>
                            ) : member.canControl ? (
                              <Text size="xs" className="text-muted-foreground">
                                {tt('room.canControl')}
                              </Text>
                            ) : (
                              <Text size="xs" className="text-muted-foreground">
                                {tt('room.followsOnly')}
                              </Text>
                            )}
                          </HStack>
                        </VStack>
                        {role === 'host' && !isHost && (
                          <Focusable
                            onPress={() =>
                              grantControl(member.id, !member.canControl)
                            }
                            className="rounded-md border border-border px-3 py-1.5"
                            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                          >
                            <Text size="xs" bold className="text-primary">
                              {member.canControl ? tt('room.revokeControl') : tt('room.grantControl')}
                            </Text>
                          </Focusable>
                        )}
                      </HStack>
                    );
                  })}
                </ScrollView>
              </VStack>
            </Box>
          </Box>
        </Pressable>
      </Modal>

      {/* -------------------- host leave dialog ------------------------- */}
      <Modal
        visible={leaveDialogOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setLeaveDialogOpen(false)}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          className="bg-black/70"
          onPress={() => setLeaveDialogOpen(false)}
        >
          <Box className="flex-1 items-center justify-center px-6">
            <Box className="w-full max-w-md rounded-2xl bg-card p-5">
              <Heading size="lg" bold className="mb-2 text-foreground">
                {tt('room.leaveDialogTitle')}
              </Heading>
              <Text size="sm" className="mb-4 text-muted-foreground">
                {tt('room.leaveHostHint')}
              </Text>
              <VStack space="sm">
                <Focusable
                  onPress={handleEndForEveryone}
                  className="items-center rounded-xl bg-destructive px-4 py-3"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <VStack className="items-center">
                    <Text bold className="text-white">
                      {tt('room.endForEveryone')}
                    </Text>
                    <Text size="xs" className="text-white/80">
                      {tt('room.endDetail')}
                    </Text>
                  </VStack>
                </Focusable>
                {hostHeir ? (
                  <Focusable
                    onPress={handleLeaveWithTransfer}
                    className="items-center rounded-xl border border-border px-4 py-3"
                    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                  >
                    <VStack className="items-center">
                      <Text bold className="text-foreground">
                        {tt('room.leaveTransfer')}
                      </Text>
                      <Text size="xs" className="text-muted-foreground">
                        {tt('room.transferDetail', { name: hostHeir.displayName })}
                      </Text>
                    </VStack>
                  </Focusable>
                ) : null}
                <Focusable
                  onPress={() => setLeaveDialogOpen(false)}
                  className="items-center rounded-xl border border-border px-4 py-3"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <Text bold className="text-foreground">
                    {tt('rooms.cancel')}
                  </Text>
                </Focusable>
              </VStack>
            </Box>
          </Box>
        </Pressable>
      </Modal>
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

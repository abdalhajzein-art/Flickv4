import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  BackHandler,
  Easing,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
} from 'react-native';
import { NavigationBar } from 'expo-navigation-bar';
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

// Focus-chain ref: gluestack's InputField forwards the ref to the RN
// TextInput at runtime, but its TS prop type mis-declares it as
// TextInputProps (no .focus). This helper bridges the declared type to
// the real instance.
type InputFieldRef = React.ComponentRef<typeof InputField> & {
  focus?: () => void;
};

import { Spinner } from '@/components/ui/spinner';
import { Focusable } from '@/src/components/Focusable';
import { PlayerCore, type EngineQualityOption, type EngineServerGroup } from '@/src/components/player/PlayerCore';
import { RoomContentPicker } from '@/src/components/party/RoomContentPicker';
import { useWatchParty } from '@/src/hooks/useWatchParty';
import { TMDBService } from '@/src/services/TMDBService';
import { resolveAllLinks, linkId as engineLinkIdOf } from '@/src/providers/registry';
import { probeFirstHealthy } from '@/src/providers/linkHealth';
import { qualityLabel } from '@/src/providers/quality';
import { providerDisplayName } from '@/src/providers/strategy';
import {
  linkHeaders,
  type ExtractorLink,
  type TmdbMeta,
} from '@/src/providers/types';
import { getLanguage } from '@/src/i18n';
import {
  PARTY_REACTIONS,
  isLobbyContent,
  isPartyReaction,
  predictedHostTime,
  type PartyContent,
} from '@/src/party/protocol';
import { mediaItemFromPartyContent } from '@/src/party/content';
import {
  isChannelPartyContent,
  isYoutubePartyContent,
  liveSourceUriFromContent,
  youtubeSourceUriFromContent,
} from '@/src/party/content';
import {
  youtubeNativeLinkFromUri,
  youtubeProvider,
} from '@/src/providers/arabic/youtube';
import { isYoutubeIdentityUri } from '@/src/utils/youtubeVideoId';
import { isLiveIdentityUri } from '@/src/utils/liveChannelId';
import { liveNativeLinkFromUri } from '@/src/services/LiveTVService';
import {
  cachedSourceToVideoSource,
  loadResolvedSource,
  roomContentKey,
  saveResolvedSource,
} from '@/src/party/roomSourceCache';
import { saveRoomToHistory } from '@/src/party/roomHistory';
import { t, useLanguage } from '@/src/i18n';
import { PARTY_DISPLAY_NAME_MAX } from '@/src/party/displayName';
import { getReleaseDate, getTitle, type Episode, type MediaItem } from '@/src/types';
import { lockPortrait, restoreOrientation, restoreOrientationThen } from '@/src/utils/orientation';
import { useFullscreenOrientation } from '@/src/hooks/useFullscreenOrientation';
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
    getRoomClock,
    // v4.7.0 — room clocks ride server timestamps; readers convert
    // device time through the measured skew (see FirebasePartyClient).
    getServerSkewMs,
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
  // Focus chain for the guest-entry form: name ↦ password (the name
  // field's `next` return key focuses this ref).
  const passwordFieldRef = useRef<InputFieldRef>(null);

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

  const [item, setItem] = useState<MediaItem | null>(null);
  const [source, setSource] = useState<ReactVideoSource | null>(null);
  // Mirror of `source` for async closures (the cache-adopt effect reads it
  // after an await, where the `source` state may be stale).
  const sourceRef = useRef<ReactVideoSource | null>(null);
  const setSourceTracked = useCallback((s: ReactVideoSource | null) => {
    sourceRef.current = s;
    setSource(s);
  }, []);
  const [noSource, setNoSource] = useState(false);
  const [tryingName, setTryingName] = useState<string | null>(null);
  const resolvedRef = useRef(false);
  const [imdbId, setImdbId] = useState<string | null>(null);

  // ------------------------------------------------- provider engine state
  // Every member resolves their OWN stream from the SAME unified engine the
  // solo player uses (all providers, one quality-sorted list). The room
  // only syncs the clock — each member's source and quality stay their own.
  const [engineLinks, setEngineLinks] = useState<ExtractorLink[]>([]);
  const [activeLinkId, setActiveLinkId] = useState<string | null>(null);
  const triedLinkIdsRef = useRef<Set<string>>(new Set());

  const [pickerOpen, setPickerOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [fullscreen, setFullscreen] = useState(false);

  // Position to hand to the next PlayerCore mount (link failover or
  // content change) so playback continues instead of restarting.
  const resumeRef = useRef(0);

  // ---------------------------------------------------------------- content

  const resetPlayback = useCallback(() => {
    resolvedRef.current = false;
    setSourceTracked(null);
    setNoSource(false);
    setTryingName(null);
    setImdbId(null);
    setEngineLinks([]);
    setActiveLinkId(null);
    triedLinkIdsRef.current = new Set();
    rescuedLinksRef.current = [];
    youtubeRescueDoneRef.current = false;
    // v3.3.0 — the new-episode position carry-over: `playerResumeFrom`
    // is Math.max(resumeRef, roomClock), and the protocol already parks
    // the room clock at 0 on an episode/title switch — but resumeRef
    // survived every reset, so the FIRST mount of the NEW episode
    // inherited the OLD episode's position exactly (the reported room
    // bug: every new episode started where the previous one was). A
    // fresh episode starts from ZERO; only link FAILOVER keeps position
    // (tryNextLink re-populates resumeRef on failure).
    resumeRef.current = 0;
  }, []);

  // v4.5.0 — content identity that DISTINGUISHES YouTube uploads (all
  // tmdbId 0; `roomContentKey` carries the videoId) — the applyContent and
  // cache-adopt effects key off this, so switching from one YouTube video
  // to another genuinely re-runs them.
  const contentKey = content ? roomContentKey(content) : 'lobby';
  useEffect(() => {
    if (!content) return;
    void applyContent(content);
    // Re-run only when the actual title/episode identity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contentKey]);

  // INSTANT RE-ENTRY (the reported room bug): a member who backed out of
  // the Room screen and returned used to sit through the whole
  // "Finding stream…" resolution again — guests re-buffered from zero to
  // catch up, and a HOST's fresh resolution re-published a new source to
  // the room, visibly stuttering every guest's playback. If a fresh
  // cached source exists for THIS content, adopt it immediately: no
  // resolver run, no publish, and the room clock's position makes the
  // player land exactly where everyone is.
  useEffect(() => {
    if (!content || lobby) return;
    let cancelled = false;
    void (async () => {
      const cached = await loadResolvedSource(content);
      if (cancelled || !cached) return;
      // Somebody resolved in the meantime (this screen, a fast engine
      // cycle, or a guest following the host's source message).
      if (resolvedRef.current || sourceRef.current) return;
      finish(cachedSourceToVideoSource(cached));
    })();
    return () => {
      cancelled = true;
    };
    // `finish` is content/server-keyed; contentKey covers identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contentKey, lobby]);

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

  const finish = useCallback(
    (s: ReactVideoSource) => {
      if (resolvedRef.current) return;
      resolvedRef.current = true;
      setSourceTracked(s);
      setTryingName(null);
      // Cache the resolved URI for instant re-entry: a member who backs
      // out of the Room screen and returns must NOT go through "Finding
      // stream…" again (guests re-buffer, hosts re-publish and tear every
      // guest's playback down). See roomSourceCache.ts.
      const uri = typeof s.uri === 'string' ? s.uri : null;
      if (content && uri) {
        const headers =
          (typeof s === 'object' && s && 'headers' in s
            ? (s.headers ?? {})
            : {}) as Record<string, string>;
        void saveResolvedSource(content, activeLinkId ?? 'engine', {
          uri,
          kind: s.type === 'm3u8' || uri.includes('.m3u8') ? 'hls' : 'file',
          ...(headers && Object.keys(headers).length ? { headers } : {}),
        });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [content, activeLinkId],
  );

  /** Play a specific engine link (auto-pick, failover, or drawer pick). */
  const playEngineLink = useCallback(
    (link: ExtractorLink) => {
      setActiveLinkId(engineLinkIdOf(link));
      resolvedRef.current = false;
      setNoSource(false);
      finish({
        uri: link.url,
        type: link.type === 'hls' ? 'm3u8' : undefined,
        headers: linkHeaders(link),
      });
    },
    [finish],
  );

  /** v4.5.0 — a YouTube upload as room content: NO TMDB item exists and
   *  the provider engine must NOT run — the content itself carries the
   *  videoId that is the room's whole source. Build the tiny
   *  `flick-youtube://` identity link directly (host and guests alike,
   *  every member derives it from the same content message) and start it
   *  through the same playEngineLink the engine uses, so the quality
   *  drawer chips, the failover contracts and the host's source publish
   * all behave exactly like a scraped link. */
  const applyYoutubeContent = useCallback(
    (next: PartyContent) => {
      resetPlayback();
      const uri = youtubeSourceUriFromContent(next);
      const link = uri ? youtubeNativeLinkFromUri(uri) : null;
      if (!link) {
        setNoSource(true);
        return;
      }
      // A minimal synthetic MediaItem so PlayerCore mounts (it needs an
      // item for its subtitle/watch-next plumbing; id 0 queries nothing
      // useful and nothing else consumes it here).
      const synthetic: MediaItem = {
        id: 0,
        title: next.title,
        overview: '',
        poster_path: null,
        backdrop_path: null,
        release_date: undefined,
        media_type: 'movie',
      };
      setItem(synthetic);
      setEngineLinks([link]);
      playEngineLink(link);
    },
    [resetPlayback, playEngineLink],
  );

  /** v4.6.0 — a live TV channel as room content: same law as the
   *  YouTube lane — NO TMDB item, NO provider engine run. The content
   * carries the channel identity; every member (host and guests)
   * derives the same `flick-live://channel/<id>` link and plays it
   * through the one native player, which resolves its own feed. */
  const applyChannelContent = useCallback(
    (next: PartyContent) => {
      resetPlayback();
      const uri = liveSourceUriFromContent(next);
      const link = uri ? liveNativeLinkFromUri(uri) : null;
      if (!link) {
        setNoSource(true);
        return;
      }
      // A minimal synthetic MediaItem so PlayerCore mounts (the same
      // id-0 shape the YouTube lane uses; the channel's logo rides as
      // the poster).
      const synthetic: MediaItem = {
        id: 0,
        title: next.title,
        overview: '',
        poster_path: next.posterPath ?? null,
        backdrop_path: null,
        release_date: undefined,
        media_type: 'movie',
      };
      setItem(synthetic);
      setEngineLinks([link]);
      playEngineLink(link);
    },
    [resetPlayback, playEngineLink],
  );

  /** Content application dispatcher — the content effect below runs it on
   *  every identity change (movie/tv episodes, v4.5.0 YouTube picks AND
   *  v4.6.0 live channel picks). */
  const applyContent = useCallback(
    async (next: PartyContent) => {
      if (isLobbyContent(next)) {
        setItem(null);
        resetPlayback();
        return;
      }
      if (isChannelPartyContent(next)) {
        applyChannelContent(next);
        return;
      }
      if (isYoutubePartyContent(next)) {
        applyYoutubeContent(next);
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
    [resetPlayback, applyChannelContent, applyYoutubeContent],
  );

  /**
   * v4.3.0 — THE SAME UPLOAD ON EVERY SCREEN.
   *
   * Direct media links must stay per-device (IP-bound Dailymotion/HLS
   * tokens). A YouTube videoId has no such binding: the host publishes the
   * tiny identity URI and guests adopt it verbatim, then resolve their own
   * native URL. This removes the
   * last watch-party mismatch where two devices could independently rank
   * two different full-episode uploads of the same title. The clock stays
   * the ONLY continuously synced playback state.
   */
  const hostYoutubeUri =
    role === 'guest' && isYoutubeIdentityUri(room?.source?.uri)
      ? room?.source?.uri ?? null
      : null;
  // Adopt ONCE per (content, host upload). A later manual pick or failover
  // must not be yanked back to the host's upload forever.
  const adoptedHostYoutubeKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!hostYoutubeUri) return;
    const key = `${contentKey}:${hostYoutubeUri}`;
    if (adoptedHostYoutubeKeyRef.current === key) return;
    const guestUri =
      typeof sourceRef.current?.uri === 'string'
        ? sourceRef.current.uri
        : null;
    // A native direct file is device-bound and already plays this episode —
    // keep it. Only an absent source or a DIFFERENT YouTube upload is
    // replaced with the host's exact videoId.
    if (guestUri && !isYoutubeIdentityUri(guestUri)) return;
    const link = youtubeNativeLinkFromUri(hostYoutubeUri);
    if (!link) return;
    const id = engineLinkIdOf(link);
    adoptedHostYoutubeKeyRef.current = key;
    if (activeLinkId === id) return;
    const clock = getRoomClock();
    resumeRef.current = clock
      ? Math.max(0, predictedHostTime(clock))
      : resumeRef.current;
    triedLinkIdsRef.current.delete(id);
    setEngineLinks((prev) =>
      prev.some((candidate) => engineLinkIdOf(candidate) === id)
        ? prev
        : [...prev, link],
    );
    playEngineLink(link);
  }, [
    hostYoutubeUri,
    contentKey,
    activeLinkId,
    getRoomClock,
    playEngineLink,
  ]);

  /**
   * v4.6.0 — THE SAME CHANNEL ON EVERY SCREEN. The live twin of the
   * adoption law above: the host's channel switch publishes a fresh
   * `flick-live://channel/<id>` identity; every guest adopts it ONCE
   * per (content, channel) and resolves their own feed. No clock
   * position is carried — a live broadcast rejoins at the live edge.
   */
  const hostLiveUri =
    role === 'guest' && isLiveIdentityUri(room?.source?.uri)
      ? room?.source?.uri ?? null
      : null;
  const adoptedHostLiveKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!hostLiveUri) return;
    const key = `${contentKey}:${hostLiveUri}`;
    if (adoptedHostLiveKeyRef.current === key) return;
    const guestUri =
      typeof sourceRef.current?.uri === 'string'
        ? sourceRef.current.uri
        : null;
    // A native direct file is device-bound and already playing — keep it.
    // Only an absent source or a DIFFERENT live identity is replaced with
    // the host's exact channel.
    if (guestUri && !isLiveIdentityUri(guestUri)) return;
    const link = liveNativeLinkFromUri(hostLiveUri);
    if (!link) return;
    const id = engineLinkIdOf(link);
    adoptedHostLiveKeyRef.current = key;
    if (activeLinkId === id) return;
    triedLinkIdsRef.current.delete(id);
    resumeRef.current = 0; // live: rejoin at the edge, never a stale clock
    setEngineLinks((prev) =>
      prev.some((candidate) => engineLinkIdOf(candidate) === id)
        ? prev
        : [...prev, link],
    );
    playEngineLink(link);
  }, [hostLiveUri, contentKey, activeLinkId, playEngineLink]);

  // v4.3.0 — YouTube rescue (parity with the solo player): when the walk
  // exhausts every engine link, one search/match pass emits native-stream
  // identities before the room despairs. Rescued links join the walk as
  // first-class candidates; no /player or PO-token lane is involved.
  const rescuedLinksRef = useRef<ExtractorLink[]>([]);
  const youtubeRescueDoneRef = useRef(false);
  // While the rescue runs, `source` is null and `noSource` false — the
  // engine-resolve effect below would fire a FULL provider run in
  // parallel. This flag gates it for the rescue's lifetime.
  const youtubeRescueActiveRef = useRef(false);
  // The room's content year — declared early because both the YouTube
  // rescue lane and the engine-resolve effect need it (see both below).
  const year = (getReleaseDate(item ?? ({} as MediaItem)) || '').split('-')[0];

  const runYoutubeRescue = useCallback(
    (resumeFromSeconds: number) => {
      // v4.5.0 — YouTube CONTENT is already the YouTube lane: a failed
      // identity link means the native resolver exhausted its streams, and
      // re-searching the video's own title as a «فيلم كامل» query would
      // only surface wrong-content noise. Honest empty state instead.
      // v4.6.0 — channel content follows the same honesty: a dead channel
      // (every feed down, fresh index fetched) has no rescue lane.
      if (isYoutubePartyContent(content) || isChannelPartyContent(content)) {
        setNoSource(true);
        return;
      }
      if (youtubeRescueDoneRef.current || !item) {
        setNoSource(true);
        return;
      }
      youtubeRescueDoneRef.current = true;
      youtubeRescueActiveRef.current = true;
      const meta: TmdbMeta = {
        tmdbId: item.id,
        imdbId,
        title: getTitle(item),
        // The release year anchors YouTube's title scoring (scoreResult's
        // ±1-year confirm) — without it the rescue lane weakens matching
        // exactly where wrong-content risk is highest. The solo player
        // always sends it; the room must too.
        year: year ? Number(year) : null,
        mediaType: type,
        season: type === 'tv' ? season : undefined,
        episode: type === 'tv' ? episode : undefined,
      };
      setSourceTracked(null);
      resolvedRef.current = false;
      void youtubeProvider
        .resolveTmdb(meta, (link) => rescuedLinksRef.current.push(link))
        .catch(() => null)
        .then(() => {
          youtubeRescueActiveRef.current = false;
          const rescued = rescuedLinksRef.current;
          if (!rescued.length) {
            setNoSource(true);
            return;
          }
          setEngineLinks((prev) => [...prev, ...rescued]);
          resumeRef.current = Math.max(0, resumeFromSeconds);
          const next = rescued.find(
            (link) => !triedLinkIdsRef.current.has(engineLinkIdOf(link)),
          );
          if (next) playEngineLink(next);
          else setNoSource(true);
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [item, imdbId, type, season, episode, playEngineLink, content],
  );

  /** Walk the quality-sorted list to the next link that hasn't failed. */
  const tryNextLink = useCallback(
    (resumeFromSeconds: number) => {
      const next = [...engineLinks, ...rescuedLinksRef.current].find(
        (link) => !triedLinkIdsRef.current.has(engineLinkIdOf(link)),
      );
      if (!next) {
        runYoutubeRescue(resumeFromSeconds);
        return;
      }
      resumeRef.current = Math.max(0, resumeFromSeconds);
      playEngineLink(next);
    },
    [engineLinks, playEngineLink, runYoutubeRescue],
  );

  const retryResolution = useCallback(() => {
    resolvedRef.current = false;
    setSourceTracked(null);
    setNoSource(false);
    setEngineLinks([]);
    setActiveLinkId(null);
    triedLinkIdsRef.current = new Set();
    rescuedLinksRef.current = [];
    youtubeRescueDoneRef.current = false;
    resumeRef.current = 0;
  }, []);

  const onPlaybackFailed = useCallback(
    (resumeFrom: number) => {
      if (!resolvedRef.current) return;
      if (activeLinkId) triedLinkIdsRef.current.add(activeLinkId);
      tryNextLink(resumeFrom);
    },
    [activeLinkId, tryNextLink],
  );

  /** Distinct quality options for the room player's drawer. */
  const engineQualities = useMemo<EngineQualityOption[]>(() => {
    const seen = new Set<number>();
    const out: EngineQualityOption[] = [];
    for (const link of engineLinks) {
      if (link.quality <= 0) continue;
      if (seen.has(link.quality)) continue;
      seen.add(link.quality);
      out.push({
        id: engineLinkIdOf(link),
        label: qualityLabel(link.quality),
        link,
      });
    }
    const auto = engineLinks.find((l) => l.type === 'hls');
    if (auto) {
      out.push({
        id: engineLinkIdOf(auto),
        label: tt('src.autoHls'),
        link: auto,
      });
    }
    for (const link of engineLinks) {
      if (link.type !== 'youtube') continue;
      out.push({
        id: engineLinkIdOf(link),
        label: link.name || tt('src.youtubeEmbed'),
        link,
      });
    }
    return out;
  }, [engineLinks, tt]);

  /** v2.7.0 — engine results grouped per SERVER for the room player's
   *  drawer chips (same presentation as the solo player). */
  const engineServers = useMemo<EngineServerGroup[]>(() => {
    const byServer = new Map<string, EngineQualityOption[]>();
    for (const link of engineLinks) {
      const options = byServer.get(link.source) ?? [];
      options.push({
        id: engineLinkIdOf(link),
        label:
          link.type === 'youtube'
            ? tt('src.youtubeEmbed')
            : link.quality > 0
              ? qualityLabel(link.quality)
              : tt('src.autoHls'),
        link,
      });
      byServer.set(link.source, options);
    }
    const groups: EngineServerGroup[] = [];
    for (const [key, options] of byServer) {
      groups.push({
        key,
        name: providerDisplayName(key, options[0].link.sourceName),
        count: options.length,
        active: options.some((o) => o.id === activeLinkId),
        best: options[0],
      });
    }
    return groups;
  }, [engineLinks, activeLinkId, tt]);

  // A quality picked from the room player's drawer: swap to that link,
  // resuming near the current playhead. Purely LOCAL — every member streams
  // their own source, and the room clock is untouched (the position carries
  // over, so the sync never notices the swap).
  const handleSelectEngineQuality = useCallback(
    (option: EngineQualityOption, resumeFromSeconds: number) => {
      if (option.id === activeLinkId) return;
      // A fresh pick clears the failover memory — otherwise a link that
      // failed once (and was marked tried) could never be picked again.
      triedLinkIdsRef.current = new Set();
      resumeRef.current = Math.max(0, resumeFromSeconds);
      playEngineLink(option.link);
    },
    [activeLinkId, playEngineLink],
  );

  // The provider engine resolves: all providers in parallel, links land
  // progressively, the first (best) one plays. Arabic content works in
  // rooms exactly like the solo player.
  const metaKey = item
    ? `${item.id}:${type}:${season ?? 'x'}:${episode ?? 'x'}:${imdbId ?? ''}`
    : '';
  useEffect(() => {
    if (!item || lobby || source || noSource) return;
    // v4.5.0/v4.6.0 — identity lanes (YouTube uploads, live channels)
    // never touch the provider engine: their content already IS the
    // source link (applyYoutubeContent/applyChannelContent set it).
    if (isYoutubePartyContent(content) || isChannelPartyContent(content)) {
      return;
    }
    // A YouTube rescue pass owns this resolution cycle — the provider
    // engine already ran and its links died; re-running it would race
    // the rescue.
    if (youtubeRescueActiveRef.current) return;
    let cancelled = false;
    setTryingName(null);
    const meta: TmdbMeta = {
      tmdbId: item.id,
      imdbId,
      title: getTitle(item),
      year: year ? Number(year) : null,
      mediaType: type,
      season: type === 'tv' ? season : undefined,
      episode: type === 'tv' ? episode : undefined,
    };
    void resolveAllLinks(meta, {
      userLang: getLanguage() === 'ar' ? 'ar' : 'en',
      onLink: (_link, all) => {
        if (cancelled) return;
        setEngineLinks(all);
      },
    })
      .then((result) => {
        if (cancelled) return;
        // v4.3.0 — rooms consume the engine list as-is: direct media
        // URLs for waves 1–2, or a tiny controlled YouTube video
        // identity for wave 3 (resolved to a native HTTP stream).
        setEngineLinks(result.links);
        if (resolvedRef.current || sourceRef.current) return;
        const candidates = result.links.filter(
          (link) => !triedLinkIdsRef.current.has(engineLinkIdOf(link)),
        );
        if (!candidates.length) {
          setNoSource(true);
          return;
        }
        // The room plays by the solo player's gate law: probe before the
        // first auto-pick (the same ranged-GET health probe) instead of
        // mounting the first link blindly — a dead top link used to mean
        // black screen → onError → serial failover for every member.
        // Probe the head of the list; if it is all corpses the plain
        // walk (tryNextLink) still offers every link manually.
        void probeFirstHealthy(candidates, 4)
          .catch(() => null)
          .then((healthy) => {
            if (cancelled) return;
            if (resolvedRef.current || sourceRef.current) return;
            const pick = healthy ?? candidates[0];
            if (pick) {
              if (!healthy) triedLinkIdsRef.current.add(engineLinkIdOf(pick));
              playEngineLink(pick);
            }
          });
      })
      .catch(() => {
        if (!cancelled && !resolvedRef.current) setNoSource(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metaKey, lobby, noSource, source, playEngineLink]);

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
  // the vertical room back to portrait — the shared `useFullscreenOrientation`
  // hook (same one the solo player's fullscreen toggle uses) owns the lock,
  // the verified retry, the OEM self-heal listener, and the collapse
  // restore. It replaced this screen's hand-rolled copy of the same dance.
  useFullscreenOrientation(fullscreen);

  // FULLSCREEN = IMMERSIVE: hide the Android navigation bar while the
  // embedded player owns the whole screen (same treatment as the solo
  // PlayerScreen). Leaving the gesture/navigation bar visible overlapped
  // the player's bottom controls and swallowed taps meant for them; it
  // also blocked the "tap the edges to show/hide" fullscreen feel. Restored
  // the moment the room collapses back to its vertical layout.
  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    if (!fullscreen) return undefined;
    NavigationBar.setHidden(true);
    return () => {
      NavigationBar.setHidden(false);
    };
  }, [fullscreen]);

  const toggleFullscreen = useCallback(() => {
    // The keyboard has no business being open over an expanded player.
    Keyboard.dismiss();
    setFullscreen((f) => !f);
  }, []);

  // The HARDWARE back button collapses an expanded (landscape) room
  // player back to the vertical room instead of leaving the room
  // outright — one press = minimize, a second press = leave (the RN
  // default pop, which the leave dialog/host hand-off flow intercepts
  // on its own). Mirrors the solo player's orientation-aware back.
  useEffect(() => {
    if (!fullscreen) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setFullscreen(false);
      return true;
    });
    return () => sub.remove();
  }, [fullscreen]);

  const displayTitle = useMemo(() => {
    if (lobby || !content) return '';
    return season != null && episode != null
      ? `${content.title} — S${season} E${episode}`
      : content.title;
  }, [lobby, content, season, episode]);

  /** Where the embedded player should start: the live room clock. */
  const playerResumeFrom = useMemo(() => {
    // REF-READ (perf): the live clock no longer lives in `room` STATE (that
    // re-rendered every room-UI consumer at ~1 Hz during playback) — it is
    // kept fresh in a context ref. This memo still only recomputes per
    // PlayerCore mount (content/server change), not per tick.
    const clock = getRoomClock();
    if (!clock) return resumeRef.current;
    // v4.7.0 — SERVER timeline: the clock's stamp is the database's time;
    // "now" converts through the measured skew so a device with a drifted
    // clock rejoins the room at the REAL second everyone is watching.
    return Math.max(
      resumeRef.current,
      predictedHostTime(clock, Date.now() + getServerSkewMs()),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, activeLinkId]);

  // ------------------------------------------------------------------- chat

  const chatData = useMemo(() => [...chat].reverse(), [chat]);

  // v4.7.1 — THE «حدث خطأ غير متوقع» ROOT-CAUSE FIX. This useCallback
  // used to live below the early returns (`!enabled` / `needsEntry` /
  // `!room`), so the hook count changed whenever the branch changed —
  // React throws "Rendered more/fewer hooks than during the previous
  // render" and the error boundary swallowed the WHOLE room screen:
  //   • a guest joining from the entry sheet (room null → set),
  //   • a room dying while the screen was open (room set → null),
  //   • create/join commits landing after the first render (slow
  //     networks — the field's exact report).
  // Hooks must run in the SAME order on EVERY render; the chat row is
  // declared here, above every conditional return, keeping the count
  // stable across all branches (it has no deps, so nothing else moves).
  const renderChatLine = useCallback(
    ({ item: line }: { item: (typeof chat)[number] }) => (
      <Text size="sm" className="mb-1.5 text-foreground" style={styles.chatLine}>
        <Text size="sm" bold className="text-primary">
          {line.from}
        </Text>{' '}
        {line.text}
      </Text>
    ),
    [],
  );

  // KEYBOARD-AWARE CHAT ZONE (Android 15 edge-to-edge). Under edge-to-edge
  // the window does NOT resize for the keyboard, so the chat zone is
  // RESHAPED via `paddingBottom = keyboardHeight` — the composer row rides
  // the keyboard's top edge. iOS keeps the classic KeyboardAvoidingView
  // `padding` behavior (it works there).
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      setKeyboardHeight(e.endCoordinates.height);
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboardHeight(0);
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  // UPPER-BLOCK LIFT ON KEYBOARD (the reported "chat gets squeezed" bug,
  // re-tuned after feedback that the full collapse hid the whole movie):
  // the upper block (header + player + content bar) rises as ONE unit,
  // but by EXACTLY the header strip's height — the header slides fully
  // out of view (clipped by the wrapper) and "drags" the player + content
  // bar up into its place, so the movie STAYS VISIBLE while typing
  // instead of disappearing off-screen. The wrapper gives up exactly that
  // much layout space and the chat zone below absorbs it. The wrapper
  // shrinks its height (JS driver — a layout property) while an inner,
  // FIXED-height layer slides up by the same amount, so the motion reads
  // as one clean block slide. The inner content keeps its measured height
  // the whole time — the <Video> surface never re-layouts, never reloads,
  // never stutters; playback (and the room clock) simply continue, which
  // is exactly what a watch party needs: typing a message must not
  // interrupt the movie. When the keyboard closes, the block eases back
  // down and everything is exactly where it was.
  const [upperBlockHeight, setUpperBlockHeight] = useState<number | null>(null);
  // Natural height of the header strip (its status-bar padding included).
  // Measured via onLayout — transforms do NOT affect onLayout, so this
  // stays the natural value even while the block is slid up.
  const [headerHeight, setHeaderHeight] = useState<number | null>(null);
  const blockCollapse = useRef(new Animated.Value(0)).current; // 0 open → 1 lifted
  const keyboardOverlayActive =
    keyboardHeight > 0 &&
    !fullscreen &&
    upperBlockHeight != null &&
    (headerHeight ?? 0) > 0;
  useEffect(() => {
    Animated.timing(blockCollapse, {
      toValue: keyboardOverlayActive ? 1 : 0,
      duration: 240,
      // ease-out: quick lift-off, gentle settle — matches the keyboard's
      // own deceleration curve.
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false, // height is a layout property — JS driver
    }).start();
  }, [keyboardOverlayActive, blockCollapse]);
  const headerLift = headerHeight ?? 0;
  const blockAnimatedHeight = blockCollapse.interpolate({
    inputRange: [0, 1],
    // Shrink by EXACTLY the header strip: the header ends up fully
    // clipped above the wrapper while the player takes its place.
    outputRange: [
      upperBlockHeight ?? 10000,
      Math.max(0, (upperBlockHeight ?? 0) - headerLift),
    ],
  });
  const blockSlideUp = blockCollapse.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -headerLift],
  });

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
    // Any modal/sheet opening must clear the keyboard first — a keyboard
    // left open behind a native Modal stays visible after the modal
    // closes (the reported "keyboard open when it shouldn't be").
    Keyboard.dismiss();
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

  // Navigation on THIS screen is guarded: async leave/end chains resolve
  // after the screen may already be popping (hardware back racing the
  // dialog buttons, or the `ended` broadcast arriving mid-navigation), and
  // an unguarded second pop crashes / pops the wrong screen.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // ATOMIC exit guard: exactly ONE goBack per screen instance. Two
  // independent paths used to fire for a single room death — the silent
  // room-gone timer (below) AND handleEndForEveryone's
  // `endRoom().finally(exitRoomScreen)` — and endRoom() internally emits
  // `ended`, which nulls the room in the context and arms the timer TOO.
  // Both goBacks executed within the 250ms window → double pop → the
  // crash reported on "خروج وإنهاء للجميع" (and the crash itself
  // interrupted the history-entry cleanup, leaving the ended room stuck
  // in "غرفي"). A one-shot flag makes the second call a no-op.
  const exitedRef = useRef(false);
  const exitRoomScreen = useCallback(() => {
    if (exitedRef.current || !mountedRef.current) return;
    exitedRef.current = true;
    Keyboard.dismiss();
    // Restore the immersive-mode chrome BEFORE the pop, not only in the
    // unmount cleanup: leaving from the FULLSCREEN player used to pop
    // with the Android navigation bar still hidden — it re-appeared a
    // beat AFTER the tabs were already revealed, re-flowing the tab bar
    // and every insets consumer underneath (part of the reported
    // "Home re-draws its dimensions after ending a room"). The fullscreen
    // effect's cleanup repeats the call harmlessly.
    if (Platform.OS === 'android') {
      try {
        void NavigationBar.setHidden(false);
      } catch {
        // Not fatal — the fullscreen effect's cleanup repeats the call.
      }
    }
    // POP ONLY AFTER PORTRAIT METRICS SETTLE: every leave/end can start
    // from the FULLSCREEN (landscape) embedded player — a direct goBack()
    // popped the screen while the window still had landscape metrics, so
    // the Main stack underneath rendered at LANDSCAPE dimensions for a
    // few frames before the unmount portrait-restore flipped it back —
    // the reported "Home re-draws its dimensions for split seconds after
    // ending a room". Same treatment the solo player already uses
    // (restoreOrientationThen). On an already-portrait exit the wait is a
    // single orientation poll (~ms) — imperceptible.
    void restoreOrientationThen(() => {
      if (!mountedRef.current) return;
      navigation.goBack();
    });
  }, [navigation]);

  // BACK = TEMPORARY EXIT (the reported "the room gets deleted when I go
  // back without ending it"): popping this screen — hardware back,
  // swipe-back gesture, the header chevron, or the dialog's "Exit and keep
  // the room" — must NOT tear the room down. The watch-party client lives
  // in the app-level context, so the room simply KEEPS RUNNING in the
  // background: presence heartbeats continue, the host's PartySessionBar
  // appears above the tab bar, the Rooms tab shows the active-room card
  // (one tap = navigate('Room', {}) — the cached source makes re-entry
  // instant, see the INSTANT RE-ENTRY effect), and the saved active-room
  // record even offers to restore the session after the app is killed.
  // This was the app's ORIGINAL design (roomHistory.keepOutCurrentRoom,
  // PartySessionBar, activeRoom persistence all exist for exactly this
  // flow — see also the "host who pressed back — temporary exit" note on
  // the Rooms tab); the v2.6.9 unmount auto-leave defeated it: a host who
  // was alone had their room DELETED on every back-press, which is the
  // bug fixed here.
  //
  // Cleanup of actually-dead rooms does NOT depend on that auto-leave:
  // the context's global `ended` broadcast erases the history entry and
  // the active-room record on every connected device, and the Rooms tab
  // sweeps stale entries (and their nodes) via peek-on-focus. A guest who
  // never explicitly leaves simply goes silent on their member entry —
  // PRESENCE_TIMEOUT_MS sweeps it without keeping the room alive (room
  // liveness is the HOST's heartbeat, not any member's).
  //
  // The one thing a temporary exit OWES the room: a HOST who steps out
  // mid-broadcast takes the room's clock source with them (their
  // PlayerCore unmounts — heartbeats stop). The broadcast must NOT die
  // with them: the guests did not step out ("what did the guests do
  // wrong?"). While the broadcast is LIVE, the host publishes ONE final
  // LIVE clock on the way out — the exact extrapolated position, a fresh
  // `updatedAt`, still playing — and the context client's away-host
  // extrapolation (FirebasePartyClient.heartbeatPresence, built for
  // exactly this: "no pause while the host is away, no catch-up jump
  // when they return") keeps advancing that clock every ≤8 s for the
  // whole absence. Guests keep watching seamlessly, and when the host
  // returns the room is wherever the movie really is — playerResumeFrom's
  // predictedHostTime rejoins them right there: no jump, no rewind, no
  // pause. A host who steps out PAUSED leaves the clock parked exactly
  // where they paused it (their own pause is the room's state), and the
  // lobby/browse state has no live clock to hand over. Never on an
  // explicit leave/end — those flows own the room's fate already.
  const leftRef = useRef(false);
  // `role` at MOUNT is stale for members who joined after mount or were
  // handed the host seat later — carry the live value into the cleanup.
  const liveRoleRef = useRef(role);
  liveRoleRef.current = role;
  const publishHostLiveClockOnStepOut = useCallback(() => {
    if (liveRoleRef.current !== 'host') return;
    const clock = getRoomClock();
    // No live broadcast to keep alive (lobby / browsing / never pressed
    // play), or the host's own PAUSE is the room's state — park as-is.
    if (!clock || clock.paused) return;
    // LIVE broadcast: one final publish at the exact live position (the
    // last DB write is ≤ a couple of seconds stale; predictedHostTime
    // closes that gap — through the SERVER timeline, v4.7.0). The write
    // refreshes `updatedAt`, so every reader — the guest players' follow
    // logic, a joining guest's resume point, the returning host's
    // playerResumeFrom — extrapolates the CORRECT position from this
    // instant, until the away-host extrapolation takes over (~12 s later,
    // then every ≤8 s).
    sendParty({
      type: 'play',
      positionSeconds: predictedHostTime(
        clock,
        Date.now() + getServerSkewMs(),
      ),
    });
  }, [sendParty, getRoomClock, getServerSkewMs]);
  useEffect(() => {
    return () => {
      Keyboard.dismiss();
      // Explicit exit paths (leave dialog / end-for-everyone / the room
      // dying) settle the room themselves — the one-shot flags below keep
      // exactly one room-exit call per screen mount (the v2.6.10/2.6.11
      // crash chain). Everything else is a TEMPORARY EXIT: no leave — if
      // the broadcast was LIVE, one final live-clock publish hands it to
      // the room so the guests' stream keeps running until the host is
      // back; if it was paused, it stays parked where the host left it.
      if (leftRef.current || exitedRef.current) return;
      publishHostLiveClockOnStepOut();
    };
    // sendParty/getRoomClock identities are stable (context useCallback
    // with no deps); liveRoleRef carries the live role into the cleanup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // PiP DISMISSAL = the BACK BUTTON's TEMPORARY EXIT (the reported gap:
  // closing the floating window must never pause the broadcast — "اغلاقي
  // لل pip يكون على حساب نفسي فقط"). PlayerCore detects the dismissal
  // (the native pause landing while the app is backgrounded, right after
  // the PiP-exit callback) and calls this. A HOST first hands the room ONE
  // final LIVE clock — the same step-out publish the back button's unmount
  // performs, here EXPLICITLY because exitRoomScreen's one-shot `exitedRef`
  // would otherwise make the unmount cleanup skip it — then everyone takes
  // the exact back-button path: the screen pops, presence keeps running in
  // the app-level client, the away-host extrapolation keeps the clock
  // advancing for the guests, the session bar + Rooms card offer one-tap
  // return, and playerResumeFrom rejoins at the live moment. A GUEST just
  // pops (their player never owned the clock); an already-PAUSED room
  // stays parked (publishHostLiveClockOnStepOut checks clock.paused — the
  // host's explicit pause IS the room's state); a lobby has no live clock
  // to hand over and exits silently.
  const handlePipDismissalExit = useCallback(() => {
    publishHostLiveClockOnStepOut();
    exitRoomScreen();
  }, [publishHostLiveClockOnStepOut, exitRoomScreen]);

  // The room died while this screen was showing it (host ended it, the
  // node vanished, `ended` broadcast). The old flow flipped `room` to null
  // and rendered the "The room has ended" card for a moment until the
  // caller's goBack landed — a self-dismissing screen with a Back button
  // nobody needed to press. Instead: leave silently the moment the room
  // is gone. We were IN a room (roomRef saw it) — that's the only case
  // where null means "ended", not "still joining".
  const wasInRoomRef = useRef(false);
  useEffect(() => {
    if (room) {
      wasInRoomRef.current = true;
      return;
    }
    if (!wasInRoomRef.current) return;
    wasInRoomRef.current = false;
    const timer = setTimeout(exitRoomScreen, 250);
    return () => clearTimeout(timer);
  }, [room, exitRoomScreen]);

  const handleLeave = useCallback(() => {
    // The keyboard must not outlive the room UI.
    Keyboard.dismiss();
    // Hosts choose explicitly: end the room for everyone, or hand it
    // over to the next member. Guests simply step out.
    if (role === 'host') {
      setLeaveDialogOpen(true);
      return;
    }
    // GUESTS: navigate FIRST, settle the room in the background. The old
    // leaveRoom().finally(goBack) order kept this screen mounted across the
    // whole REST hand-off — and the room flipping null mid-await re-rendered
    // a tearing-down tree (player unmount + dialog unmount + chat unmount)
    // while later continuations still touched it. Getting the user OUT of
    // the screen before the room state starts churning is the deterministic
    // crash fix; the background leave is idempotent (client one-shot).
    leftRef.current = true;
    exitRoomScreen();
    void leaveRoom().catch(() => {});
  }, [role, leaveRoom, exitRoomScreen]);

  const handleEndForEveryone = useCallback(() => {
    setLeaveDialogOpen(false);
    // END-FOR-EVERYONE: navigate IMMEDIATELY; the node deletion + history
    // sweep continue in the background. The old await-then-navigate order
    // held this screen open through endRoom()'s 'ended' emit — which nulls
    // the room in the context and unmounts the player WHILE endRoom's own
    // REST calls were still in flight — then the goBack raced the state
    // churn. That teardown storm is the crash on "خروج وإنهاء للجميع".
    //
    // THE v2.6.10 REGRESSION THIS REPAIRS: this handler ALSO set
    // `exitedRef.current = true` BEFORE calling exitRoomScreen() — which
    // made exitRoomScreen() itself a NO-OP (its one-shot guard returns
    // immediately), so NO navigation ever happened. The screen stayed
    // mounted through the whole endRoom() teardown (player unmounting
    // mid-flight, 'ended' flipping room state under a live tree), the
    // user was stranded on a dead "room ended" card, and the teardown
    // storm crashed the app. exitRoomScreen() sets the flag ITSELF,
    // atomically, right before goBack() — the silent room-gone timer
    // below then can't double-pop either (it checks the same flag).
    leftRef.current = true;
    exitRoomScreen();
    void endRoom().catch(() => {});
  }, [endRoom, exitRoomScreen]);

  const handleLeaveWithTransfer = useCallback(() => {
    setLeaveDialogOpen(false);
    // Same navigate-first order as the guest leave above.
    leftRef.current = true;
    exitRoomScreen();
    void leaveRoom().catch(() => {});
  }, [leaveRoom, exitRoomScreen]);

  // Host picks episodes via PlayerCore's drawer → party episode switch.
  const handleSelectEpisode = useCallback(
    (_season: number, ep: Episode) => {
      // v4.7.2 — reset the local player NOW, not when the content echo
      // arrives. Until the echo lands (poll latency + network RTT), the
      // OUTGOING player stays mounted and its 2 s heartbeats keep writing
      // the OLD episode's position over the clock the 'episode' message
      // just parked at 0 — the next mount then inherited the stale number:
      // the new episode started where the old one was, or past its end
      // entirely (the video loaded but never started). Unmounting the old
      // player in the same commit stops the beats at their source; the
      // echo's applyContent re-runs resetPlayback harmlessly.
      resetPlayback();
      sendParty({ type: 'episode', season: _season, episode: ep.episode_number });
    },
    [resetPlayback, sendParty],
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
                // Form chain (no "Done" key anywhere — see the chat input
                // note): name → password → join. `next` moves focus to the
                // password field; the password field's `go` submits.
                returnKeyType="next"
                onSubmitEditing={() => passwordFieldRef.current?.focus?.()}
              />
            </Input>
          </VStack>
          <VStack space="xs">
            <Text size="sm" className="text-muted-foreground">
              {tt('room.passwordLabel')}
            </Text>
            <Input>
              <InputField
                ref={passwordFieldRef}
                value={entryPassword}
                onChangeText={setEntryPassword}
                placeholder={tt('rooms.passHostHint')}
                secureTextEntry
                autoCorrect={false}
                maxLength={64}
                editable={!joining}
                returnKeyType="go"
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
    ? // v4.5.0 — YouTube content carries an ABSOLUTE ytimg thumbnail, not
      // a TMDB path; render those verbatim.
      (/^https?:\/\//i.test(content.posterPath)
        ? content.posterPath
        : TMDBService.getImageUrl(content.posterPath, 'w500'))
    : null;

  return (
    <Box className="flex-1 bg-background">
      <VStack className="flex-1">
      {/* ---------------- collapsible upper block ------------------------ */}
      {/* While the chat keyboard is open, the header slides fully out of
          view and pulls the player + content bar up into its place
          (`blockSlideUp` = exactly the header-strip height) — the movie
          stays visible while typing. The wrapper below shrinks its layout
          height by the same amount in the same animation, handing exactly
          that strip of space to the chat. In fullscreen the wrappers
          become plain flex:1 — the player keeps the SAME tree position in
          both states, so expanding never reloads the video. */}
      <Animated.View
        style={
          fullscreen
            ? styles.upperFlex
            : { height: blockAnimatedHeight, overflow: 'hidden' }
        }
        // box-none while lifted: the block is display-only during typing —
        // the transparent Pressable rendered after the content catches
        // every tap on the visible video strip as "close the keyboard".
        pointerEvents={keyboardOverlayActive ? 'box-none' : 'auto'}
      >
        <Animated.View
          style={
            fullscreen
              ? styles.upperFlex
              : {
                  // Fixed at the measured natural height — the <Video> surface
                  // inside never re-layouts while the block collapses.
                  height: upperBlockHeight ?? undefined,
                  transform: [{ translateY: blockSlideUp }],
                }
          }
          onLayout={(e) => {
            // Measure the NATURAL block height only (portrait, keyboard
            // closed — the inner height is pinned otherwise anyway).
            if (!fullscreen) {
              const h = e.nativeEvent.layout.height;
              setUpperBlockHeight((prev) =>
                prev === h || h <= 0 ? prev : h,
              );
            }
          }}
        >
        {/* header: leave · room name · share (hidden while the embedded
            player is expanded — the player owns the whole screen then). */}
        {!fullscreen && (
        <HStack
          space="sm"
          className="items-center justify-between px-4 pb-1 pt-12"
          onLayout={(e) => {
            // Natural header-strip height — the exact distance the whole
            // block lifts while the chat keyboard is open (see
            // `headerHeight` above).
            const h = e.nativeEvent.layout.height;
            setHeaderHeight((prev) =>
              prev === h || h <= 0 ? prev : h,
            );
          }}
        >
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
            onPress={() => {
              // The keyboard must not leak under the members sheet.
              Keyboard.dismiss();
              setMembersOpen(true);
            }}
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
            onPress={() => {
              Keyboard.dismiss();
              void onShare();
            }}
            className="rounded-md border border-border px-3 py-2"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <Icon as={Share2} size="sm" className="text-foreground" />
          </Focusable>
        </HStack>
      </HStack>
        )}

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
              // PlayerCore freezes its media source at mount (native sidecar
              // swaps go through setSource). A room source switch — including
              // adopting the host's YouTube videoId — MUST remount it.
              key={`${contentKey}-${activeLinkId ?? 'auto'}-${
                typeof source === 'object' && typeof source.uri === 'string'
                  ? source.uri
                  : ''
              }`}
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
              onPipDismissalExit={handlePipDismissalExit}
              onSelectEpisode={
                type === 'tv' && role === 'host' ? handleSelectEpisode : undefined
              }
              engineQualities={engineQualities}
              engineServers={engineServers}
              activeEngineLinkId={activeLinkId}
              onSelectEngineQuality={handleSelectEngineQuality}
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
              {engineQualities.length > 0 && (
                <Text size="xs" className="mt-1 text-muted-foreground">
                  {tt('src.qualitiesReady', { n: String(engineQualities.length) })}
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
                {isChannelPartyContent(content)
                  ? tt('tv.channel')
                  : isYoutubePartyContent(content)
                    ? tt('yt.videoLabel')
                    : type === 'tv' && season != null && episode != null
                      ? tt('room.seasonEpisode', { s: season, e: episode })
                      : type === 'tv'
                        ? tt('media.tv')
                        : tt('media.movie')}
                {' · ' +
                  (engineQualities.find((q) => q.id === activeLinkId)
                    ?.label ?? '')}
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
        </Animated.View>
        {keyboardOverlayActive && (
          // Display-only mini-player while typing: the video keeps playing
          // behind this transparent catcher, and tapping anywhere on the
          // visible block — the natural "close the keyboard" gesture —
          // dismisses the keyboard and eases the header back down, instead
          // of firing player controls or the content picker mid-typing.
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => Keyboard.dismiss()}
          />
        )}
      </Animated.View>

        {/* ----------------------------- chat ------------------------------ */}
        {/* While the keyboard is open, the upper block above shrinks by
            exactly the header strip — this zone (flex-1) absorbs that
            freed strip, so the chat list is never squeezed between the
            player and the keyboard. */}
        {!fullscreen && (
        <KeyboardAvoidingView
          className="flex-1"
          // iOS ONLY — Android is handled by the manual `paddingBottom`
          // below (edge-to-edge broke KAV's height behavior; see the
          // comment in the keyboardHeight block above). `enabled: false`
          // keeps Android on the exact, deterministic reshape path.
          enabled={Platform.OS === 'ios'}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          keyboardVerticalOffset={0}
        >
        <VStack
          className="flex-1 border-t border-border"
          // KEYBOARD-AWARE ZONE — see `keyboardHeight` above (Android 15
          // edge-to-edge): RESHAPE instead of translate. paddingBottom =
          // keyboardHeight keeps the composer row riding the keyboard's
          // top edge while the lifted upper block above leaves the list
          // the rest of the screen. iOS relies on the KAV wrapper
          // instead (double padding there would push the composer too far
          // up).
          style={{
            paddingBottom: Platform.OS === 'android' ? keyboardHeight : 0,
          }}
        >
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
              // First tap with the keyboard open goes THROUGH to the
              // element instead of only dismissing the keyboard — without
              // this every button under an open keyboard needs TWO
              // taps, which reads as "laggy touch".
              keyboardShouldPersistTaps="handled"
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
              onPress={() => {
                // The emoji sheet overlays the composer — close the text
                // keyboard so the two IMEs never fight.
                Keyboard.dismiss();
                setReactionPickerOpen(true);
              }}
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
                  // TRUE enter key, no "Done" action button: a MULTILINE
                  // input on Android keeps IME_FLAG_NO_ENTER_ACTION (RN
                  // 0.86 ReactEditText only strips it for multiline inputs
                  // WITH a submitBehavior), so the keyboard shows a plain
                  // ↵ key instead of the Done/Go action. With
                  // `submitBehavior="newline"` the ↵ inserts newlines
                  // (multiline feel); sending stays on the Send button.
                  multiline
                  textAlignVertical="top"
                  submitBehavior="newline"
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
        </KeyboardAvoidingView>
        )}
      </VStack>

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
              {/* A LEAVE dialog offers leave outcomes only. The temporary
                  exit (keep the room running in the background) is the BACK
                  button's job — hardware back, gesture, or the Rooms-tab
                  card — and offering it here too just duplicated that path
                  (the reported "why is there a temporary-exit option when
                  back does the same thing?"). A solo host has no hand-off
                  target, so the dialog is a plain destructive confirmation
                  whose hint redirects to the back button instead. */}
              <Text size="sm" className="mb-4 text-muted-foreground">
                {hostHeir
                  ? tt('room.leaveHostHint')
                  : tt('room.leaveSoloHint')}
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
                {hostHeir && (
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
                )}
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
  /** Fullscreen upper block: the wrappers become plain flex containers
   *  (no animated height) so the player box inside can grow to flex-1
   *  without any transition artifacts. */
  upperFlex: {
    flex: 1,
  },
});

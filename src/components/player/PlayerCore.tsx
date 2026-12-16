import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  BackHandler,
  Dimensions,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { rebufferTerminal } from '@/src/providers/failover';
import Video, {
  SelectedTrackType,
  SelectedVideoTrackType,
  TextTrackType,
  type AudioTrack,
  type BufferConfig,
  type ISO639_1,
  type OnAudioFocusChangedData,
  type OnAudioTracksData,
  type OnLoadData,
  type OnPlaybackStateChangedData,
  type OnProgressData,
  type OnPictureInPictureStatusChangedData,
  type OnVideoErrorData,
  type ReactVideoSource,
  type SelectedTrack,
  type TextTracks,
  type VideoRef,
} from 'react-native-video';
import { Box } from '@/components/ui/box';
import { Center } from '@/components/ui/center';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { PlayerControls } from '@/src/components/player/PlayerControls';
import { PlayerEpisodeDrawer } from '@/src/components/player/PlayerEpisodeDrawer';
import { PartyLobbyModal } from '@/src/components/party/PartyLobbyModal';
import { PlayerChatDrawer } from '@/src/components/party/PlayerChatDrawer';
import { PlayerChatToast } from '@/src/components/party/PlayerChatToast';
import { PlayerPartyDrawer } from '@/src/components/party/PlayerPartyDrawer';
import { PlayerReactionOverlay } from '@/src/components/party/PlayerReactionOverlay';
import {
  appendFloatingReaction,
  isPartyReaction,
  type FloatingReaction,
} from '@/src/components/party/partyReactions';
import { WatchPartyIntroModal } from '@/src/components/party/WatchPartyIntroModal';
import { partyContentFromChannel, partyContentFromItem } from '@/src/party/content';
import type { PartyContent } from '@/src/party/protocol';
import { saveResolvedSource } from '@/src/party/roomSourceCache';
import { PlayerSettingsDrawer, type PlaybackSpeed } from '@/src/components/player/PlayerSettingsDrawer';
import { PIP_SUBTITLE_FONT_SIZE } from '@/src/components/player/SubtitleOverlay';
import { SubtitleCueTicker } from '@/src/components/player/SubtitleCueTicker';
import {
  SeriesEndOverlay,
  UpNextOverlay,
  WatchNextOverlay,
} from '@/src/components/player/UpNextOverlay';
import { useControlsVisibility } from '@/src/components/player/useControlsVisibility';
import { useContinueWatching } from '@/src/hooks/useContinueWatching';
import { useWatchParty } from '@/src/hooks/useWatchParty';
import { t } from '@/src/i18n';
import { useDevicePlaybackLevels } from '@/src/hooks/useDevicePlaybackLevels';
import {
  PARTY_URI_MAX,
  isPartyStreamUri,
  partySourceKind,
  predictedHostTime,
  type PartyChatLine,
} from '@/src/party/protocol';
import {
  UP_NEXT_LEAD_SECONDS,
  useNextEpisode,
} from '@/src/hooks/useNextEpisode';
import { useWatchNextRecommendation } from '@/src/hooks/useWatchNextRecommendation';
import { usePlaybackSettings } from '@/src/hooks/usePlaybackSettings';
import { useSubtitles } from '@/src/hooks/useSubtitles';
import { useSubtitleSettings } from '@/src/hooks/useSubtitleSettings';
import { toResizeMode, useVideoAspect } from '@/src/hooks/useVideoAspect';
import { useVideoQuality } from '@/src/hooks/useVideoQuality';
import { forceLandscape, restoreOrientation } from '@/src/utils/orientation';
import { toAndroidBufferConfig } from '@/src/utils/playerBufferConfig';
import { File } from 'expo-file-system';
import { fetchHlsVariants, type Variant } from '@/src/utils/hlsVariants';
import { rankLiveFeeds } from '@/src/utils/liveFeedRanking';
import type { StreamflixSubtitle } from '@/src/services/StreamflixService';
import type { ExtractorLink } from '@/src/providers/types';
import type { WyzieSubtitle } from '@/src/services/WyzieService';
import { writeNativeVttCache } from '@/src/utils/nativeSubtitleCache';
import {
  isYoutubeIdentityUri,
  youtubeContinueItem,
  youtubeVideoIdOf,
} from '@/src/utils/youtubeVideoId';
import {
  isLiveIdentityUri,
  liveChannelField,
  liveChannelIdOf,
} from '@/src/utils/liveChannelId';
import {
  clearCountryCache,
  clearGlobalCache,
  resolveLiveChannel,
  reportLiveFeedFailure,
} from '@/src/services/LiveTVService';
import type { LiveFeed } from '@/src/services/livePlaylist';
import {
  reportYoutubeNativeStreamFailure,
  resolveYoutubeNativeStreamsWithMint,
  clearYoutubeNativeCache,
  type NativeYoutubeStream,
} from '@/src/providers/arabic/youtubeNative';
import { WyzieService } from '@/src/services/WyzieService';
import type { LocalDownloadedSubtitle } from '@/src/services/DownloadService';
import type { Episode, MediaItem } from '@/src/types';

/** One distinct quality offered by the provider engine (drawer menu
 *  row). Carries no source identity — the user picks a QUALITY, never a
 *  server (CloudStream's quality-first presentation). */
export interface EngineQualityOption {
  id: string;
  label: string;
  link: ExtractorLink;
}

/** v2.7.0 — one server's slice of the engine results, for the chips row
 * in the drawer's quality menu (the user-requested server navigation:
 * one tap switches to that server's best link, position preserved). */
export interface EngineServerGroup {
  /** Provider source id (e.g. `embed:rive`). */
  key: string;
  /** Display name (e.g. `Rive`, `عرب سيد`). */
  name: string;
  /** How many links this server contributed. */
  count: number;
  /** Some link of this server is the one playing. */
  active: boolean;
  /** The server's best option (its first quality-sorted link). */
  best: EngineQualityOption;
}

interface PlayerCoreProps {
  source: ReactVideoSource;
  title: string;
  subtitle?: string;
  item: MediaItem;
  season?: number;
  episode?: number;
  imdbId?: string | null;
  resumeFrom?: number;
  /**
   * Back/exit handler. Standalone fullscreen players always show the back
   * arrow; embedded (compact) players hide it when omitted (the host screen
   * has its own exit affordances).
   */
  onBack?: () => void;
  onLeaveParty?: () => void;
  /**
   * ROOM ONLY (provided by RoomScreen): called when the user DISMISSES the
   * PiP window while a watch-party room owns this player. Closing the
   * floating window is the BACK BUTTON's TEMPORARY EXIT, never a pause: the
   * user is closing THEIR window, not stopping the broadcast — the members
   * still watching did nothing wrong, so their stream must keep running
   * while the closer's own audio stops. The callback pops the room screen
   * exactly like a back-press (a HOST first publishes one final LIVE clock,
   * handing the broadcast to the away-host extrapolation). When omitted
   * (the SOLO PlayerScreen), dismissal stays a local pause — come back to
   * the player, tap resume (the user-approved solo behavior).
   */
  onPipDismissalExit?: () => void;
  /**
   * Watch-party host created a room from THIS player (the lobby's
   * "Done"/play-together action). When provided, the flow NAVIGATES to the
   * real vertical Room screen instead of stapling the room's chat onto the
   * solo player: the user sees their player BECOME a room (same resolved
   * stream — the Room screen's source cache makes it resume instantly, no
   * "Finding stream…" again) with chat below, the members drawer, the
   * share sheet — the full room experience, no leftover player chrome.
   */
  onEnterRoom?: () => void;
  /** TV only: called when the user picks a different episode from the drawer. */
  onSelectEpisode?: (season: number, episode: Episode) => void;
  /** Distinct qualities offered by the provider engine for the current
   *  title (the in-player quality menu). */
  engineQualities?: EngineQualityOption[];
  /** v2.7.0 — engine results grouped per server (chips row). */
  engineServers?: EngineServerGroup[];
  /** linkId of the engine link currently playing (marks the menu row). */
  activeEngineLinkId?: string | null;
  /** A quality picked from the drawer's engine section: the parent swaps
   *  the stream, resuming near the current playhead. */
  onSelectEngineQuality?: (
    option: EngineQualityOption,
    resumeFrom: number,
  ) => void;
  /**
   * v3.9.1 — the playhead mirror: ~1 Hz, REF-BACKED (no re-render) report
   * of the live playhead so the PARENT can hand the position to any
   * source-swap path that must NOT restart the episode (the source sheet
   * used to swap links with the ORIGINAL episode-start position — or none
   * — and every quality change from the sheet replayed the episode from
   * 0:00, the exact «لو غيرت لجودة منخفضة يعاد الفيديو من البداية» report).
   */
  onPlayhead?: (seconds: number) => void;
  extractorSubtitles?: StreamflixSubtitle[];
  /**
   * Called when the resolved stream fails to actually play (native
   * `<Video>` error) with the current playhead, so `PlayerScreen` can fail
   * over to another server instead of leaving the inline error card up.
   */
  onPlaybackFailed?: (resumeFrom: number) => void;
  /**
   * Offline captions bundled with a completed download. When present,
   * `useSubtitles` skips the Wyzie network search and loads these files.
   */
  localSubtitles?: LocalDownloadedSubtitle[];
  /**
   * Playing a completed download. Native decode errors then tell the user
   * to delete and re-download instead of implying a stream/server failure.
   */
  isLocalDownload?: boolean;
  /** Mobile: play a recommended title after the current video ends. */
  onPlayRecommendation?: (item: MediaItem) => void;
  /**
   * v4.5.0 — the room content a lobby created FROM this player should
   * carry, when the playing item is not the room identity itself (the
   * YouTube tab's direct-source player: the video, not a TMDB row).
   * Falls back to the classic `partyContentFromItem(item…)` when absent.
   */
  partyContentOverride?: PartyContent;
  /**
   * Embedded (small) mode — the same player rendered inside a compact box
   * (the vertical watch-party room). All fullscreen tools stay available,
   * just scaled down. When false/undefined the player is standalone
   * fullscreen (PlayerScreen).
   */
  compact?: boolean;
  /**
   * When `true` (the standalone PlayerScreen case), this component owns the
   * orientation lock for the whole screen: lock landscape the moment the
   * video is actually about to play (the `<Video>` mounts), and restore the
   * app default when it unmounts. Keeping the lock HERE means the screen
   * never rotates while it's still just "Finding stream…" (the resolving UI
   * + servers side-nav stay portrait), and the restore is guaranteed to run
   * as part of the same unmount that pops the screen — no late retry can
   * re-land after the restore (the old stuck-landscape bug), and no double
   * restore from a sibling effect racing navigation.
   */
  enterLandscapeOnReady?: boolean;
  /**
   * When `onToggleFullscreen` is provided, a maximize/minimize button
   * appears in the control bar. `fullscreen` reflects the current state
   * (only meaningful for embedded players whose box can expand).
   */
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
  /**
   * Standalone PlayerScreen: the player surface starts PORTRAIT (the
   * user watches vertically, exactly like the rest of the app) and turns
   * landscape only when the user explicitly expands to fullscreen —
   * `onToggleFullscreen` becomes the expand affordance (icon + icon
   * semantics handled by `PlayerControls`). While `enterLandscapeOnReady`
   * still exists for callers that want the old auto-rotate behavior, the
   * PlayerScreen no longer passes it: portrait start + optional landscape
   * fullscreen is the reported expected behavior.
   *
   * When `fullscreen`/`onToggleFullscreen` are driven by the caller, this
   * component stays orientation-DUMB for the initial state and the caller
   * (or `useFullscreenOrientation`) owns the lock.
   */
  startPortrait?: boolean;
}

/** Android has no PiP concept below API 26; iOS/tvOS support it wherever the
 * OS itself does. There's no react-native-video free function for this,
 * unlike expo-video's `isPictureInPictureSupported()`. */
const isPipSupported = (): boolean =>
  Platform.OS === 'ios' ||
  (Platform.OS === 'android' && Number(Platform.Version) >= 26);

/** Approximates expo-video's old `preferredForwardBufferDuration` (seconds)
 * as ExoPlayer `bufferConfig` (ms-based) for Android. iOS uses the RNV
 * top-level `preferredForwardBufferDuration` prop directly instead.
 * v4.6.3 — the function itself moved to `utils/playerBufferConfig.ts` so
 * the offline regression gate can pin the LIVE cache law (a live HLS
 * playlist must NEVER ride the disk cache — the frozen-broadcast bug:
 * «نفس المقطع العشر ثواني يلي كان شغال من ساعة»). */
type PlaybackStatus = 'loading' | 'ready' | 'error';

/** v4.6.2 — how long after a live rendition pin (the 480p default or a
 *  manual pick) a failure is still credited to the pin rather than the
 *  feed: revert to Auto + remount the same feed inside this window. */
const LIVE_PIN_GRACE_MS = 20_000;

/**
 * Owns the react-native-video player instance and all playback UI. Created
 * once with a final, resolved source so the player is never recreated
 * mid-playback — sidecar subtitle tracks arriving go through the
 * imperative `VideoRef.setSource()` call instead of changing the `source`
 * prop. HLS quality stays on the master URI and is pinned with
 * `selectedVideoTrack` / `maxBitRate`.
 */
export const PlayerCore = ({
  source,
  title,
  subtitle,
  item,
  season,
  episode,
  imdbId,
  resumeFrom,
  onBack,
  onLeaveParty,
  onPipDismissalExit,
  onSelectEpisode,
  engineQualities = [],
  engineServers = [],
  activeEngineLinkId,
  onSelectEngineQuality,
  onPlayhead,
  extractorSubtitles = [],
  onPlaybackFailed,
  localSubtitles,
  isLocalDownload = false,
  onPlayRecommendation,
  compact = false,
  enterLandscapeOnReady = false,
  fullscreen = true,
  onToggleFullscreen,
  startPortrait = false,
  onEnterRoom,
  partyContentOverride,
}: PlayerCoreProps) => {
  const isFocused = useIsFocused();
  // ORIENTATION OWNERSHIP, two modes:
  //
  // 1) `enterLandscapeOnReady` (legacy auto-rotate, kept for compat): this
  //    component owns the screen's orientation lock for its whole mounted
  //    lifetime — lock landscape when the video actually starts (the
  //    `<Video>` mount effect below), restore the app default on unmount.
  //    Cancellation flag makes a late in-flight lock undo itself if the
  //    unmount restore already ran.
  //
  // 2) `startPortrait` (the solo player's new default): the player starts
  //    portrait and rotates ONLY when the user expands to fullscreen via
  //    `onToggleFullscreen` — same pattern as the room's embedded player.
  //    The fullscreen state itself (and its orientation lock) is owned by
  //    the CALLER via `useFullscreenOrientation`; this component merely
  //    hides the back arrow and reports `fullscreen` so the maximize
  //    button turns into a minimize button.
  const ownsOrientationRef = useRef(enterLandscapeOnReady);
  const orientationCancelledRef = useRef(false);
  useEffect(() => {
    if (!ownsOrientationRef.current) return;
    orientationCancelledRef.current = false;
    return () => {
      orientationCancelledRef.current = true;
      void restoreOrientation();
    };
  }, []);
  useEffect(() => {
    // Mount the video = playback is starting: rotate to landscape now.
    if (!ownsOrientationRef.current || !isFocused) return;
    void forceLandscape(() => orientationCancelledRef.current);
  }, [isFocused]);
  // The video surface is sized to the MEASURED parent box, not the window —
  // the same player renders fullscreen (PlayerScreen) and inside the
  // room's compact 16:9 box. Video mounts only once measured, so the
  // black box never flashes wrong-size video. `windowDimensions` still
  // drives fullscreen-only UI math (drawers, landscape checks).
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const [boxSize, setBoxSize] = useState({ width: 0, height: 0 });
  const { upsert, advanceEpisode } = useContinueWatching();
  const {
    enabled: partyEnabled,
    role: partyRole,
    room: partyRoom,
    memberId: partyMemberId,
    chat: partyChat,
    displayName: partyDisplayName,
    send: sendParty,
    subscribe: subscribeParty,
    leaveRoom,
    joinNotice,
    getRoomClock,
    // v4.7.0 — room clocks ride SERVER timestamps; converting device time
    // with the measured skew keeps every device honest about "now".
    getServerSkewMs,
    canControl: partyCanControl,
  } = useWatchParty();
  // Live mirrors for mount-once unmount cleanups: `role`/`room` captured
  // at MOUNT go stale for members handed the host seat later, or for a
  // room that dies mid-session — the teardown cleanup must read the LIVE
  // values (same pattern as RoomScreen's liveRoleRef).
  const livePartyRoleRef = useRef(partyRole);
  livePartyRoleRef.current = partyRole;
  const livePartyRoomRef = useRef(partyRoom);
  livePartyRoomRef.current = partyRoom;
  const [partyOpen, setPartyOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const [chatToast, setChatToast] = useState<PartyChatLine | null>(null);
  const prevChatLen = useRef(0);
  const [partyIntroOpen, setPartyIntroOpen] = useState(false);
  const [partyLobbyOpen, setPartyLobbyOpen] = useState(false);
  const waitingForGuestsRef = useRef(false);
  const lastSavedRef = useRef(0);
  const didResumeRef = useRef(false);
  // Guest join-sync: while the player is still preparing the stream (no
  // progress event yet), every room-clock poll would issue another seek on
  // an unready player — ExoPlayer resets its buffer each time and the video
  // visibly stutters until it settles. Instead: remember the target once
  // and fire a single definitive seek when playback actually starts.
  const guestSyncReadyRef = useRef(false);
  const pendingGuestSeekRef = useRef<number | null>(null);

  // Set right before autoplay hands off to the next episode. Guards the
  // unmount cleanup below from clobbering the Continue Watching entry we
  // just re-pointed at the next episode (see `playNextEpisode`).
  const advancingRef = useRef(false);
  // Latest position/duration mirrored into refs so unmount cleanup never
  // touches the (already released) player during back navigation.
  // SEEDED with the mount-time resume target: until the stream actually
  // loads and the first progress event lands, the player's honest position
  // IS that target — the room's live clock (or the Continue-Watching spot)
  // it was mounted at — not 0. Without the seed, a host RE-ENTERING a live
  // room reports position 0 on the first 2 s heartbeats while the stream
  // is still buffering, and that bogus write yanks every guest back to the
  // start of the movie; with it, the re-entry heartbeats hold the room's
  // real position until actual playback takes over (same idea as the
  // guest path's pendingGuestSeek below).
  const currentTimeRef = useRef(resumeFrom ?? 0);
  const durationRef = useRef(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [pipActive, setPipActive] = useState(false);
  // Ref mirror for the PiP-native transport sync (see onPipStatusChanged):
  // stable callbacks read the ref instead of depending on the state, so
  // the event wiring never re-subscribes when the window toggles (same
  // pattern as livePartyRoleRef above).
  const pipActiveRef = useRef(false);
  pipActiveRef.current = pipActive;
  // Session-only: resets to Normal every time a new video/PlayerCore mounts,
  // rather than persisting app-wide — see the flick-player-controls skill's
  // "session-only vs per-server vs persisted" table.
  const [playbackRate, setPlaybackRate] = useState<PlaybackSpeed>(1);
  const {
    volume,
    setVolume,
    brightness,
    onBrightnessChange: handleBrightnessChange,
    videoVolume,
  } = useDevicePlaybackLevels();
  const { aspect, setAspect } = useVideoAspect();

  // HLS-variant state. `masterUri` is the ROOM/ENGINE identity: for
  // YouTube it stays the tiny `flick-youtube://watch/<videoId>` URI that
  // the host publishes to guests. `playbackUri` is what ExoPlayer really
  // receives — a real HTTP(S) HLS/MP4 URL resolved from that identity.
  // v4.3.0: there is exactly ONE playback surface, no IFrame/WebView.
  const sourceObj = typeof source === 'object' && source ? source : null;
  const masterUri = typeof sourceObj?.uri === 'string' ? sourceObj.uri : null;
  const isYoutubeIdentity = isYoutubeIdentityUri(masterUri);
  const youtubeVideoId = isYoutubeIdentity
    ? youtubeVideoIdOf(masterUri ?? '')
    : null;
  // v4.6.0 — a live-channel identity: same law, its own resolve lane.
  // The room keeps publishing the identity; the per-device feed (with
  // its optional Referer/UA) is what ExoPlayer receives.
  const isLiveIdentity = isLiveIdentityUri(masterUri);
  const liveChannelId = isLiveIdentity
    ? liveChannelIdOf(masterUri ?? '')
    : null;
  // v4.6.1 — the identity's country field is a HINT, not a requirement:
  // global-index channels (and rotated playlists) carry none, and the
  // resolver falls back to the global index anyway. Only a valid 2-letter
  // code keeps the fast country-playlist lane.
  const liveCountryCode = isLiveIdentity
    ? (() => {
        const code = (liveChannelField(masterUri ?? '', 'country') ?? '')
          .trim()
          .toLowerCase();
        return /^[a-z]{2}$/.test(code) ? code : null;
      })()
    : null;
  const [liveFeeds, setLiveFeeds] = useState<LiveFeed[]>([]);
  const [liveFeedIndex, setLiveFeedIndex] = useState(0);
  const [liveResolveFailed, setLiveResolveFailed] = useState(false);
  const [liveRetryNonce, setLiveRetryNonce] = useState(0);
  const liveFeed = isLiveIdentity ? (liveFeeds[liveFeedIndex] ?? null) : null;
  const [nativeYoutubeStreams, setNativeYoutubeStreams] = useState<
    NativeYoutubeStream[]
  >([]);
  const [nativeYoutubeIndex, setNativeYoutubeIndex] = useState(0);
  const [youtubeResolveFailed, setYoutubeResolveFailed] = useState(false);
  // v4.7.0 — one fresh re-resolve per videoId once every resolved URL has
  // been rejected («انتهت صلاحية الرابط») — see the failure funnel.
  const youtubeReResolvedRef = useRef(false);
  // The videoId mirror the async re-resolve continuation checks, so a
  // content change mid-flight can never land stale streams on the new
  // player.
  const youtubeVideoIdRef = useRef(youtubeVideoId);
  youtubeVideoIdRef.current = youtubeVideoId;
  const nativeYoutubeStream = isYoutubeIdentity
    ? nativeYoutubeStreams[nativeYoutubeIndex] ?? null
    : null;
  const playbackUri = isLiveIdentity
    ? liveFeed?.url ?? null
    : isYoutubeIdentity
      ? nativeYoutubeStream?.url ?? null
      : masterUri;
  const isHls =
    !!playbackUri &&
    (nativeYoutubeStream?.type === 'hls' ||
      sourceObj?.type === 'm3u8' ||
      (isLiveIdentity && (liveFeed?.hls ?? false)) ||
      playbackUri.includes('.m3u8'));

  const videoRef = useRef<VideoRef>(null);
  const isTVShow = item.media_type === 'tv';
  // v3.9.1 — the playhead mirror (see the prop doc). REF-BACKED so the
  // callback identity never re-renders this component: the 1 Hz interval
  // below reads it fresh each tick.
  const onPlayheadRef = useRef(onPlayhead);
  onPlayheadRef.current = onPlayhead;
  /** Stable refs so the native resolver / watchdog never re-run on a new
   *  callback identity from the parent screen. */
  const onPlaybackFailedRef = useRef(onPlaybackFailed);
  onPlaybackFailedRef.current = onPlaybackFailed;
  const playbackFailureHandlerRef = useRef<
    (seconds: number, reason: string) => void
  >(() => {});
  /**
   * v4.3.0 — ONE seek contract. Every resume, scrub, guest-clock
   * correction and host control message lands on the SAME native
   * ExoPlayer instance, so the room clock is driven by real progress
   * events rather than a second player's poll.
   */
  const seekTo = useCallback((seconds: number) => {
    videoRef.current?.seek(seconds);
  }, []);
  // Android PiP belongs to the same native ExoPlayer surface — a direct
  // YouTube stream can be mirrored into that window normally. Hide the
  // button while an identity is still resolving into that stream. The
  // v4.6.0 live channel follows the same rule.
  const pipSupported =
    (!isYoutubeIdentity || !!nativeYoutubeStream) &&
    (!isLiveIdentity || !!liveFeed) &&
    isPipSupported();
  const enterPip = useCallback(() => {
    videoRef.current?.enterPictureInPicture();
  }, []);

  // A quality picked from the drawer's engine section: hand the parent the
  // link swap with the live playhead (for resuming near the same spot).
  // Local-only: in a room this never touches the shared clock — the
  // position is the same, so the sync never even notices the swap.
  const handleSelectEngineQuality = useCallback(
    (option: EngineQualityOption) => {
      onSelectEngineQuality?.(option, currentTimeRef.current);
    },
    [onSelectEngineQuality],
  );

  const [audioTracks, setAudioTracks] = useState<AudioTrack[]>([]);
  const [selectedAudioIndex, setSelectedAudioIndex] = useState<number | null>(
    null,
  );
  const onAudioTracks = useCallback((data: OnAudioTracksData) => {
    setAudioTracks(data.audioTracks ?? []);
  }, []);

  const extraSubtitleTracks = useMemo<WyzieSubtitle[]>(
    () =>
      extractorSubtitles
        .filter((t) => t.file)
        .map((t, i) => ({
          id: `stream:${i}:${t.file}`,
          url: t.file,
          display: `${t.label} (stream)`,
          language: t.label.slice(0, 2).toLowerCase(),
          format: 'srt',
        })),
    [extractorSubtitles],
  );

  // "Up Next" autoplay, gated on `onSelectEpisode` being provided (the
  // caller opts a TV show into episode switching at all — see
  // `PlayerScreen.tsx`). `useNextEpisode` takes this flag directly instead
  // of re-deriving its own gating, so there's a single source of truth for
  // "should autoplay-next run at all" — passing a mismatched gate here vs.
  // inside the hook is exactly what caused next-episode lookups to always
  // resolve to "nothing" even when more episodes existed.
  const autoplayNextEnabled = isTVShow && !!onSelectEpisode;
  const { nextEpisode: nextEpisodeInfo, loading: nextEpisodeLoading } =
    useNextEpisode(item, season, episode, autoplayNextEnabled);
  const [upNextDismissed, setUpNextDismissed] = useState(false);
  const [seriesEnded, setSeriesEnded] = useState(false);
  // Set when the video plays to its natural end; the actual advance/"series
  // end" decision is deferred to the effect below until `useNextEpisode` has
  // definitively resolved things (not just "hasn't found one yet") —
  // otherwise a still-loading result gets misread as a confirmed finale.
  const [pendingAdvance, setPendingAdvance] = useState(false);
  const watchNextEnabled =
    !partyRoom && !!onPlayRecommendation;
  const { recommendation, loading: recommendationLoading } =
    useWatchNextRecommendation(item, watchNextEnabled);
  const [showWatchNext, setShowWatchNext] = useState(false);
  const [pendingWatchNext, setPendingWatchNext] = useState(false);

  const [variants, setVariants] = useState<Variant[]>([]);
  // Fallback quality list straight from the native player (ExoPlayer's
  // parsed rendition tracks, reported by `onLoad`). Some CDNs serve the
  // stream itself fine but reject the app's separate JS playlist fetch —
  // and single-rendition masters report nothing at all — either way the
  // Quality row used to silently disappear. Synthetic `native:` URIs; on
  // Android selection pins by RESOLUTION anyway, so a height is all a
  // fallback entry needs. Android only: iOS caps by BANDWIDTH, which the
  // native list can't provide.
  const [nativeVariants, setNativeVariants] = useState<Variant[]>([]);
  // v4.6.4 — the honest single quality: when the feed offers NO ladder
  // (a media playlist — the common case for community FTA restreams),
  // `variants` parses empty and the quality row used to vanish entirely
  // («ليش بعض القنوات بتوفر جودات و بعضها لا؟»). The rendition height the
  // NATIVE player is actually decoding (ExoPlayer's videoTracks, else the
  // frame size) becomes a synthetic single `native:` entry so the drawer
  // can say «720p — هذا المصدر يبث بجودة واحدة» instead of saying nothing.
  const [nativeSingleHeight, setNativeSingleHeight] = useState(0);
  const [selectedVariantUri, setSelectedVariantUri] = useState<string | null>(
    null,
  );
  const didApplyInitialQualityRef = useRef(false);
  const { pickInitial: pickInitialVariant, pickInitialLive: pickInitialLiveVariant } =
    useVideoQuality();

  // v4.6.2 — when the last rendition PIN on a live channel happened (the
  // 480p default at mount, or a manual pick from the quality menu).
  // Cheap IPTV ladders misalign their lower rungs (the «لو خفضت جودة
  // القناة يدويا… بينعاد البث من البداية وبعدها بيفشل» report): a failure
  // that rides a recent pin must first REVERT to Auto and remount the SAME
  // feed — the feed was fine before the pin — instead of burying it as a
  // dead corpse and walking the channel's other URLs.
  const livePinAtRef = useRef(0);
  // v4.6.2 — remount counter for that revert path: bumping the <Video> key
  // on the SAME feed gives ExoPlayer a genuinely fresh player rejoined at
  // the live edge, without touching the feed walk.
  const [liveSourceNonce, setLiveSourceNonce] = useState(0);

  // Settings > "Buffering" — user-editable forward-buffer window, defaulting
  // to a recommendation derived from the device's RAM (see
  // `deviceRecommendations.ts`). Snapshotted once here: like `resumeFrom`
  // and the other options below, this only applies at player-creation time
  // (the player is never recreated mid-playback — see the class doc
  // comment above).
  const { effectiveForwardBufferSeconds } = usePlaybackSettings();
  const initialForwardBufferSecondsRef = useRef(effectiveForwardBufferSeconds);
  const androidBufferConfigRef = useRef<BufferConfig | undefined>(
    Platform.OS === 'android'
      ? toAndroidBufferConfig(initialForwardBufferSecondsRef.current)
      : undefined,
  );
  // v4.6.3 — the LIVE buffer config: same load-control numbers, the disk
  // cache OFF (a live media playlist served from a cache is a FROZEN
  // broadcast — see `utils/playerBufferConfig.ts`). Built once; `buildSource`
  // swaps it in for live identities only.
  const liveBufferConfigRef = useRef<BufferConfig | undefined>(
    Platform.OS === 'android'
      ? toAndroidBufferConfig(initialForwardBufferSecondsRef.current, true)
      : undefined,
  );

  const { settings: subtitleSettings } = useSubtitleSettings();
  const nativeSubtitlesEnabled = subtitleSettings.renderMode === 'native';
  // Sidecar (native OS) subtitle rendering via react-native-video's
  // `source.textTracks` works on Android always, but NOT with HLS playlists
  // on iOS (AVFoundation limitation — sidecar text tracks are only
  // supported for individual files there, not HLS manifests). Since this
  // app's scraped streams are virtually always HLS, that one
  // platform+format combination falls back to the exact same
  // component-mode rendering path below (Wyzie SRT fetched/parsed and
  // drawn by `SubtitleOverlay`) instead of showing nothing, which is what
  // "native" mode did before this migration (there was never anything
  // embedded to select).
  // v4.3.0 — YouTube now plays through the SAME <Video> source, so
  // native sidecar captions, PiP and quality ladders work here too.
  const useNativeSidecar =
    nativeSubtitlesEnabled &&
    !(Platform.OS === 'ios' && isHls);

  // Online: Wyzie SRT search drives the picker (format=vtt often returns an
  // empty list). Offline: `localSubtitles` skips the network. Cue parse is
  // skipped in native mode — we convert the selected SRT to a local VTT
  // file instead and hand that to RNV (same pattern as the working sample).
  const {
    tracks: wyzieTracks,
    selectedId: wyzieSelectedId,
    selectedTrack: selectedWyzieTrack,
    selectTrack: selectWyzieTrack,
    cueAt,
    loading: loadingWyzieTracks,
    error: wyzieError,
  } = useSubtitles({
    tmdbId: item.id,
    season,
    episode,
    loadCues: !useNativeSidecar,
    defaultLanguage: subtitleSettings.defaultLanguage,
    localTracks: localSubtitles,
    format: 'srt',
    extraTracks: extraSubtitleTracks,
  });

  // The picker list is identical in both render modes.
  const subtitleTrackOptions = wyzieTracks.map((t) => ({
    id: t.id,
    label: `${t.display}${t.isHearingImpaired ? ' (CC)' : ''}`,
  }));
  const subtitlesActive = wyzieSelectedId != null;

  // Stable ids for native sidecar effects — avoid refetch/cancel races when
  // the track object identity changes but the selection did not.
  const selectedWyzieTrackId = selectedWyzieTrack?.id ?? null;
  const selectedWyzieIsLocal =
    selectedWyzieTrack != null && 'localUri' in selectedWyzieTrack;
  const selectedWyzieSourceUri = selectedWyzieTrack
    ? selectedWyzieIsLocal
      ? selectedWyzieTrack.localUri
      : selectedWyzieTrack.url
    : null;

  // Drives the consolidated Settings button's "something's customized"
  // highlight (see `PlayerSettingsDrawer`) now that quality/aspect/speed/
  // subtitles no longer each get their own top-bar icon to flag at a
  // glance.
  const settingsActive =
    playbackRate !== 1 ||
    subtitlesActive ||
    selectedVariantUri != null ||
    aspect !== 'contain';

  // Session-only sync offset (seconds) for the currently selected track.
  // Component mode applies it in cue lookup; native mode rewrites the local
  // VTT sidecar timestamps (see effects below). Reset whenever the selected
  // track changes, since a different track's natural sync is unrelated to
  // whatever offset fixed the previous one.
  const [subtitleOffsetSeconds, setSubtitleOffsetSeconds] = useState(0);
  useEffect(() => {
    setSubtitleOffsetSeconds(0);
  }, [wyzieSelectedId]);

  useEffect(() => {
    if (partyRole !== 'host') return;
    const uri = masterUri;
    if (!uri || !isPartyStreamUri(uri)) return;
    // Headers come from the playing source itself (provider-engine links
    // carry their own Referer/Origin — no server context anymore).
    const sourceHeaders =
      (typeof source === 'object' && source && 'headers' in source
        ? (source.headers ?? {})
        : {}) as Record<string, string>;
    const referer =
      sourceHeaders.Referer ?? sourceHeaders.referer ?? '';
    const origin = sourceHeaders.Origin ?? sourceHeaders.origin ?? '';
    sendParty({
      type: 'source',
      uri: uri.slice(0, PARTY_URI_MAX),
      kind: partySourceKind(uri),
      ...(referer ? { referer: referer.slice(0, PARTY_URI_MAX) } : {}),
      ...(origin ? { origin: origin.slice(0, PARTY_URI_MAX) } : {}),
      ...(activeEngineLinkId
        ? { sourceId: activeEngineLinkId.slice(0, 80) }
        : {}),
    });
    // Host created a room FROM this player: cache the resolved stream for
    // the Room screen's instant re-entry. When the lobby's "Done"
    // navigates to the Room screen it adopts this cached source directly —
    // the user watches their solo player turn into a room with NO reload
    // and NO "Finding stream…" pass. (Local/download URIs are skipped —
    // they only make sense inside this screen's download session.)
    if (
      item &&
      !uri.startsWith('file:') &&
      !/^https?:\/\/(127\.0\.0\.1|localhost)(?::\d+)?\//i.test(uri)
    ) {
      // v4.6.0 — a live channel caches under its OWN identity (the
      // synthetic item's tmdbId-0 movie key would collide and evict the
      // room's correct instant-re-entry entry).
      let cacheContent = partyContentOverride;
      if (!cacheContent && isLiveIdentity && liveChannelId) {
        try {
          cacheContent = partyContentFromChannel({
            id: liveChannelId,
            name: liveChannelField(uri, 'title') ?? title,
            country: liveCountryCode ?? '',
            logo: liveChannelField(uri, 'logo'),
          });
        } catch {
          cacheContent = undefined; // malformed identity — skip this save
        }
      }
      // A live identity with a malformed payload skips the save entirely
      // (a null content is NOT a fallback case — the room's own finish()
      // already cached the correct entry).
      if (cacheContent || (!isLiveIdentity && item)) {
        void saveResolvedSource(
          cacheContent ?? partyContentFromItem(item, season, episode, imdbId),
          activeEngineLinkId ?? 'engine',
          { uri, kind: partySourceKind(uri) },
        );
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partyRole, masterUri]);

  useEffect(() => {
    if (partyRole !== 'host') return;
    if (!selectedWyzieTrack || selectedWyzieIsLocal) {
      sendParty({ type: 'subtitles', subtitles: null });
      return;
    }
    sendParty({
      type: 'subtitles',
      subtitles: {
        url: selectedWyzieTrack.url.slice(0, PARTY_URI_MAX),
        language: selectedWyzieTrack.language,
        display: selectedWyzieTrack.display,
        offsetSeconds: subtitleOffsetSeconds,
      },
    });
  }, [
    partyRole,
    selectedWyzieTrack,
    selectedWyzieIsLocal,
    subtitleOffsetSeconds,
    sendParty,
  ]);

  // Local WebVTT URI for the currently selected native track (converted
  // from Wyzie/offline SRT/VTT). Raw text is kept so sync offset changes can
  // rewrite the sidecar without re-fetching.
  const [nativeRawText, setNativeRawText] = useState<string | null>(null);
  const [nativeVttUri, setNativeVttUri] = useState<string | null>(null);
  const [nativeVttTrackId, setNativeVttTrackId] = useState<string | null>(null);

  useEffect(() => {
    if (!useNativeSidecar || !selectedWyzieTrackId || !selectedWyzieSourceUri) {
      setNativeRawText(null);
      setNativeVttUri(null);
      setNativeVttTrackId(null);
      return;
    }

    const trackId = selectedWyzieTrackId;
    const sourceUri = selectedWyzieSourceUri;
    const isLocal = selectedWyzieIsLocal;
    let cancelled = false;

    void (async () => {
      try {
        const raw = isLocal
          ? await new File(sourceUri).text()
          : await WyzieService.fetchSubtitleText(sourceUri);
        if (cancelled) return;
        setNativeRawText(raw);
        setNativeVttTrackId(trackId);
      } catch {
        if (!cancelled) {
          setNativeRawText(null);
          setNativeVttUri(null);
          setNativeVttTrackId(null);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    useNativeSidecar,
    selectedWyzieTrackId,
    selectedWyzieSourceUri,
    selectedWyzieIsLocal,
  ]);

  // Rewrite the local VTT whenever raw text or sync offset changes so ExoPlayer
  // loads a new sidecar URI (filename includes the offset). Debounce offset
  // bumps so rapid +/- taps coalesce into one setSource.
  useEffect(() => {
    if (
      !useNativeSidecar ||
      !selectedWyzieTrackId ||
      !nativeRawText ||
      nativeVttTrackId !== selectedWyzieTrackId
    ) {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const uri = await writeNativeVttCache(
            selectedWyzieTrackId,
            nativeRawText,
            subtitleOffsetSeconds,
          );
          if (!cancelled) setNativeVttUri(uri);
        } catch {
          if (!cancelled) setNativeVttUri(null);
        }
      })();
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    useNativeSidecar,
    selectedWyzieTrackId,
    nativeRawText,
    nativeVttTrackId,
    subtitleOffsetSeconds,
  ]);

  // Single local VTT sidecar — matches the probe that rendered successfully.
  const sidecarTextTracks = useMemo<TextTracks | undefined>(() => {
    if (!useNativeSidecar || !nativeVttUri || !selectedWyzieTrack) {
      return undefined;
    }
    // Only apply once the cache matches the currently selected track.
    if (nativeVttTrackId !== selectedWyzieTrack.id) return undefined;
    const language = /^[a-z]{2}$/i.test(selectedWyzieTrack.language)
      ? selectedWyzieTrack.language.toLowerCase()
      : 'en';
    return [
      {
        title: selectedWyzieTrack.display,
        language: language as ISO639_1,
        type: TextTrackType.VTT,
        uri: nativeVttUri,
      },
    ];
  }, [useNativeSidecar, nativeVttUri, nativeVttTrackId, selectedWyzieTrack]);

  const selectedTextTrack: SelectedTrack | undefined = useMemo(() => {
    if (!useNativeSidecar) return undefined;
    if (!selectedWyzieTrack || !sidecarTextTracks?.length) {
      return { type: SelectedTrackType.DISABLED };
    }
    return { type: SelectedTrackType.INDEX, value: 0 };
  }, [useNativeSidecar, selectedWyzieTrack, sidecarTextTracks]);

  // -------------------------------------------------------------------------
  // Player state (mirrors what expo-video's `useEvent`/`player.*` used to
  // expose, now derived from react-native-video's declarative props/events).
  // -------------------------------------------------------------------------
  // Guests start following the room's clock from the very first render — a
  // guest joining a room where the host is ALREADY playing must not sit
  // paused on a frozen frame until the next clock change arrives; the clock
  // channel (fanned out at join too, see useWatchParty) drives `paused`.
  // REF-READ: the live clock lives in a context REF now (it left the room
  // STATE so heartbeats stop re-rendering the whole room UI at ~1 Hz).
  const [paused, setPaused] = useState(() => {
    if (partyRole !== 'guest') return false;
    const clock = getRoomClock();
    return clock ? clock.paused : true;
  });
  const pausedRef = useRef(false);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);
  const isPlaying = !paused;
  const [status, setStatus] = useState<PlaybackStatus>('loading');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // v4.4.0 — NATIVE RESOLUTION, NewPipeExtractor-first. A compact YouTube
  // identity is NOT media: before <Video> mounts, resolve it to a real
  // HTTP(S) stream (NewPipe native lane → public API fleet → tokenless
  // battery → one bounded on-device mint tier for bot-walled uploads).
  // The room keeps publishing the identity; only THIS device's playback
  // source changes. Solo player and guest/host clock therefore share one
  // ExoPlayer progress/seek/buffer/end/error path.
  useEffect(() => {
    if (!isYoutubeIdentity || !youtubeVideoId) {
      setYoutubeResolveFailed(false);
      return;
    }
    let cancelled = false;
    setStatus('loading');
    setErrorMessage(null);
    setYoutubeResolveFailed(false);
    setNativeYoutubeStreams([]);
    setNativeYoutubeIndex(0);
    // v4.7.0 — a new videoId re-arms the one-shot fresh re-resolve.
    youtubeReResolvedRef.current = false;
    void resolveYoutubeNativeStreamsWithMint(youtubeVideoId, 8_000)
      .catch(() => [] as NativeYoutubeStream[])
      .then((streams) => {
        if (cancelled) return;
        if (!streams.length) {
          setYoutubeResolveFailed(true);
          setStatus('error');
          setErrorMessage(t('pc.errYoutubeNetwork'));
          onPlaybackFailedRef.current?.(currentTimeRef.current);
          return;
        }
        setNativeYoutubeStreams(streams);
      });
    return () => {
      cancelled = true;
    };
  }, [isYoutubeIdentity, youtubeVideoId, t]);

  // v4.6.0 — LIVE LANE: a channel identity is not media either. Resolve
  // the channel's feeds from the (cached) country index, then mount feed
  // [0]; the failure funnel walks the remaining feeds. A retry nonce lets
  // an exhausted feed list clear the country cache and re-resolve once
  // before the honest error state.
  const liveRetriedRef = useRef(false);
  useEffect(() => {
    liveRetriedRef.current = false;
  }, [liveChannelId]);
  // v4.6.2 — a NEW live channel means a fresh rendition ladder: drop the
  // previous channel's pin (manual or default) and re-arm the 480p-tier
  // initial pick + the pin-grace guard for the new channel.
  useEffect(() => {
    didApplyInitialQualityRef.current = false;
    setSelectedVariantUri(null);
    livePinAtRef.current = 0;
  }, [liveChannelId]);
  useEffect(() => {
    if (!isLiveIdentity || !liveChannelId) {
      setLiveResolveFailed(false);
      return;
    }
    let cancelled = false;
    setStatus('loading');
    setErrorMessage(null);
    setLiveResolveFailed(false);
    setLiveFeeds([]);
    setLiveFeedIndex(0);
    void resolveLiveChannel(liveChannelId, liveCountryCode)
      .catch(() => null)
      .then(async (channel) => {
        if (cancelled) return;
        if (!channel || !channel.feeds.length) {
          setLiveResolveFailed(true);
          setStatus('error');
          setErrorMessage(t('pc.errLiveNetwork'));
          return;
        }
        // v4.6.4 — best-ladder feed start: 54 of the index's 11,467
        // stations list multiple feeds, and 6 of those put their richest
        // ladder on a LATER feed (Bloomberg TV: feed 1 = single 1080p,
        // feed 2 = a 4-rung ladder topping at 2160p). A capped parallel
        // probe reorders ONLY proven multi-rendition ladders to the front;
        // every other station (and any probe failure) keeps playlist
        // order — playback never waits longer than the 2.5s cap, and only
        // for stations that actually carry more than one feed.
        let feeds = channel.feeds;
        if (feeds.length > 1) {
          feeds = await rankLiveFeeds(feeds).catch(() => channel!.feeds);
        }
        if (cancelled) return;
        setLiveFeeds(feeds);
      });
    return () => {
      cancelled = true;
    };
  }, [isLiveIdentity, liveChannelId, liveCountryCode, liveRetryNonce, t]);

  /** True once onLoad fired for the current source (watchdog below). */
  const loadReadyRef = useRef(false);
  const [duration, setDuration] = useState(0);
  // The playhead is REF-driven (see onProgress): `currentTime` state exists
  // only for one-shot seeks (resume / guest join-sync) that must repaint
  // immediately; the 1 Hz progress ticks never touch state anymore. Same
  // for the buffered extent — ProgressTicker computes the buffered bar
  // from these refs on its own tick.
  const [currentTime, setCurrentTime] = useState(0);
  const playableDurationRef = useRef(0);

  // Component mode (or the iOS+HLS native fallback): captions are driven by
  // SubtitleCueTicker, which polls the live playhead REF (see the component
  // for the v2.6.8 frozen-state regression this repairs). The old
  // `cueAt(currentTime - offset)` derivation is retired — `currentTime`
  // state only updates on one-shot seeks now, so it froze mid-playback.

  const controlsHold =
    settingsOpen ||
    episodesOpen ||
    partyOpen ||
    chatOpen ||
    partyIntroOpen ||
    partyLobbyOpen;
  const { visible, show, toggle } = useControlsVisibility(isPlaying, controlsHold);

  // HARDWARE back, level 1: close any open overlay FIRST (settings sheet,
  // episodes drawer, the party/chat drawers, the intro/lobby modals)
  // instead of navigating away under it. Without this, pressing back with
  // a drawer open popped the whole screen while the drawer's state lived
  // on — reopening the player showed a ghost overlay, and the pop-under
  // teardown was part of the crash reported after converting the player
  // into a room. Only when NOTHING is open does the back event fall
  // through to the screen's own handler (PlayerScreen's orientation-aware
  // back / the Room's collapse-or-leave logic).
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (partyLobbyOpen) {
        setPartyLobbyOpen(false);
        return true;
      }
      if (partyIntroOpen) {
        setPartyIntroOpen(false);
        return true;
      }
      if (chatOpen) {
        setChatOpen(false);
        return true;
      }
      if (partyOpen) {
        setPartyOpen(false);
        return true;
      }
      if (settingsOpen) {
        setSettingsOpen(false);
        return true;
      }
      if (episodesOpen) {
        setEpisodesOpen(false);
        return true;
      }
      return false;
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    partyLobbyOpen,
    partyIntroOpen,
    chatOpen,
    partyOpen,
    settingsOpen,
    episodesOpen,
  ]);

  const [secondsRemaining, setSecondsRemaining] = useState(Infinity);
  // Seconds left in the episode — driven by the 1 Hz ref-poll below (see
  // `secondsRemaining`); `Infinity` until the player reports a real
  // duration so the Up Next card never flashes on load.
  const showUpNext =
    autoplayNextEnabled &&
    !!nextEpisodeInfo &&
    !upNextDismissed &&
    !seriesEnded &&
    secondsRemaining <= UP_NEXT_LEAD_SECONDS &&
    secondsRemaining > 0;

  const playNextEpisode = useCallback(() => {
    if (nextEpisodeInfo) {
      // Re-point the show's Continue Watching entry at the next episode
      // *before* handing off, so it never disappears mid-transition (the
      // outgoing PlayerCore's unmount save would otherwise remove it, since
      // it finished this episode at ~100%). See `advancingRef` below.
      advancingRef.current = true;
      advanceEpisode(
        item,
        nextEpisodeInfo.season,
        nextEpisodeInfo.episode.episode_number,
      );
      onSelectEpisode?.(nextEpisodeInfo.season, nextEpisodeInfo.episode);
    }
  }, [nextEpisodeInfo, onSelectEpisode, advanceEpisode, item]);

  // Fires once when the video plays through to its natural end. Just flags
  // that an advance decision is due — the actual decision is made by the
  // effect below, once `nextEpisodeLoading` confirms we actually know
  // whether there's a next episode (see comment on `pendingAdvance` above).
  const onEnd = useCallback(() => {
    if (autoplayNextEnabled) {
      setPendingAdvance(true);
      return;
    }
    if (watchNextEnabled) setPendingWatchNext(true);
  }, [autoplayNextEnabled, watchNextEnabled]);

  const offerWatchNext = useCallback(() => {
    if (recommendation) {
      setPaused(true);
      setShowWatchNext(true);
      return true;
    }
    return false;
  }, [recommendation]);

  // Resolve the pending advance: autoplay straight into the next episode
  // (unless the user already cancelled the Up Next card), or — only once
  // we've definitively confirmed there's nothing left to play — show a
  // brief "caught up" state before backing out to Detail. While
  // `nextEpisodeLoading` is true this intentionally does nothing and waits
  // for the next run once loading settles.
  useEffect(() => {
    if (!pendingAdvance || nextEpisodeLoading) return;
    if (!nextEpisodeInfo && watchNextEnabled && recommendationLoading) return;
    setPendingAdvance(false);
    if (nextEpisodeInfo) {
      if (!upNextDismissed) playNextEpisode();
    } else if (!watchNextEnabled || !offerWatchNext()) {
      setSeriesEnded(true);
    }
  }, [
    pendingAdvance,
    nextEpisodeLoading,
    nextEpisodeInfo,
    upNextDismissed,
    playNextEpisode,
    watchNextEnabled,
    recommendationLoading,
    offerWatchNext,
  ]);

  useEffect(() => {
    if (!pendingWatchNext || recommendationLoading) return;
    setPendingWatchNext(false);
    if (!offerWatchNext()) {
      // No similar title — leave the last frame; controls can come back.
    }
  }, [pendingWatchNext, recommendationLoading, offerWatchNext]);

  // Series finale: hold the "caught up" card briefly, then return to Detail.
  useEffect(() => {
    if (!seriesEnded || !onBack) return;
    const timer = setTimeout(onBack, 2500);
    return () => clearTimeout(timer);
  }, [seriesEnded, onBack]);

  // Mirror the latest one-shot-seek position/duration into refs for safe
  // cleanup reads. (The per-second playhead no longer flows through state —
  // onProgress writes currentTimeRef directly; see onProgress.)
  useEffect(() => {
    // While a USER seek is still being executed natively, incoming
    // progress events lag (they carry the pre-seek position — or 0 while
    // the new range request opens). Overwriting the ref would paint the
    // "seek rewinds to zero" the user reported: the scrubber dropped to
    // 0, stalled, then jumped to the target once the seek completed.
    // onProgress owns this ref while seekInFlightRef is armed.
    if (seekInFlightRef.current == null) currentTimeRef.current = currentTime;
    durationRef.current = duration;
  }, [currentTime, duration]);

  // v2.6.31 — optimistic user seeks. seek()/seekToFraction() arm this
  // with the TARGET position; onProgress keeps the ref pinned there and
  // ignores the stale/zero progress events ExoPlayer still emits while
  // it opens the new range request (direct MP4s) or splices the variant
  // playlist (HLS). The bar stays at the finger position instead of
  // snapping to 0, then tracks normally once playback actually lands.
  const seekInFlightRef = useRef<number | null>(null);
  const seekInFlightUntilRef = useRef(0);

  const armUserSeek = useCallback((target: number) => {
    seekInFlightRef.current = target;
    // Hard stop: if the native seek never completes (dead CDN), the
    // player will fire its own error/failover path; the ticker must not
    // sit on a frozen target forever.
    seekInFlightUntilRef.current = Date.now() + 10_000;
    currentTimeRef.current = target;
    setCurrentTime(target);
  }, []);

  const settleUserSeek = useCallback(
    (incoming: number): boolean => {
      const target = seekInFlightRef.current;
      if (target == null) return false;
      if (Date.now() > seekInFlightUntilRef.current) {
        seekInFlightRef.current = null;
        return false;
      }
      // Landed (either direction) — hand control back to native progress.
      if (Math.abs(incoming - target) <= 2) {
        seekInFlightRef.current = null;
        return false;
      }
      return true; // still in flight: caller must NOT clobber the ref
    },
    [],
  );

  // Fetch HLS variants once per remote PLAYBACK source. Offline playlists
  // (file:// on Android, loopback HTTP on iOS) are already a single
  // downloaded media playlist — fetching them would try the CDN and break
  // airplane mode. `masterUri` may still be a private identity here.
  const isOfflineSource =
    !!playbackUri &&
    (playbackUri.startsWith('file:') ||
      /^https?:\/\/127\.0\.0\.1(?::\d+)?\//i.test(playbackUri) ||
      /^https?:\/\/localhost(?::\d+)?\//i.test(playbackUri));
  const playbackHeaders = useMemo<Record<string, string>>(
    () => ({
      ...((sourceObj?.headers as Record<string, string> | undefined) ?? {}),
      ...(nativeYoutubeStream?.headers ?? {}),
      ...(liveFeed?.referer ? { Referer: liveFeed.referer } : {}),
      ...(liveFeed?.userAgent
        ? { 'User-Agent': liveFeed.userAgent }
        : {}),
    }),
    [sourceObj?.headers, nativeYoutubeStream?.headers, liveFeed],
  );
  // A new stream means the guest's join-sync runs again: re-arm the gate.
  // v4.3.0 — this keys on the RESOLVED URL, not the room identity, so the
  // async YouTube resolution genuinely re-arms the guest clock.
  useEffect(() => {
    guestSyncReadyRef.current = false;
    pendingGuestSeekRef.current = null;
  }, [playbackUri]);
  useEffect(() => {
    if (!isHls || !playbackUri || isOfflineSource) {
      setVariants([]);
      setNativeVariants([]);
      setNativeSingleHeight(0);
      return;
    }
    let cancelled = false;
    // A new source is a new truth: drop the previous feed's native track
    // data before its own onLoad lands (stale multi-heights from feed A
    // used to linger over a single-rendition feed B after a failover).
    setNativeVariants([]);
    setNativeSingleHeight(0);
    fetchHlsVariants(playbackUri, playbackHeaders).then((v) => {
      if (!cancelled) setVariants(v);
    });
    return () => {
      cancelled = true;
    };
  }, [isHls, playbackUri, isOfflineSource, playbackHeaders]);

  // -------------------------------------------------------------------------
  // Source construction. The `source` PROP given to `<Video>` is built once
  // per resolved URL (`initialSource` below); sidecar text tracks arriving
  // go through the imperative `videoRef.current.setSource()` (see the
  // sidecar-apply effect). HLS quality stays on the master URI and is
  // pinned with `selectedVideoTrack` / `maxBitRate` so demuxed AUDIO groups
  // keep working. A YouTube identity NEVER reaches this object: only the
  // HTTP(S) URL returned by `youtubeNative.ts` does.
  // -------------------------------------------------------------------------
  const activeUriRef = useRef<string | null>(playbackUri);
  const activeTextTracksRef = useRef<TextTracks | undefined>(undefined);
  const pendingSeekRef = useRef<number | null>(null);
  // Native sync/offset sidecar reloads call setSource and briefly jump to 0 —
  // freeze the real playhead here so onProgress cannot clobber it.
  const sidecarReloadInFlightRef = useRef(false);
  const sidecarResumeSecRef = useRef<number | null>(null);
  const sidecarWasPlayingRef = useRef(false);

  const buildSource = useCallback(
    (
      uri: string,
      textTracks: TextTracks | undefined,
      stream: NativeYoutubeStream | null = nativeYoutubeStream,
    ): ReactVideoSource => ({
      ...(sourceObj ?? {}),
      uri,
      // v4.6.0 — the live feed's own HLS typing wins over the room's
      // source object (the identity link carried no type).
      type: isLiveIdentity
        ? liveFeed?.hls
          ? 'm3u8'
          : undefined
        : stream
          ? stream.type === 'hls'
            ? 'm3u8'
            : undefined
          : sourceObj?.type,
      headers: {
        ...((sourceObj?.headers as Record<string, string> | undefined) ?? {}),
        ...(stream ? (stream.headers ?? {}) : {}),
        // v4.6.0 — the feed's pinned Referer/UA (from #EXTVLCOPT).
        ...(liveFeed?.referer ? { Referer: liveFeed.referer } : {}),
        ...(liveFeed?.userAgent
          ? { 'User-Agent': liveFeed.userAgent }
          : {}),
      },
      // v4.6.3 — LIVE sources NEVER ride the disk cache (see
      // `liveBufferConfigRef`): a cached live media playlist is a frozen
      // window, and every later open of the channel replays the same stale
      // segments forever. VOD keeps the cache.
      bufferConfig: isLiveIdentity
        ? liveBufferConfigRef.current
        : androidBufferConfigRef.current,
      textTracks,
    }),
    [sourceObj, nativeYoutubeStream, liveFeed, isLiveIdentity],
  );

  // DERIVED, not a frozen state: the YouTube resolver is asynchronous, so
  // the very first render legitimately has NO media URL. Deriving the source
  // means the render that first mounts <Video> already carries the resolved
  // HTTP URL — there is no one-frame `uri: ''` ExoPlayer error.
  const initialSource = useMemo<ReactVideoSource>(
    () =>
      buildSource(
        playbackUri ?? '',
        activeTextTracksRef.current,
        nativeYoutubeStream,
      ),
    [playbackUri, nativeYoutubeStream, buildSource],
  );
  useEffect(() => {
    activeUriRef.current = playbackUri;
  }, [playbackUri]);

  // v4.6.4 — the honest quality list, in truth order: the JS-parsed ladder
  // when it has real choices → the native multi-height fallback → a
  // single-rendition master (still the truth — one quality is one quality)
  // → the synthetic native single entry. A live channel ALWAYS has
  // something honest to show in the quality row; only a genuinely unknown
  // state reaches `[]` (and the drawer then explains that the source
  // decides — see `liveSourceQuality`).
  const effectiveVariants = useMemo(() => {
    if (variants.length > 1) return variants;
    if (nativeVariants.length > 0) return nativeVariants;
    if (variants.length === 1) return variants;
    if (nativeSingleHeight > 0) {
      const h = nativeSingleHeight;
      return [
        {
          uri: `native:${h}`,
          width: Math.round((h * 16) / 9),
          height: h,
          bandwidth: 0,
          label: `${h}p`,
        },
      ];
    }
    return [];
  }, [variants, nativeVariants, nativeSingleHeight]);
  const variantsRef = useRef<Variant[]>([]);
  variantsRef.current = variants;

  // ---------------------------------------------------------------------
  // Engine qualities (the drawer's "from all sources" section): one row
  // per distinct quality from the provider engine, current link marked.
  // ---------------------------------------------------------------------
  const activeEngineOption = useMemo(
    () => engineQualities.find((q) => q.id === activeEngineLinkId) ?? null,
    [engineQualities, activeEngineLinkId],
  );

  const selectedVariant = useMemo(
    () =>
      effectiveVariants.find((v) => v.uri === selectedVariantUri) ?? null,
    [effectiveVariants, selectedVariantUri],
  );

  const selectedVideoTrack = useMemo(() => {
    if (Platform.OS !== 'android' || !isHls) return undefined;
    if (!selectedVariant) {
      return { type: SelectedVideoTrackType.AUTO };
    }
    return {
      type: SelectedVideoTrackType.RESOLUTION,
      value: selectedVariant.height,
    };
  }, [isHls, selectedVariant]);

  const maxBitRate =
    Platform.OS === 'ios' && isHls
      ? selectedVariant?.bandwidth ?? 0
      : undefined;

  // Apply the initial quality once variants land: the persisted preferred
  // quality (`pickInitial`, null for `auto`) applies. v4.6.2 — a LIVE
  // channel applies its OWN default tier (480p, `pickInitialLive`) and
  // stamps the pin time so a quick failure reverts to Auto instead of
  // burying the feed (see the live funnel).
  useEffect(() => {
    if (didApplyInitialQualityRef.current) return;
    if (!variants.length) {
      // No JS-parsed master — still honor a persisted preferred quality by
      // height against the native fallback list.
      const preferred = isLiveIdentity
        ? pickInitialLiveVariant(effectiveVariants)
        : pickInitialVariant(effectiveVariants);
      if (!preferred || effectiveVariants.length <= 1) return;
      didApplyInitialQualityRef.current = true;
      if (isLiveIdentity) livePinAtRef.current = Date.now();
      setSelectedVariantUri(preferred.uri);
      return;
    }
    didApplyInitialQualityRef.current = true;
    const initial = isLiveIdentity
      ? pickInitialLiveVariant(variants)
      : pickInitialVariant(variants);
    if (!initial) return;
    if (isLiveIdentity) livePinAtRef.current = Date.now();
    setSelectedVariantUri(initial.uri);
  }, [
    variants,
    effectiveVariants,
    pickInitialVariant,
    pickInitialLiveVariant,
    isLiveIdentity,
  ]);

  const onSelectQuality = useCallback(
    (variant: Variant | null) => {
      // v4.6.2 — stamp MANUAL live pins too: a quality change on a live
      // channel gets its own recovery window (revert-to-Auto) before the
      // funnel treats the feed as dead. Picking Auto itself needs no guard.
      if (isLiveIdentity && variant) livePinAtRef.current = Date.now();
      setSelectedVariantUri(variant?.uri ?? null);
    },
    [isLiveIdentity],
  );

  const finishSidecarResume = useCallback(() => {
    const resumeAt =
      sidecarResumeSecRef.current ?? pendingSeekRef.current ?? null;
    if (resumeAt != null && resumeAt > 0) {
      seekTo(resumeAt);
      currentTimeRef.current = resumeAt;
      setCurrentTime(resumeAt);
    }
    pendingSeekRef.current = null;
    sidecarResumeSecRef.current = null;
    if (sidecarReloadInFlightRef.current) {
      sidecarReloadInFlightRef.current = false;
      if (sidecarWasPlayingRef.current) {
        setPaused(false);
      }
      sidecarWasPlayingRef.current = false;
    }
  }, [seekTo]);

  // Apply (or clear) the local-VTT sidecar whenever the converted file is
  // ready or the user turns captions Off / changes sync offset. Preserve
  // playhead across setSource so native sync does not jump to 0.
  const lastSidecarKeyRef = useRef<string>('');
  useEffect(() => {
    if (!useNativeSidecar) return;
    const tracks =
      sidecarTextTracks && sidecarTextTracks.length
        ? sidecarTextTracks
        : undefined;
    const key = tracks?.map((t) => t.uri).join('|') ?? '__none__';
    if (key === lastSidecarKeyRef.current) return;
    lastSidecarKeyRef.current = key;
    activeTextTracksRef.current = tracks;
    const uri = activeUriRef.current;
    if (!uri) return;

    let cancelled = false;
    void (async () => {
      let resumeAt = currentTimeRef.current;
      // getCurrentPosition/setSource can throw "Video Component is not
      // mounted" if the video unmounted between the await and the call
      // (room teardown mid sidecar reload). Snapshot the ref FIRST and
      // re-check it after every await — a native call on a gone view is
      // part of the leave/end teardown crash.
      const video = videoRef.current;
      try {
        const pos = await video?.getCurrentPosition?.();
        if (typeof pos === 'number' && Number.isFinite(pos) && pos > 0) {
          resumeAt = pos;
        }
      } catch {
        // Keep currentTimeRef snapshot.
      }
      if (cancelled || !videoRef.current) return;

      // Mid-playback reload (sync offset / track swap) — freeze playhead.
      // First attach near 0 leaves resumeFrom / pendingSeek alone.
      if (resumeAt > 1) {
        sidecarReloadInFlightRef.current = true;
        sidecarResumeSecRef.current = resumeAt;
        sidecarWasPlayingRef.current = !pausedRef.current;
        pendingSeekRef.current = resumeAt;
        currentTimeRef.current = resumeAt;
        setCurrentTime(resumeAt);
        setPaused(true);
      }

      try {
        videoRef.current?.setSource(buildSource(uri, tracks));
      } catch {
        // Video unmounted mid-reload — nothing left to swap.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [useNativeSidecar, sidecarTextTracks, buildSource]);

  const onLoad = useCallback(
    (e: OnLoadData) => {
      setStatus('ready');
      loadReadyRef.current = true;
      // v2.6.45: media parsed — arm the mid-stream stall watchdog (the
      // black-screen-forever-at-0:00-with-duration-showing class).
      armStallWatchdog();
      setDuration(e.duration);
      if (
        Platform.OS === 'android' &&
        isHls &&
        variantsRef.current.length <= 1 &&
        Array.isArray(e.videoTracks)
      ) {
        const native = (e.videoTracks as { height?: number; width?: number }[])
          .map((t) => t.height)
          .filter((h): h is number => typeof h === 'number' && h > 0)
          .sort((a, b) => b - a);
        const unique = [...new Set(native)];
        if (unique.length > 1) {
          setNativeVariants(
            unique.map((height) => {
              const width = Math.round((height * 16) / 9);
              return {
                uri: `native:${height}`,
                width,
                height,
                bandwidth: 0,
                label: `${height}p`,
              };
            }),
          );
        }
      }
      // v4.6.4 — the honest single quality (see `nativeSingleHeight`):
      // when no ladder parsed, the rendition the NATIVE player is decoding
      // is the feed's one and only quality. ExoPlayer's videoTracks are the
      // exact truth on Android; the frame size (`naturalSize`) covers iOS,
      // where the tracks list is not reported. Only meaningful while the
      // JS ladder is unknown — once `variants` lands with real choices the
      // priority chain in `effectiveVariants` ignores this.
      if (isHls && variantsRef.current.length <= 1) {
        let single = 0;
        if (
          Platform.OS === 'android' &&
          Array.isArray(e.videoTracks)
        ) {
          const heights = (e.videoTracks as { height?: number }[])
            .map((track) => track.height)
            .filter(
              (h): h is number => typeof h === 'number' && h > 0,
            );
          single = heights.length ? Math.max(...heights) : 0;
        }
        if (!single) {
          const frame = (e as { naturalSize?: { height?: number } }).naturalSize;
          single = frame?.height && frame.height > 0 ? frame.height : 0;
        }
        if (single > 0) setNativeSingleHeight(single);
      }
      if (
        sidecarReloadInFlightRef.current ||
        pendingSeekRef.current != null
      ) {
        finishSidecarResume();
      } else if (
        // v4.6.0 — a live broadcast has no meaningful resume point:
        // everyone (re)joins at the live edge, never at a stale clock
        // position from the DVR window.
        !isLiveIdentity &&
        !didResumeRef.current &&
        resumeFrom != null &&
        resumeFrom > 0
      ) {
        didResumeRef.current = true;
        // v4.7.2 — THE STALE-TARGET CLAMP (the «بيوصل الفيديو لكن ما
        // يبدأ» report). A resume target at/past the loaded tail is a
        // foreign clock — another episode's position that survived a
        // content switch (the room's parked-at-0 clock used to be
        // clobbered by the outgoing player's heartbeats) or a finished
        // Continue-Watching row. Seeking there lands past EOF: the media
        // loads, the first frame shows, and the playhead never moves.
        // Within 5 s of the tail: clamp to the tail (an honest near-end
        // resume). Entirely past it (> 5 s over): a foreign target —
        // start over from the beginning.
        const tail = Math.max(0, (e.duration ?? 0) - 5);
        const target =
          resumeFrom > (e.duration ?? 0) + 5 ? 0 : Math.min(resumeFrom, tail);
        if (target > 0) seekTo(target);
      }
    },
    [resumeFrom, finishSidecarResume, isHls, seekTo, isLiveIdentity],
  );

  const onError = useCallback(
    (e: OnVideoErrorData) => {
      setStatus('error');
      if (isLocalDownload) {
        setErrorMessage(t('pc.errLocalDecode'));
        return;
      }
      // v2.6.28: map the ExoPlayer codes users actually hit to human
      // sentences. The raw `errorString` ("ExoPlaybackException:
      // ERROR_CODE_IO_BAD_HTTP_STATUS") is developer noise — it was
      // dumped straight into the error card (reported) and helps
      // nobody. The raw string stays as the last-resort fallback.
      const raw =
        e.error?.localizedDescription ||
        e.error?.errorString ||
        e.error?.error ||
        '';
      let message: string;
      if (
        /ERROR_CODE_IO_(BAD_HTTP_STATUS|FORBIDDEN|NOT_FOUND|CLEARTEXT_NOT_PERMITTED|INVALID_HTTP_CONTENT_TYPE)/i.test(
          raw,
        ) ||
        /\b(?:403|404|410|451)\b/.test(raw)
      ) {
        message = t('pc.errLinkGone');
      } else if (
        /ERROR_CODE_IO_|ERROR_CODE_TIMEOUT|SocketTimeout|UnknownHost|NetworkError/i.test(
          raw,
        )
      ) {
        message = t('pc.errNetwork');
      } else if (/ERROR_CODE_(DECODER|PARSING|DRM|AUDIO_TRACK|VIDEO_TRACK)/i.test(raw)) {
        message = t('pc.errFormat');
      } else {
        message = raw || t('pc.errLoadSource');
      }
      setErrorMessage(message);
      // First try another native resolver lane for the SAME videoId;
      // only when those are exhausted let the screen walk to another
      // upload/provider.
      playbackFailureHandlerRef.current(
        currentTimeRef.current,
        raw || 'native-error',
      );
    },
    [isLocalDownload, t],
  );

  // v2.6.24 start watchdog: some CDN links stall silently — ExoPlayer
  // neither errors nor loads, the spinner just spins (the reported
  // "player is ready but playback is delayed" symptom). If no onLoad
  // arrives within 8s of a fresh REMOTE source, treat the link as
  // failed and walk to the next one. The pre-flight probe already
  // favours links that answer HTTP — this catches the ones that pass
  // HTTP but hang at the player level. (was 12s in v2.6.24: with the
  // probe now a race and solves parallel, waiting 12s on a dead link
  // was the single biggest chunk of the reported "slow to start".)
  const startWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    // v4.3.0 — use the RESOLVED media URL. A private YouTube identity is
    // not mounted into <Video>, so it must not start this 8s clock.
    const uri = playbackUri;
    loadReadyRef.current = false;
    if (startWatchdogRef.current) clearTimeout(startWatchdogRef.current);
    startWatchdogRef.current = null;
    if (!uri || isLocalDownload || !onPlaybackFailedRef.current) return;
    if (!/^https?:\/\//i.test(uri)) return;
    startWatchdogRef.current = setTimeout(() => {
      if (!loadReadyRef.current) {
        playbackFailureHandlerRef.current(currentTimeRef.current, 'start-timeout');
      }
    }, 8_000);
    return () => {
      if (startWatchdogRef.current) clearTimeout(startWatchdogRef.current);
      startWatchdogRef.current = null;
    };
  }, [playbackUri, isLocalDownload]);

  // v2.6.45 mid-stream stall watchdog — the SECOND field failure class
  // the start watchdog cannot see: onLoad FIRED (duration parsed, the
  // scrubber shows 41:15) but the media stream then delivers no bytes —
  // the CDN throttles or silently drops the transfer, ExoPlayer renders
  // a black surface, emits no error, and the playhead never advances.
  // The user's ليل screenshot: black player, 0:00 / 41:15, no spinner,
  // no error — forever. If we ARE supposed to be playing and the
  // playhead has not moved for STALL_GRACE_SEC after onLoad, the link
  // is a player-level corpse: fail over like any other error instead of
  // freezing on a black screen.
  //
  // v3.8.2 — LAW 4, the continuous-rebuffer terminal: a player that is
  // BUFFERING is not stalled (the v2.6.45 law — a slow network must not
  // be punished as a dead link), so a trickle-thin path used to freeze
  // the playhead at 0:00 FOREVER with nothing ever bounding the rebuffer
  // itself («حتى لو العمل اشتغل ما بينتقدم»). After
  // REBUFFER_TERMINAL_SEC of CONTINUOUS rebuffer with ZERO playhead
  // movement the watchdog now reports the failure — PlayerScreen's
  // same-link reconnect law answers it with a fresh player (fresh TCP
  // connections: exactly what a black-holed transfer needs), and only a
  // re-stall walks to the next source. An advancing playhead or a
  // buffering end resets the clock — ordinary mid-episode rebuffers
  // are the network's normal breathing and stay unpunished.
  const stallWatchdogRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stallRef = useRef({ armed: false, since: 0, lastPos: -1, rebuffer: 0 });
  const STALL_GRACE_SEC = 12;
  useEffect(() => {
    const uri = playbackUri;
    stallRef.current = { armed: false, since: 0, lastPos: -1, rebuffer: 0 };
    if (stallWatchdogRef.current) clearInterval(stallWatchdogRef.current);
    stallWatchdogRef.current = null;
    if (!uri || isLocalDownload || !onPlaybackFailedRef.current) return;
    if (!/^https?:\/\//i.test(uri)) return;
    // Watchdog arms on onLoad (see onLoad handler below) — the stall
    // clock starts only once the media actually parsed.
    stallWatchdogRef.current = setInterval(() => {
      const s = stallRef.current;
      if (!s.armed) return;
      if (pausedRef.current) return; // user-paused: no stall is a fault
      // A user seek holds the playhead pinned at its target until the
      // native seek completes (settleUserSeek) — a frozen ref here is a
      // seek in flight, not a stalled stream. Seek-liveness has its own
      // 10s fuse; do not double-guess it here.
      if (seekInFlightRef.current != null) {
        s.since = 0;
        s.rebuffer = 0;
        return;
      }
      if (sidecarReloadInFlightRef.current) {
        // Sidecar-subtitle reload: playhead intentionally parked at the
        // resume origin while the new source mounts.
        s.since = 0;
        s.rebuffer = 0;
        return;
      }
      const pos = currentTimeRef.current;
      if (s.lastPos !== pos) {
        // Media flowed — both clocks breathe again.
        s.lastPos = pos;
        s.since = 0;
        s.rebuffer = 0;
        return;
      }
      if (bufferingRef.current) {
        // Genuine rebuffer (ExoPlayer told us via onBuffer): the network
        // is slow, not dead — the v2.6.45 grace reset stays. But the
        // v3.8.2 terminal bounds the TRICKLE case: a rebuffer that never
        // ends over a playhead that never moved.
        s.since = 0;
        s.rebuffer += 1;
        if (rebufferTerminal(false, s.rebuffer)) {
          s.armed = false;
          if (stallWatchdogRef.current) clearInterval(stallWatchdogRef.current);
          playbackFailureHandlerRef.current(currentTimeRef.current, 'rebuffer-terminal');
        }
        return;
      }
      s.rebuffer = 0;
      s.since += 1;
      if (s.since >= STALL_GRACE_SEC) {
        s.armed = false;
        if (stallWatchdogRef.current) clearInterval(stallWatchdogRef.current);
        playbackFailureHandlerRef.current(currentTimeRef.current, 'stall');
      }
    }, 1_000);
    return () => {
      if (stallWatchdogRef.current) clearInterval(stallWatchdogRef.current);
      stallWatchdogRef.current = null;
    };
  }, [playbackUri, isLocalDownload]);
  /** Fired on the FIRST onLoad of a remote source: arms the mid-stream
   *  stall watchdog (see the effect above). */
  const armStallWatchdog = useCallback((): void => {
    if (stallWatchdogRef.current) {
      stallRef.current = { armed: true, since: 0, lastPos: -1, rebuffer: 0 };
    }
  }, []);

  const disarmStallWatchdog = useCallback((): void => {
    stallRef.current.armed = false;
    if (stallWatchdogRef.current) clearInterval(stallWatchdogRef.current);
    stallWatchdogRef.current = null;
  }, []);

  // v4.3.0 — ONE failure funnel. A dead public proxy / expired direct URL
  // is first swapped for another native resolver lane for the SAME videoId
  // (preserving the live playhead and the room clock). Only an exhausted
  // resolver list falls through to the screen's upload/provider walk.
  playbackFailureHandlerRef.current = (seconds, reason) => {
    void reason;
    // v4.6.1 — the LIVE funnel is SELF-CONTAINED and TERMINAL: walk the
    // channel's remaining feeds (remembering each corpse so the next
    // resolve orders it last), re-resolve ONCE with cleared caches, then
    // settle into the honest error state. It NEVER falls through to
    // onPlaybackFailed — the screen-level provider walk is meaningless
    // for a channel identity (there are no other providers), and the
    // room's re-resolution loop is exactly the reported «بيعمل بحث بلا
    // جدوى» (resolve → same feeds → fail → resolve…).
    if (isLiveIdentity) {
      // v4.6.2 — PIN GRACE: the failure rode a recent rendition pin (the
      // 480p default at mount, or the user's manual quality pick). The
      // feed itself was fine before the pin — cheap IPTV ladders misalign
      // their lower rungs, and ExoPlayer can land on a behind-window or
      // dead variant there (the «ينعاد البث من البداية وبعدها بيفشل»
      // report). Before ANY corpse-marking or feed-walking: drop the pin
      // back to Auto (the master ABR that mounts cleanly) and remount the
      // SAME feed — a fresh ExoPlayer rejoins at the live edge. If Auto
      // then fails too, the walk below answers honestly.
      if (
        liveFeed &&
        livePinAtRef.current &&
        Date.now() - livePinAtRef.current < LIVE_PIN_GRACE_MS
      ) {
        livePinAtRef.current = 0;
        disarmStallWatchdog();
        loadReadyRef.current = false;
        didResumeRef.current = true; // live: nothing to resume
        setErrorMessage(null);
        setStatus('loading');
        setSelectedVariantUri(null); // back to the master ABR ladder
        setLiveSourceNonce((n) => n + 1); // fresh player, same feed
        return;
      }
      if (liveFeed) {
        reportLiveFeedFailure(liveFeed.url);
        const remaining = liveFeeds.slice(liveFeedIndex + 1);
        if (remaining.length) {
          disarmStallWatchdog();
          loadReadyRef.current = false;
          didResumeRef.current = true; // live: nothing to resume
          setErrorMessage(null);
          setStatus('loading');
          setLiveFeedIndex(liveFeedIndex + 1);
          return;
        }
      }
      if (!liveRetriedRef.current) {
        liveRetriedRef.current = true;
        disarmStallWatchdog();
        loadReadyRef.current = false;
        setErrorMessage(null);
        setStatus('loading');
        const bump = () => setLiveRetryNonce((n) => n + 1);
        // Both indexes — the channel may live only in the global one.
        void clearCountryCache(liveCountryCode ?? 'zz')
          .catch(() => {})
          .then(() => clearGlobalCache())
          .catch(() => {})
          .then(bump);
        return;
      }
      // Exhausted: every feed failed on this device and a fresh index
      // changed nothing. The honest answer is the error card — not
      // another silent round of the same search.
      setErrorMessage(t('pc.errLiveNetwork'));
      setStatus('error');
      return;
    }
    const current = nativeYoutubeStream;
    if (youtubeVideoId && current) {
      const remaining = nativeYoutubeStreams.filter(
        (candidate) => candidate.url !== current.url,
      );
      // Keep the module-level cache in step, but trust THIS player's own
      // candidate list for the next URL (another screen may share the cache).
      reportYoutubeNativeStreamFailure(youtubeVideoId, current.url);
      if (remaining.length) {
        disarmStallWatchdog();
        loadReadyRef.current = false;
        pendingSeekRef.current = seconds > 1 ? seconds : null;
        didResumeRef.current = true;
        setErrorMessage(null);
        setStatus('loading');
        setNativeYoutubeStreams(remaining);
        setNativeYoutubeIndex(0);
        return;
      }
    }
    // v4.7.0 — ONE FRESH RE-RESOLVE before despair (the room screenshot:
    // «انتهت صلاحية رابط البث أو رفض المزوّد الوصول» minutes after the
    // pick). The burned list was raced under the OLD network conditions;
    // clearing the module cache and racing the lanes once more answers
    // with a fresh, currently-valid URL instead of walking the whole
    // upload list (and re-walking it again in the room). One shot per
    // videoId; a second exhaustion falls through honestly.
    if (youtubeVideoId && !youtubeReResolvedRef.current) {
      youtubeReResolvedRef.current = true;
      const forVideoId = youtubeVideoId;
      disarmStallWatchdog();
      loadReadyRef.current = false;
      pendingSeekRef.current = seconds > 1 ? seconds : null;
      didResumeRef.current = true;
      setErrorMessage(null);
      setStatus('loading');
      clearYoutubeNativeCache();
      void resolveYoutubeNativeStreamsWithMint(forVideoId, 8_000)
        .catch(() => [] as NativeYoutubeStream[])
        .then((streams) => {
          // The pick changed while the lanes raced — don't land stale
          // streams on the new player.
          if (youtubeVideoIdRef.current !== forVideoId) return;
          if (streams.length) {
            setYoutubeResolveFailed(false);
            setNativeYoutubeStreams(streams);
            setNativeYoutubeIndex(0);
            return;
          }
          setYoutubeResolveFailed(true);
          setStatus('error');
          setErrorMessage(t('pc.errYoutubeNetwork'));
          onPlaybackFailedRef.current?.(currentTimeRef.current);
        });
      return;
    }
    onPlaybackFailedRef.current?.(seconds);
  };

  const onProgress = useCallback(
    (e: OnProgressData) => {
      // REF ONLY — no setState here. Every progress event used to
      // re-render this whole component (drawers, overlays, controls…) at
      // 1 Hz for the entire session; the scrubber/time readout is now
      // isolated in PlayerControls' ProgressTicker, which polls
      // `currentTimeRef` on its own interval while the controls are
      // visible. `playableDuration` (the buffered bar) updates the same
      // ref-backed way. This was the core of the reported "heavy touch /
      // laggy controls" while playing.
      currentTimeRef.current = e.currentTime;
      playableDurationRef.current = e.playableDuration;
      // v2.6.31: a user seek is still executing natively — incoming
      // progress carries the stale pre-seek position (or 0 while the
      // range request opens). Keep the playhead pinned at the target;
      // settleUserSeek hands control back once playback lands there.
      if (settleUserSeek(e.currentTime)) {
        currentTimeRef.current = seekInFlightRef.current ?? e.currentTime;
        return;
      }
      if (sidecarReloadInFlightRef.current) {
        const resumeAt = sidecarResumeSecRef.current;
        // Backup seek if onLoad missed and we're still at the reload origin.
        if (resumeAt != null && resumeAt > 1 && e.currentTime < 1) {
          seekTo(resumeAt);
          return;
        }
        if (resumeAt != null && Math.abs(e.currentTime - resumeAt) < 1.5) {
          finishSidecarResume();
          return;
        }
        // Keep scrubber frozen at the resume target while reloading.
        return;
      }
      if (
        !guestSyncReadyRef.current &&
        partyRole === 'guest' &&
        e.currentTime > 0
      ) {
        guestSyncReadyRef.current = true;
        const pending = pendingGuestSeekRef.current;
        pendingGuestSeekRef.current = null;
        if (pending != null && Math.abs(e.currentTime - pending) > 1.5) {
          // v4.7.2 — the join-sync target obeys the same stale-target
          // clamp as the mount-time resume: a room clock left over from
          // ANOTHER video must never seek this one past its end.
          const dur = durationRef.current;
          const target =
            dur > 0 ? Math.min(pending, Math.max(0, dur - 2)) : pending;
          seekTo(target);
          currentTimeRef.current = target;
          return;
        }
      }
    },
    [finishSidecarResume, partyRole, settleUserSeek, seekTo],
  );

  // ------------------------------------------------- PiP-native transport
  // The PiP window's own transport (the play/pause RemoteAction on the
  // floating window) and its close X drive ExoPlayer NATIVELY through
  // setPausedModifier — the `paused` PROP is never told, so JS desyncs
  // from the native player. Every symptom of that split has been
  // reported or sits one tap away: after closing a solo PiP the
  // transport renders a PAUSE icon over an actually-paused video (the
  // first tap "re-pauses" into a no-op, the second resumes — the
  // reported broken post-PiP state); the ROOM player (playInBackground)
  // was skipped by the library's close-pause entirely — the reported
  // "closed the PiP from the room and the audio kept playing with no
  // window"; and a host pausing from the PiP window freezes their
  // heartbeat position while still reporting "playing", so the next 10 s
  // bigMove clock write yanks every guest backward. The native patch
  // below (patches/react-native-video) makes PiP DISMISSAL always pause;
  // this layer mirrors the native truth into JS (and, for a host, into
  // the room clock) from the playback-state events.
  const pipDismissedPauseRef = useRef(false);
  const pipExitedAtRef = useRef<number | null>(null);
  const pipPauseConfirmRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pipCloseCheckRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A PiP-DISMISSAL exit is in flight (the room screen is popping): the
  // final LIVE clock hand-off has been made (or there was nothing live to
  // hand over) — any heartbeat fired from here on would publish this
  // now-paused player's frozen position over the hand-off and park the
  // whole room, the exact outcome the dismissal must NOT produce.
  const pipDismissalRef = useRef(false);

  const clearPipTimers = useCallback(() => {
    if (pipPauseConfirmRef.current) {
      clearTimeout(pipPauseConfirmRef.current);
      pipPauseConfirmRef.current = null;
    }
    if (pipCloseCheckRef.current) {
      clearTimeout(pipCloseCheckRef.current);
      pipCloseCheckRef.current = null;
    }
  }, []);

  // v4.7.3 — THE HONEST FOCUS-LOSS MIRROR (the frozen-at-0:00 class,
  // «بيوصل الفيديو بس ما بيبدأ» / «السيك بار بيضل صفر بكل شي»). A native
  // pause under a playing JS state desyncs the two truths: react-native-
  // video parks ExoPlayer on AUDIOFOCUS_LOSS (another app steals the
  // audio) while the JS `paused` stays false — the transport renders
  // the PAUSE icon over a frozen first frame, the buffer bar grows
  // (ExoPlayer buffers while parked), no spinner, no error, forever.
  // The focus event arms a ~3 s confirm; AUDIOFOCUS_LOSS_TRANSIENT
  // arrives as the same `false` but does NOT pause natively, so the
  // confirm expires ONLY if the native player is genuinely parked
  // (not playing, not rebuffering). A focus gain or a resumed isPlaying
  // cancels it. Expiry mirrors the native truth into JS — setPaused
  // (true) — so the transport honestly shows PLAY and the user's tap
  // re-requests focus; with the v4.7.3 native patch a denied request
  // can never silently swallow the play again.
  const nativePlayingRef = useRef(false);
  const focusPauseConfirmRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const clearFocusConfirm = useCallback(() => {
    if (focusPauseConfirmRef.current) {
      clearTimeout(focusPauseConfirmRef.current);
      focusPauseConfirmRef.current = null;
    }
  }, []);
  const onAudioFocusChanged = useCallback(
    (e: OnAudioFocusChangedData) => {
      if (e.hasAudioFocus) {
        clearFocusConfirm();
        return;
      }
      // Only OUR OWN "playing" player can be stolen out from under
      // us — a user-paused player and a PiP session (its own mirror)
      // are left to their own paths.
      if (pausedRef.current || pipActiveRef.current) return;
      if (focusPauseConfirmRef.current != null) return;
      focusPauseConfirmRef.current = setTimeout(() => {
        focusPauseConfirmRef.current = null;
        if (pausedRef.current || pipActiveRef.current) return;
        // A transient dip that kept playing is not a loss; a rebuffer
        // belongs to the stall watchdog, not the focus.
        if (nativePlayingRef.current || bufferingRef.current) return;
        setPaused(true);
      }, 3_000);
    },
    [clearFocusConfirm],
  );

  /** Mirror a native PiP pause into JS.
   *
   *  DISMISSAL (the window's X) in a ROOM is the BACK BUTTON's TEMPORARY
   *  EXIT, not a pause: the user is closing their own floating window, not
   *  stopping the broadcast — the members still watching did nothing wrong
   *  ("اغلاقي لل pip يكون على حساب نفسي فقط"). The room screen pops via
   *  `onPipDismissalExit` exactly like a back-press: a HOST hands the room
   *  one final LIVE clock on the way out (RoomScreen's callback — the
   *  away-host extrapolation then keeps the broadcast advancing for the
   *  guests until the host returns, one tap on the session bar / Rooms
   *  card rejoins them at the live moment); a GUEST simply steps out (their
   *  player never owned the clock). NO pause signal is ever sent — the
   *  room's playback state belongs to the EXPLICIT controls only (the
   *  in-app buttons, and the PiP window's own play/pause RemoteAction via
   *  the `dismissed=false` path below).
   *
   *  DISMISSAL in the SOLO player (no callback) stays a local pause — the
   *  user-approved behavior: come back to the player, tap resume. */
  const syncPipNativePause = useCallback(
    (dismissed: boolean) => {
      if (dismissed) pipDismissedPauseRef.current = true;
      setPaused(true);
      if (dismissed && onPipDismissalExit) {
        // Silence the host heartbeat from this instant (see pipDismissalRef)
        // and take the back-button exit: live hand-off + pop.
        pipDismissalRef.current = true;
        onPipDismissalExit();
        return;
      }
      if (livePartyRoleRef.current === 'host' && livePartyRoomRef.current) {
        // Only a live broadcast has anything to park (never the lobby).
        if (getRoomClock()) {
          sendParty({ type: 'pause', positionSeconds: currentTimeRef.current });
        }
      }
    },
    [sendParty, getRoomClock, onPipDismissalExit],
  );

  /** Mirror a native PiP play (the window's play button) into JS; a HOST
   *  resumes the room with it, so the mini window's transport becomes a
   *  real room control instead of a local-only desync. */
  const syncPipNativePlay = useCallback(() => {
    setPaused(false);
    if (livePartyRoleRef.current === 'host' && livePartyRoomRef.current) {
      if (getRoomClock()) {
        sendParty({ type: 'play', positionSeconds: currentTimeRef.current });
      }
    }
  }, [sendParty, getRoomClock]);

  const onPipStatusChanged = useCallback(
    (e: OnPictureInPictureStatusChangedData) => {
      setPipActive(e.isActive);
      if (e.isActive) {
        pipExitedAtRef.current = null;
        return;
      }
      // PiP exited one of two ways: EXPANDED back into the app (the
      // activity resumes almost immediately) or DISMISSED via the
      // window's X (the activity stays backgrounded and — with the
      // patch — ExoPlayer pauses natively). Tell them apart a beat
      // later: an expand flips AppState to 'active' within a few
      // hundred ms; a dismissal leaves it in the background. The native
      // pause event (onPlaybackStateChanged below) usually lands first;
      // this deferred check is the belt-and-suspenders fallback (iOS
      // emits no playback-state event from AVKit's close).
      pipExitedAtRef.current = Date.now();
      if (pipCloseCheckRef.current) clearTimeout(pipCloseCheckRef.current);
      pipCloseCheckRef.current = setTimeout(() => {
        pipCloseCheckRef.current = null;
        if (pipExitedAtRef.current == null) return;
        // An expand already resumed the app — close the gate so no late
        // buffering event can borrow it.
        if (AppState.currentState === 'active') {
          pipExitedAtRef.current = null;
          return;
        }
        pipExitedAtRef.current = null;
        clearPipTimers();
        syncPipNativePause(true);
      }, 800);
    },
    [syncPipNativePause, clearPipTimers],
  );

  const onPlaybackStateChanged = useCallback(
    (e: OnPlaybackStateChangedData) => {
      nativePlayingRef.current = !!e.isPlaying;
      if (!e.isPlaying) {
        // While the PiP window is UP, a pause needs a ~2.5 s confirm: a
        // buffering dip also emits isPlaying=false but recovers on its
        // own, and parking the whole room over a hiccup would freeze
        // everyone for nothing. The window's own button icon (native)
        // flips instantly either way — the delay only defers our JS and
        // room bookkeeping.
        if (pipActiveRef.current && pipPauseConfirmRef.current == null) {
          pipPauseConfirmRef.current = setTimeout(() => {
            pipPauseConfirmRef.current = null;
            syncPipNativePause(false);
          }, 2500);
        }
        // PiP DISMISSAL: the patched library pauses on close and this
        // event fires while the app is still backgrounded, right after
        // the exit callback above armed the gate. A buffering dip can't
        // reach this window (dips happen in the foreground PiP session,
        // where the AppState check below fails).
        const exitedAt = pipExitedAtRef.current;
        if (
          exitedAt != null &&
          Date.now() - exitedAt < 3000 &&
          AppState.currentState !== 'active'
        ) {
          pipExitedAtRef.current = null;
          clearPipTimers();
          syncPipNativePause(true);
        }
        return;
      }
      // Playing again: cancel any pending pause-confirm (it was a
      // buffering dip after all), close the dismissal gate (an expand
      // keeps playing), and mirror a PiP-window PLAY button into JS and
      // the room.
      if (pipPauseConfirmRef.current) {
        clearTimeout(pipPauseConfirmRef.current);
        pipPauseConfirmRef.current = null;
      }
      // v4.7.3 — playback really advancing also disarms the focus-loss
      // confirm (the dip was transient and never parked the player).
      clearFocusConfirm();
      if (pipExitedAtRef.current != null) pipExitedAtRef.current = null;
      if (pipActiveRef.current) syncPipNativePlay();
    },
    [syncPipNativePause, syncPipNativePlay, clearPipTimers, clearFocusConfirm],
  );

  // The PiP sync timers must never fire into an unmounted player (the
  // user can leave the screen while a confirm/close check is pending).
  useEffect(() => clearPipTimers, [clearPipTimers]);

  // v4.7.3 — the focus-loss confirm is under the same law.
  useEffect(() => clearFocusConfirm, [clearFocusConfirm]);

  // Returning to the app lifts the PiP-dismissal hold: the next room
  // clock write rejoins a dismissed GUEST to the live position (or parks
  // them with a paused room) instead of leaving their device silent
  // forever.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') pipDismissedPauseRef.current = false;
    });
    return () => sub.remove();
  }, []);

  // Persist continue-watching progress. Reads ONLY from refs.
  const saveProgress = useCallback(() => {
    // v4.7.0 — the 1 Hz interval drives this; a throw inside it used to
    // kill the app (no boundary existed). The continue-watching row is
    // best-effort storage — it must never be fatal.
    try {
      if (isLiveIdentity) return;
      const pos = currentTimeRef.current;
      const dur = durationRef.current;
      if (pos < 5) return;
      const savedItem =
        isYoutubeIdentity && masterUri
          ? (youtubeContinueItem(item, masterUri, title) ?? item)
          : item;
      upsert({
        item: savedItem,
        position: pos,
        duration: dur,
        season,
        episode,
      });
    } catch {
      // A storage hiccup on one tick — the next tick retries.
    }
  }, [upsert, item, season, episode, isYoutubeIdentity, isLiveIdentity, masterUri, title]);

  // ------------------------------------------------ v4.7.0 slow-source honesty
  // The buffer bar shows the truth of what the CDN delivers; a server that
  // persistently fills the cushion slower than playback consumes it gets
  // called out with a one-tap switch to another server — the user stops
  // blaming their network (or the app) for a throttled source.
  const [slowSource, setSlowSource] = useState(false);
  const slowSourceRef = useRef(false);
  const applySlowSource = useCallback((next: boolean) => {
    if (slowSourceRef.current === next) return;
    slowSourceRef.current = next;
    setSlowSource(next);
  }, []);
  const fillRateRef = useRef<{ ema: number; samples: number; prev: number }>({
    ema: 1,
    samples: 0,
    prev: -1,
  });
  const slowSourceDismissedAtRef = useRef(0);
  const isLiveIdentityRef = useRef(isLiveIdentity);
  isLiveIdentityRef.current = isLiveIdentity;
  // A new stream is a new truth — restart the measurement and re-arm the chip.
  useEffect(() => {
    fillRateRef.current = { ema: 1, samples: 0, prev: -1 };
    applySlowSource(false);
  }, [playbackUri, applySlowSource]);
  /** The best link of the first OTHER server (the chip's switch target). */
  const slowSourceAlt = useMemo(
    () => engineServers.find((g) => !g.active)?.best ?? null,
    [engineServers],
  );
  const dismissSlowSource = useCallback(() => {
    slowSourceDismissedAtRef.current = Date.now();
    applySlowSource(false);
  }, [applySlowSource]);
  const switchFromSlowSource = useCallback(() => {
    if (slowSourceAlt && onSelectEngineQuality) {
      // handleSelectEngineQuality reads the live playhead itself — the
      // swap resumes at the same second.
      handleSelectEngineQuality(slowSourceAlt);
    }
    dismissSlowSource();
  }, [
    slowSourceAlt,
    onSelectEngineQuality,
    handleSelectEngineQuality,
    dismissSlowSource,
  ]);

  useEffect(() => {
    const timer = setInterval(() => {
      const dur = durationRef.current;
      const remaining =
        dur > 0 ? dur - currentTimeRef.current : Infinity;
      // Continue-watching: save every 5 s of progress (ref-based, like
      // the old state effect — see `lastSavedRef`).
      if (
        currentTimeRef.current - lastSavedRef.current >= 5
      ) {
        lastSavedRef.current = currentTimeRef.current;
        saveProgress();
      }
      // v3.9.1 — the playhead mirror: the parent (PlayerScreen) keeps
      // its own ref of the live position so a source/quality swap from
      // ANY surface (sheet, drawer, chips) can resume at the same spot.
      onPlayheadRef.current?.(currentTimeRef.current);
      // v4.7.0 — SLOW-SOURCE HONESTY (the «لا يتم التحميل للأمام» report):
      // measure how many seconds of media the CDN delivered in the last
      // tick while actually playing. A persistently starving fill rate
      // (< 1.05× playback, ≥ 20 samples, away from the stream's end) is
      // the source throttling — not the network, not the player — and
      // the app says so with a one-tap switch instead of staying silent.
      const fill = fillRateRef.current;
      const playable = playableDurationRef.current;
      if (
        !pausedRef.current &&
        !isLiveIdentityRef.current &&
        !isLocalDownload &&
        activeUriRef.current &&
        dur > 0 &&
        playable > 0 &&
        playable < dur - 30 &&
        fill.prev >= 0 &&
        playable >= fill.prev
      ) {
        const rate = playable - fill.prev;
        fill.ema = fill.samples === 0 ? rate : fill.ema * 0.8 + rate * 0.2;
        fill.samples += 1;
        if (fill.samples >= 20) {
          if (fill.ema < 1.05 && !slowSourceRef.current) {
            if (Date.now() - slowSourceDismissedAtRef.current > 60_000) {
              applySlowSource(true);
            }
          } else if (fill.ema > 1.15 && slowSourceRef.current) {
            applySlowSource(false);
          }
        }
      }
      fill.prev = playable;
      setSecondsRemaining((prev) =>
        Math.abs(prev - remaining) > 0.75 ? remaining : prev,
      );
    }, 1000);
    return () => clearInterval(timer);
  }, [saveProgress]);


  // REF-POLLED progress side effects (the isolation price of removing the
  // per-second setCurrentTime): continue-watching saves every ≥5 s and the
  // Up Next arm/countdown used to piggyback on the state tick. One 1 Hz
  // interval reads the refs and drives a tiny `secondsRemaining` state —
  // it only re-renders meaningfully inside the Up Next window (the state
  // stays Infinity-constant otherwise, so React bails out).

  useEffect(() => {
    return () => {
      // Skip the "episode finished" save when we're mid-handoff to the next
      // episode — `playNextEpisode` already re-pointed the Continue
      // Watching entry at the new episode, and this call's ratio>0.95
      // removal would otherwise immediately delete it again (same
      // per-show dedupe key).
      if (advancingRef.current) return;
      saveProgress();
    };
  }, [saveProgress]);

  // NATIVE TEARDOWN HARDENING (the leave/end crash): pause ExoPlayer
  // BEFORE the <Video> view is destroyed. Every room leave/end path pops
  // this screen while playback is actively running — react-native-video's
  // Android teardown (player.release racing its own progress/buffer
  // handlers on internal threads) is exactly the window where the native
  // crash fired. An explicit imperative pause first stops the playback
  // pipelines' churn so the release lands on a quiet player. The try/catch
  // guards the "component not mounted" edge (a teardown already in flight).
  useEffect(() => {
    return () => {
      try {
        videoRef.current?.pause();
      } catch {
        // Already tearing down — nothing left to pause.
      }
      // A player that is going away cannot be buffering anymore. Clear
      // the member flag on unmount: a member who steps out of the room UI
      // mid-buffer would otherwise leave a ghost `buffering: true` on their
      // member entry (their player is unmounted — nobody else ever clears
      // it), and the host's waiting-for-guests auto-pause would park the
      // WHOLE room waiting for someone who left. Same rule as the host
      // step-out: one member's absence must never pause the others'
      // broadcast. Guarded on the live room so leave/end (context already
      // tearing the room down) and a dead room never fire a stray write.
      if (livePartyRoleRef.current && livePartyRoomRef.current) {
        sendParty({ type: 'buffering', buffering: false });
      }
    };
    // Run once per mount; the ref read inside is always the live player.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const togglePlay = useCallback(() => {
    if (partyRole === 'guest') {
      // Guests don't own the room clock — they ask the host, whose next
      // clock write comes back to every device in the room. Only members
      // the host GRANTED control may ask.
      if (!partyCanControl) {
        show();
        return;
      }
      sendParty({
        type: 'control',
        action: pausedRef.current ? 'play' : 'pause',
        positionSeconds: currentTimeRef.current,
      });
      show();
      return;
    }
    setPaused((p) => {
      const next = !p;
      if (partyRole === 'host') {
        sendParty({
          type: next ? 'pause' : 'play',
          positionSeconds: currentTimeRef.current,
        });
      }
      return next;
    });
    show();
  }, [show, partyRole, sendParty]);

  const seekBy = useCallback(
    (seconds: number) => {
      const next = Math.max(0, currentTimeRef.current + seconds);
      if (partyRole === 'guest') {
        if (!partyCanControl) {
          show();
          return;
        }
        sendParty({ type: 'control', action: 'seek', positionSeconds: next });
        seekTo(next);
        armUserSeek(next);
        show();
        return;
      }
      seekTo(next);
      armUserSeek(next);
      if (partyRole === 'host') {
        sendParty({ type: 'seek', positionSeconds: next });
      }
      show();
    },
    [show, partyRole, partyCanControl, sendParty, armUserSeek, seekTo],
  );

  const seekToFraction = useCallback(
    (value: number) => {
      if (duration > 0) {
        const next = value * duration;
        if (partyRole === 'guest') {
          if (!partyCanControl) {
            show();
            return;
          }
          sendParty({ type: 'control', action: 'seek', positionSeconds: next });
          seekTo(next);
          armUserSeek(next);
          return;
        }
        seekTo(next);
        armUserSeek(next);
        if (partyRole === 'host') {
          sendParty({ type: 'seek', positionSeconds: next });
        }
      }
    },
    [duration, partyRole, sendParty, armUserSeek, seekTo],
  );

  useEffect(() => {
    if (partyRole !== 'host') return;
    const beat = () => {
      // A PiP-DISMISSAL exit is in flight (the room screen is popping and
      // the live clock hand-off has been published): a beat fired now
      // would overwrite that hand-off with this paused player's frozen
      // position — parking every guest over a window the user closed on
      // themselves alone.
      if (pipDismissalRef.current) return;
      sendParty({
        type: 'heartbeat',
        positionSeconds: currentTimeRef.current,
        paused: pausedRef.current,
      });
    };
    const id = setInterval(beat, 2000);
    // While this screen is UNFOCUSED (the host backed out of the room /
    // opened another app — the player is still mounted and playing), the
    // 2s interval above still fires, but Android throttles background-JS
    // timers and the first beats after the transition can be delayed past
    // FirebasePartyClient's 12s "host went quiet" extrapolation trigger,
    // making guests see the room clock stall needlessly. Fire one beat on
    // every focus loss/regain so lastPlayerSignalAt is always fresh
    // across the navigation transition.
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'active') beat();
    });
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, [partyRole, sendParty]);

  useEffect(() => {
    return subscribeParty((msg) => {
      if (msg.type === 'clock' && partyRole === 'guest') {
        // A DISMISSED PiP holds this device silent while the app stays in
        // the background: without the hold, the next clock write would
        // auto-resume a player whose window the user explicitly closed —
        // the ghost audio all over again. Lifted on app return (the
        // AppState effect above); the first clock write after that
        // rejoins them to the live position.
        if (pipDismissedPauseRef.current) return;
        // Follow the host's play/pause AND position. `predictedHostTime`
        // extrapolates a running clock, so both the "host pressed play" and
        // "host pressed pause" states land here with a fresh target.
        setPaused(msg.clock.paused);
        // v4.6.0 — a LIVE broadcast syncs play/pause only: every device
        // sits at its own live edge (feeds differ by seconds of latency
        // and some carry no DVR window at all), so position seeks would
        // yank guests around for no shared benefit.
        if (isLiveIdentity) return;
        // v4.7.0 — SERVER timeline: the clock's updatedAt is the database's
        // time; "now" is this device's time CONVERTED through the measured
        // skew, so a phone with a drifted clock follows the same second the
        // host's phone follows.
        const target = predictedHostTime(
          msg.clock,
          Date.now() + getServerSkewMs(),
        );
        // Not ready yet — keep the target fresh; onProgress applies it once.
        if (!guestSyncReadyRef.current) {
          pendingGuestSeekRef.current = target;
          return;
        }
        if (Math.abs(currentTimeRef.current - target) > 1.5) {
          // v4.7.2 — clamp the follow target to the loaded media: a
          // stale room clock (left over from longer content) must never
          // yank this player past its own end — the seek would land past
          // EOF and the video would never actually start.
          const dur = durationRef.current;
          const seekTarget =
            dur > 0 ? Math.min(target, Math.max(0, dur - 2)) : target;
          seekTo(seekTarget);
          currentTimeRef.current = seekTarget;
        }
      }
      if (msg.type === 'control' && partyRole === 'host') {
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
          // v4.7.0 — THE CONTROL-SEEK CLOBBER FIX (the «لو انا والضيف
          // نتحكم بنفس الوقت» honesty question): the old path called bare
          // `seekTo` and echoed the position, but `currentTimeRef` still
          // held the PRE-seek playhead until the next progress event — so
          // the host's very next 2 s heartbeat published that STALE
          // position and yanked every guest backward, then the echo pulled
          // them forward again. Arming the seek exactly like a LOCAL user
          // seek (optimistic target + stale-progress immunity) keeps the
          // heartbeat, the echo and the playhead on one number.
          const target = Math.max(0, msg.positionSeconds);
          seekTo(target);
          armUserSeek(target);
          sendParty({ type: 'seek', positionSeconds: target });
        }
      }
    });
  }, [
    subscribeParty,
    partyRole,
    sendParty,
    seekTo,
    isLiveIdentity,
    getServerSkewMs,
    armUserSeek,
  ]);

  useEffect(() => {
    if (partyRole !== 'host' || !partyRoom) return;
    const waiting = partyRoom.members.some(
      (m) => m.buffering && m.id !== partyMemberId,
    );
    if (waiting && !pausedRef.current) {
      waitingForGuestsRef.current = true;
      setPaused(true);
      sendParty({ type: 'pause', positionSeconds: currentTimeRef.current });
    } else if (!waiting && waitingForGuestsRef.current) {
      waitingForGuestsRef.current = false;
      // Auto-resume only when the host can see it: a player must never be
      // flipped back to playing while the app is in the background (PiP
      // dismissed / home-swiped) — remote state churn (a guest's buffering
      // flag clearing) would otherwise restart the audio with no window
      // at all. During PiP the mini window IS the host's screen, so the
      // resume is welcome there.
      if (AppState.currentState === 'active' || pipActiveRef.current) {
        setPaused(false);
        sendParty({ type: 'play', positionSeconds: currentTimeRef.current });
      }
    }
  }, [partyRole, partyRoom, partyMemberId, sendParty]);

  // v2.6.45: ExoPlayer reports genuine rebuffering through onBuffer —
  // a frozen playhead DURING isBuffering is a slow network, not a dead
  // link (the stall watchdog must not fail over mid-rebuffer). The ref
  // is written here and read by the watchdog's interval tick.
  const bufferingRef = useRef(false);
  const onBuffer = useCallback(
    (e: { isBuffering?: boolean }) => {
      bufferingRef.current = !!e.isBuffering;
      if (!partyRole) return;
      // v4.7.2 — a PAUSED player never starves the room. The host's
      // waiting-for-guests auto-pause parks the whole room whenever any
      // guest flags `buffering`, but a guest whose player was paused
      // mid-preparation never emits the buffer-end event that would
      // clear the flag (the native pipeline goes idle with the flag
      // still set) — the room then DEADLOCKS: the host waits for the
      // guest, the guest waits for the room. A pause-time buffer event
      // reports itself cleared.
      if (pausedRef.current && e.isBuffering) {
        sendParty({ type: 'buffering', buffering: false });
        return;
      }
      sendParty({ type: 'buffering', buffering: !!e.isBuffering });
    },
    [partyRole, sendParty],
  );

  useEffect(() => {
    if (chatOpen) {
      setChatToast(null);
      prevChatLen.current = partyChat.length;
      return;
    }
    if (partyChat.length <= prevChatLen.current) {
      prevChatLen.current = partyChat.length;
      return;
    }
    prevChatLen.current = partyChat.length;
    const line = partyChat[partyChat.length - 1];
    if (!line) return;
    setChatToast(line);
    const id = setTimeout(() => setChatToast(null), 4000);
    return () => clearTimeout(id);
  }, [partyChat, chatOpen]);

  const enqueueReaction = useCallback((from: string, emoji: string) => {
    if (!isPartyReaction(emoji)) return;
    setReactions((prev) => appendFloatingReaction(prev, { from, emoji }));
  }, []);

  const expireReaction = useCallback((id: string) => {
    setReactions((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const sendReaction = useCallback(
    (emoji: string) => {
      if (!isPartyReaction(emoji)) return;
      sendParty({ type: 'reaction', emoji });
      enqueueReaction(partyDisplayName, emoji);
      show();
    },
    [enqueueReaction, partyDisplayName, sendParty, show],
  );

  useEffect(() => {
    if (!partyRoom) {
      setReactions([]);
      return;
    }
    return subscribeParty((msg) => {
      if (msg.type === 'reaction') enqueueReaction(msg.from, msg.emoji);
    });
  }, [enqueueReaction, partyRoom, subscribeParty]);

  // On Android TV, `TVEventHandler`'s raw remote-event feed and the native
  // focus engine's own "click the focused view" handling both react to the
  // same physical Select/D-pad press. With this hook always listening, a
  // Select press on a row inside one of the drawers below (episode list,
  // settings menu/submenu) gets consumed here as a global "toggle controls"
  // instead of reaching that row's own onPress — so the row visibly focuses
  // but never actually selects. Suspend every handler here while any of
  // those overlays are open so their own Focusable rows own
  // Select/Left/Right/Up/Down uncontested. The Up Next card and the
  // series-end state get the same treatment for the same reason.
  // True only when an overlay is ACTUALLY rendered. `showWatchNext` alone
  // isn't enough — without `recommendation` the Watch Next card can't draw,
  // and suppressing the tap catcher with nothing covering the player would
  // leave it dead to touch.
  const overlayRendered =
    settingsOpen ||
    episodesOpen ||
    partyOpen ||
    chatOpen ||
    partyIntroOpen ||
    partyLobbyOpen ||
    showUpNext ||
    seriesEnded ||
    (showWatchNext && !!recommendation);

  // Note: the scrub PREVIEW (freezing the readout at the finger position
  // while dragging) is LOCAL to PlayerControls' ProgressTicker now; this
  // component's `displayTime` is only the one-shot seek paint (resume /
  // guest join-sync) that must reach the controls immediately.
  const displayTime = currentTime;
  // Buffered bar source for PlayerControls: computed from the REF on each
  // (now rare) render — the per-second updates flow through
  // playableDurationRef and are read by ProgressTicker's own tick.
  const bufferedRefValue =
    duration > 0 && playableDurationRef.current > 0
      ? playableDurationRef.current / duration
      : 0;

  return (
    <Box
      className="flex-1 bg-black overflow-hidden"
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        setBoxSize((prev) =>
          prev.width === width && prev.height === height
            ? prev
            : { width, height },
        );
        // Self-heal a stuck PiP flag: the PiP window is a small overlay
        // (well under half the screen). If we believe we're in PiP but the
        // player box is back at (near-)full size, the exit callback was
        // missed — without this fix every overlay (controls, tap catcher,
        // drawers) stays hidden and the player feels dead to touch.
        if (pipActive) {
          const screen = Dimensions.get('screen');
          if (width > screen.width * 0.7 || height > screen.height * 0.7) {
            setPipActive(false);
          }
        }
      }}
    >
      <StatusBar hidden={!compact} />
      {isFocused &&
        boxSize.width > 0 &&
        (!isYoutubeIdentity || (!!nativeYoutubeStream && !youtubeResolveFailed)) &&
        (!isLiveIdentity || (!!liveFeed && !liveResolveFailed)) && (
        <Video
          // v4.3.0 — the key changes when the resolver swaps to another
          // real media URL, so ExoPlayer is genuinely remounted with a
          // fresh connection instead of reusing a dead source.
          // v4.6.2 — the live quality revert bumps `liveSourceNonce` on
          // the SAME feed (same URL, fresh player rejoined at the live
          // edge) — see the pin-grace branch of the live funnel.
          key={`${playbackUri ?? 'native-source'}${
            liveSourceNonce ? `#r${liveSourceNonce}` : ''
          }`}
          ref={videoRef}
          source={initialSource}
          // Sizing: FILL THE PARENT, never JS-measured pixels. A measured
          // `width/height` style made the surface lag the window by a frame
          // or two whenever the orientation flipped — the video rendered at
          // stale dimensions inside the already-rotated parent, which the
          // user saw as the picture briefly "breaking" (squashed, offset,
          // then snapping correct) on every portrait↔fullscreen toggle.
          // `absoluteFill` tracks the parent natively: the parent Box is
          // `flex-1` (full screen solo, the small 16:9 box in the room), so
          // the surface resizes in the SAME frame the parent does. The
          // first `onLayout` still gates mounting on `boxSize.width > 0`
          // so the Video never mounts before the parent has a real size.
          style={StyleSheet.absoluteFill}
          controls={false}
          resizeMode={toResizeMode(aspect)}
          pointerEvents="none"
          paused={paused}
          // In a watch party the stream is the source of truth for the
          // room: keep playing when the app goes to the background so the
          // host's clock never pauses and guests see no stall or jump on
          // return. (Solo playback still pauses as usual.)
          playInBackground={!!partyRoom}
          rate={playbackRate}
          volume={videoVolume}
          // 1000ms, not 500: every progress event re-renders this whole
          // component (scrubber + times + progress save). 1 Hz is plenty
          // for a smooth-feeling scrubber and halves the render churn that
          // made controls feel laggy on lower-end devices.
          progressUpdateInterval={1000}
          preferredForwardBufferDuration={
            Platform.OS === 'ios'
              ? initialForwardBufferSecondsRef.current
              : undefined
          }
          selectedTextTrack={selectedTextTrack}
          subtitleStyle={{
            // PiP window is tiny — force a small caption size so native
            // SubtitleView doesn't dominate the mini player (Android).
            fontSize: pipActive
              ? Math.min(PIP_SUBTITLE_FONT_SIZE, subtitleSettings.fontSize)
              : subtitleSettings.fontSize,
            // RNV sets SubtitleView to GONE when opacity === 0. App-caption
            // "background opacity" of 0% must not hide native cues. iOS only
            // honors 0/1 — always fully visible there.
            opacity:
              Platform.OS === 'ios'
                ? 1
                : Math.min(
                    1,
                    Math.max(0.2, subtitleSettings.backgroundOpacity || 1),
                  ),
            // Lift cues above the control bar when it's visible; hug the
            // bottom edge in PiP where there are no controls. Compact
            // (room box) uses scaled-down paddings.
            paddingBottom: pipActive
              ? 8
              : Platform.OS === 'android'
                ? visible
                  ? compact
                    ? 48
                    : 96
                  : compact
                    ? 16
                    : 40
                : visible
                  ? compact
                    ? 40
                    : 72
                  : compact
                    ? 12
                    : 24,
            // Cover/fill crop the video frame — keep captions on the player
            // bounds instead (requires the ExoPlayerView patch).
            subtitlesFollowVideo: aspect === 'contain',
          }}
          enterPictureInPictureOnLeave
          onLoadStart={() => setStatus('loading')}
          onLoad={onLoad}
          onAudioTracks={onAudioTracks}
          selectedAudioTrack={
            selectedAudioIndex != null
              ? { type: SelectedTrackType.INDEX, value: selectedAudioIndex }
              : undefined
          }
          selectedVideoTrack={selectedVideoTrack}
          maxBitRate={maxBitRate}
          onError={onError}
          onEnd={onEnd}
          onProgress={onProgress}
          onBuffer={onBuffer}
          onAudioFocusChanged={onAudioFocusChanged}
          onPictureInPictureStatusChanged={onPipStatusChanged}
          onPlaybackStateChanged={onPlaybackStateChanged}
        />
      )}

      {status === 'loading' && (
        <Center style={StyleSheet.absoluteFill} pointerEvents="none">
          <Spinner size="large" color="#E50914" />
        </Center>
      )}

      {status === 'error' && (
        <Center
          style={StyleSheet.absoluteFill}
          className="px-8"
          pointerEvents="none"
        >
          <Text className="text-center text-foreground" bold>
            {t('pc.errUnable')}
          </Text>
          <Text size="sm" className="mt-2 text-center text-muted-foreground">
            {errorMessage ?? t('pc.errLoadSource')}
          </Text>
        </Center>
      )}

      {/* v4.7.0 — the honest slow-source chip. Shown only while the video
          is actually playing (ready), no PiP, no controls/overlay open —
          a quiet, one-tap verdict on a throttled server. With another
          server available the tap switches; without one it dismisses for
          a minute (the truth was told; there is nothing to switch to). */}
      {slowSource &&
        status === 'ready' &&
        !pipActive &&
        !visible &&
        !overlayRendered && (
          <Pressable
            onPress={
              slowSourceAlt && onSelectEngineQuality
                ? switchFromSlowSource
                : dismissSlowSource
            }
            accessibilityRole="button"
            accessibilityLabel={t('pc.slowSource')}
            style={{
              position: 'absolute',
              top: compact ? 8 : 14,
              alignSelf: 'center',
              maxWidth: '88%',
              borderRadius: 999,
              backgroundColor: 'rgba(229, 9, 20, 0.88)',
              paddingHorizontal: 12,
              paddingVertical: 6,
            }}
          >
            <Text size="xs" bold className="text-center text-white">
              {t('pc.slowSource')}
              {slowSourceAlt && onSelectEngineQuality
                ? ` · ${t('pc.slowSourceSwitch')}`
                : ''}
            </Text>
          </Pressable>
        )}

      {/*
        SubtitleOverlay stays mounted even while `pipActive` so Android's
        activity-level PiP renders our SRT captions inside the mini window.
        NOTE: on iOS the AVKit PiP window shows only the video surface, so
        RN overlays like this cannot appear there. Fixing that would require
        burning subtitles into the stream (out of scope).

        Component-mode cues now flow through SubtitleCueTicker: it polls
        the live playhead REF on its own interval (the ProgressTicker
        isolation pattern) so cue switches repaint ONLY this layer. The
        old `cueAt(currentTime-state)` read a playhead state that froze
        mid-playback after the v2.6.8 per-second-setState removal — that
        was the reported "subtitles don't show on the players".
      */}
      {!useNativeSidecar && (
        <SubtitleCueTicker
          timeRef={currentTimeRef}
          cueAt={cueAt}
          offsetSeconds={subtitleOffsetSeconds}
          controlsVisible={visible}
          compact={compact}
          pipActive={pipActive}
        />
      )}

      {!pipActive && seriesEnded && <SeriesEndOverlay />}

      {!pipActive && !seriesEnded && showWatchNext && recommendation && (
        <WatchNextOverlay
          item={recommendation}
          onPlay={() => onPlayRecommendation?.(recommendation)}
          onClose={() => setShowWatchNext(false)}
        />
      )}

      {!pipActive && !seriesEnded && showUpNext && nextEpisodeInfo && (
        <UpNextOverlay
          season={nextEpisodeInfo.season}
          episode={nextEpisodeInfo.episode}
          secondsRemaining={secondsRemaining}
          onPlayNow={playNextEpisode}
          onCancel={() => setUpNextDismissed(true)}
        />
      )}

      {!pipActive &&
        !seriesEnded &&
        !(showWatchNext && recommendation) &&
        !showUpNext &&
        (visible ? (
          <PlayerControls
            title={title}
            subtitle={subtitle}
            playing={isPlaying}
            currentTime={displayTime}
            duration={duration}
            buffered={bufferedRefValue}
            // v4.6.0 — live TV: no seek bar, no ±10s, no duration readout
            // (the broadcast is a live edge, not a timeline).
            isLive={isLiveIdentity}
            // ISOLATED PROGRESS (the "laggy controls while playing" fix):
            // ProgressTicker polls this ref at 1 Hz and re-renders only
            // itself — this whole component no longer re-renders on every
            // progress tick. Scrub preview state lives inside the ticker.
            timeRef={currentTimeRef}
            onOverlayPress={toggle}
            onBack={onBack}
            onTogglePlay={togglePlay}
            onSeekBy={seekBy}
            onScrub={() => {
              show();
            }}
            onScrubEnd={(v) => {
              seekToFraction(v);
            }}
            onOpenEpisodes={
              isTVShow && onSelectEpisode
                ? () => {
                    setEpisodesOpen(true);
                    show();
                  }
                : undefined
            }
            onOpenSettings={() => {
              setSettingsOpen(true);
              show();
            }}
            settingsActive={settingsActive}
            volume={volume}
            onVolumeChange={setVolume}
            brightness={brightness}
            onBrightnessChange={
              brightness != null ? handleBrightnessChange : undefined
            }
            onEnterPip={pipSupported ? enterPip : undefined}
            compact={compact}
            fullscreen={fullscreen}
            onToggleFullscreen={onToggleFullscreen}
            partyName={partyRoom?.name}
            partyLocked={partyRole === 'guest' && !partyCanControl}
            onOpenParty={
              partyEnabled
                ? () => {
                    if (partyRoom) setPartyOpen(true);
                    else setPartyIntroOpen(true);
                    show();
                  }
                : undefined
            }
            onOpenChat={
              partyRoom
                ? () => {
                    setChatOpen(true);
                    show();
                  }
                : undefined
            }
            onSelectReaction={partyRoom ? sendReaction : undefined}
          />
        ) : overlayRendered ? null : (
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={show}
            focusable
            hasTVPreferredFocus
          />
        ))}

      <PlayerSettingsDrawer
        visible={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        sheet={compact}
        engineQualities={engineQualities}
        engineServers={engineServers}
        activeEngineLinkId={activeEngineLinkId}
        onSelectEngineQuality={
          onSelectEngineQuality ? handleSelectEngineQuality : undefined
        }
        activeEngineLabel={activeEngineOption?.label ?? null}
        audioTracks={audioTracks.map((t, i) => ({
          index: t.index ?? i,
          label:
            t.title ||
            t.language ||
            `Track ${(t.index ?? i) + 1}`,
        }))}
        selectedAudioIndex={selectedAudioIndex}
        onSelectAudio={setSelectedAudioIndex}
        variants={effectiveVariants}
        liveSourceQuality={isLiveIdentity && effectiveVariants.length <= 1}
        selectedVariantUri={selectedVariantUri}
        onSelectQuality={onSelectQuality}
        partyMode={!!partyRoom}
        aspect={aspect}
        onSelectAspect={setAspect}
        playbackRate={playbackRate}
        onSelectSpeed={setPlaybackRate}
        subtitleTracks={subtitleTrackOptions}
        selectedSubtitleId={wyzieSelectedId}
        subtitlesLoading={loadingWyzieTracks}
        subtitlesError={wyzieError}
        onSelectSubtitle={selectWyzieTrack}
        subtitleOffsetSeconds={subtitleOffsetSeconds}
        onChangeSubtitleOffset={setSubtitleOffsetSeconds}
      />

      {isTVShow && onSelectEpisode && (
        <PlayerEpisodeDrawer
          visible={episodesOpen}
          sheet={compact}
          item={item}
          currentSeason={season}
          currentEpisode={episode}
          onSelect={(s, ep) => {
            setEpisodesOpen(false);
            onSelectEpisode(s, ep);
          }}
          onClose={() => setEpisodesOpen(false)}
        />
      )}

      {partyRoom && partyRole && !pipActive && (
        <PlayerReactionOverlay items={reactions} onExpire={expireReaction} />
      )}

      {/* Chat toasts belong to the standalone fullscreen player; in the
          compact room box the live chat sits right below the player, so a
          toast would just duplicate the latest line over the video. */}
      {partyRoom && partyRole && !pipActive && !compact && (
        <PlayerChatToast
          line={
            joinNotice
              ? { from: joinNotice, text: 'joined' }
              : chatToast
          }
          onOpen={() => setChatOpen(true)}
        />
      )}

      {partyRoom && partyRole && (
        <>
          <PlayerPartyDrawer
            visible={partyOpen}
            room={partyRoom}
            role={partyRole}
            onLeave={() => {
              setPartyOpen(false);
              setChatOpen(false);
              setReactions([]);
              if (onLeaveParty) {
                onLeaveParty();
                return;
              }
              // Fallback path (no screen-level handler): navigate FIRST,
              // settle the room in the background — same crash-avoiding
              // order as the Room screen's leave/end.
              onBack?.();
              void leaveRoom().catch(() => {});
            }}
            onClose={() => setPartyOpen(false)}
          />
          <PlayerChatDrawer
            visible={chatOpen}
            chat={partyChat}
            onSend={(text) => sendParty({ type: 'chat', text })}
            onClose={() => setChatOpen(false)}
          />
        </>
      )}
      <WatchPartyIntroModal
        visible={partyIntroOpen}
        presentation="overlay"
        onContinue={() => {
          setPartyIntroOpen(false);
          setPartyLobbyOpen(true);
        }}
        onDismiss={() => setPartyIntroOpen(false)}
      />
      <PartyLobbyModal
        visible={partyLobbyOpen}
        presentation="overlay"
        content={
          partyLobbyOpen
            ? // v4.5.0 — a direct-source (YouTube tab) player's lobby
              // carries the VIDEO as the room content, not the synthetic
              // tmdbId-0 item.
              (partyContentOverride ??
                partyContentFromItem(item, season, episode, imdbId))
            : null
        }
        clock={{
          positionSeconds: currentTimeRef.current,
          paused: pausedRef.current,
          updatedAt: Date.now(),
        }}
        onPlayTogether={() => {
          setPartyLobbyOpen(false);
          if (onEnterRoom) {
            // The player BECOMES the room: navigate to the real vertical
            // Room screen (player + chat below). The room was created with
            // this content and clock, and the Room screen's resolved-source
            // cache resumes the SAME stream instantly — the user never
            // sees a reload, just their solo player turning into a room.
            onEnterRoom();
            return;
          }
          setPartyOpen(true);
        }}
        onClose={() => setPartyLobbyOpen(false)}
      />
    </Box>
  );
};

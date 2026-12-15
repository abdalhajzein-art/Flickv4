import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BackHandler,
  Keyboard,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
} from 'react-native';
import { ArrowLeft, VideoOff } from 'lucide-react-native';
import { useKeepAwake } from 'expo-keep-awake';
import { NavigationBar } from 'expo-navigation-bar';
import type { ReactVideoSource } from 'react-native-video';
import { Box } from '@/components/ui/box';
import { Center } from '@/components/ui/center';
import { HStack } from '@/components/ui/hstack';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import {
  Toast,
  ToastDescription,
  ToastTitle,
  useToast,
} from '@/components/ui/toast';
import { PlayerCore, type EngineQualityOption, type EngineServerGroup } from '@/src/components/player/PlayerCore';
import { youtubeProvider } from '@/src/providers/arabic/youtube';
import {
  SourcePickerSheet,
  type SourcePick,
} from '@/src/components/SourcePickerSheet';
import { SourceDiagnostics } from '@/src/components/SourceDiagnostics';
import { useProviderLinks, providerLinkId } from '@/src/hooks/useProviderLinks';
import {
  probeFirstHealthy,
  probeLinkDetailed,
  markLinkDead,
} from '@/src/providers/linkHealth';
import {
  RECONNECT_CAP,
  blindPickDue,
  burnPlan,
  reconnectDecision,
} from '@/src/providers/failover';
import {
  getPinnedSource,
  pinPreferredOrder,
  pinSource,
  shouldHoldForPinnedSource,
} from '@/src/providers/sourceMemory';
import {
  linkHeaders,
  type ExtractorLink,
  type TmdbMeta,
} from '@/src/providers/types';
import { qualityLabel } from '@/src/providers/quality';
import { orderForStart } from '@/src/providers/registry';
import { providerDisplayName } from '@/src/providers/strategy';
import { useLanguage, getLanguage } from '@/src/i18n';
import { useDownloads } from '@/src/hooks/useDownloads';
import { TMDBService } from '@/src/services/TMDBService';
import type { StreamflixSubtitle } from '@/src/services/StreamflixService';
import {
  getReleaseDate,
  getTitle,
  isMovie,
  type Episode,
  type MediaItem,
} from '@/src/types';
import { resolveFirstAiredEpisode } from '@/src/hooks/useWatchNextRecommendation';
import type { RootStackScreenProps } from '@/src/navigation/types';
import { useWatchParty } from '@/src/hooks/useWatchParty';
import {
  PARTY_URI_MAX,
  isPartyStreamUri,
  partySourceKind,
  type PartyContent,
} from '@/src/party/protocol';
import { saveResolvedSource } from '@/src/party/roomSourceCache';
import {
  mediaItemFromPartyContent,
  partyContentFromChannel,
  partyContentFromItem,
  partyContentFromYoutube,
} from '@/src/party/content';
import { restoreOrientationThen } from '@/src/utils/orientation';
import { isYoutubeIdentityUri } from '@/src/utils/youtubeVideoId';
import { useFullscreenOrientation } from '@/src/hooks/useFullscreenOrientation';

export const PlayerScreen = ({
  route,
  navigation,
}: RootStackScreenProps<'Player'>) => {
  const { tt } = useLanguage();
  // v3.9.1 — the START-LOW law's language axis: the engine's own
  // starting order prefers the user's language exactly like sortLinks.
  const startOrderLang: 'ar' | 'en' = getLanguage() === 'ar' ? 'ar' : 'en';
  const {
    item: routeItem,
    title: initialTitle,
    // `videoUrl` is kept on the route params for future pre-resolved-stream
    // callers, but the Player no longer uses it as a silent fallback when
    // scraping fails — we render an explicit empty state instead.
    subtitle: initialSubtitle,
    season: initialSeason,
    episode: initialEpisode,
    resumeFrom,
    localSourceId,
    // v4.5.0 (the YouTube tab) — the pre-resolved playback URI + the video
    // identity behind it. See `directSource` on the route type.
    directSource,
    youtube: youtubeVideo,
    // v4.6.0 (the Live TV tab) — the channel identity behind `directSource`.
    live: liveChannel,
  } = route.params;
  const [item, setItem] = useState<MediaItem>(routeItem);

  // The route's channel descriptor → the room's channel content (one
  // adapter so every room-creation path shares the same mapping).
  const livePartyContent = liveChannel
    ? (() => {
        try {
          return partyContentFromChannel({
            id: liveChannel.channelId,
            name: liveChannel.title,
            country: liveChannel.country,
            logo: liveChannel.logo,
          });
        } catch {
          return null;
        }
      })()
    : null;

  // Hold a wake lock while the Player screen is mounted so the device won't
  // sleep during playback (or while paused/buffering). Released on unmount.
  useKeepAwake('flick-player');

  const {
    jobs,
    getJob,
    getJobFor,
    prepareLocalPlayback,
    stopLocalPlayback,
  } = useDownloads();
  const { role, send, subscribe, leaveRoom, room } = useWatchParty();
  // Guards async callbacks (leaveRoom/goBack chains, the party subscriber)
  // against firing navigation on an UNMOUNTED screen — the crash reported
  // when backing out right after converting this player into a room: the
  // leave promise resolved after the screen was already popped, its
  // `goBack()` popped the WRONG screen, and a second `goBack()` (from the
  // `ended` message racing the same teardown) found nothing left to pop.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const goBackIfMounted = useCallback(() => {
    if (mountedRef.current) navigation.goBack();
  }, [navigation]);
  const toast = useToast();
  const type: 'movie' | 'tv' = item.media_type === 'tv' ? 'tv' : 'movie';

  // Episode-switching state: lifted here so the drawer can drive re-scraping
  // via the WebViewScraper without recreating the player mid-playback.
  const [season, setSeason] = useState<number | undefined>(initialSeason);
  const [episode, setEpisode] = useState<number | undefined>(initialEpisode);
  const [title, setTitle] = useState(initialTitle);
  const [subtitle, setSubtitle] = useState<string | undefined>(initialSubtitle);
  const [source, setSource] = useState<ReactVideoSource | null>(null);
  /**
   * Set to `true` when every provider failed. Renders a "No video
   * available" UI instead of silently falling back to a sample URL.
   */
  const [noSource, setNoSource] = useState(false);
  const [waitingForHost, setWaitingForHost] = useState(
    () => role === 'guest' && Boolean(room?.browsing),
  );

  useEffect(() => {
    setItem(routeItem);
    setSeason(initialSeason);
    setEpisode(initialEpisode);
    setTitle(initialTitle);
    setSubtitle(initialSubtitle);
  }, [routeItem, initialSeason, initialEpisode, initialTitle, initialSubtitle]);
  // `resumeFrom` only applies to the initial episode; switches always start
  // from the beginning.
  const [effectiveResumeFrom, setEffectiveResumeFrom] = useState<
    number | undefined
  >(resumeFrom);
  const resolvedRef = useRef(false);
  // True from the moment this player's lobby finishes creating a room
  // until the room actually exists in the watch-party context — suppresses
  // the host `content` publish effect during that window (see the effect:
  // re-publishing would zero the room's seeded clock).
  const suppressContentPublishRef = useRef(false);

  // Best-effort IMDb id lookup for the current item — fills a playback
  // server's `{imdbId}` URL placeholder, if its pattern uses one. Swallow
  // errors; servers that don't need it are unaffected by a missing value.
  const [imdbId, setImdbId] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setImdbId(null);
    const request =
      type === 'tv'
        ? TMDBService.getTVExternalIds(item.id)
        : TMDBService.getMovieExternalIds(item.id);
    request
      .then((res) => {
        if (!cancelled) setImdbId(res.imdb_id ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [item.id, type]);

  // Orientation (portrait-first player): the resolving UI AND the video
  // both start portrait — the user watches vertically and only rotates to
  // landscape by their OWN choice (the maximize button / fullscreen
  // toggle). No auto-rotate anywhere in the solo player anymore. One
  // owner: `useFullscreenOrientation` below. See AppNavigator's ownership
  // comment.
  const [fullscreen, setFullscreen] = useState(false);
  useFullscreenOrientation(fullscreen);
  const toggleFullscreen = useCallback(() => {
    // The keyboard has no business staying open over a fullscreen video.
    Keyboard.dismiss();
    setFullscreen((f) => !f);
  }, []);

  useEffect(() => {
    if (Platform.OS === 'android') {
      NavigationBar.setHidden(true);
    }
    return () => {
      if (Platform.OS === 'android') {
        NavigationBar.setHidden(false);
      }
    };
  }, []);

  const finish = useCallback((s: ReactVideoSource) => {
    if (resolvedRef.current) return;
    resolvedRef.current = true;
    setSource(s);
  }, []);

  const publishHostSource = useCallback(
    (url: string, kind?: 'hls' | 'file', sourceId?: string) => {
      if (role !== 'host') return;
      // v4.3.0 — direct media URLs OR the tiny YouTube identity. The
      // room shares only the videoId; each device resolves its own URL.
      if (!/^https?:\/\//i.test(url) && !isYoutubeIdentityUri(url)) return;
      send({
        type: 'source',
        uri: url.slice(0, PARTY_URI_MAX),
        kind: kind ?? partySourceKind(url),
        ...(sourceId ? { sourceId: sourceId.slice(0, 80) } : {}),
      });
    },
    [role, send],
  );

  // Resolve a downloaded local copy for whatever we're currently trying to
  // play. Priority: explicit `localSourceId` from the caller (e.g. the
  // Downloads screen), otherwise best-effort lookup by the current item +
  // season/episode. This lets Home "Continue Watching", Detail Play, and
  // Downloads all seamlessly reuse a completed download.
  // Depend on `jobs` so subtitle sidecars written after video completion
  // re-render into PlayerCore without remounting.
  const localJob = useMemo(() => {
    if (localSourceId) return getJob(localSourceId);
    return getJobFor(item, season, episode);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- jobs triggers refresh
  }, [localSourceId, getJob, getJobFor, item, season, episode, jobs]);

  const playingDownloaded = localJob?.status === 'completed';

  const localSubtitles = playingDownloaded ? localJob.subtitles : undefined;

  // Track which episode key we've already toasted about, so switching
  // between episodes shows the "data saving" toast at most once each.
  const toastedKeyRef = useRef<string | null>(null);

  // Playing back a downloaded copy: short-circuit the scraper entirely and
  // feed a local source into react-native-video. iOS HLS goes through a
  // loopback HTTP server (AVPlayer will not play file:// playlists); Android
  // uses the on-disk file:// URI. Depend on job id + completed status only
  // — not the full `jobs` snapshot — so a late subtitle sidecar write does
  // not tear down the loopback server.
  //
  // The `resolvedRef` guard matters: if the user was ALREADY streaming and a
  // background download for this same episode finished mid-playback, we
  // don't want to restart or spam a toast — we just leave the stream alone.
  useEffect(() => {
    if (waitingForHost) return;
    if (!playingDownloaded || !localJob?.id) {
      void stopLocalPlayback();
      return;
    }
    if (resolvedRef.current) return;
    const jobId = localJob.id;
    let cancelled = false;
    void prepareLocalPlayback(jobId).then((src) => {
      if (cancelled) return;
      if (!src) {
        setNoSource(true);
        return;
      }
      finish(src);

      const key = `${item.id}-${season ?? 'm'}-${episode ?? 'm'}`;
      if (toastedKeyRef.current === key) return;
      toastedKeyRef.current = key;
      toast.show({
        placement: 'top',
        duration: 3500,
        render: ({ id }) => (
          <Toast nativeID={id} action="info" variant="solid">
            <ToastTitle>{tt('pc.playingDownloaded')}</ToastTitle>
            <ToastDescription>
              Using your offline download to save data.
            </ToastDescription>
          </Toast>
        ),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [
    waitingForHost,
    playingDownloaded,
    localJob?.id,
    prepareLocalPlayback,
    stopLocalPlayback,
    finish,
    item.id,
    season,
    episode,
    toast,
  ]);

  useEffect(() => {
    return () => {
      void stopLocalPlayback();
    };
  }, [stopLocalPlayback]);

  const year = (getReleaseDate(item) || '').split('-')[0];

  // ---- Provider engine (unified quality-sorted sources) ------------------
  // The ONLY resolution path: every provider (Arabic sites, English APIs,
  // the legacy FlixQuest servers) is asked in parallel and all their links
  // land in one flat, quality-sorted list. Auto-play takes the first link
  // that arrives; a playback failure walks down the list automatically.
  const [sourceSheetVisible, setSourceSheetVisible] = useState(false);
  /** linkId of the link currently feeding PlayerCore (for remount + cache). */
  const [activeLinkId, setActiveLinkId] = useState<string | null>(null);
  /** v3.8.2 — the LINK OBJECT itself (the reconnect law probes it live). */
  const activeLinkRef = useRef<ExtractorLink | null>(null);
  /** v3.8.2 — same-link reconnects used, per linkId (cap: failover.ts). */
  const sameLinkRetriesRef = useRef<Map<string, number>>(new Map());
  /** v3.8.2 — bumped on every same-link reconnect so the PlayerCore key
   * changes and the player genuinely REMOUNTS (fresh ExoPlayer = fresh
   * TCP connections to the CDN) even though activeLinkId did not. */
  const [replayNonce, setReplayNonce] = useState(0);
  /** v3.9.1 — the LIVE playhead mirror (fed by PlayerCore's 1 Hz tick):
   *  every source/quality swap reads this so the swap RESUMES instead
   *  of replaying (the «يعاد الفيديو من البداية» report). */
  const playheadRef = useRef(0);
  const handlePlayhead = useCallback((seconds: number) => {
    playheadRef.current = seconds;
  }, []);
  /** Links that failed to actually play — skipped by auto-failover. */
  const failedLinkIdsRef = useRef<Set<string>>(new Set());
  /** v2.6.33 — YouTube rescue links (walk candidates after site links). */
  const rescuedLinksRef = useRef<ExtractorLink[]>([]);
  const youtubeRescueDoneRef = useRef(false);
  const [extractorSubtitles, setExtractorSubtitles] = useState<
    StreamflixSubtitle[]
  >([]);
  const providerMeta = useMemo<TmdbMeta | null>(() => {
    if (playingDownloaded || localSourceId || role === 'guest') return null;
    // v4.5.0 — a direct source (the YouTube tab's identity URI) owns this
    // playback: no engine run, no probing, PlayerCore resolves it itself.
    if (directSource) return null;
    return {
      tmdbId: item.id,
      imdbId,
      title: getTitle(item),
      year: year ? Number(year) : null,
      mediaType: type,
      season: type === 'tv' ? season : undefined,
      episode: type === 'tv' ? episode : undefined,
    };
  }, [playingDownloaded, localSourceId, role, directSource, item, imdbId, type, season, episode, year]);

  const providerLinksState = useProviderLinks(providerMeta);
  const providerAutoPlayedRef = useRef(false);

  // v4.5.0 — DIRECT SOURCE playback (the YouTube tab): the route carries a
  // pre-resolved URI — a `flick-youtube://watch/<videoId>` identity — so the
  // scraper/engine never runs; PlayerCore's internal NewPipe battery
  // turns the identity into a real native stream (no WebView, the same
  // single <Video> surface, room contracts intact).
  useEffect(() => {
    if (!directSource || resolvedRef.current || source) return;
    setNoSource(false);
    finish({ uri: directSource });
    publishHostSource(directSource, partySourceKind(directSource));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [directSource]);

  const playProviderLink = useCallback(
    (
      pick: SourcePick,
      /**
       * v3.4.1 — `silent: true` marks a change made for THIS device only
       * (the quality drawer). The host used to publish every source swap
       * to the room, so picking a sharper rung on the host's phone
       * reloaded every guest's player — the reported "the guests get
       * disturbed when I change quality". Synchronisation is about the
       * CLOCK, not the bitrate: each device streams its own rung.
       */
      opts: { silent?: boolean } = {},
    ) => {
      const uri = pick.variant?.uri ?? pick.link.url;
      setActiveLinkId(providerLinkId(pick.link));
      // v3.8.2 — the reconnect law needs the link object itself (its URL,
      // its headers) when a playback failure asks "is this link still
      // alive on the wire?" before any server flip.
      activeLinkRef.current = pick.link;
      // v3.1.0 — STICKY SOURCE MEMORY: this is the single choke point
      // every pick flows through (auto-play, failover walk, manual chip /
      // source-sheet / quality picks), so it is where the show's chain
      // is recorded: the source that just started serving THIS series is
      // the series' source — the next episode's auto-play prefers it
      // instead of re-rolling the provider dice (the ليل report).
      pinSource(item.id, pick.link.source);
      const isHls = pick.link.type === 'hls' || !!pick.variant;
      // Allow (re)play even if a previous cycle gave up (noSource) or a
      // different source already played — manual picks always win.
      resolvedRef.current = false;
      setNoSource(false);
      finish({
        uri,
        type: isHls ? 'm3u8' : undefined,
        headers: pick.headers,
      } as ReactVideoSource);
      setExtractorSubtitles(
        (pick.link.subtitles ?? []).map((s) => ({
          label: s.label,
          file: s.url,
        })),
      );
      if (!opts.silent) {
        publishHostSource(uri, isHls ? 'hls' : 'file', pick.link.source);
      }
    },
    [finish, publishHostSource, item.id],
  );

  // Auto-play the best provider link as soon as the first one lands,
  // unless the user already picked something manually. v2.6.24: the top
  // links get a ~4s pre-flight health probe first — a dead link used to be
  // fed straight to ExoPlayer, which stalled the already-"ready" player
  // for a long time before erroring (the reported playback-start delay).
  //
  // v2.6.42: a null verdict (all probed links dead) NO LONGER falls back
  // to playing links[0] — that fed ExoPlayer a link the probe just proved
  // dead (the الست موناليزا slide: wecima's 502'd cddn hash won the
  // first-arrival race over arabseed's live file, played "a bit" then
  // died, and the walk burned every other candidate). Instead we keep
  // waiting for later links and re-arm: providers land seconds apart,
  // so the effect re-runs on each links update and retries the probe
  // over the grown list. Once every provider settles with nothing
  // healthy, the noSource effect below takes over.
  const autoPlayAttemptRef = useRef(0);
  useEffect(() => {
    if (playingDownloaded) return;
    if (resolvedRef.current || source) return;
    if (providerAutoPlayedRef.current) return;
    if (!providerLinksState.links.length) return;
    // v3.1.0 — STICKY SOURCE: the show's pinned source leads the probe
    // order. The ليل report: E1 played from عرب سيد, then E8's auto-play
    // re-rolled the provider dice and flipped to a higher-quality
    // Dailymotion upload (another show's SEO-farmed titles) — because
    // nothing remembered which source was already serving this series.
    // While the pinned provider is still searching and has delivered no
    // links, HOLD: its links are one wave away and the dice stay down.
    const pinnedSource = getPinnedSource(item.id);
    if (
      shouldHoldForPinnedSource(
        providerLinksState.links,
        pinnedSource,
        providerLinksState.progress,
      )
    ) {
      return;
    }
    const orderedLinks = pinPreferredOrder(
      // v3.9.1 — THE START-LOW LAW: the auto-play's probe ladder runs
      // quality-ASCENDING (the field directive «يجب البدء بالمنخفضة»),
      // so the first HEALTHY link the probe meets is the lowest live
      // rung, and the blind slow-network pick below (orderedLinks[0])
      // is the lowest too. Display order (sheets/drawer) is untouched.
      orderForStart(providerLinksState.links, startOrderLang),
      pinnedSource,
    );
    // Re-arm while the probe found nothing healthy: mark the attempt as
    // pending (not played) so a later links update retries. Cap the
    // wait at ~3 rounds so a fully-dead resolve still surfaces an
    // actionable state instead of spinning forever.
    const attempt = ++autoPlayAttemptRef.current;
    void probeFirstHealthy(orderedLinks, 4)
      .catch(() => null)
      .then((healthy) => {
        if (resolvedRef.current || source) return;
        if (providerAutoPlayedRef.current) return;
        if (healthy) {
          providerAutoPlayedRef.current = true;
          playProviderLink({ link: healthy, headers: linkHeaders(healthy) });
          return;
        }
        // Nothing healthy yet: only give up waiting when every provider
        // has settled AND the links list hasn't grown since the probe
        // started (a late link would have re-run this effect anyway).
        const allSettled =
          providerLinksState.progress.length > 0 &&
          providerLinksState.progress.every(
            (p) => p.status === 'done' || p.status === 'error',
          );
        if (allSettled && attempt === autoPlayAttemptRef.current) {
          // Last chance: probe the WHOLE list, not just the top 4 — a
          // deep-ranked live link must not be buried by 4 dead 720p ones.
          void probeFirstHealthy(
            orderedLinks,
            orderedLinks.length,
          )
            .catch(() => null)
            .then((deep) => {
              if (resolvedRef.current || source) return;
              if (providerAutoPlayedRef.current) return;
              if (deep) {
                providerAutoPlayedRef.current = true;
                playProviderLink({ link: deep, headers: linkHeaders(deep) });
                return;
              }
              // v3.8.2 — LAW 3 in the auto-play too: before surfacing
              // «لا مصادر» («حتى لو وجدوا المحتوى» — the field report
              // ended here with a fully-alive list), ask WHY the deep
              // probe answered nothing. All definitive deaths = the
              // honest empty state; ALL TIMEOUTS = the slow-network
              // signature — the providers' own pages just loaded, so
              // the network works and the PROBE is the bottleneck:
              // blind-play the best link, with the player watchdogs and
              // the same-link reconnect law as the safety net.
              void probeLinkDetailed(orderedLinks[0])
                .catch(() => ({ ok: false, reason: 'timeout' as const }))
                .then((first) => {
                  if (resolvedRef.current || source) return;
                  if (providerAutoPlayedRef.current) return;
                  providerAutoPlayedRef.current = true;
                  if (first.reason === 'timeout') {
                    playProviderLink({
                      link: orderedLinks[0],
                      headers: linkHeaders(orderedLinks[0]),
                    });
                    return;
                  }
                  // Every discovered link is dead — the user can still
                  // pick one manually from the list; surface the state
                  // instead of silently playing a corpse.
                  setNoSource(true);
                });
            });
        }
        // else: stay pending — the next links update re-probes.
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerLinksState.links, providerLinksState.progress, playingDownloaded]);

  // Every provider finished with zero playable links (and nothing ever
  // played) — surface the empty state with a retry.
  useEffect(() => {
    if (playingDownloaded || waitingForHost) return;
    if (resolvedRef.current || source || noSource) return;
    if (providerLinksState.loading) return;
    if (providerLinksState.links.length) return;
    // Only give up once every provider has actually completed.
    const allSettled = providerLinksState.progress.length > 0 &&
      providerLinksState.progress.every(
        (p) => p.status === 'done' || p.status === 'error',
      );
    if (allSettled) setNoSource(true);
  }, [
    playingDownloaded,
    waitingForHost,
    source,
    noSource,
    providerLinksState.loading,
    providerLinksState.links.length,
    providerLinksState.progress,
  ]);

  /** Retry from the empty state: fresh resolution cycle, fresh auto-play. */
  const handleRetrySources = useCallback(() => {
    failedLinkIdsRef.current = new Set();
    providerAutoPlayedRef.current = false;
    resolvedRef.current = false;
    rescuedLinksRef.current = [];
    youtubeRescueDoneRef.current = false;
    reResolveDoneRef.current = false;
    // v3.8.2 — fresh reconnect budget for the retried resolve.
    activeLinkRef.current = null;
    sameLinkRetriesRef.current = new Map();
    setSource(null);
    setNoSource(false);
    providerLinksState.reload();
  }, [providerLinksState]);

  // Late-joining web clients read the last source off the room; re-publish
  // when PlayerCore is already up (source resolved before the party, or
  // remount) so the companion page is not stuck on "waiting".
  useEffect(() => {
    const uri =
      typeof source === 'object' && source && typeof source.uri === 'string'
        ? source.uri
        : null;
    if (!uri) return;
    publishHostSource(uri, undefined, activeLinkId ?? undefined);
  }, [source, publishHostSource, activeLinkId]);

  // A link that DID resolve but then failed to actually play (403,
  // decoder/DRM issue, etc.) — reported by `PlayerCore`'s native `<Video>`
  // error handler. Walks down the quality-sorted list to the next link
  // that hasn't failed yet, preserving how far playback got.
  // v2.6.24: the walk probes the next candidates first (a dead link
  // answered 4xx/5xx in ~1s instead of stalling the player for many
  // seconds per hop) and a re-entrancy guard stops overlapping walks.
  //
  // v4.3.0 — YouTube rescue: when the walk exhausts every site link, the
  // screen does NOT despair yet. One search/match pass emits native-stream
  // identities; rescued links join the walk as first-class candidates, so
  // a refused upload also walks to its matched sibling. No /player call.
  //
  // v2.6.45 — the rescue ordering: (a) if the resolve cycle never ran a
  // YouTube pass (tier-1 arabseed yielded, so tier 2 never fired), run
  // it now; (b) if it already ran, RE-RESOLVE the whole engine instead:
  // arabseed's cdn.makeup links carry short-TTL tokens — a link that
  // was healthy at resolve time is a corpse minutes later, and a fresh
  // resolve mints a fresh token. This replaces the old give-up (the
  // زوج الست screenshot: one dead YouTube link → walk exhausted →
  // "No qualities" while a brand-new arabseed link was one resolve
  // away). One re-resolve per playback session, then the honest empty
  // state.
  const failingOverRef = useRef(false);
  const reResolveDoneRef = useRef(false);
  const runYoutubeRescue = useCallback(
    (resumeFromSeconds: number) => {
      if (youtubeRescueDoneRef.current) {
        if (reResolveDoneRef.current) {
          setNoSource(true);
          return;
        }
        // The resolve cycle's tier 2 (YouTube) already ran and its link
        // died — re-resolve the whole engine for a fresh token set.
        reResolveDoneRef.current = true;
        failedLinkIdsRef.current = new Set();
        // v3.8.2 — the fresh token set gets a fresh reconnect budget.
        sameLinkRetriesRef.current = new Map();
        rescuedLinksRef.current = [];
        resolvedRef.current = false;
        setSource(null);
        setNoSource(false);
        providerLinksState.reload();
        return;
      }
      youtubeRescueDoneRef.current = true;
      const meta = providerMeta;
      if (!meta) {
        setNoSource(true);
        return;
      }
      // Drop the dead player — the resolving UI (spinner + provider
      // progress) carries the wait.
      setSource(null);
      void youtubeProvider
        .resolveTmdb(meta, (link) => rescuedLinksRef.current.push(link))
        .catch(() => null)
        .then(() => {
          const rescued = rescuedLinksRef.current;
          if (!rescued.length) {
            setNoSource(true);
            return;
          }
          setEffectiveResumeFrom(resumeFromSeconds);
          playProviderLink({
            link: rescued[0],
            headers: linkHeaders(rescued[0]),
          });
        });
    },
    [playProviderLink, providerMeta],
  );
  // ── v3.8.2 — THE FAILOVER LAWS (src/providers/failover.ts) ───────────
  // The field report («حتى لو العمل اشتغل ما بينتقدم بيمشي او بيقلب
  // السيرفر»): the app answered every playback stall with a SERVER flip,
  // burning live sources whose only sin was the device's congested path
  // to the CDN. The three laws below change the answer:
  //   LAW 1 — the same-link reconnect: probe the current URL; alive (or
  //     merely probe-TIMED-OUT — unknown, not dead) remounts THIS link
  //     once — a fresh ExoPlayer opens fresh TCP connections, exactly
  //     what a black-holed transfer needs. Only a definitive corpse
  //     (4xx/5xx/HTML) walks to the next server.
  //   LAW 2 — definitive-only burning: a probe TIMEOUT never burns a
  //     candidate (the v2.8.0 cache law finally honoured by the walk).
  //   LAW 3 — the blind slow-network pick: an ALL-timeout probe round
  //     plays the best candidate instead of burning the whole list into
  //     «لا مصادر» — the search network demonstrably works; the watchdogs
  //     and the reconnect law remain the safety net.
  // Every branch has a row in scripts/test-reconnect-v382.ts.
  const walkAfterFailureRef = useRef<
    (resumeFromSeconds: number, failedLink: ExtractorLink | null) => void
  >(() => {});
  const handlePlaybackFailed = useCallback(
    (resumeFromSeconds: number) => {
      if (failingOverRef.current) return;

      // LAW 1 — the same-link reconnect, before any server flip.
      // v4.3.0: PlayerCore already tried every native resolver lane for
      // this identity. A health probe of a video identity always answers
      // "ok", so reconnecting it would burn one retry on the same dead
      // upload — walk to the next candidate instead.
      const link = activeLinkRef.current;
      const uri =
        source && typeof source.uri === 'string' ? source.uri : null;
      if (link?.type === 'youtube') {
        walkAfterFailureRef.current(resumeFromSeconds, link);
        return;
      }
      if (link && uri) {
        const id = providerLinkId(link);
        const retries = sameLinkRetriesRef.current.get(id) ?? 0;
        if (retries < RECONNECT_CAP) {
          failingOverRef.current = true;
          // v2.6.45 (kept): drop the stale verdict so this probe reads
          // the wire, not the cache a healthy resolve left behind.
          markLinkDead(uri);
          void probeLinkDetailed(link)
            .catch(() => ({ ok: false, reason: 'timeout' as const }))
            .then((verdict) => {
              failingOverRef.current = false;
              if (reconnectDecision(verdict, retries) === 'reconnect') {
                sameLinkRetriesRef.current.set(id, retries + 1);
                setEffectiveResumeFrom(resumeFromSeconds);
                // The replay nonce in the PlayerCore key forces a real
                // remount of the same source (fresh player, fresh
                // connections) even though activeLinkId is unchanged.
                setReplayNonce((n) => n + 1);
                playProviderLink(
                  { link, headers: linkHeaders(link) },
                  { silent: true },
                );
                return;
              }
              // Definitively dead, or the reconnect budget is spent —
              // the walk takes over with this link honestly burned.
              walkAfterFailureRef.current(resumeFromSeconds, link);
            });
          return;
        }
      }

      walkAfterFailureRef.current(resumeFromSeconds, null);
    },
    [source, playProviderLink],
  );

  // The v2.6.24 walk, under the v3.8.2 laws (see the block comment above
  // for LAWS 2 and 3).
  const walkAfterFailure = useCallback(
    (resumeFromSeconds: number, failedLink: ExtractorLink | null) => {
      if (failedLink) {
        failedLinkIdsRef.current.add(providerLinkId(failedLink));
      } else if (activeLinkId) {
        failedLinkIdsRef.current.add(activeLinkId);
      }
      // v2.6.45: a link that died AT PLAYBACK must not survive as
      // "healthy" in the probe verdict cache — the walk re-probes the
      // remaining candidates and a stale healthy verdict would hand the
      // SAME corpse back (the زوج الست loop: player fails → probe
      // replays the warm cache → same URL remounted → black → repeat
      // until "No qualities"). Its TTL may simply have lapsed mid-play
      // (cdn.makeup tokens are short-lived) — the next probe of this
      // URL re-verdicts from the wire.
      const currentUri =
        source && typeof source.uri === 'string' ? source.uri : null;
      if (currentUri) markLinkDead(currentUri);
      // v3.1.0 — STICKY SOURCE in the walk too: the pinned source's
      // remaining candidates (other qualities of the same upload) lead
      // the hunt before any other provider's links.
      // v3.9.1 — and the walk climbs the START-LOW ladder: remaining
      // candidates run quality-ASCENDING, so a burned low rung escalates
      // to the next-lowest live one (the mirror of the auto-play law —
      // the machine only ever climbs when the lower rung actually died).
      const remaining = pinPreferredOrder(
        orderForStart(
          [...providerLinksState.links, ...rescuedLinksRef.current],
          startOrderLang,
        ),
        getPinnedSource(item.id),
      ).filter(
        (link) => !failedLinkIdsRef.current.has(providerLinkId(link)),
      );
      if (!remaining.length) {
        runYoutubeRescue(resumeFromSeconds);
        return;
      }
      failingOverRef.current = true;
      setEffectiveResumeFrom(resumeFromSeconds);
      void probeFirstHealthy(remaining, 4)
        .catch(() => null)
        .then((healthy) => {
          failingOverRef.current = false;
          if (healthy) {
            playProviderLink({ link: healthy, headers: linkHeaders(healthy) });
            return;
          }
          // v2.6.42 (a null means nothing healthy) — v3.8.2 LAW 2 asks
          // WHY before burning: only definitive corpses burn; timeouts
          // stay candidates. The verdict cache answers definitive deaths
          // instantly; only the timeout ones pay the re-probe.
          const probed = remaining.slice(0, 4);
          void Promise.all(
            probed.map((l) =>
              probeLinkDetailed(l).catch(() => ({
                ok: false,
                reason: 'timeout' as const,
              })),
            ),
          ).then((verdicts) => {
            const { burn } = burnPlan(verdicts);
            burn.forEach((idx) =>
              failedLinkIdsRef.current.add(providerLinkId(probed[idx])),
            );
            // LAW 3 — the blind slow-network pick.
            if (blindPickDue(verdicts)) {
              playProviderLink({
                link: remaining[0],
                headers: linkHeaders(remaining[0]),
              });
              return;
            }
            const stillLeft = pinPreferredOrder(
              orderForStart(
                [...providerLinksState.links, ...rescuedLinksRef.current],
                startOrderLang,
              ),
              getPinnedSource(item.id),
            ).filter(
              (link) => !failedLinkIdsRef.current.has(providerLinkId(link)),
            );
            // Retry the walk over the un-probed tail immediately — ONLY
            // when something was actually burned (an all-timeout round
            // never reaches here: it blind-played above). The recursion
            // rides the ref so both callbacks stay referentially stable.
            if (stillLeft.length && burn.length) {
              walkAfterFailureRef.current(resumeFromSeconds, null);
              return;
            }
            runYoutubeRescue(resumeFromSeconds);
          });
        });
    },
    [
      activeLinkId,
      providerLinksState.links,
      playProviderLink,
      runYoutubeRescue,
      item.id,
      source,
    ],
  );
  // Both directions of the (formerly mutually recursive) pair ride refs
  // declared before their counterpart — no TDZ, stable identities.
  walkAfterFailureRef.current = walkAfterFailure;

  /** Distinct quality options for the in-player drawer: one entry per
   *  quality (plus Auto for HLS masters), best link pre-picked. Labels are
   *  quality-only (CloudStream's `Qualities.getStringByInt` style). */
  const providerQualities = useMemo<EngineQualityOption[]>(() => {
    const seen = new Set<number>();
    const out: EngineQualityOption[] = [];
    for (const link of providerLinksState.links) {
      if (link.quality <= 0) continue;
      if (seen.has(link.quality)) continue;
      seen.add(link.quality);
      out.push({
        id: providerLinkId(link),
        label: qualityLabel(link.quality),
        link,
      });
    }
    const auto = providerLinksState.links.find((l) => l.type === 'hls');
    if (auto) {
      out.push({
        id: providerLinkId(auto),
        label: tt('src.autoHls'),
        link: auto,
      });
    }
    // v4.3.0 — every matched YouTube upload is its own row (same video,
    // different channel/copy). The native resolver supplies the ladder.
    for (const link of providerLinksState.links) {
      if (link.type !== 'youtube') continue;
      out.push({
        id: providerLinkId(link),
        label: link.name || tt('src.youtubeEmbed'),
        link,
      });
    }
    return out;
  }, [providerLinksState.links, tt]);

  /** v2.7.0 — engine results grouped per SERVER (the chips row in the
   *  drawer + the source sheet). Links arrive quality-sorted, so a
   *  group's first option is its best; the name comes from the link's
   *  own `sourceName` (embed servers) or the central display-name map
   *  (strategy.ts) for the static fleet. */
  const engineServers = useMemo<EngineServerGroup[]>(() => {
    const byServer = new Map<string, EngineQualityOption[]>();
    for (const link of providerLinksState.links) {
      const options = byServer.get(link.source) ?? [];
      options.push({
        id: providerLinkId(link),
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
      const first = options[0];
      groups.push({
        key,
        name: providerDisplayName(key, first.link.sourceName),
        count: options.length,
        active: options.some((o) => o.id === activeLinkId),
        best: first,
      });
    }
    return groups;
  }, [providerLinksState.links, activeLinkId, tt]);

  /** A quality picked from the in-player drawer: switch to that link,
   *  resuming near the current playhead. */
  const handleSelectEngineQuality = useCallback(
    (option: EngineQualityOption, resumeFromSeconds: number) => {
      if (option.id === activeLinkId) return;
      setSourceSheetVisible(false);
      setEffectiveResumeFrom(resumeFromSeconds);
      playProviderLink(
        {
          link: option.link,
          headers: linkHeaders(option.link),
        },
        { silent: true },
      );
    },
    [activeLinkId, playProviderLink],
  );

  // Shared reset for target switches (episode change, party content): a
  // fresh resolution cycle with a fresh auto-play arming.
  const resetForNewTarget = useCallback(() => {
    failedLinkIdsRef.current = new Set();
    providerAutoPlayedRef.current = false;
    setActiveLinkId(null);
    // v3.8.2 — fresh reconnect budget for the new target.
    activeLinkRef.current = null;
    sameLinkRetriesRef.current = new Map();
    setExtractorSubtitles([]);
    rescuedLinksRef.current = [];
    youtubeRescueDoneRef.current = false;
    reResolveDoneRef.current = false;
    resolvedRef.current = false;
    setSource(null);
    setNoSource(false);
    setEffectiveResumeFrom(undefined);
  }, []);

  // Switch to a different episode without recreating the whole player screen:
  // reset the resolved source so the engine re-runs with the new target, and
  // remount `PlayerCore` (via key on season/episode) once the new source lands.
  const handleSelectEpisode = useCallback(
    (nextSeason: number, ep: Episode) => {
      const nextEpisode = ep.episode_number;
      if (season === nextSeason && episode === nextEpisode) return;
      resetForNewTarget();
      setSeason(nextSeason);
      setEpisode(nextEpisode);
      setTitle(`${getTitle(item)} — ${ep.name}`);
      setSubtitle(`S${nextSeason} E${nextEpisode}`);
      if (role === 'host') {
        send({ type: 'episode', season: nextSeason, episode: nextEpisode });
      }
    },
    [item, season, episode, role, send, resetForNewTarget],
  );

  const applyPartyEpisode = useCallback(
    (nextSeason: number, nextEpisode: number) => {
      if (season === nextSeason && episode === nextEpisode) return;
      resetForNewTarget();
      setSeason(nextSeason);
      setEpisode(nextEpisode);
      setTitle(`${getTitle(item)} — S${nextSeason} E${nextEpisode}`);
      setSubtitle(`S${nextSeason} E${nextEpisode}`);
    },
    [item, season, episode, resetForNewTarget],
  );

  const resetPlaybackForParty = useCallback(() => {
    resetForNewTarget();
  }, [resetForNewTarget]);

  const applyPartyContent = useCallback(
    async (content: PartyContent) => {
      setWaitingForHost(false);
      try {
        const next = await mediaItemFromPartyContent(content);
        setItem(next);
        setSeason(content.season);
        setEpisode(content.episode);
        setTitle(
          content.season != null && content.episode != null
            ? `${getTitle(next)} — S${content.season} E${content.episode}`
            : getTitle(next),
        );
        setSubtitle(
          content.season != null && content.episode != null
            ? `S${content.season} E${content.episode}`
            : undefined,
        );
        resetPlaybackForParty();
      } catch {
        resetPlaybackForParty();
      }
    },
    [resetPlaybackForParty],
  );

  useEffect(() => {
    if (role !== 'host') return;
    // SKIP while a room just created from THIS player is still settling:
    // the lobby created the room with this content AND the live clock
    // (seeded from the current playhead). Re-publishing `content` here —
    // the effect re-runs the moment `role` flips to 'host' — would make
    // the server RESET the room clock to 0 (the content message zeroes
    // the clock for stale-clock reasons), yanking the host back to the
    // start instead of continuing where they were. The room's content is
    // already exactly this content by construction.
    if (suppressContentPublishRef.current) return;
    // v4.5.0 — a YouTube tab player turned room: the room's content is the
    // VIDEO itself (a `youtube` PartyContent), never a tmdbId-0 movie —
    // RoomScreen derives the same `flick-youtube://` source from it.
    if (youtubeVideo) {
      send({
        type: 'content',
        content: partyContentFromYoutube(youtubeVideo),
      });
      return;
    }
    // v4.6.0 — a Live TV tab player turned room: the room's content is the
    // CHANNEL itself, never a tmdbId-0 movie — RoomScreen derives the same
    // `flick-live://` source from it.
    if (livePartyContent) {
      send({
        type: 'content',
        content: livePartyContent,
      });
      return;
    }
    send({
      type: 'content',
      content: partyContentFromItem(item, season, episode, imdbId),
    });
    // Title identity only — episode switches use the episode message.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role, item.id, item.media_type, youtubeVideo?.videoId, liveChannel?.channelId]);

  useEffect(() => {
    return subscribe((msg) => {
      if (role === 'guest' && msg.type === 'episode') {
        applyPartyEpisode(msg.season, msg.episode);
      }
      if (role === 'guest' && msg.type === 'browse') {
        setWaitingForHost(true);
        resetPlaybackForParty();
      }
      if (role === 'guest' && msg.type === 'content') {
        void applyPartyContent(msg.content);
      }
      if (msg.type === 'ended' && role) {
        goBackIfMounted();
      }
    });
  }, [
    subscribe,
    role,
    applyPartyEpisode,
    applyPartyContent,
    resetPlaybackForParty,
    goBackIfMounted,
  ]);

  // Leaving this screen (e.g. backing out of fullscreen back into the
  // portrait Room screen) does NOT leave the room or flip it to browsing —
  // the room lives on the Room screen; leaving happens only from there.

  const handleLeaveParty = useCallback(() => {
    // NAVIGATE FIRST, settle the room in the background — same order as
    // the Room screen's leave/end (the await-then-navigate teardown storm
    // was part of the crash on leave/end); leaveRoom is idempotent.
    void restoreOrientationThen(() => goBackIfMounted());
    void leaveRoom().catch(() => {});
  }, [leaveRoom, goBackIfMounted]);

  // Back button behavior is orientation-aware: backing out of a LANDSCAPE
  // fullscreen session collapses to the portrait player first (one press =
  // minimize, a second press = exit) — the same UX as the room's embedded
  // player. From portrait it exits the screen as before.
  const handleBack = useCallback(() => {
    if (fullscreen) {
      setFullscreen(false);
      return;
    }
    // In a room created from this player, back does NOT leave the room —
    // the room lives on the Room screen (and with `onEnterRoom` the user
    // is already there); leaving happens from the room's own UI. This
    // guard also stops the old double-pop crash path.
    void restoreOrientationThen(() => goBackIfMounted());
  }, [goBackIfMounted, fullscreen]);

  // The HARDWARE back button must follow the same path as the on-screen
  // arrow: without this, a back press during landscape fullscreen popped
  // the screen directly (the RN default), remounting the destination tab
  // while the window still carried landscape metrics — the reported
  // interface "zoom" flash. Intercepting here routes every exit through
  // the orientation-aware `handleBack` above.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      handleBack();
      return true;
    });
    return () => sub.remove();
  }, [handleBack]);

  const handlePlayRecommendation = useCallback(
    async (next: MediaItem) => {
      if (isMovie(next)) {
        navigation.replace('Player', {
          item: next,
          title: getTitle(next),
        });
        return;
      }
      try {
        const first = await resolveFirstAiredEpisode(next);
        if (!first) return;
        navigation.replace('Player', {
          item: next,
          title: `${getTitle(next)} — ${first.episode.name}`,
          season: first.season,
          episode: first.episode.episode_number,
          subtitle: `S${first.season} E${first.episode.episode_number}`,
        });
      } catch {
        // Leave the current player if we can't resolve an aired episode.
      }
    },
    [navigation],
  );

  if (source) {
    return (
      <>
      <PlayerCore
        // The active link id is part of the key so a quality/source switch
        // (manual or automatic failover) always mounts a fresh `<Video>`
        // against the newly-resolved source.
        // v3.8.2 — the replay nonce rides the key: a same-link reconnect
        // (the failover law) must genuinely REMOUNT the player (fresh
        // ExoPlayer = fresh TCP connections) even though activeLinkId is
        // unchanged.
        key={`${type === 'tv' ? `${season}-${episode}` : 'movie'}-${activeLinkId ?? 'auto'}-${replayNonce}`}
        source={source}
        title={title}
        subtitle={subtitle}
        item={item}
        season={season}
        episode={episode}
        imdbId={imdbId}
        resumeFrom={effectiveResumeFrom}
        onPlayhead={handlePlayhead}
        onBack={handleBack}
        onLeaveParty={handleLeaveParty}
        onSelectEpisode={
          type === 'tv' && role !== 'guest' ? handleSelectEpisode : undefined
        }
        engineQualities={providerQualities}
        engineServers={engineServers}
        activeEngineLinkId={activeLinkId}
        // v3.4.1 — QUALITY IS PER-VIEWER. Guests used to get no quality
        // switch at all; every member of a room now picks their own rung
        // on their own device (the room clock is untouched, so nobody
        // else's stream moves). Downloads keep their fixed local file.
        onSelectEngineQuality={
          playingDownloaded ? undefined : handleSelectEngineQuality
        }
        extractorSubtitles={extractorSubtitles}
        onPlaybackFailed={playingDownloaded ? undefined : handlePlaybackFailed}
        localSubtitles={localSubtitles}
        isLocalDownload={playingDownloaded}
        // v4.5.0 — no TMDB watch-next for a direct YouTube source (the
        // synthetic item has no TMDB identity to recommend from), and the
        // lobby's content is the video itself so a room created FROM this
        // player keeps its identity.
        onPlayRecommendation={
          youtubeVideo || liveChannel ? undefined : handlePlayRecommendation
        }
        partyContentOverride={
          youtubeVideo
            ? partyContentFromYoutube(youtubeVideo)
            : livePartyContent ?? undefined
        }
        startPortrait
        fullscreen={fullscreen}
        onToggleFullscreen={toggleFullscreen}
        // NO GATE on room/role here (the post-2.6.7 regression): the
        // lobby's create→"Done" (onPlayTogether) callback runs in the
        // SAME async continuation as `createRoom()` resolving — BEFORE
        // React re-renders this screen with the new watch-party context.
        // A render-time gate `room && role === 'host' ? … : undefined`
        // therefore captured the PRE-CREATE render's prop (onEnterRoom
        // === undefined) and the flow fell into the old in-player party
        // drawer instead of converting the player into the room.
        // `onPlayTogether` is only ever invoked after a SUCCESSFUL
        // createRoom in this screen's lobby — the room exists and this
        // user is its host by construction, so the gate was not just
        // stale-closure-prone, it was redundant.
        onEnterRoom={
          // CACHE BEFORE NAVIGATE (the other half of the regression):
          // the Room screen's instant-resume effect only fires when the
          // resolved-source cache holds THIS content's stream under the
          // key `mediaType:tmdbId:season:episode`. PlayerCore's own
          // cache-save is a `useEffect` on its NEXT render — but `reset`
          // tears this screen down before that render ever happens, so
          // the cache was still empty when the Room screen looked →
          // "جاري إيجاد رابط البث" all over again. Saving HERE,
          // synchronously before the reset, guarantees the entry exists
          // by the time the Room screen mounts. (Local/downloaded URIs
          // are skipped — they cannot play outside this screen's
          // download session; the Room screen resolves a fresh stream.)
          () => {
            // A room was just created from this player: suppress the host
            // content re-publish (it would zero the seeded clock) until
            // the room is live in the context.
            suppressContentPublishRef.current = true;
            const uri =
              typeof source === 'object' && source
                ? source.uri
                : null;
            if (
              typeof uri === 'string' &&
              uri &&
              !uri.startsWith('file:') &&
              !/^https?:\/\/(127\.0\.0\.1|localhost)(?::\d+)?\//i.test(uri)
            ) {
              void saveResolvedSource(
                // v4.5.0 — the YouTube tab's player carries the video's own
                // identity; cache under IT, not under the synthetic item.
                // v4.6.0 — the TV tab's player carries the channel's own
                // identity the same way.
                youtubeVideo
                  ? partyContentFromYoutube(youtubeVideo)
                  : livePartyContent ??
                    partyContentFromItem(item, season, episode, imdbId),
                activeLinkId ?? 'engine',
                { uri, kind: partySourceKind(uri) },
              );
            }
            // The stack is REBUILT with the Rooms tab focused under the
            // Room screen (…Main[Rooms] → Room): leaving/ending the room
            // lands on the Rooms tab — the same place a room created
            // from the Rooms tab returns to — instead of the Detail
            // screen the solo player was opened from.
            navigation.reset({
              index: 1,
              routes: [
                {
                  name: 'Main',
                  params: { screen: 'Rooms' },
                },
                { name: 'Room', params: {} },
              ],
            });
          }
        }
      />
      {!playingDownloaded && (
        <SourcePickerSheet
          visible={sourceSheetVisible}
          meta={providerMeta}
          mode="play"
          title={title}
          onPick={(pick) => {
            setSourceSheetVisible(false);
            // v3.9.1 — position-preserving swap: the sheet pick resumes at
            // the live playhead instead of replaying from 0:00.
            setEffectiveResumeFrom(playheadRef.current || undefined);
            playProviderLink(pick);
          }}
          onClose={() => setSourceSheetVisible(false)}
        />
      )}
      </>
    );
  }


  // Scrape (or playback) failed on every configured server. Instead of
  // silently loading a sample video, let the user know nothing is playable
  // and give them a way back to the previous screen.
  if (waitingForHost) {
    return (
      <Box className="flex-1 bg-black">
        <StatusBar hidden />
        <Center className="flex-1 px-8">
          <Spinner size="large" color="#E50914" />
          <Text size="lg" bold className="mt-4 text-center text-foreground">
            {tt('player.hostPicking')}
          </Text>
          <Text size="sm" className="mt-2 text-center text-muted-foreground">
            {tt('player.hostPickingBody')}
          </Text>
        </Center>
        <Pressable
          onPress={handleLeaveParty}
          hitSlop={16}
          style={{ position: 'absolute', top: 24, left: 16, zIndex: 10 }}
        >
          <Icon as={ArrowLeft} size="xl" className="text-foreground" />
        </Pressable>
      </Box>
    );
  }

  if (noSource) {
    return (
      <Box className="flex-1 bg-black">
        <StatusBar hidden />
        <Center className="flex-1 px-8">
          <Icon
            as={VideoOff}
            size="xl"
            className="mb-4 text-muted-foreground"
          />
          <Text size="lg" bold className="text-center text-foreground">
            {tt('src.noSources')}
          </Text>
          <Text size="sm" className="mt-2 text-center text-muted-foreground">
            {tt('src.noSourcesBody')}
          </Text>
          <SourceDiagnostics
            progress={providerLinksState.progress}
            context={`${title}${subtitle ? ` — ${subtitle}` : ''}`}
          />
          {!playingDownloaded && (
            <HStack space="sm" className="mt-6 items-center">
              <Pressable
                onPress={handleRetrySources}
                className="rounded-full bg-primary px-6 py-3"
              >
                <Text className="font-semibold text-white">
                  {tt('dl.retry')}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setSourceSheetVisible(true)}
                className="rounded-full bg-card px-6 py-3"
              >
                <Text className="font-semibold text-foreground">
                  {tt('src.sourcesButton')}
                </Text>
              </Pressable>
            </HStack>
          )}
        </Center>
        <Pressable
          onPress={() => goBackIfMounted()}
          hitSlop={16}
          style={{ position: 'absolute', top: 24, left: 16, zIndex: 10 }}
        >
          <Icon as={ArrowLeft} size="xl" className="text-foreground" />
        </Pressable>
        {!playingDownloaded && (
          <SourcePickerSheet
            visible={sourceSheetVisible}
            meta={providerMeta}
            mode="play"
            title={title}
            // v3.9.1 — position-preserving swap (same law as the drawer).
            onPick={(pick) => {
              setEffectiveResumeFrom(playheadRef.current || undefined);
              playProviderLink(pick);
            }}
            onClose={() => setSourceSheetVisible(false)}
          />
        )}
      </Box>
    );
  }

  return (
    <Box className="flex-1 bg-black">
      <StatusBar hidden />
      {/* The engine is resolving — one spinner, one status line. No server
          names, no source lists, no extra layers. */}
      <Center style={StyleSheet.absoluteFill} className="bg-black">
        <Spinner size="large" color="#E50914" />
        <Text className="mt-4 text-center text-muted-foreground">
          {tt('pc.findingStream')}
        </Text>
        {providerLinksState.progress.length > 0 ? (
          <Text size="xs" className="mt-1 text-muted-foreground">
            {tt('src.searchingCount', {
              done: String(
                providerLinksState.progress.filter(
                  (p) => p.status === 'done' || p.status === 'error',
                ).length,
              ),
              total: String(providerLinksState.progress.length),
            })}
          </Text>
        ) : null}
      </Center>
      <Pressable
        onPress={() => void restoreOrientationThen(() => goBackIfMounted())}
        hitSlop={16}
        style={{ position: 'absolute', top: 24, left: 16, zIndex: 10 }}
      >
        <Icon as={ArrowLeft} size="xl" className="text-foreground" />
      </Pressable>
      {!playingDownloaded && (
        <SourcePickerSheet
          visible={sourceSheetVisible}
          meta={providerMeta}
          mode="play"
          title={title}
          onPick={(pick) => {
            setSourceSheetVisible(false);
            // v3.9.1 — position-preserving swap (same law as the drawer).
            setEffectiveResumeFrom(playheadRef.current || undefined);
            playProviderLink(pick);
          }}
          onClose={() => setSourceSheetVisible(false)}
        />
      )}
    </Box>
  );
};

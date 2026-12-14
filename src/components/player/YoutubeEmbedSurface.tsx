/**
 * Controlled official YouTube playback surface (v4.2.0).
 *
 * This is NOT a second player UI and NOT an uncontrolled browser window.
 * It renders YouTube's own IFrame player with its chrome disabled and
 * exposes exactly the transport contract PlayerCore already owns:
 *
 *   play/pause ← `paused` (solo controls OR the watch-party host clock)
 *   seek       ← imperative `seekTo` (scrubber, resume, guest sync)
 *   progress   ← 1 Hz getCurrentTime (scrubber, continue-watching, clock)
 *   end/error  ← the same failover/next-episode paths as a direct file
 *
 * The official embed is the ROOT fix for `LOGIN_REQUIRED`: no Innertube
 * /player call, no googlevideo URL, no BotGuard PO token, no cipher. If
 * YouTube asks a human to sign in, its own WebView owns that session —
 * the app never impersonates a YouTube client.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import YoutubePlayer, {
  PLAYER_STATES,
  type YoutubeIframeRef,
} from 'react-native-youtube-iframe';

export interface YoutubeEmbedHandle {
  /** Seek the official player; safe to call before `onReady`. */
  seekTo: (seconds: number) => void;
}

interface YoutubeEmbedSurfaceProps {
  videoId: string;
  /** `false` when PlayerCore is paused (user control or host clock). */
  play: boolean;
  playbackRate: number;
  /** 0..1, the same scale as react-native-video's volume prop. */
  volume: number;
  resumeFrom?: number;
  /** Fires once the IFrame API is live. Duration may still be 0. */
  onReady: (duration: number) => void;
  /** Fires whenever the API reports a real duration. */
  onDuration: (duration: number) => void;
  /** 1 Hz playhead, mirroring react-native-video's onProgress. */
  onProgress: (currentTime: number) => void;
  onBuffering: (buffering: boolean) => void;
  onEnd: () => void;
  /** Library error name or `ready-timeout`. */
  onError: (reason: string) => void;
}

const POLL_INTERVAL_MS = 1_000;
const EVAL_TIMEOUT_MS = 1_200;
const READY_TIMEOUT_MS = 15_000;

/**
 * Never let one unanswered injectJavaScript stall the progress loop.
 * `work` is a thunk so a synchronous throw (e.g. a missing WebView ref)
 * becomes a rejected promise instead of escaping the async poll.
 * A timeout returns the sentinel; it must NEVER masquerade as a 0:00
 * playhead — that would yank a whole watch-party room back to the start.
 */
const withTimeout = <T,>(work: () => Promise<T>, fallback: T): Promise<T> =>
  Promise.race([
    Promise.resolve().then(work).catch(() => fallback),
    new Promise<T>((resolve) => {
      setTimeout(() => resolve(fallback), EVAL_TIMEOUT_MS);
    }),
  ]);

export const YoutubeEmbedSurface = forwardRef<
  YoutubeEmbedHandle,
  YoutubeEmbedSurfaceProps
>(function YoutubeEmbedSurface(
  {
    videoId,
    play,
    playbackRate,
    volume,
    resumeFrom = 0,
    onReady,
    onDuration,
    onProgress,
    onBuffering,
    onEnd,
    onError,
  },
  ref,
) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [ready, setReady] = useState(false);
  // Android's WebView blocks UNMUTED autoplay. Start muted for one frame
  // of playback, then unmute on the first PLAYING state — the user's
  // volume setting is still applied through `volume` throughout.
  const [autoplayMute, setAutoplayMute] = useState(true);
  const playerRef = useRef<YoutubeIframeRef | null>(null);
  const readyRef = useRef(false);
  const aliveRef = useRef(true);
  const pollingRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(resumeFrom > 1 ? resumeFrom : null);
  const lastDurationRef = useRef(0);

  // Stable callback mirrors: the interval must NOT resubscribe on every
  // parent render (the playhead is ref-backed in PlayerCore too).
  const callbacks = useRef({
    onReady,
    onDuration,
    onProgress,
    onBuffering,
    onEnd,
    onError,
  });
  callbacks.current = {
    onReady,
    onDuration,
    onProgress,
    onBuffering,
    onEnd,
    onError,
  };

  const seekNow = useCallback((seconds: number) => {
    const target = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
    if (!readyRef.current) {
      pendingSeekRef.current = target;
      return;
    }
    try {
      playerRef.current?.seekTo(target, true);
    } catch {
      pendingSeekRef.current = target;
    }
  }, []);

  useImperativeHandle(
    ref,
    () => ({ seekTo: (seconds: number) => seekNow(seconds) }),
    [seekNow],
  );

  useEffect(() => {
    aliveRef.current = true;
    readyRef.current = false;
    setReady(false);
    setAutoplayMute(true);
    lastDurationRef.current = 0;
    const timer = setTimeout(() => {
      if (aliveRef.current && !readyRef.current) {
        callbacks.current.onError('ready-timeout');
      }
    }, READY_TIMEOUT_MS);
    return () => {
      aliveRef.current = false;
      clearTimeout(timer);
    };
  }, [videoId]);

  const poll = useCallback(async () => {
    if (!readyRef.current || !aliveRef.current || pollingRef.current) return;
    const player = playerRef.current;
    if (!player) return;
    pollingRef.current = true;
    try {
      const [currentTime, duration] = await Promise.all([
        withTimeout(() => player.getCurrentTime(), -1),
        withTimeout(() => player.getDuration(), 0),
      ]);
      if (!aliveRef.current) return;
      if (Number.isFinite(currentTime) && currentTime >= 0) {
        callbacks.current.onProgress(Math.max(0, currentTime));
      }
      if (
        Number.isFinite(duration) &&
        duration > 0 &&
        Math.abs(duration - lastDurationRef.current) >= 0.5
      ) {
        lastDurationRef.current = duration;
        callbacks.current.onDuration(duration);
      }
    } finally {
      pollingRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!ready) return;
    const timer = setInterval(() => void poll(), POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [poll, ready]);

  const handleLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setSize((prev) =>
      prev.width === width && prev.height === height ? prev : { width, height },
    );
  }, []);

  const handleReady = useCallback(() => {
    if (!aliveRef.current) return;
    readyRef.current = true;
    setReady(true);
    callbacks.current.onReady(lastDurationRef.current);
    const pending = pendingSeekRef.current;
    if (pending != null && pending > 1) {
      pendingSeekRef.current = null;
      // Let the IFrame API finish its own onReady bookkeeping first.
      setTimeout(() => seekNow(pending), 120);
    }
    void poll();
  }, [poll, seekNow]);

  const handleState = useCallback(
    (state: PLAYER_STATES) => {
      switch (state) {
        case PLAYER_STATES.PLAYING:
          setAutoplayMute(false);
          callbacks.current.onBuffering(false);
          void poll();
          break;
        case PLAYER_STATES.BUFFERING:
          callbacks.current.onBuffering(true);
          break;
        case PLAYER_STATES.PAUSED:
        case PLAYER_STATES.VIDEO_CUED:
        case PLAYER_STATES.UNSTARTED:
          callbacks.current.onBuffering(false);
          break;
        case PLAYER_STATES.ENDED:
          callbacks.current.onBuffering(false);
          callbacks.current.onEnd();
          break;
        default:
          break;
      }
    },
    [poll],
  );

  const handleError = useCallback((reason: string) => {
    callbacks.current.onError(reason || 'unknown');
  }, []);

  const playerVolume = Math.round(Math.min(1, Math.max(0, volume)) * 100);

  return (
    <View style={StyleSheet.absoluteFill} onLayout={handleLayout}>
      {size.width > 0 && size.height > 0 ? (
        <YoutubePlayer
          ref={playerRef}
          key={videoId}
          height={size.height}
          width={size.width}
          videoId={videoId}
          play={play}
          mute={playerVolume === 0 || autoplayMute}
          volume={playerVolume}
          playbackRate={playbackRate}
          forceAndroidAutoplay
          onChangeState={handleState}
          onReady={handleReady}
          onError={handleError}
          initialPlayerParams={{
            controls: false,
            modestbranding: true,
            rel: false,
            iv_load_policy: 3,
            preventFullScreen: true,
          }}
          webViewProps={{
            // PlayerCore owns the tap-to-show controls overlay. YouTube's
            // own chrome is disabled; the WebView must not eat those taps.
            pointerEvents: 'none',
            allowsInlineMediaPlayback: true,
            mediaPlaybackRequiresUserAction: false,
            allowsFullscreenVideo: false,
            androidLayerType: 'hardware',
            domStorageEnabled: true,
            thirdPartyCookiesEnabled: true,
            scrollEnabled: false,
          }}
          viewContainerStyle={StyleSheet.absoluteFill}
          webViewStyle={StyleSheet.absoluteFill}
        />
      ) : null}
    </View>
  );
});

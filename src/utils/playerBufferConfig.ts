/**
 * v4.6.3 — the Android buffer config, extracted from PlayerCore so the
 * offline regression gate can pin the LIVE cache law.
 *
 * THE LAW (the «نفس المقطع العشر ثواني يلي كان شغال من ساعة» report):
 * react-native-video's `cacheSizeMB` installs a `CacheDataSource` over the
 * WHOLE HLS pipeline — playlists included — and it has zero playlist
 * awareness. A LIVE media playlist gets written to the disk cache once and
 * then served FROZEN on every later open of the same channel: the player
 * rejoins an hour-old window, plays the few still-cached segments, 404s on
 * the expired ones, and the failure funnel remounts into the same frozen
 * playlist forever. So a live source carries `cacheSizeMB: 0` (the native
 * view's `useCache` gate is `getCacheSize() > 0` — zero means plain HTTP
 * for every live request, playlist included). VOD keeps the cache: its
 * media is immutable, which is exactly what a cache is for.
 */
import type { BufferConfig } from 'react-native-video';

/**
 * Approximates expo-video's old `preferredForwardBufferDuration`
 * (seconds) as ExoPlayer `bufferConfig` (ms-based). `forLive` strips the
 * disk cache from the result — see the module law above.
 */
export const toAndroidBufferConfig = (
  forwardBufferSeconds: number,
  forLive = false,
): BufferConfig => {
  const minBufferMs = Math.round(forwardBufferSeconds * 1000);
  return {
    minBufferMs,
    // v4.7.0 — THE CUSHION LAW (the «لا يتم التحميل للأمام» report).
    // ExoPlayer keeps reading ahead until the buffer holds maxBufferMs of
    // media; min×2 (the old law) capped the cushion at twice the setting,
    // so pausing built only ~2 minutes on a 60 s setting — a throttled
    // CDN then delivered "only as much as watched" and the YouTube-style
    // "pause → let it load ahead" behaviour was impossible. min×4 (capped
    // at 5 minutes of compressed media — RAM stays bounded: ~15 MB at
    // 480p, ~60 MB at 1080p) gives the cushion room the field asked for.
    // The live lane shares the same numbers (its window is bounded by the
    // DVR edge anyway) so the v4.6.3 load-control equality law survives.
    maxBufferMs: Math.max(Math.min(minBufferMs * 4, 300_000), 50_000),
    // v2.6.25: 1500/3000 (was 2500/5000) — ExoPlayer waits for THIS many
    // ms of media before it renders the FIRST frame (and after a rebuffer).
    // 2.5s of compulsory buffering before first frame was pure added
    // latency on every link, including healthy ones; 1.5s starts playback
    // visibly sooner, and the forward-buffer window above still protects
    // flaky connections mid-stream.
    bufferForPlaybackMs: 1500,
    bufferForPlaybackAfterRebufferMs: 3000,
    // v4.7.0 — keep 10 s BEHIND the playhead in memory: a quick rewind
    // (the ±10 s buttons, a small scrub) then replays from the buffer
    // instead of re-hitting a throttled CDN for bytes it just served.
    backBufferDurationMs: 10_000,
    // VOD only. Live + cache = a frozen broadcast (see the module law).
    cacheSizeMB: forLive ? 0 : 200,
  };
};

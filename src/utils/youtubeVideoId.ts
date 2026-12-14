/**
 * YouTube identity + the native-stream link scheme (v4.3.0).
 *
 * A YouTube source in Flick is NOT a `googlevideo.com` URL and NOT a
 * WebView/IFrame surface. It is a stable video identity that the app's
 * ONE native player resolves to a real HTTP(S) media URL at playback
 * time. The identity flows through the same link/provider/room pipeline
 * as a direct MP4/HLS link, using a private URI scheme so no layer can
 * mistake it for a file to range-probe or download.
 *
 * `flick-youtube://watch/<videoId>` stays tiny and IP-independent: the
 * host publishes it to the room, every guest resolves their OWN direct
 * stream, and the shared clock remains the only synced playback state.
 *
 * This module deliberately has no React Native / provider imports: both
 * the app and the Node regression scripts parse the same URI shape.
 * The old `...Embed...` names remain as aliases for wire compatibility
 * with v4.2.0 room snapshots and regression scripts.
 */

export const YOUTUBE_IDENTITY_SCHEME = 'flick-youtube';
export const YOUTUBE_IDENTITY_PREFIX = `${YOUTUBE_IDENTITY_SCHEME}://watch/`;

/** Backwards-compatible v4.2.0 names (same URI scheme, new semantics). */
export const YOUTUBE_EMBED_SCHEME = YOUTUBE_IDENTITY_SCHEME;
export const YOUTUBE_EMBED_PREFIX = YOUTUBE_IDENTITY_PREFIX;

/** Validate a YouTube video id without assuming the current id length. */
const isVideoId = (value: string): boolean => /^[\w-]{6,20}$/.test(value);

/** Encode a video identity as an internal, NON-MEDIA playback URI. */
export const youtubeIdentityUri = (
  videoId: string,
  meta: { title?: string; channel?: string; durationSec?: number } = {},
): string => {
  const id = videoId.trim();
  if (!isVideoId(id)) throw new Error(`invalid YouTube video id: ${videoId}`);
  const params: string[] = [];
  if (meta.title) {
    params.push(`title=${encodeURIComponent(meta.title.slice(0, 180))}`);
  }
  if (meta.channel) {
    params.push(`channel=${encodeURIComponent(meta.channel.slice(0, 80))}`);
  }
  if (meta.durationSec && meta.durationSec > 0) {
    params.push(`duration=${Math.round(meta.durationSec)}`);
  }
  return `${YOUTUBE_IDENTITY_PREFIX}${id}${params.length ? `?${params.join('&')}` : ''}`;
};

/** v4.2.0 alias — the URI is unchanged, only its playback meaning. */
export const youtubeEmbedUri = youtubeIdentityUri;

/** True for the private URI PlayerCore resolves to a native HTTP stream.
 *  A well-formed videoId is part of the check: a bare scheme must never
 *  reach the native player or the room's source validator. */
export const isYoutubeIdentityUri = (
  uri: string | null | undefined,
): boolean => {
  if (!uri || !uri.startsWith(YOUTUBE_IDENTITY_PREFIX)) return false;
  const id = uri.slice(YOUTUBE_IDENTITY_PREFIX.length).split(/[?&#/]/, 1)[0];
  return isVideoId(id);
};

/** v4.2.0 alias. */
export const isYoutubeEmbedUri = isYoutubeIdentityUri;

/** The videoId behind an internal identity URI (or any known YouTube URL). */
export const youtubeVideoIdOf = (url: string): string | null => {
  if (!url) return null;
  if (isYoutubeIdentityUri(url)) {
    return url.slice(YOUTUBE_IDENTITY_PREFIX.length).split(/[?&#/]/, 1)[0];
  }
  const watch = /[?&]v=([\w-]{6,20})/.exec(url);
  if (watch) return watch[1];
  const youtuBe = /youtu\.be\/([\w-]{6,20})/.exec(url);
  if (youtuBe) return youtuBe[1];
  if (isVideoId(url)) return url;
  return null;
};

/** Read one display field back from an internal identity URI. */
export const youtubeIdentityField = (
  uri: string,
  field: 'title' | 'channel' | 'duration',
): string | null => {
  const match = new RegExp(`[?&]${field}=([^&]*)`).exec(uri);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1].replace(/\+/g, ' ')) || null;
  } catch {
    return match[1] || null;
  }
};

/** v4.2.0 alias. */
export const youtubeEmbedField = youtubeIdentityField;

/** The upload's stable thumbnail (absolute — NOT a TMDB path).
 *  v4.5.2: moved here from party/content.ts (no deps) so the player and
 *  the Continue-Watching save path share the one URL builder. */
export const youtubeThumbnailUrl = (videoId: string): string =>
  `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

/** v4.5.2 — the full upload identity carried on a Continue-Watching entry's
 *  synthetic item (same shape as the Player route's `youtube` param). */
export interface YoutubeVideoMeta {
  videoId: string;
  title: string;
  channel?: string | null;
  durationSec?: number;
}

/**
 * v4.5.2 — the Continue-Watching save for a direct YouTube playback.
 *
 * The synthetic id-0 item the player mounts with carries NO poster (the
 * row showed a bare title card) and — worse — every upload dedupes onto
 * the same `movie-0` key, so each new video silently overwrote the
 * previous one's progress row. Derive the row-worthy item from the
 * identity URI itself: the upload's OWN thumbnail (an absolute ytimg URL
 * — TMDBService.getImageUrl passes absolutes through verbatim) and the
 * full identity (videoId + title/channel/duration) every consumer keys
 * on (useContinueWatching.keyFor, removal, the solo/room resume routing).
 * `fallbackTitle` is the player's own display title (the room may build
 * its item before the identity's title param existed). Returns null when
 * the URI carries no valid videoId — callers fall back to the bare item.
 */
export const youtubeContinueItem = <T extends { poster_path: string | null }>(
  item: T,
  identityUri: string,
  fallbackTitle: string,
): (T & { poster_path: string; youtube_video: YoutubeVideoMeta }) | null => {
  const videoId = youtubeVideoIdOf(identityUri);
  if (!videoId) return null;
  const uriTitle = youtubeIdentityField(identityUri, 'title');
  const channel = youtubeIdentityField(identityUri, 'channel');
  const duration = Number(youtubeIdentityField(identityUri, 'duration') ?? 0);
  const title = (uriTitle || fallbackTitle || `YouTube ${videoId}`).slice(
    0,
    180,
  );
  return {
    ...item,
    poster_path: youtubeThumbnailUrl(videoId),
    youtube_video: {
      videoId,
      title,
      channel: channel ?? null,
      durationSec: duration > 0 ? Math.round(duration) : undefined,
    },
  };
};

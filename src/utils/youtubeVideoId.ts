/**
 * YouTube identity + the official-embed link scheme (v4.2.0).
 *
 * A YouTube source in Flick is NO LONGER a `googlevideo.com` URL: it is a
 * stable video identity played by YouTube's own IFrame player. The app
 * passes that identity through the SAME link/provider/room pipeline as a
 * direct MP4/HLS link, using a private URI scheme so no layer can mistake
 * it for a file to range-probe or download.
 *
 * This module deliberately has no React Native / provider imports: both
 * the app and the Node regression scripts parse the same URI shape.
 */

export const YOUTUBE_EMBED_SCHEME = 'flick-youtube';
export const YOUTUBE_EMBED_PREFIX = `${YOUTUBE_EMBED_SCHEME}://watch/`;

/** Validate a YouTube video id without assuming the current id length. */
const isVideoId = (value: string): boolean => /^[\w-]{6,20}$/.test(value);

/** Encode a video identity as an internal, NON-MEDIA playback URI. */
export const youtubeEmbedUri = (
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
  return `${YOUTUBE_EMBED_PREFIX}${id}${params.length ? `?${params.join('&')}` : ''}`;
};

/** True for the private URI that PlayerCore renders as an official embed.
 *  A well-formed videoId is part of the check: a bare scheme must never
 *  reach the native player or the room's source validator. */
export const isYoutubeEmbedUri = (uri: string | null | undefined): boolean => {
  if (!uri || !uri.startsWith(YOUTUBE_EMBED_PREFIX)) return false;
  const id = uri.slice(YOUTUBE_EMBED_PREFIX.length).split(/[?&#/]/, 1)[0];
  return isVideoId(id);
};

/** The videoId behind an internal embed URI (or any known YouTube URL). */
export const youtubeVideoIdOf = (url: string): string | null => {
  if (!url) return null;
  if (isYoutubeEmbedUri(url)) {
    return url.slice(YOUTUBE_EMBED_PREFIX.length).split(/[?&#/]/, 1)[0];
  }
  const watch = /[?&]v=([\w-]{6,20})/.exec(url);
  if (watch) return watch[1];
  const youtuBe = /youtu\.be\/([\w-]{6,20})/.exec(url);
  if (youtuBe) return youtuBe[1];
  if (isVideoId(url)) return url;
  return null;
};

/** Read one display field back from an internal embed URI. */
export const youtubeEmbedField = (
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

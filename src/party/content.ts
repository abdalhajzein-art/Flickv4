import { TMDBService } from '@/src/services/TMDBService';
import type { MediaItem } from '@/src/types';
import type { PartyContent, PartyYoutubeMeta } from '@/src/party/protocol';
import {
  youtubeIdentityUri,
  youtubeThumbnailUrl,
  youtubeVideoIdOf,
} from '@/src/utils/youtubeVideoId';

// v4.5.2 — the builder moved to utils/youtubeVideoId.ts (no deps); this
// re-export keeps every existing `party/content` importer unchanged.
export { youtubeThumbnailUrl };

export const mediaItemFromPartyContent = async (
  content: PartyContent,
): Promise<MediaItem> => {
  if (content.mediaType === 'tv') {
    const details = await TMDBService.getTVShowDetails(content.tmdbId);
    return { ...details, media_type: 'tv' };
  }
  const details = await TMDBService.getMovieDetails(content.tmdbId);
  return { ...details, media_type: 'movie' };
};

export const partyContentFromItem = (
  item: MediaItem,
  season?: number,
  episode?: number,
  imdbId?: string | null,
): PartyContent => {
  const date = 'title' in item ? item.release_date : item.first_air_date;
  const year = date?.slice(0, 4);
  return {
    tmdbId: item.id,
    mediaType: item.media_type === 'tv' ? 'tv' : 'movie',
    title: 'title' in item ? item.title : item.name,
    posterPath: item.poster_path,
    season,
    episode,
    imdbId: imdbId ?? null,
    ...(year && /^\d{4}$/.test(year) ? { year } : {}),
  };
};

/** True when the room's content is a YouTube upload (v4.5.0). */
export const isYoutubePartyContent = (
  content?: PartyContent | null,
): boolean =>
  !!content &&
  content.mediaType === 'youtube' &&
  !!content.youtube?.videoId &&
  /^[\w-]{6,20}$/.test(content.youtube.videoId);

/** The youtube payload behind a room content (or null when not YouTube). */
export const partyYoutubeVideo = (
  content?: PartyContent | null,
): { videoId: string; channel: string; durationSec: number } | null => {
  if (!isYoutubePartyContent(content) || !content?.youtube) return null;
  return {
    videoId: content.youtube.videoId,
    channel: content.youtube.channel ?? 'YouTube',
    durationSec: content.youtube.durationSec ?? 0,
  };
};

/** The upload's stable thumbnail (absolute — NOT a TMDB path).
 *  v4.5.2 — moved to utils/youtubeVideoId.ts; re-exported above. */

/**
 * v4.5.0 — room content for a YouTube upload. `tmdbId` is 0 and `posterPath`
 * is the absolute ytimg thumbnail: `RoomScreen`/`RoomsScreen` render absolute
 * poster URLs verbatim, so the room and its history rows show the video's own
 * art. Every device derives the SAME `flick-youtube://` source identity from
 * `youtube.videoId`, so the whole room watches the same upload.
 */
export const partyContentFromYoutube = (
  video: { videoId: string; title: string; channel?: string | null; durationSec?: number },
): PartyContent => {
  const id = video.videoId.trim();
  if (!/^[\w-]{6,20}$/.test(id)) {
    throw new Error(`invalid YouTube video id: ${video.videoId}`);
  }
  return {
    tmdbId: 0,
    mediaType: 'youtube',
    title: video.title.slice(0, 180) || `YouTube ${id}`,
    posterPath: youtubeThumbnailUrl(id),
    youtube: {
      videoId: id,
      channel: video.channel?.slice(0, 80) ?? null,
      durationSec:
        video.durationSec && video.durationSec > 0
          ? Math.round(video.durationSec)
          : undefined,
    },
  };
};

/**
 * The `flick-youtube://watch/<id>` room-source identity for a YouTube room
 * content — what the host publishes and every member resolves natively
 * (same v4.3.0 law: tiny, IP-independent, one shared upload).
 */
export const youtubeSourceUriFromContent = (
  content?: PartyContent | null,
): string | null => {
  const video = partyYoutubeVideo(content);
  if (!video) return null;
  try {
    return youtubeIdentityUri(video.videoId, {
      title: content?.title,
      channel: video.channel,
      durationSec: video.durationSec || undefined,
    });
  } catch {
    return null;
  }
};

/** Re-read the videoId behind a source identity URI (or any YouTube URL). */
export const youtubeVideoIdFromSource = (uri: string): string | null =>
  youtubeVideoIdOf(uri);

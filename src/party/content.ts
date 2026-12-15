import { TMDBService } from '@/src/services/TMDBService';
import type { MediaItem } from '@/src/types';
import type { PartyContent, PartyYoutubeMeta } from '@/src/party/protocol';
import {
  youtubeIdentityUri,
  youtubeThumbnailUrl,
  youtubeVideoIdOf,
} from '@/src/utils/youtubeVideoId';
import { liveChannelUri } from '@/src/utils/liveChannelId';

// v4.5.2 — the builder moved to utils/youtubeVideoId.ts (no deps); this
// re-export keeps every existing `party/content` importer unchanged.
export { youtubeThumbnailUrl };

export const mediaItemFromPartyContent = async (
  content: PartyContent,
): Promise<MediaItem> => {
  if (content.mediaType === 'channel') {
    // v4.6.0 — a live channel has NO TMDB identity; the synthetic item
    // (built in RoomScreen) carries only the channel's own fields.
    return {
      id: 0,
      title: content.title,
      overview: '',
      poster_path: content.posterPath ?? null,
      backdrop_path: null,
      release_date: undefined,
      media_type: 'movie',
    };
  }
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
 * v4.6.0 — a live TV channel as room content. `tmdbId` is 0 and
 * `posterPath` is the channel's own logo URL (absolute — RoomsScreen and
 * RoomScreen render absolute poster URLs verbatim). Every device derives
 * the same `flick-live://channel/<id>` source identity from
 * `channel.channelId`, so the whole room watches the same broadcast while
 * each member resolves their own feed URL from the shared index.
 */
export const partyContentFromChannel = (
  channel: {
    id: string;
    name: string;
    country: string;
    logo?: string | null;
  },
): PartyContent => {
  // v4.6.1 — a channel from the GLOBAL index may carry no country code
  // (hash-id rows, or a playlist that lists it nowhere else): '' is a
  // valid "resolve via the global index" marker, not an error. A
  // non-empty country must still be a 2-letter playlist code.
  const country = channel.country.trim().toLowerCase();
  if (country && !/^[a-z]{2}$/.test(country)) {
    throw new Error(`invalid live channel country: ${channel.country}`);
  }
  if (!channel.id.trim()) {
    throw new Error('invalid live channel id');
  }
  return {
    tmdbId: 0,
    mediaType: 'channel',
    title: channel.name.trim().slice(0, 180) || `Live ${channel.id}`,
    posterPath: channel.logo?.slice(0, 600) ?? null,
    channel: {
      channelId: channel.id.trim(),
      country,
      ...(channel.logo ? { logo: channel.logo.slice(0, 600) } : {}),
    },
  };
};

/** True when the room's content is a live TV channel (v4.6.0). */
export const isChannelPartyContent = (
  content?: PartyContent | null,
): boolean =>
  !!content &&
  content.mediaType === 'channel' &&
  !!content.channel?.channelId;

/** The channel payload behind a room content (or null when not live TV). */
export const partyLiveChannel = (
  content?: PartyContent | null,
): { channelId: string; country: string; title: string; logo?: string | null } | null => {
  if (!isChannelPartyContent(content) || !content?.channel) return null;
  return {
    channelId: content.channel.channelId,
    country: content.channel.country,
    title: content.title,
    logo: content.channel.logo ?? content.posterPath ?? null,
  };
};

/**
 * The `flick-live://channel/<id>` room-source identity for a live channel
 * content — what the host publishes and every member resolves natively
 * (the same v4.3.0 law as YouTube: tiny, IP-independent, one broadcast).
 */
export const liveSourceUriFromContent = (
  content?: PartyContent | null,
): string | null => {
  const channel = partyLiveChannel(content);
  if (!channel) return null;
  try {
    return liveChannelUri({
      channelId: channel.channelId,
      title: channel.title,
      country: channel.country,
      logo: channel.logo ?? null,
    });
  } catch {
    return null;
  }
};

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

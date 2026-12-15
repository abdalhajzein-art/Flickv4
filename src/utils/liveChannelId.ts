/**
 * Live-channel identity — the TV twin of `youtubeVideoId.ts` (v4.6.0).
 *
 * A live channel in Flick is NOT a scraped HLS URL: those rotate daily
 * (the iptv-org index refreshes constantly), so publishing one to a room
 * would strand every guest on a dead link tomorrow. Instead the room
 * carries a tiny, stable `flick-live://channel/<id>` identity with the
 * channel's display fields as params; EVERY device resolves its OWN
 * feed from the index at playback time — the same v4.3.0 law that keeps
 * the YouTube room on the exact same upload.
 *
 * This module has no React Native imports on purpose: the app and the
 * Node regression scripts parse the same URI shape.
 */

export const LIVE_IDENTITY_SCHEME = 'flick-live';
export const LIVE_IDENTITY_PREFIX = `${LIVE_IDENTITY_SCHEME}://channel/`;

/** iptv-org tvg-ids: letters, digits, dots, @ (e.g. `MBC1.sa`, `CNN.us@SD`). */
const isChannelKey = (value: string): boolean =>
  /^[\w@.\-]{2,120}$/.test(value);

/** The display fields a channel identity can carry. */
export interface LiveChannelMeta {
  channelId: string;
  title: string;
  country: string;
  logo?: string | null;
}

/** Encode a channel identity as the internal, NON-MEDIA playback URI. */
export const liveChannelUri = (channel: {
  channelId: string;
  title: string;
  country: string;
  logo?: string | null;
}): string => {
  const id = channel.channelId.trim();
  if (!isChannelKey(id)) {
    throw new Error(`invalid live channel id: ${channel.channelId}`);
  }
  const params: string[] = [];
  const title = channel.title.trim().slice(0, 120);
  if (title) params.push(`title=${encodeURIComponent(title)}`);
  const country = channel.country.trim().toLowerCase();
  if (country) params.push(`country=${encodeURIComponent(country)}`);
  if (channel.logo) {
    params.push(`logo=${encodeURIComponent(channel.logo.slice(0, 600))}`);
  }
  return `${LIVE_IDENTITY_PREFIX}${encodeURIComponent(id)}${
    params.length ? `?${params.join('&')}` : ''
  }`;
};

/** True for a private flick-live identity a PlayerCore resolves itself. */
export const isLiveIdentityUri = (
  uri: string | null | undefined,
): boolean => {
  if (!uri || !uri.startsWith(LIVE_IDENTITY_PREFIX)) return false;
  let id = uri.slice(LIVE_IDENTITY_PREFIX.length).split(/[?&#/]/, 1)[0];
  try {
    id = decodeURIComponent(id);
  } catch {
    // Malformed escape — treat as-is; the validator has the final word.
  }
  return isChannelKey(id);
};

/** The channel id behind an internal identity URI (or null). */
export const liveChannelIdOf = (uri: string): string | null => {
  if (!isLiveIdentityUri(uri)) return null;
  let id = uri.slice(LIVE_IDENTITY_PREFIX.length).split(/[?&#/]/, 1)[0];
  try {
    id = decodeURIComponent(id);
  } catch {
    // keep raw
  }
  return id || null;
};

/** Read one display field back from an internal identity URI. */
export const liveChannelField = (
  uri: string,
  field: 'title' | 'country' | 'logo',
): string | null => {
  const match = new RegExp(`[?&]${field}=([^&]*)`).exec(uri);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1].replace(/\+/g, ' ')) || null;
  } catch {
    return match[1] || null;
  }
};

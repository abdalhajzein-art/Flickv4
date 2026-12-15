/**
 * Pure IPTV playlist parsing — NO React Native imports on purpose, so the
 * Node regression suite (`scripts/test-live-tv-v460.ts`) exercises the
 * exact parser the app runs.
 *
 * Source: the public iptv-org index (https://iptv-org.github.io) — a
 * community-maintained catalogue of FREE-TO-AIR streams, one M3U playlist
 * per country, refreshed daily. Each `#EXTINF` row carries the channel's
 * stable `tvg-id` (our identity), its logo, and its category; some feeds
 * also pin a `#EXTVLCOPT:http-referrer` the CDN requires.
 */

export interface LiveFeed {
  url: string;
  /** `http-referrer` the CDN requires (from #EXTVLCOPT), if any. */
  referer?: string;
  /** `http-user-agent` the CDN requires (from #EXTVLCOPT), if any. */
  userAgent?: string;
  /** True when the URL looks like an HLS manifest (m3u8/playlist). */
  hls: boolean;
}

export interface LiveChannel {
  /** Stable tvg-id from the index (or a deterministic name hash). */
  id: string;
  /** Display name (status markers like `[Geo-blocked]` stripped). */
  name: string;
  /** Playlist country code the channel was listed under. */
  country: string;
  /** Channel logo URL from the index (may be missing). */
  logo: string | null;
  /** Category from the index (`group-title`, e.g. News/Movies/Sports). */
  group: string | null;
  /** Every feed iptv-org lists for the channel, in playlist order —
   *  feed [0] plays first, the player fails over to the next ones. */
  feeds: LiveFeed[];
}

/** iptv-org marks non-standard rows with trailing bracketed tags. */
const STATUS_MARKER_RE =
  /\s*\[(?:geo-?blocked|not 24\/7|offline|timeout)\]\s*$/i;

/** URLs that are HLS manifests even without an .m3u8 suffix. */
const HLS_URL_RE =
  /\.(m3u8|mpd)(\?|#|$)|(mpegurl|\/playlist|\/manifest|\/hls)(\/|\?|#|$)/i;

const isHttpUrl = (url: string): boolean => /^https?:\/\//i.test(url.trim());

/**
 * Deterministic 32-bit FNV-1a — the id for channels the index lists
 * WITHOUT a tvg-id. It is stable across devices (name + first feed
 * URL), so a room identity built from it resolves identically for
 * every member as long as the playlist row survives.
 */
const fnv1a = (value: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `x${hash.toString(16).padStart(8, '0')}`;
};

/** One channel row being assembled while its feed lines stream past. */
interface PendingRow {
  id: string;
  name: string;
  logo: string | null;
  group: string | null;
  referer?: string;
  userAgent?: string;
}

const attribute = (
  line: string,
  key: string,
): string | null => {
  const match = new RegExp(`${key}="([^"]*)"`).exec(line);
  return match ? match[1] : null;
};

/** The display name after the attribute block: the first comma that
 *  follows the LAST quoted attribute value (logos/categories may embed
 *  commas — a naive split would butcher the title). */
const extinfName = (line: string): string => {
  const lastQuote = line.lastIndexOf('"');
  const commaAt = line.indexOf(',', lastQuote >= 0 ? lastQuote : '#EXTINF:'.length);
  if (commaAt < 0) return '';
  return line.slice(commaAt + 1).trim();
};

/**
 * Parse a country playlist (M3U text) into deduplicated channels.
 * Rows without a tvg-id share a name-hash id; feeds dedupe by URL, and
 * — v4.6.3 — a hash-id row whose name collides with the same playlist's
 * tvg-id row merges into it (one card per station).
 * Channels keep playlist order (the index is already alphabetical).
 */
export const parseIptvPlaylist = (
  text: string,
  country: string,
): LiveChannel[] => mergeDuplicateRows(parseIptvPlaylistRows(text, country));

const parseIptvPlaylistRows = (
  text: string,
  country: string,
): LiveChannel[] => {
  const lines = text.split(/\r?\n/);
  const byId = new Map<string, LiveChannel>();
  let pending: PendingRow | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF:')) {
      const name = extinfName(line).replace(STATUS_MARKER_RE, '').trim();
      if (!name && !attribute(line, 'tvg-id')) {
        pending = null;
        continue;
      }
      const tvgId = attribute(line, 'tvg-id');
      pending = {
        id: (tvgId && tvgId.trim()) || '',
        name,
        logo: attribute(line, 'tvg-logo') || null,
        group: attribute(line, 'group-title') || null,
      };
      continue;
    }

    if (line.startsWith('#EXTVLCOPT:')) {
      if (!pending) continue;
      const value = line.slice('#EXTVLCOPT:'.length);
      const eq = value.indexOf('=');
      if (eq < 0) continue;
      const opt = value.slice(0, eq).trim().toLowerCase();
      const optValue = value.slice(eq + 1).trim();
      if (opt === 'http-referrer' && optValue) pending.referer = optValue;
      else if (opt === 'http-user-agent' && optValue) pending.userAgent = optValue;
      continue;
    }

    if (line.startsWith('#')) continue;

    // A URL row — the pending EXTINF's feed.
    if (pending && isHttpUrl(line)) {
      const row = pending;
      const id = row.id || fnv1a(`${row.name.toLowerCase()}|${line}`);
      const existing = byId.get(id) ?? null;
      const feedUrl = line.split(/\s+/)[0];
      if (existing) {
        if (!existing.feeds.some((f) => f.url === feedUrl)) {
          existing.feeds.push({
            url: feedUrl,
            ...(row.referer ? { referer: row.referer } : {}),
            ...(row.userAgent ? { userAgent: row.userAgent } : {}),
            hls: HLS_URL_RE.test(feedUrl),
          });
        }
      } else {
        byId.set(id, {
          id,
          name: row.name,
          country: country.toLowerCase(),
          logo: row.logo,
          group: row.group,
          feeds: [
            {
              url: feedUrl,
              ...(row.referer ? { referer: row.referer } : {}),
              ...(row.userAgent ? { userAgent: row.userAgent } : {}),
              hls: HLS_URL_RE.test(feedUrl),
            },
          ],
        });
      }
      pending = null;
    }
  }

  return Array.from(byId.values());
};

/**
 * v4.6.1 — parse the GLOBAL index (iptv-org's `index.m3u`, ~11.5k channels)
 * instead of one country playlist. The country playlists are FILTERED
 * SUBSETS — the famous channels (MBC 1/3/4, Al Jazeera, LBC, MTV Lebanon…)
 * are NOT listed under every country the user expects, and some rows
 * (MBC Max) only exist here at all. The global index is the superset, so
 * the TV tab's «الكل» row and the resolver both read it.
 *
 * The channel's country is derived from its tvg-id suffix
 * (`MBC1.ae@SD` → `ae`, `CNN.us@East` → `us`); rows whose id carries no
 * valid 2-letter country keep `''` (the identity then resolves through
 * the global index alone — see LiveTVService.resolveLiveChannel).
 */
export const parseGlobalPlaylist = (text: string): LiveChannel[] => {
  const channels = parseIptvPlaylist(text, '');
  for (const channel of channels) {
    channel.country = globalCountryOfId(channel.id);
  }
  // v4.6.3 — the index lists some stations twice (a tvg-id row + a
  // hash-id row with a second feed under a differently-tagged name);
  // merge them so «الكل» shows one card per station.
  return mergeDuplicateRows(channels);
};

/** `MBC1.ae@SD` → `ae`; `x1a2b3c4` (hash id) → `''`. */
export const globalCountryOfId = (id: string): string => {
  const base = id.split('@', 1)[0];
  const dot = base.lastIndexOf('.');
  if (dot < 0) return '';
  const code = base.slice(dot + 1).trim().toLowerCase();
  return /^[a-z]{2}$/.test(code) ? code : '';
};

/** A hash id (the fnv1a fallback for rows the index lists without a
 * tvg-id): `x` + exactly 8 hex chars. */
const isHashId = (id: string): boolean => /^x[0-9a-f]{8}$/.test(id);

/** v4.6.3 — normalize a channel name for duplicate detection: lowercase,
 * drop a trailing quality tag («(1080p)», «(720i)»), then collapse
 * everything that isn't a letter or digit — «MBC 1 (1080p)» and «mbc1»
 * collide, which is exactly the point: they are the SAME station listed
 * twice (the «عشوائيات التكرارات» report — one row carries the tvg-id,
 * the duplicate is a hash-id row with a second feed). */
const normalizeChannelName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/\((?:\d{3,4}[pi])\)\s*$/i, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * v4.6.3 — kill the index's duplicate rows. A row the index lists WITHOUT
 * a tvg-id (a hash-id row) whose normalized name matches an earlier row
 * WITH a tvg-id is the same station listed twice: merge its feeds into the
 * survivor (dedup by URL) and drop the row, instead of showing two cards
 * for one channel. The tvg-id row keeps the display name/logo/group — it
 * is the canonical entry. Two rows that BOTH carry tvg-ids are NEVER
 * merged (same display name, different stations — the safe call).
 */
export const mergeDuplicateRows = (
  channels: LiveChannel[],
): LiveChannel[] => {
  const byName = new Map<string, LiveChannel>();
  const merged: LiveChannel[] = [];
  for (const channel of channels) {
    const key = normalizeChannelName(channel.name);
    const survivor = key ? byName.get(key) : undefined;
    if (
      survivor &&
      survivor !== channel &&
      isHashId(channel.id) &&
      !isHashId(survivor.id)
    ) {
      for (const feed of channel.feeds) {
        if (!survivor.feeds.some((f) => f.url === feed.url)) {
          survivor.feeds.push(feed);
        }
      }
      continue;
    }
    if (key && !byName.has(key)) byName.set(key, channel);
    merged.push(channel);
  }
  return merged;
};

/** Case-insensitive, diacritic-tolerant channel search within a list. */
export const filterLiveChannels = (
  channels: readonly LiveChannel[],
  query: string,
): LiveChannel[] => {
  const q = query.trim().toLowerCase();
  if (!q) return [...channels];
  return channels.filter((ch) => {
    const name = ch.name.toLowerCase();
    if (name.includes(q)) return true;
    // «mbc1» must find «MBC 1» — collapse non-alphanumerics.
    const compact = name.replace(/[^\p{L}\p{N}]+/gu, '');
    const compactQ = q.replace(/[^\p{L}\p{N}]+/gu, '');
    return !!compactQ && compact.includes(compactQ);
  });
};

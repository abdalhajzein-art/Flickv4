/**
 * Provider engine core contracts.
 *
 * TypeScript translation of CloudStream's `MainAPI` / `ExtractorLink`
 * architecture (GPL-3.0, https://github.com/recloudstream/cloudstream),
 * adapted to Flick's TMDB-first browsing model.
 *
 * Key difference from the legacy `useServers` layer: a Provider emits
 * **every playable link it can find** (each with an explicit quality),
 * instead of resolving "a server" to a single stream. Quality is a
 * first-class citizen, not a side effect of server choice.
 */

import { YOUTUBE_IDENTITY_PREFIX, isYoutubeIdentityUri } from '../utils/youtubeVideoId';
import { isLiveIdentityUri } from '../utils/liveChannelId';

/** A subtitle track attached to a link (VTT/SRT URL). */
export interface ProviderSubtitleFile {
  label: string;
  url: string;
}

/**
 * v4.3.0 — `'youtube'` is a compact video IDENTITY, not a playback
 * surface and not a media URL. At play time the ONE native `<Video>`
 * resolves it to a real HLS/muxed-MP4 URL. No IFrame/WebView is ever
 * mounted inside the player; the existing ExoPlayer progress, seek,
 * buffering, end/error and room-clock contracts stay untouched.
 * Every OTHER link is already a direct HLS/MP4 file.
 */
export type ProviderLinkType = 'hls' | 'mp4' | 'dash' | 'youtube' | 'live';

/**
 * One playable link — the TypeScript twin of CloudStream's `ExtractorLink`.
 *
 * `quality` is the video height in pixels (480, 720, 1080…). `0` means
 * "auto / multi-quality" and is used for HLS master playlists: the player's
 * existing variant machinery (`hlsVariants.ts`) takes over once selected.
 */
export interface ExtractorLink {
  /** Provider/extractor id that produced this link (e.g. `faselhd`). */
  source: string;
  /** Human label shown in lists, e.g. `FaselHD · 1080p`. */
  name: string;
  /**
   * Direct media URL, or a `flick-youtube://watch/<videoId>` identity
   * resolved to a direct URL by the native player. Never a watch/embed
   * PAGE URL and never an IFrame source.
   */
  url: string;
  type: ProviderLinkType;
  /** Video height. 0 = auto (HLS master, switch in player). */
  quality: number;
  /** Referer required by the CDN — merged into headers when playing. */
  referer?: string;
  /** Extra request headers (User-Agent, Origin…). */
  headers?: Record<string, string>;
  subtitles?: ProviderSubtitleFile[];
  /** Content language hint (`ar`, `en`, …) used for sorting/badges. */
  language?: string;
  /** Original page URL (for extractor chains / debugging). */
  parentUrl?: string;
  /**
   * v2.7.0 — display name of the server this link came from (e.g. `Rive`,
   * `عرب سيد`). Used by the server chips + labelled source rows; the
   * static fleet also has a central map (strategy.ts →
   * `providerDisplayName`) so old providers need no edits.
   */
  sourceName?: string;
}

/** A search hit from a provider catalog. */
export interface ProviderSearchResult {
  title: string;
  url: string;
  /** Release year when the site shows it — improves TMDB matching. */
  year?: number | null;
  type?: 'movie' | 'series';
  poster?: string | null;
  /** Normalized title used for matching (already stripped of فيلم/مسلسل…). */
  matchTitle?: string;
}

/** One episode of a series as listed by a provider. */
export interface ProviderEpisode {
  url: string;
  season: number | null;
  episode: number | null;
  title?: string;
  poster?: string | null;
}

/** Result of opening a provider detail page. */
export interface ProviderLoadResponse {
  title: string;
  url: string;
  type: 'movie' | 'series';
  year?: number | null;
  poster?: string | null;
  plot?: string;
  episodes: ProviderEpisode[];
}

/** Metadata taken from TMDB used to drive provider matching. */
export interface TmdbMeta {
  tmdbId: number;
  imdbId?: string | null;
  title: string;
  /** Arabic title from TMDB when available (better matching on Arab sites). */
  arabicTitle?: string | null;
  /**
   * English title from TMDB (v2.6.30). Arab sites index western shows
   * under their English names, and items without an Arabic TMDB
   * translation surface a foreign-script name as arabicTitle — the
   * English title is the only searchable form for those.
   */
  englishTitle?: string | null;
  /**
   * Original-language title from TMDB (e.g. the Turkish name of a Turkish
   * series) — Arab sites usually index those instead of the English one.
   */
  originalTitle?: string | null;
  /**
   * TMDB's original-language code (v2.6.31). Arabic/Turkish-origin shows
   * are indexed on the Arab sites under their ARABIC names only — their
   * TMDB English titles ("Crystal" for كريستال) match OTHER, foreign,
   * shows on the sites. The query builder and scorer use this to stay
   * language-consistent.
   */
  originalLanguage?: string | null;
  year?: number | null;
  mediaType: 'movie' | 'tv';
  season?: number;
  episode?: number;
  /**
   * TMDB's own name for `season` (e.g. الهيبة S5 = "جبل"), when it has
   * one. Arab sites index each season under its own title ("رأس الجبل"),
   * so matching a TMDB season to a site entry needs it (v2.6.29).
   */
  seasonName?: string | null;
  /**
   * v3.4.1 — alternative titles from TMDB (Arabic-script first). Official
   * uploads on YouTube/Dailymotion often use a regional or older spelling
   * of the show that the primary title never matches; the providers walk
   * these as extra search names and accept a candidate matching any one
   * of them.
   */
  altTitles?: string[] | null;
  /**
   * v3.5.0 — top-billed cast names (TMDB credits, max 6). Sites and
   * uploads that declare their cast are the only reliable way to tell
   * two same-titled productions apart (Syrian vs Gulf «كسر الخواطر»).
   */
  castNames?: string[] | null;
}

/**
 * v2.7.0 — what KIND of source a provider is. The strategy layer
 * (`strategy.ts`) routes on this: the external-servers lane (embed
 * scrapers + TMDB APIs) serves foreign content only; the sites and
 * official-upload tiers serve both (see strategy.ts for the tier table).
 */
export type ProviderKind =
  | 'embed-server'
  | 'direct-api'
  | 'site'
  | 'official';

/**
 * The provider contract — a trimmed translation of CloudStream's `MainAPI`.
 *
 * Two flavours of provider exist:
 *  - **Scraping providers** (Arabic sites) implement search/load/loadLinks.
 *  - **TMDB-keyed providers** (Vidrock/Videasy/Vidzee APIs) implement
 *    `resolveTmdb` only — their "search" is the TMDB id itself.
 */
export interface Provider {
  /** Stable id, e.g. `faselhd`. */
  id: string;
  /** Display name. */
  name: string;
  /** Content language. Used for sorting and UI badges. */
  lang: 'ar' | 'en';
  /** Base site URL. Can be swapped at runtime by remote config. */
  mainUrl: string;
  /** Higher = tried first / ranked higher among equal qualities. */
  priority?: number;
  /** v2.7.0 — provider kind for the strategy layer + UI grouping. */
  kind?: ProviderKind;
  /** Search the site catalog. */
  search(query: string): Promise<ProviderSearchResult[]>;
  /** Open a detail page and extract episodes (series) or nothing (movie). */
  load(url: string): Promise<ProviderLoadResponse | null>;
  /**
   * Extract every playable link for a movie page / episode page URL.
   * Implementations should invoke `onLink` for each link as soon as it is
   * ready (progressive UI), and resolve when done.
   */
  loadLinks(
    url: string,
    onLink: (link: ExtractorLink) => void,
  ): Promise<void>;
  // v2.8.0 — the `fallbackTier` field is DELETED. The strategy layer
  // (src/providers/strategy.ts → strategyWaveFor) is the single source
  // of truth for which wave a provider runs in; per-provider tier fields
  // had already drifted from the real table once (the v2.7.0 lesson).
}

/**
 * A provider that resolves streams directly from a TMDB id (the English
 * API-based sources). Bypasses search/load entirely.
 */
export interface TmdbDirectProvider extends Provider {
  resolveTmdb(
    meta: TmdbMeta,
    onLink: (link: ExtractorLink) => void,
  ): Promise<void>;
}

export const isTmdbDirectProvider = (
  p: Provider,
): p is TmdbDirectProvider =>
  typeof (p as TmdbDirectProvider).resolveTmdb === 'function';

/**
 * A host extractor — the twin of CloudStream's `ExtractorApi`. Given an
 * embed page URL (iframe src), returns direct playable links.
 */
export interface HostExtractor {
  /** Matches embed URLs this extractor can handle. */
  matches(url: string): boolean;
  extract(
    url: string,
    referer: string,
    onLink: (link: ExtractorLink) => void,
  ): Promise<void>;
}

/** Map a quality label (`1080p`, `HD`, `4K`) to a height. */
export const qualityFromLabel = (label: string | null | undefined): number => {
  if (!label) return 0;
  const m = /(\d{3,4})\s*p?/i.exec(label.replace(/\s+/g, ' '));
  if (m) return Number(m[1]);
  const l = label.toLowerCase();
  if (l.includes('4k') || l.includes('2160')) return 2160;
  if (l.includes('2k') || l.includes('1440')) return 1440;
  if (l.includes('hd')) return 720;
  if (l.includes('sd')) return 480;
  return 0;
};

/** Infer the link type from a URL (mirrors CloudStream's inferTypeFromUrl). */
export const inferLinkType = (url: string): ProviderLinkType => {
  if (url.startsWith(YOUTUBE_IDENTITY_PREFIX)) return 'youtube';
  if (isLiveIdentityUri(url)) return 'live';
  const clean = url.split('?')[0].toLowerCase();
  if (clean.endsWith('.m3u8') || /[?&](type|ext)=m3u8\b/i.test(url)) {
    return 'hls';
  }
  if (clean.endsWith('.mpd')) return 'dash';
  if (/\.(mp4|mkv|webm|avi|m4v|mov)/.test(clean)) return 'mp4';
  if (/[?&]type=video\b/i.test(url)) return 'mp4';
  // Default to mp4: direct file links are the common case on Arabic sites.
  return 'mp4';
};

/** Merge referer into a headers map for playback/download.
 *
 * v2.8.0 — PROBE/PLAYER UA ALIGNMENT. The pre-flight probe sends
 * `User-Agent: PROVIDER_UA` (a current-era mobile Chrome), but the player
 * used to receive ONLY the Referer — ExoPlayer then introduced itself
 * with its default `ExoPlayerLib/…` UA, and CDNs that 403 non-browser
 * UAs answered the probe with 200 and the PLAYER with 403: a link the
 * gate just verified as healthy died the moment it played. The probe
 * and the player now send the SAME headers — whatever the link carries,
 * plus the provider UA when none is set.
 */
export const linkHeaders = (link: ExtractorLink): Record<string, string> => {
  // A video identity is not an HTTP file: the native resolver supplies
  // the real media URL and its own playback headers at mount time. The
  // v4.6.0 live-channel identity follows the same law (its feeds may
  // each pin their OWN referer/UA — stamped at resolve time, not here).
  if (
    link.type === 'youtube' ||
    link.type === 'live' ||
    isYoutubeIdentityUri(link.url) ||
    isLiveIdentityUri(link.url)
  )
    return {};
  const headers: Record<string, string> = { ...(link.headers ?? {}) };
  if (
    link.referer &&
    !Object.keys(headers).some((k) => k.toLowerCase() === 'referer')
  ) {
    headers.Referer = link.referer;
  }
  if (
    !Object.keys(headers).some((k) => k.toLowerCase() === 'user-agent')
  ) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires -- inline require keeps types.ts import-free
    // (PROVIDER_UA lives in http.ts; importing it here would add an
    //  http→types edge the extractor tree already depends on, so the
    //  string is duplicated ONCE — kept in sync by the regression test.)
    headers['User-Agent'] =
      'Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36';
  }
  return headers;
};

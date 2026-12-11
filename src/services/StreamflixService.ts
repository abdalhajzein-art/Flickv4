import { cbc, gcm } from '@noble/ciphers/aes.js';
import { bytesToUtf8, hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { isPartyStreamUri, partySourceKind } from '@/src/party/protocol';
import { fetchHlsVariants, type Variant } from '@/src/utils/hlsVariants';

const TAG = '[Streamflix]';
// eslint-disable-next-line no-console
const log = (...args: unknown[]) => console.log(TAG, ...args);

const shortUrl = (url: string): string => {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.slice(0, 120);
  }
};

const MAIN_URL = 'https://vidrock.net';
const STREAM_KEY = hexToBytes(
  '7f3e9c2a8b5d1f4e6a9c3b7d2e5f8a1c4b6d9e2f5a8c1b4d7e9f2a5c8b1d4e7f',
);
const REQUEST_TIMEOUT_MS = 15000;
const USER_AGENT =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36';


export const STREAMFLIX_SERVER_ID = 'streamflix';

export const STREAMFLIX_PLAYBACK_HEADERS: Record<string, string> = {
  Referer: `${MAIN_URL}/`,
  Origin: MAIN_URL,
  'User-Agent': USER_AGENT,
};

export interface StreamflixResolveRequest {
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  season?: number;
  episode?: number;
  title?: string;
  year?: string;
  imdbId?: string | null;
}

export interface StreamflixSubtitle {
  label: string;
  file: string;
}

export interface StreamflixSource {
  id: string;
  name: string;
  language?: string;
  kind: 'hls' | 'file';
  uri: string;
  headers: Record<string, string>;
  subtitles: StreamflixSubtitle[];
  extractor: 'vidrock' | 'flixquest';
  extractUrl?: string;
}

export interface StreamflixResolvedStream {
  uri: string;
  kind: 'file' | 'hls';
  id?: string;
  name?: string;
  headers?: Record<string, string>;
  subtitles?: StreamflixSubtitle[];
}

interface VidrockSource {
  url?: string | null;
  type?: string | null;
  language?: string | null;
  flag?: string | null;
}

interface AtlasQuality {
  resolution?: number;
  url?: string;
}

const base64ToBytes = (payload: string, urlSafe = false): Uint8Array => {
  const normalized = urlSafe
    ? payload.replace(/-/g, '+').replace(/_/g, '/')
    : payload;
  const padded =
    normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = globalThis.atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
};

const decryptVidrockUrl = (payload: string): string | null => {
  try {
    const packed = base64ToBytes(payload, true);
    if (packed.length < 28) return null;
    const nonce = packed.subarray(0, 12);
    const ciphertextAndTag = packed.subarray(12);
    const url = bytesToUtf8(gcm(STREAM_KEY, nonce).decrypt(ciphertextAndTag)).trim();
    return /^https?:\/\//i.test(url) ? url : null;
  } catch (error) {
    log('decrypt: fail', error instanceof Error ? error.message : error);
    return null;
  }
};

const kindOf = (type: string | null | undefined, url: string): 'hls' | 'file' => {
  if (String(type).toLowerCase() === 'hls' || /\.m3u8(\?|#|$)/i.test(url)) {
    return 'hls';
  }
  return partySourceKind(url);
};

const isEnglish = (language?: string | null, flag?: string | null): boolean => {
  const lang = String(language || '').toLowerCase();
  const fl = String(flag || '').toLowerCase();
  return lang === 'english' || fl === 'us';
};

const streamflixFetch = async (
  url: string,
  init: RequestInit = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        ...init.headers,
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
};

const pickAtlasMp4 = async (listUrl: string): Promise<string | null> => {
  try {
    log('atlas: fetch', shortUrl(listUrl));
    const res = await streamflixFetch(listUrl, {
      headers: { Referer: `${MAIN_URL}/`, Origin: MAIN_URL },
    });
    if (!res.ok) {
      log('atlas: http', res.status);
      return null;
    }
    const qualities = (await res.json()) as AtlasQuality[];
    if (!Array.isArray(qualities)) return null;
    const highest = qualities
      .filter((q) => typeof q.url === 'string' && q.url)
      .sort((a, b) => (b.resolution ?? 0) - (a.resolution ?? 0))[0];
    if (!highest?.url || !/^https?:\/\//i.test(highest.url)) return null;
    log('atlas: pick', highest.resolution, shortUrl(highest.url));
    return highest.url;
  } catch (error) {
    log('atlas: error', error instanceof Error ? error.message : error);
    return null;
  }
};

const slugId = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

const listVidrock = async (
  req: StreamflixResolveRequest,
): Promise<StreamflixSource[]> => {
  const tmdbId = Number(req.tmdbId);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return [];
  const isTv =
    req.mediaType === 'tv' && req.season != null && req.episode != null;
  const apiUrl = isTv
    ? `${MAIN_URL}/api/tv/${tmdbId}/${req.season}/${req.episode}`
    : `${MAIN_URL}/api/movie/${tmdbId}`;
  log('vidrock: GET', apiUrl);
  const res = await streamflixFetch(apiUrl, {
    headers: { Referer: `${MAIN_URL}/`, Origin: MAIN_URL },
  });
  if (!res.ok) {
    log('vidrock: http', res.status);
    return [];
  }
  const body = (await res.json()) as Record<string, VidrockSource>;
  if (!body || typeof body !== 'object') return [];

  const entries = Object.entries(body).sort(([aName, a], [bName, b]) => {
    const aEn = isEnglish(a.language, a.flag) ? 1 : 0;
    const bEn = isEnglish(b.language, b.flag) ? 1 : 0;
    if (aEn !== bEn) return bEn - aEn;
    if (aName.toLowerCase() === 'atlas') return 1;
    if (bName.toLowerCase() === 'atlas') return -1;
    return 0;
  });

  const sources: StreamflixSource[] = [];
  for (const [name, data] of entries) {
    const packed = typeof data?.url === 'string' ? data.url.trim() : '';
    if (!packed) continue;
    let url = decryptVidrockUrl(packed);
    if (!url) continue;
    let kind = kindOf(data.type, url);
    if (!isPartyStreamUri(url) && !/\.m3u8(\?|#|$)/i.test(url)) {
      const mp4 = await pickAtlasMp4(url);
      if (mp4) {
        url = mp4;
        kind = partySourceKind(mp4);
      } else if (name.toLowerCase() === 'atlas') {
        continue;
      }
    }
    const language = data.language || undefined;
    sources.push({
      id: `vidrock-${slugId(name)}`,
      name: `${name} (Vidrock)`,
      language,
      kind,
      uri: url,
      headers: { ...STREAMFLIX_PLAYBACK_HEADERS },
      subtitles: [],
      extractor: 'vidrock',
    });
    log('vidrock: source', name, language, kind, shortUrl(url));
  }
  return sources;
};

const listSources = async (
  req: StreamflixResolveRequest,
): Promise<StreamflixSource[]> => {
  log(
    'list:',
    req.mediaType,
    req.tmdbId,
    req.mediaType === 'tv' ? `${req.season}x${req.episode}` : 'movie',
  );
  let vidrock: StreamflixSource[] = [];
  try {
    vidrock = await listVidrock(req);
  } catch (error) {
    log('vidrock: error', error instanceof Error ? error.message : error);
  }
  const sources = [...vidrock];
  log(
    'list: ok',
    sources.length,
    sources.map((s) => s.name).join(', ') || '(none)',
  );
  return sources;
};

const resolveSource = async (
  source: StreamflixSource,
): Promise<StreamflixSource | null> => {
  if (source.uri) return source;
  try {
  } catch (error) {
    log('resolveSource: error', source.name, error instanceof Error ? error.message : error);
  }
  return null;
};

const resolve = async (
  req: StreamflixResolveRequest,
): Promise<StreamflixResolvedStream | null> => {
  const sources = await listSources(req);
  for (const source of sources) {
    const resolved = await resolveSource(source);
    if (resolved?.uri) {
      return {
        uri: resolved.uri,
        kind: resolved.kind,
        id: resolved.id,
        name: resolved.name,
        headers: resolved.headers,
        subtitles: resolved.subtitles,
      };
    }
  }
  return null;
};

export const isStreamflixServer = (server: {
  resolver?: string;
  id?: string;
}): boolean =>
  server.resolver === 'streamflix' || server.id === STREAMFLIX_SERVER_ID;

// ---------------------------------------------------------------------------
// Source quality ladders — the cross-source quality menu.
//
// Each vidrock source ships ONE quality ladder: most are single-quality (a
// 1-rendition master or a bare media playlist whose URL encodes the height,
// e.g. .../hls/<hash>/720/index_287.m3u8), some are true multi-variant ABR
// masters (the Wolf of Wall Street / Nova case: 2160/1080/720/360). The
// player's quality menu therefore aggregates the ladders of ALL listed
// sources — picking a quality that lives on a different source switches the
// source (position preserved), picking one on the active source is a live
// ABR track re-selection.
// ---------------------------------------------------------------------------

/** One selectable quality on one source. */
export interface SourceQualityEntry {
  /** Pixel height; 0 = unknown (still listed, labeled "original"). */
  height: number;
  /** Peak bandwidth in bps; 0 = unknown. */
  bandwidth: number;
  /** "720p" / "Original". */
  label: string;
  /** Child-playlist URI for multi-variant masters (unused for singles). */
  variantUri?: string;
}

/** The full quality list of a single source. Empty = unknown/not probeable. */
export interface SourceLadder {
  sourceId: string;
  entries: SourceQualityEntry[];
}

/** Module cache: probing fetches each source's playlist once per URI.
 * Signed URLs (Expires/Signature) make repeat probes pointless anyway. */
const ladderCache = new Map<string, SourceLadder>();

/** Infer a single quality height from a media-playlist URL whose path names
 * it — the hscow-style `/hls/<hash>/<height>/index.m3u8` layout. */
const heightFromMediaUrl = (uri: string): number | null => {
  const m = /[/_-](\d{3,4})(?:p)?(?:[/_.]|$)/i.exec(uri);
  if (!m) return null;
  const h = Number(m[1]);
  return h >= 240 && h <= 4320 ? h : null;
};

export const probeSourceLadder = async (
  source: StreamflixSource,
): Promise<SourceLadder> => {
  const empty: SourceLadder = { sourceId: source.id, entries: [] };
  const uri = source.uri;
  if (!uri || source.kind !== 'hls' || !/\.m3u8(\?|#|$)/i.test(uri)) {
    return empty;
  }
  const cached = ladderCache.get(uri);
  if (cached) return cached;

  const variants = await fetchHlsVariants(uri, source.headers);
  let ladder: SourceLadder;
  if (variants.length > 1) {
    // A true ABR master: every rendition is a quality choice.
    ladder = {
      sourceId: source.id,
      entries: variants.map((v: Variant) => ({
        height: v.height,
        bandwidth: v.bandwidth,
        label: v.label,
        variantUri: v.uri,
      })),
    };
  } else if (variants.length === 1) {
    // A 1-rendition master: the source IS this quality.
    ladder = {
      sourceId: source.id,
      entries: [
        {
          height: variants[0].height,
          bandwidth: variants[0].bandwidth,
          label: variants[0].label,
        },
      ],
    };
  } else {
    // A bare media playlist — the URL usually names its height.
    const height = heightFromMediaUrl(uri);
    ladder = height
      ? {
          sourceId: source.id,
          entries: [{ height, bandwidth: 0, label: `${height}p` }],
        }
      : empty;
  }
  ladderCache.set(uri, ladder);
  return ladder;
};

export const StreamflixService = {
  listSources,
  resolveSource,
  resolve,
};

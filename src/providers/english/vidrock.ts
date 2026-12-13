/**
 * Vidrock provider — port of Flick's StreamflixService Vidrock leg
 * (GPL-3.0 lineage, from the original Flickv4 provider), with one critical fix:
 * the Atlas quality ladder is emitted **in full** instead of only its
 * highest rung. That was the root cause of "some titles show a single
 * quality": the API handed us every quality and we threw all but one away.
 */

import { gcm } from '@noble/ciphers/aes.js';
import { bytesToUtf8, hexToBytes } from '@noble/ciphers/utils.js';
import type {
  ExtractorLink,
  Provider,
  ProviderLoadResponse,
  ProviderSearchResult,
  TmdbDirectProvider,
  TmdbMeta,
} from '../types';
import { httpGet, httpJson } from '../http';

const MAIN_URL = 'https://vidrock.net';
const STREAM_KEY = hexToBytes(
  '7f3e9c2a8b5d1f4e6a9c3b7d2e5f8a1c4b6d9e2f5a8c1b4d7e9f2a5c8b1d4e7f',
);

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
    const url = bytesToUtf8(
      gcm(STREAM_KEY, nonce).decrypt(ciphertextAndTag),
    ).trim();
    return /^https?:\/\//i.test(url) ? url : null;
  } catch {
    return null;
  }
};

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

/** All rungs of an Atlas ladder — the fix for the single-quality bug. */
const listAtlasQualities = async (
  listUrl: string,
): Promise<{ quality: number; url: string }[]> => {
  try {
    const res = await httpGet(listUrl, {
      headers: { Accept: 'application/json' },
      referer: `${MAIN_URL}/`,
    });
    if (!res.ok) return [];
    const qualities = JSON.parse(res.text) as AtlasQuality[];
    if (!Array.isArray(qualities)) return [];
    return qualities
      .filter((q) => typeof q.url === 'string' && /^https?:\/\//i.test(q.url!))
      .map((q) => ({ quality: q.resolution ?? 0, url: q.url as string }))
      .sort((a, b) => b.quality - a.quality);
  } catch {
    return [];
  }
};

export const vidrockProvider: TmdbDirectProvider = {
  id: 'vidrock',
  name: 'Vidrock',
  lang: 'en',
  mainUrl: MAIN_URL,
  priority: 9,

  async search() {
    // TMDB-keyed API — no catalog search.
    return [];
  },
  async load() {
    return null;
  },

  async resolveTmdb(meta: TmdbMeta, onLink) {
    const tmdbId = meta.tmdbId;
    const isTv =
      meta.mediaType === 'tv' && meta.season != null && meta.episode != null;
    const apiUrl = isTv
      ? `${MAIN_URL}/api/tv/${tmdbId}/${meta.season}/${meta.episode}`
      : `${MAIN_URL}/api/movie/${tmdbId}`;

    const res = await httpGet(apiUrl, {
      headers: { Accept: 'application/json', Referer: `${MAIN_URL}/` },
    });
    if (!res.ok) return;
    let body: Record<string, VidrockSource>;
    try {
      body = JSON.parse(res.text);
    } catch {
      return;
    }
    if (!body || typeof body !== 'object') return;

    const isEnglish = (language?: string | null, flag?: string | null): boolean => {
      const lang = String(language || '').toLowerCase();
      const fl = String(flag || '').toLowerCase();
      return lang === 'english' || fl === 'us';
    };

    const entries = Object.entries(body).sort(([aName, a], [bName, b]) => {
      const aEn = isEnglish(a.language, a.flag) ? 1 : 0;
      const bEn = isEnglish(b.language, b.flag) ? 1 : 0;
      if (aEn !== bEn) return bEn - aEn;
      if (aName.toLowerCase() === 'atlas') return 1;
      if (bName.toLowerCase() === 'atlas') return -1;
      return 0;
    });

    for (const [name, data] of entries) {
      const packed = typeof data?.url === 'string' ? data.url.trim() : '';
      if (!packed) continue;
      const url = decryptVidrockUrl(packed);
      if (!url) continue;

      if (/\.m3u8(\?|#|$)/i.test(url)) {
        // HLS master — leave quality at 0 (auto): the player's variant
        // machinery exposes every rung once it starts.
        onLink({
          source: 'vidrock',
          name: `${name} (Vidrock) · تلقائي`,
          url,
          type: 'hls',
          quality: 0,
          referer: MAIN_URL,
          headers: {
            Referer: `${MAIN_URL}/`,
            Origin: MAIN_URL,
          },
          language: data.language?.toLowerCase() ?? 'en',
        });
        continue;
      }

      // MP4 ladders (Atlas & friends): emit EVERY quality.
      const ladder = await listAtlasQualities(url);
      if (ladder.length) {
        for (const rung of ladder) {
          onLink({
            source: 'vidrock',
            name: `${name} (Vidrock) · ${rung.quality || '?'}p`,
            url: rung.url,
            type: 'mp4',
            quality: rung.quality,
            referer: MAIN_URL,
            headers: { Referer: `${MAIN_URL}/`, Origin: MAIN_URL },
            language: data.language?.toLowerCase() ?? 'en',
          });
        }
      } else if (name.toLowerCase() !== 'atlas') {
        onLink({
          source: 'vidrock',
          name: `${name} (Vidrock)`,
          url,
          type: 'mp4',
          quality: 0,
          referer: MAIN_URL,
          headers: { Referer: `${MAIN_URL}/`, Origin: MAIN_URL },
          language: data.language?.toLowerCase() ?? 'en',
        });
      }
    }
  },

  async loadLinks() {
    // TMDB-direct provider; the registry calls resolveTmdb instead.
  },
};

export const vidrockStubProvider: Provider = vidrockProvider;
export type { ProviderLoadResponse, ProviderSearchResult, ExtractorLink };

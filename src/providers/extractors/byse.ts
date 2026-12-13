/**
 * Byse extractor — MySeed's ("عرب سيد") «سيرفر 3» for the 2026 Voe-SPA
 * family (bysezejataos.com / bysezejatas.com, observed live 2026-12).
 *
 * These hosts are NOT server-rendered Voe pages anymore — they ship a
 * React/Vite SPA ("Byse Frontend") whose raw HTML carries no sources,
 * which is why the classic voe extractor's marker scan emits nothing
 * for them (the v3.2.0 field symptom: ليل E1 showed only the native
 * cdn.makeup link while its watch page offered FOUR servers).
 *
 * Reverse-engineered live from the SPA's own bundles
 * (videoPagesBundle--xdPQ1N1.js + pow-BVoJR6z4.js, 2026-12-11):
 *
 *   GET https://<host>/api/videos/<code>/   ← PUBLIC, no PoW, same
 *                                            origin as the /e/ page
 *     → { title, duration_seconds, playback: { algorithm:"AES-256-GCM",
 *         version, iv, payload, key_parts: [b64url…] }, … }
 *
 * The playback sources are AES-256-GCM encrypted but the KEY TRAVELS
 * WITH THE PAYLOAD — key_parts, ordered by the ys/La rule: for version
 * n (1..20) with both indices in range the key is
 * concat(b64url(parts[n-1]), b64url(parts[30-n])) — wait, (n, 31-n)
 * one-based → parts[n-1] and parts[31-n-1] = parts[30-n]; otherwise
 * all parts concatenated. (Proven live: version "5", 30 parts →
 * 32-byte key, ليل E1 decrypts to a 1080p HLS manifest.)
 *
 * The PoW gate (custom hashcash — 4-word state + 512-word PRNG in
 * pow.js, ported and verified in scripts/byse-pow-experiment.py) only
 * guards the stream-token/download surface; the playback config
 * endpoint needs no token at all. Verified end-to-end live 2026-12-11.
 */

import { gcm } from '@noble/ciphers/aes.js';
import { bytesToUtf8 } from '@noble/ciphers/utils.js';
import type { ExtractorLink, HostExtractor } from '../types';
import { httpGet } from '../http';
import { inferLinkType } from '../types';

/** Observed live Byse-family hosts (2026-12). The content-shape gates
 *  (a playback object with key_parts + AES-GCM) guard against
 *  false-positive domains. */
const BYSE_DOMAINS = [
  'bysezejataos\\.com',
  'bysezejatas\\.com',
];

const BYSE_MATCH_RE = new RegExp(`(^|//|\\.)(${BYSE_DOMAINS.join('|')})/`, 'i');

/** base64url → bytes (the vidrock.ts idiom). */
const b64urlToBytes = (payload: string): Uint8Array => {
  const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
  const padded =
    normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = globalThis.atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
};

/** ys + xs from the SPA: the version selects a SWAP PAIR of key parts
 *  (one-based indices n and 31-n); when both are in range the key is
 *  exactly those two parts, otherwise every part, base64url-decoded
 *  and concatenated. */
const deriveByseKey = (
  version: string | undefined,
  keyParts: string[],
): Uint8Array => {
  const parts = keyParts.filter((p) => typeof p === 'string' && p.length > 0);
  let chosen = parts;
  const n = Number(String(version ?? '').trim());
  if (Number.isInteger(n) && n >= 1 && n <= 20) {
    const a = n;
    const b = 31 - n;
    if (a >= 1 && a <= parts.length && b >= 1 && b <= parts.length) {
      const swapped = [parts[a - 1], parts[b - 1]].filter(
        (p) => typeof p === 'string' && p.length > 0,
      );
      if (swapped.length > 0) chosen = swapped;
    }
  }
  const decoded = chosen.map(b64urlToBytes);
  const total = decoded.reduce((acc, d) => acc + d.length, 0);
  const key = new Uint8Array(total);
  let offset = 0;
  for (const d of decoded) {
    key.set(d, offset);
    offset += d.length;
  }
  return key;
};

interface BysePlayback {
  algorithm?: string;
  version?: string;
  iv?: string;
  payload?: string;
  key_parts?: string[];
}

interface ByseSource {
  /** "x" for the HLS master (auto ladder) — NOT a number. */
  quality?: string | number;
  label?: string;
  mime_type?: string;
  url?: string;
  height?: number;
}

interface ByseVideoInfo {
  playback?: BysePlayback;
  premium_only?: boolean;
}

export const byseExtractor: HostExtractor = {
  matches: (url) => BYSE_MATCH_RE.test(url),

  async extract(url, referer, onLink) {
    const code = /\/e\/([A-Za-z0-9_-]{6,})/.exec(new URL(url).pathname)?.[1];
    if (!code) return;
    const origin = new URL(url).origin;

    // The playback configuration is public — no captcha, no PoW.
    const res = await httpGet(`${origin}/api/videos/${code}/`, {
      referer: url,
      timeoutMs: 30_000,
    });
    if (!res.ok) return;
    let info: ByseVideoInfo;
    try {
      info = JSON.parse(res.text) as ByseVideoInfo;
    } catch {
      return;
    }
    const pb = info.playback;
    if (!pb?.payload || !pb.iv || !Array.isArray(pb.key_parts)) return;

    let plain: Uint8Array;
    try {
      const key = deriveByseKey(pb.version, pb.key_parts);
      plain = gcm(key, b64urlToBytes(pb.iv)).decrypt(b64urlToBytes(pb.payload));
    } catch {
      return;
    }
    let cfg: { sources?: ByseSource[] };
    try {
      cfg = JSON.parse(bytesToUtf8(plain)) as { sources?: ByseSource[] };
    } catch {
      return;
    }
    for (const src of cfg.sources ?? []) {
      if (!src?.url || !/^https?:\/\//i.test(src.url)) continue;
      // The master manifest reports quality:"x" (auto); the real rung
      // lives in height (1080) or the "1080p" label.
      const fromHeight =
        typeof src.height === 'number' && src.height > 0 ? src.height : 0;
      const fromLabel = Number(/(\d{3,4})p?/i.exec(String(src.label ?? ''))?.[1] ?? 0);
      const quality = fromHeight || fromLabel || 0;
      onLink({
        source: 'byse',
        name: quality ? `Byse · ${quality}p` : 'Byse (HLS)',
        url: src.url,
        type: inferLinkType(src.url),
        quality,
        referer: origin,
        language: 'ar',
      });
    }
  },
};

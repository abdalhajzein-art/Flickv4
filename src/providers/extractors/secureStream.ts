/**
 * Wecima-family `secure_stream` extractor (v2.6.41).
 *
 * Wecima/shahid4u older uploads (and some episode pages where the
 * data-watch list is EMPTY) link their only file as:
 *
 *   https://akhbarworld.online/?secure_stream=<payload>.<signature>
 *   https://mycima-my.com/?secure_stream=<payload>.<signature>
 *
 * The payload is URL-safe base64 of a ZLIB stream (`78 9c` magic —
 * probed live; NOT raw gzip) that decompresses to the REAL media URL:
 *
 *   eJzLKCkp… → https://link.mycima.cv/<hash>   (verified live)
 *
 * The gateway 302s to that URL anyway — decoding it ourselves removes
 * a redirect hop (and survives hosts whose 302 breaks). Emit the
 * decoded URL directly; the pre-flight probe then filters hosts that
 * answer 5xx (mycima.cv currently does — half the family's CDN edges
 * are flaky; probeLink + failover walk handle that at runtime).
 *
 * Implementation: RN 0.86 ships Hermes with the WHATWG
 * CompressionStream/DecompressionStream API — `deflate` mode
 * auto-detects and strips the zlib wrapper, no pako needed.
 */

import type { ExtractorLink, HostExtractor } from '../types';
import { inferLinkType } from '../types';

/** URL-safe base64 decode (in the RN/JS environment, no Buffer). */
const urlSafeAtob = (payload: string): Uint8Array => {
  const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = globalThis.atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
};

/** ZLIB (78 9c) / gzip → text via the platform's DecompressionStream
 *  (`deflate` mode auto-detects the zlib wrapper). */
const inflateText = async (bytes: Uint8Array): Promise<string | null> => {
  const DS = globalThis.DecompressionStream;
  if (typeof DS !== 'function') return null;
  for (const format of ['deflate', 'gzip'] as const) {
    try {
      const stream = new Blob([bytes as BlobPart])
        .stream()
        .pipeThrough(new DS(format) as unknown as ReadableWritablePair);
      const text = await new Response(stream).text();
      if (text) return text;
    } catch {
      // try the next format
    }
  }
  return null;
};

export const secureStreamExtractor: HostExtractor = {
  matches: (url) => /[?&]secure_stream=/.test(url),

  async extract(url, referer, onLink) {
    const param = /[?&]secure_stream=([^&]+)/.exec(url)?.[1];
    if (!param) return;
    const payload = decodeURIComponent(param).split('.')[0];
    const target = await inflateText(urlSafeAtob(payload));
    if (!target || !/^https?:\/\//i.test(target)) return;
    onLink({
      source: 'wecima-ss',
      name: 'Wecima Family · تنزيل',
      url: target,
      type: inferLinkType(target),
      quality: 0,
      referer,
      language: 'ar',
    });
  },
};

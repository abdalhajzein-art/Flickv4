/**
 * Vidmoly extractor — translation of the Arabic extensions pack's `Vidmoly`
 * (ImZaw/cloudstream-extensions-arabic, GPL-3.0).
 */

import type { ExtractorLink, HostExtractor } from '../types';
import { httpGet } from '../http';
import { inferLinkType } from '../types';

export const vidmolyExtractor: HostExtractor = {
  // `(^|\/\/|\.)` — the host may sit at the string start (bare), after
  // the `//` of a scheme, or after a dot (subdomain). The old `(^|\.)`
  // form never matched `https://vidmoly.net/…` (host preceded by `//`).
  matches: (url) => /(^|\/\/|\.)vidmoly\.[a-z]{2,}\//i.test(url),
  async extract(url, referer, onLink) {
    const page = await httpGet(url);
    if (!page.ok) return;
    const marker = 'sources: [{file:"';
    const idx = page.text.indexOf(marker);
    if (idx < 0) return;
    const rest = page.text.slice(idx + marker.length);
    const m3u8 = rest.split('"}],')[0];
    if (!m3u8 || !/^https?:\/\//.test(m3u8)) return;

    onLink({
      source: 'vidmoly',
      name: 'Vidmoly',
      url: m3u8,
      type: inferLinkType(m3u8),
      quality: 0,
      referer: referer || 'https://vidmoly.to/',
    });
  },
};

/**
 * Uqload extractor — same `sources: [{file:"…"}]` shape used by Uqload
 * embeds (a common host on Arabic sites' server lists).
 */
export const uqloadExtractor: HostExtractor = {
  matches: (url) => /(^|\/\/|\.)uqload\.[a-z]{2,}\//i.test(url),
  async extract(url, referer, onLink) {
    const page = await httpGet(url, { referer });
    if (!page.ok) return;
    const patterns = [
      /sources:\s*\[\{\s*file:\s*["']([^"']+)["']/i,
      /["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i,
      /["'](https?:\/\/[^"']+\.mp4[^"']*)["']/i,
    ];
    for (const re of patterns) {
      const m = re.exec(page.text);
      if (m?.[1] && /^https?:\/\//.test(m[1])) {
        onLink({
          source: 'uqload',
          name: 'Uqload',
          url: m[1],
          type: inferLinkType(m[1]),
          quality: 0,
          referer: referer || 'https://uqload.co/',
        });
        return;
      }
    }
  },
};

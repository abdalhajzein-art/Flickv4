/**
 * Voe.sx extractor — translation of the Arabic extensions pack's `VoeSx`
 * (ImZaw/cloudstream-extensions-arabic, GPL-3.0). Both the hls and mp4
 * mirrors are emitted.
 *
 * v3.2.0 — the ROTATING MIRROR DOMAINS. Voe serves the same page through
 * dozens of throwaway hosts; the pre-3.2.0 `matches` knew only voe.sx
 * and voe-unblock.*, so mirrors like audaciousdefaulthouse.com never
 * even routed to this extractor. The list below is the observed set —
 * the real guard against wrong domains stays CONTENT-shaped (`sources`
 * + `'hls'` markers, line 17): a false-positive domain simply emits
 * nothing.
 *
 * v3.2.1 — the bysezejataos/bysezejatas hosts REMOVED: they are not
 * classic Voe pages but a React/Vite SPA ("Byse Frontend") with no
 * sources in the raw HTML; `byse.ts` owns them now.
 */

import type { ExtractorLink, HostExtractor } from '../types';
import { httpGet } from '../http';

/** Observed live Voe-family hosts (2026-12) — CLASSIC server-rendered
 *  Voe pages only. The bysezejataos/bysezejatas hosts ship a React/Vite
 *  SPA whose raw HTML carries no sources at all; they belong to the
 *  dedicated `byse.ts` extractor (v3.2.1), NOT here. */
const VOE_DOMAINS = [
  'voe\\.sx',
  'voe-unblock\\.[a-z]{2,}', // covers voe-unblock.com/net/… TLD rotation
  'audaciousdefaulthouse\\.com',
  'thomaset\\.al',
  'tinylink\\.tv',
];

const VOE_MATCH_RE = new RegExp(
  `(^|//|\\.)(${VOE_DOMAINS.join('|')})/`,
  'i',
);

export const voeExtractor: HostExtractor = {
  matches: (url) => VOE_MATCH_RE.test(url),
  async extract(url, referer, onLink) {
    const page = await httpGet(url);
    if (!page.ok) return;
    const html = page.text;
    if (!html.includes('sources') && !html.includes("'hls'")) return;

    const after = (marker: string): string | null => {
      const idx = html.indexOf(marker);
      if (idx < 0) return null;
      const rest = html.slice(idx + marker.length);
      const end = rest.indexOf("'");
      return end > 0 ? rest.slice(0, end) : null;
    };

    const m3u8 = after("'hls': '");
    const mp4 = after("'mp4': '");
    const qMatch = /'video_height':\s*(\d+)/.exec(html);
    const quality = qMatch ? Number(qMatch[1]) : 0;

    if (m3u8 && /^https?:\/\//.test(m3u8)) {
      onLink({
        source: 'voe',
        name: quality ? `Voe · ${quality}p (HLS)` : 'Voe (HLS)',
        url: m3u8,
        type: 'hls',
        quality,
        referer: referer || 'https://voe.sx/',
      });
    }
    if (mp4 && /^https?:\/\//.test(mp4)) {
      onLink({
        source: 'voe',
        name: quality ? `Voe · ${quality}p` : 'Voe',
        url: mp4,
        type: 'mp4',
        quality,
        referer: referer || 'https://voe.sx/',
      });
    }
  },
};

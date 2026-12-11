/**
 * Voe.sx extractor — translation of the Arabic extensions pack's `VoeSx`
 * (ImZaw/cloudstream-extensions-arabic, GPL-3.0). Both the hls and mp4
 * mirrors are emitted.
 */

import type { ExtractorLink, HostExtractor } from '../types';
import { httpGet } from '../http';

export const voeExtractor: HostExtractor = {
  matches: (url) =>
    /(^|\/\/|\.)voe\.sx\//i.test(url) || /(^|\/\/|\.)voe-unblock\./i.test(url),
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

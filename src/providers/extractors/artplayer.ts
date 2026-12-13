/**
 * ArtPlayer extractor — the official "سيرفر" family of the 2026 Wecima
 * theme (wecima.energy, shahid4u.here, and their player gateways
 * akhbarworld.online / mycima-my.com).
 *
 * The watch buttons hand out `?my_player=` / `?edn_player=` URLs whose
 * page boots an ArtPlayer (NOT JWPlayer — the generic `sources:` scanner
 * finds nothing there). The page defines the direct file in plain JS:
 *
 *   videoUrl = "https://link.cddn.space/<hash>";
 *   let videoQuality = [];
 *   if (!videoUrl.includes('.m3u8')) {
 *     videoQuality = [
 *       { default: true, html: 'تلقائي', url: videoUrl },
 *       { html: '1080p', url: videoUrl.replace('v.mp4', '1080.mp4') },
 *       ...
 *     ];
 *   }
 *
 * So: emit `videoUrl` as the direct link, plus the ladder variants the
 * site itself derives (only real when the URL ends in `v.mp4` — on the
 * hash-style CDNs every replace is a no-op and only one link lands,
 * which is exactly the file the site plays).
 *
 * The page requires the episode's Referer (without it the gateway 302s
 * to the site homepage), so the referer the provider passes is forwarded.
 */

import type { ExtractorLink, HostExtractor } from '../types';
import { httpGet } from '../http';
import { inferLinkType, qualityFromLabel } from '../types';

const VIDEO_URL_RE = /videoUrl\s*=\s*["']([^"']+)["']/;

interface LadderEntry {
  label: string | null;
  url: string;
}

/**
 * The site synthesizes per-quality twins by string-replacing `v.mp4`
 * with `1080.mp4` etc. Reproduce the same replacement — when the URL
 * does not contain `v.mp4` (hash CDN links), every twin equals the base
 * URL and gets deduped away.
 */
const ladderFor = (baseUrl: string): LadderEntry[] => {
  if (!baseUrl.includes('v.mp4')) return [{ label: null, url: baseUrl }];
  return [1080, 720, 480, 360].map((height) => ({
    label: String(height),
    url: baseUrl.replace('v.mp4', `${height}.mp4`),
  }));
};

export const artPlayerExtractor: HostExtractor = {
  matches: (url) =>
    /[?&](my_player|edn_player)=/i.test(url) ||
    /(^|\/\/|\.)(mycima-my\.com|akhbarworld\.online|ecotabia\.online)\//i.test(url),

  async extract(url, referer, onLink) {
    const page = await httpGet(url, {
      referer,
      timeoutMs: 30_000,
    });
    if (!page.ok) return;
    const match = VIDEO_URL_RE.exec(page.text);
    if (!match) return;
    const videoUrl = match[1];
    if (!/^https?:\/\//i.test(videoUrl)) return;

    for (const entry of ladderFor(videoUrl)) {
      const quality = qualityFromLabel(entry.label);
      onLink({
        source: 'wecima-art',
        name: quality ? `Wecima · ${quality}p` : 'Wecima',
        url: entry.url,
        type: inferLinkType(entry.url),
        quality,
        referer: url,
      });
    }
  },
};

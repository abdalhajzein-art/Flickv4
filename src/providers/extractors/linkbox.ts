/**
 * LinkBox extractor — translation of the Arabic extensions pack's `LinkBox`
 * (ImZaw/cloudstream-extensions-arabic, GPL-3.0). Uses the public file
 * detail API which lists every resolution with its size.
 */

import type { ExtractorLink, HostExtractor } from '../types';
import { httpJson } from '../http';

interface LinkBoxApi {
  data?: {
    itemInfo?: {
      resolutionList?: {
        resolution?: string;
        size?: number;
        url?: string;
      }[];
    };
  };
}

const humanSize = (bytes: number): string => {
  if (bytes >= 1 << 30) return `${(bytes / (1 << 30)).toFixed(1)} GB`;
  if (bytes >= 1 << 20) return `${(bytes / (1 << 20)).toFixed(1)} MB`;
  if (bytes >= 1 << 10) return `${Math.round(bytes / (1 << 10))} kB`;
  return `${bytes} bytes`;
};

export const linkBoxExtractor: HostExtractor = {
  matches: (url) => /(^|\/\/|\.)linkbox\.to\//i.test(url),
  async extract(url, _referer, onLink) {
    const host = new URL(url).host;
    const itemId = url.split('/file/')[1]?.split(/[?#]/)[0];
    if (!itemId) return;

    const api = await httpJson<LinkBoxApi>(
      `https://${host}/api/file/detail?itemId=${encodeURIComponent(itemId)}`,
    );
    const resolutions = api?.data?.itemInfo?.resolutionList ?? [];
    for (const entry of resolutions) {
      if (!entry.url) continue;
      const quality = Number(String(entry.resolution ?? '').replace('p', '')) || 0;
      const sizeLabel = entry.size ? ` · ${humanSize(entry.size)}` : '';
      onLink({
        source: 'linkbox',
        name: `LinkBox${quality ? ` · ${quality}p` : ''}${sizeLabel}`,
        url: entry.url,
        type: 'mp4',
        quality,
        referer: 'https://www.linkbox.to/',
      });
    }
  },
};

/**
 * MixDrop family extractor — mixdrop.ps / mxdrop.click / mixdrop.to and the
 * dozens of sibling mirrors. The embed page hides the direct file inside a
 * `p,a,c,k,e,d` packed `eval()` in MDCore's bootstrap:
 *
 *   MDCore.wurl="//<delivery-host>/v2/<file>.mp4?s=…&e=…&_t=…"
 *
 * The packer is unpacked algorithmically via the shared `unpack.ts`
 * (no `eval` — React Native has none).
 */

import type { ExtractorLink, HostExtractor } from '../types';
import { httpGet } from '../http';
import { inferLinkType } from '../types';
import { unpackAllPacked } from './unpack';

export const mixdropExtractor: HostExtractor = {
  matches: (url) =>
    /(^|\/\/|\.)(mixdrop|mxdrop|mixdr|mixxdrop|mydroplink)\.[a-z]{2,}\//i.test(url),
  async extract(url, referer, onLink) {
    const page = await httpGet(url, { referer });
    if (!page.ok) return;

    // Some mirrors ship the wurl unpacked already.
    let wurl = /MDCore\.wurl\s*=\s*["']([^"']+)["']/.exec(page.text)?.[1];
    if (!wurl) {
      for (const { decoded } of unpackAllPacked(page.text)) {
        wurl = /MDCore\.wurl\s*=\s*["']([^"']+)["']/.exec(decoded)?.[1];
        if (wurl) break;
      }
    }
    if (!wurl) return;

    const streamUrl = wurl.startsWith('//') ? `https:${wurl}` : wurl;
    if (!/^https?:\/\//i.test(streamUrl)) return;

    const quality =
      /(\d{3,4})p/i.exec(page.text)?.[1] ??
      /(\d{3,4})p/i.exec(streamUrl)?.[1];
    onLink({
      source: 'mixdrop',
      name: quality ? `MixDrop · ${quality}p` : 'MixDrop',
      url: streamUrl,
      type: inferLinkType(streamUrl),
      quality: quality ? Number(quality) : 0,
      referer: referer || url,
    });
  },
};

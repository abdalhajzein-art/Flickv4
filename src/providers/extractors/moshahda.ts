/**
 * Moshahda extractor — translation of the Arabic extensions pack's
 * `Moshahda` (ImZaw/cloudstream-extensions-arabic, GPL-3.0).
 *
 * Moshahda embeds expose five fixed quality suffixes (download_l…download_o)
 * on the same URL — we emit all five so the user picks the size they want.
 */

import type { ExtractorLink, HostExtractor } from '../types';
import { httpGet } from '../http';

const QUALITY_SUFFIXES: [string, number][] = [
  ['download_l', 240],
  ['download_n', 360],
  ['download_h', 480],
  ['download_x', 720],
  ['download_o', 1080],
];

export const moshahdaExtractor: HostExtractor = {
  matches: (url) => /(^|\/\/|\.)moshahda\.net\//i.test(url),
  async extract(url, _referer, onLink) {
    const m = /embed-(\w+)/.exec(url);
    const code = m?.[1];
    if (!code || code.length !== 12) return;

    // Probe the base page once — if it 404s the whole family is dead.
    const page = await httpGet(`https://moshahda.net/${code}.html?`);
    if (!page.ok && page.status !== 200) return;

    for (const [suffix, quality] of QUALITY_SUFFIXES) {
      onLink({
        source: 'moshahda',
        name: `Moshahda · ${quality}p`,
        url: `https://moshahda.net/${code}.html?${suffix}`,
        type: 'mp4',
        quality,
        referer: 'https://moshahda.net/',
      });
    }
  },
};

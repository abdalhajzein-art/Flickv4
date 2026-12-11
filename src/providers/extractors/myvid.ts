/**
 * MyVid extractor — translation of the Arabic extensions pack's `MyVid`
 * (ImZaw/cloudstream-extensions-arabic, GPL-3.0). Pipe-token reassembly.
 */

import { parse, type ParsedElement } from '../html';
import type { ExtractorLink, HostExtractor } from '../types';
import { httpGet } from '../http';

export const myVidExtractor: HostExtractor = {
  matches: (url) => /(^|\/\/|\.)myviid\.com\//i.test(url),
  async extract(url, _referer, onLink) {
    const page = await httpGet(url);
    if (!page.ok) return;
    const root = parse(page.text);
    const scripts = root.querySelectorAll('body > script');
    const text = scripts[1]?.textContent ?? '';
    if (!text.includes('||||')) return;

    const tokens = text.split('||||')[1].split("'.split")[0].split('|');
    const scheme = tokens[7] || 'https';
    const link = `${scheme}://${tokens[24]}.${tokens[6]}.${tokens[5]}/${tokens[83]}/v.${tokens[82]}`;
    if (!/^https?:\/\//.test(link)) return;

    const quality = Number(String(tokens[80] ?? '').replace('p', '')) || 0;

    onLink({
      source: 'myvid',
      name: quality ? `MyVid · ${quality}p` : 'MyVid',
      url: link,
      type: 'mp4',
      quality,
      referer: 'https://myviid.com/',
    });
  },
};

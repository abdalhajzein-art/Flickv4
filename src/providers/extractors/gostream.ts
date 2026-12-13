/**
 * GoStream extractor — translation of the Arabic extensions pack's
 * `GoStream` (ImZaw/cloudstream-extensions-arabic, GPL-3.0).
 *
 * The page builds its direct URL from a pipe-separated token list inside
 * a specific <script> block; we reassemble it the same way.
 */

import { parse, type ParsedElement } from '../html';
import type { ExtractorLink, HostExtractor } from '../types';
import { httpGet } from '../http';

export const goStreamExtractor: HostExtractor = {
  matches: (url) => /(^|\/\/|\.)gostream\.pro\//i.test(url),
  async extract(url, _referer, onLink) {
    const page = await httpGet(url);
    if (!page.ok) return;
    const root = parse(page.text);
    const scripts = root.querySelectorAll('#player_code > script');
    const script = scripts[3]?.textContent ?? scripts[scripts.length - 1]?.textContent ?? '';
    if (!script.includes('|')) return;

    const parts = script.split('|');
    // Kotlin: b = a[0].substring(a[0].lastIndexOf("http"))
    const a0 = parts[0] ?? '';
    const scheme = a0.slice(Math.max(0, a0.lastIndexOf('http'))) || 'https';
    const host = `${scheme}://${parts[5]}.${parts[4]}-${parts[3]}.${parts[2]}:${parts[11]}`;
    const link = `${host}/d/${parts[10]}/${parts[9]}.${parts[8]}`;
    if (!/^https?:\/\//.test(link)) return;

    onLink({
      source: 'gostream',
      name: 'GoStream',
      url: link,
      type: 'mp4',
      quality: 0,
      referer: 'https://gostream.pro/',
    });
  },
};

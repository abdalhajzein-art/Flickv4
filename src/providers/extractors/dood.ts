/**
 * DoodStream family extractor — direct translation of CloudStream's
 * `DoodLaExtractor` (GPL-3.0). Covers the dozens of dood mirrors
 * (dood.wf, dood.la, ds2play.com, doodstream.com…) via host pattern.
 */

import type { ExtractorLink, HostExtractor } from '../types';
import { httpGet, PROVIDER_UA } from '../http';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

const randomToken = (): string => {
  let out = '';
  for (let i = 0; i < 10; i += 1) {
    out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return out;
};

const baseUrl = (url: string): string => {
  const u = new URL(url);
  return `${u.protocol}//${u.host}`;
};

export const doodExtractor: HostExtractor = {
  matches: (url) =>
    /^(https?:\/\/)?[^/]*doo(d|ds)?[a-z0-9]*\.[a-z]+\/(d|e)\//i.test(url) ||
    /^(https?:\/\/)?(ds2play|ds2video|d000d|d0000d|vide0|myvidplay|playmogo)\./i.test(
      url,
    ),
  async extract(url, _referer, onLink) {
    // /d/ pages are the download flavor; /e/ the embed. Embed works for both.
    const embedUrl = url.replace('/d/', '/e/');
    const page = await httpGet(embedUrl, { referer: baseUrl(embedUrl) });
    if (!page.ok) return;

    const md5Path = /\/pass_md5\/[^']*/.exec(page.text)?.[0];
    if (!md5Path) return;

    const host = baseUrl(page.url);
    const md5Url = `${host}${md5Path}`;
    const tokenResp = await httpGet(md5Url, { referer: page.url });
    if (!tokenResp.ok && !tokenResp.text) return;

    const trueUrl =
      tokenResp.text +
      randomToken() +
      '?token=' +
      md5Path.split('/').pop();

    const titleHtml = page.text.split('<title>')[1]?.split('</title>')[0] ?? '';
    const quality = qualityOf(titleHtml);

    onLink({
      source: 'doodstream',
      name: quality ? `DoodStream · ${quality}p` : 'DoodStream',
      url: trueUrl,
      type: 'mp4',
      quality,
      referer: `${host}/`,
      headers: { 'User-Agent': PROVIDER_UA },
    });
  },
};

const qualityOf = (title: string): number => {
  const m = /(\d{3,4})\s*[pP]/.exec(title);
  return m ? Number(m[1]) : 0;
};

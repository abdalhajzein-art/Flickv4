/**
 * JWPlayer-family extractors — translation of the Arabic extensions pack's
 * `JWPlayer` base class (ImZaw/cloudstream-extensions-arabic, GPL-3.0),
 * extended for the 2026 generation of hosts (1vid, VidSpeed, VidHide,
 * filemoon-adjacent mirrors…) which hide the very same `sources: [...]`
 * payload inside a `p,a,c,k,e,d` packed eval — unpacked algorithmically
 * here (no `eval` exists in React Native).
 */

import { parse } from '../html';
import type { ExtractorLink, HostExtractor } from '../types';
import { httpGet } from '../http';
import { inferLinkType, qualityFromLabel } from '../types';
import { unpackAllPacked } from './unpack';

interface ResponseSource {
  file: string;
  type?: string;
  label?: string;
}

const parseSourcesArray = (scriptData: string): ResponseSource[] => {
  // "sources: [{file:'x',label:'1080'},{...}]," — with OR without the
  // space after the colon (1vid & friends pack it as `sources:[{file:`).
  const after =
    scriptData.split('sources: [')[1] ?? scriptData.split('sources:[')[1];
  if (!after) return [];
  const body = after.split('],')[0];
  const normalized = body
    .replace(/'/g, '"')
    .replace(/(\w+):/g, '"$1":')
    .replace(/""/g, '"');
  try {
    const parsed = JSON.parse(`[${normalized}]`) as ResponseSource[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    // Fallback: regex the individual file entries out.
    const out: ResponseSource[] = [];
    const re = /\{\s*file\s*:\s*["']([^"']+)["']\s*(?:,\s*label\s*:\s*["']([^"']*)["'])?/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body)) !== null) {
      out.push({ file: m[1], label: m[2] });
    }
    return out;
  }
};

/** Every `sources: [...]` array on a page — plain scripts AND unpacked packeds. */
const collectSources = (pageText: string): ResponseSource[] => {
  const candidates: string[] = [];

  // Plain <script> bodies.
  const root = parse(pageText);
  for (const script of root.querySelectorAll('script')) {
    const data = script.textContent ?? '';
    if (data.includes('sources: [') || data.includes('sources:[')) {
      candidates.push(data);
    }
  }

  // Unpacked p,a,c,k,e,d evals (1vid / vidspeed / vidhide / mixdrop style).
  for (const { decoded } of unpackAllPacked(pageText)) {
    if (decoded.includes('sources: [') || decoded.includes('sources:[')) {
      candidates.push(decoded);
    }
  }

  // Bare-text fallback (some hosts render the setup outside a real script).
  if (!candidates.length && /sources\s*:\s*\[\s*\{\s*file\s*:/.test(pageText)) {
    candidates.push(pageText);
  }

  const out: ResponseSource[] = [];
  for (const c of candidates) {
    const sources = parseSourcesArray(c);
    if (sources.length) {
      out.push(...sources);
      return out; // First container that yields sources wins.
    }
  }
  return out;
};

const emitSources = (
  url: string,
  referer: string,
  sourceId: string,
  sourceName: string,
  sources: ResponseSource[],
  onLink: (link: ExtractorLink) => void,
): void => {
  for (const s of sources) {
    if (!s.file || !/^https?:\/\//i.test(s.file)) continue;
    const quality =
      qualityFromLabel(s.label) ||
      qualityFromLabel(/(\d{3,4}p)/.exec(s.file)?.[1] ?? null);
    onLink({
      source: sourceId,
      name: quality ? `${sourceName} · ${quality}p` : sourceName,
      url: s.file,
      type: inferLinkType(s.file),
      quality,
      referer: url,
    });
  }
};

const makeJwExtractor = (
  id: string,
  name: string,
  hostPattern: RegExp,
): HostExtractor => ({
  matches: (url) => hostPattern.test(url),
  async extract(url, referer, onLink) {
    const page = await httpGet(url, { referer });
    if (!page.ok) return;
    const sources = collectSources(page.text);
    if (sources.length) {
      emitSources(url, referer, id, name, sources, onLink);
    }
  },
});

/**
 * The generic fallback: ANY embed URL whose page carries a JWPlayer
 * `sources:` payload (raw or packed) resolves through here. Registered
 * LAST in the extractor list so named hosts keep their specific
 * extractors (Dood's md5 dance, MixDrop's MDCore, Moshahda's ladder…).
 */
export const genericJwExtractor: HostExtractor = {
  matches: () => true,
  async extract(url, referer, onLink) {
    const page = await httpGet(url, { referer });
    if (!page.ok) return;
    const sources = collectSources(page.text);
    if (sources.length) {
      emitSources(url, referer, 'jw', 'Embed', sources, onLink);
    }
  },
};

export const jwFamilyExtractors: HostExtractor[] = [
  makeJwExtractor('vidhd', 'VidHD', /(^|\/\/|\.)vidhd\.[a-z]{2,}\//i),
  makeJwExtractor('vidbom', 'Vidbom', /(^|\/\/|\.)vidbom\.[a-z]{2,}\//i),
  makeJwExtractor('vadbam', 'Vadbam', /(^|\/\/|\.)vadbam\.[a-z]{2,}\//i),
  makeJwExtractor('vidshar', 'Vidshar', /(^|\/\/|\.)vidshar\.[a-z]{2,}\//i),
  makeJwExtractor('vidara', 'Vidara', /(^|\/\/|\.)vidara\.[a-z]{2,}\//i),
  makeJwExtractor('govid', 'GoVid', /(^|\/\/|\.)govid\.mobi\//i),
  makeJwExtractor('uptostream', 'Uptostream', /(^|\/\/|\.)uptostream\.[a-z]{2,}\//i),
];

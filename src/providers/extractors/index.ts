/**
 * Host extractor registry — the TypeScript twin of CloudStream's
 * `ExtractorApi` family + `loadExtractor()` dispatcher (GPL-3.0).
 *
 * Given any embed URL, `loadExtractor` finds the matching extractor and
 * emits every quality it can find. Providers just hand over iframe srcs.
 */

import type { ExtractorLink, HostExtractor } from '../types';
import { doodExtractor } from './dood';
import { artPlayerExtractor } from './artplayer';
import { jwFamilyExtractors } from './jwplayer';
import { goStreamExtractor } from './gostream';
import { myVidExtractor } from './myvid';
import { moshahdaExtractor } from './moshahda';
import { voeExtractor } from './voe';
import { vidmolyExtractor } from './vidmoly';
import { vidaraExtractor } from './vidara';
import { byseExtractor } from './byse';
import { secureStreamExtractor } from './secureStream';
import { linkBoxExtractor } from './linkbox';
import { uqloadExtractor } from './uqload';
import { mixdropExtractor } from './mixdrop';
import { genericJwExtractor } from './jwplayer';

const EXTRACTORS: HostExtractor[] = [
  doodExtractor,
  // Wecima-family zlib download redirects (?secure_stream=) — BEFORE
  // artPlayer: both match the shared gateway hosts (mycima-my.com…),
  // but a secure_stream href is ALWAYS the download payload; artPlayer
  // would win the race, fetch the 403-wall, and emit nothing (the
  // v2.6.41 shadowing bug — shahid4u emitted 0 links live).
  secureStreamExtractor,
  // v3.2.0 — MySeed's «سيرفر 1» BEFORE the JW family: vidara.to hosts
  // a React shell the JW shape-greedy extractors ALSO claim (they
  // match nearly any host), win the first-match race, parse nothing,
  // and emit NOTHING (live-audited: loadExtractor on a vidara embed
  // returned true with zero links while the vidara API answered 200 —
  // the whole «سيرفر 1» lane was silently dead, leaving cdn.makeup a
  // single point of failure for عرب سيد content).
  vidaraExtractor,
  // The 2026 Wecima theme's official player (?my_player=/?edn_player=).
  // Before the generic JW fallback — those pages carry no `sources:`
  // payload, ArtPlayer's `videoUrl = "…"` is the only signal.
  artPlayerExtractor,
  ...jwFamilyExtractors,
  goStreamExtractor,
  myVidExtractor,
  moshahdaExtractor,
  // v3.2.1 — MySeed's «سيرفر 3» SPA hosts (bysezejataos/bysezejatas):
  // host-specific, so BEFORE the shape-greedy JW family AND before voe
  // (the classic-Voe marker scan emits nothing on the SPA's raw HTML —
  // live-audited: ليل E1's third server was silently dead while its
  // /api/videos/<code>/ endpoint served the playback config publicly).
  byseExtractor,
  voeExtractor,
  vidmolyExtractor,
  linkBoxExtractor,
  uqloadExtractor,
  mixdropExtractor,
  // Generic fallback LAST: any embed with a (possibly packed) JWPlayer
  // `sources:` payload resolves here — covers the rotating 2026 host
  // families (1vid, vidspeed, vidhide…) without enumerating them.
  genericJwExtractor,
];

/** Find the extractor for an embed URL, if any. */
export const findExtractor = (url: string): HostExtractor | null =>
  EXTRACTORS.find((e) => e.matches(url)) ?? null;

/**
 * Run the matching extractor (CloudStream's `loadExtractor`). Unknown hosts
 * are silently skipped — providers continue with their other links.
 */
export const loadExtractor = async (
  url: string,
  referer: string,
  onLink: (link: ExtractorLink) => void,
): Promise<boolean> => {
  const extractor = findExtractor(url);
  if (!extractor) return false;
  try {
    await extractor.extract(url, referer, onLink);
    return true;
  } catch {
    return false;
  }
};

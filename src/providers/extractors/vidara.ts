/**
 * Vidara extractor — MySeed's ("عرب سيد") embed host family #1
 * (verified live 2026-12: `vidara.to/e/<filecode>` is the primary
 * "سيرفر 1" behind m.myseed.tv watch pages).
 *
 * The embed page is a React shell; the real stream comes from a tiny
 * JSON API the page itself calls (found in the page's inline JS):
 *
 *   POST /api/stream
 *   Content-Type: application/json
 *   { "filecode": "<from /e/ path>", "device": "web", "codecs": {...} }
 *   → { streaming_url: "https://…/master.m3u8?token=…", subtitles: [...] }
 *
 * Contract notes (probed live):
 *  - `device:"web"` + `codecs:{av1:false,h265:false}` yields a master
 *    manifest that ANSWERS 200 with a real quality ladder (240p…);
 *    the `device:"android"` variant's master 404s — send "web".
 *  - The token embeds the requesting IP — emit the URL fresh each
 *    session; never cache it across restarts.
 *  - `subtitles` (when present) are {label, url} entries.
 */

import type { ExtractorLink, HostExtractor } from '../types';
import { http } from '../http';
import { inferLinkType } from '../types';

interface VidaraStreamResponse {
  streaming_url?: string;
  subtitles?: { label?: string; url?: string; lang?: string }[] | null;
}

/** `https://vidara.to/e/ABC123` (also matches the rotating mirror hosts —
 *  the page embeds MIRROR_ORIGIN of the same /api/stream contract). */
const VIDARA_PATH_RE = /\/(?:e|embed-)([A-Za-z0-9]{6,20})/;

export const vidaraExtractor: HostExtractor = {
  matches: (url) =>
    /(^|\/\/|\.)vidara\.to\//i.test(url) ||
    /(^|\/\/|\.)goqbiqgfas\.com\//i.test(url),

  async extract(url, referer, onLink) {
    const path = new URL(url).pathname;
    const filecode = VIDARA_PATH_RE.exec(path)?.[1];
    if (!filecode) return;

    const origin = new URL(url).origin;
    const res = await http(`${origin}/api/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: origin,
        Referer: url,
      },
      body: JSON.stringify({
        filecode,
        device: 'web',
        codecs: { av1: false, h265: false },
      }),
    });
    if (!res.ok) return;
    let body: VidaraStreamResponse;
    try {
      body = JSON.parse(res.text) as VidaraStreamResponse;
    } catch {
      return;
    }
    const streamUrl = body.streaming_url;
    if (!streamUrl || !/^https?:\/\//i.test(streamUrl)) return;

    onLink({
      source: 'vidara',
      name: 'Vidara',
      url: streamUrl,
      type: inferLinkType(streamUrl),
      // HLS master: quality 0 = "auto"; the player exposes every rung.
      quality: 0,
      referer: origin,
      language: 'ar',
      subtitles: (body.subtitles ?? [])
        .filter((s): s is { label?: string; url?: string; lang?: string } =>
          !!s?.url)
        .map((s) => ({ label: s.label ?? s.lang ?? 'Subtitles', url: s.url! })),
    });
  },
};

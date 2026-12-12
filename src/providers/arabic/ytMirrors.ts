/**
 * v3.7.0 — THE MIRROR LANE: YouTube streams via Piped / Invidious.
 *
 * THE EVIDENCE (five field reports, 3.4.x → 3.6.3):
 *
 *   youtube.results=60 matched=53 extracted=0/5
 *   youtube.mint: eval-null/timeout
 *   youtube.tokenless: playability=LOGIN_REQUIRED
 *
 * The search side of the bridge is *excellent* — it finds the exact
 * upload of «ورود في تربة مالحة» episode 1 among 60 results. What fails is
 * the LAST step: turning a video id into a googlevideo URL, because that
 * step needs a BotGuard PO token minted on the device, and on this device
 * (network/hardware/webview combination) the mint answers null.
 *
 * Every other lane we added (embed fleet, Archive, Rutube OK.ru) answers
 * 0 or garbage for this catalogue. So the honest engineering answer is:
 * stop trying to mint the token HERE, and ask a server that already has
 * one.
 *
 * Piped and Invidious are open-source YouTube frontends that expose the
 * resolved streams as JSON. The instance does the attestation on ITS IP,
 * and hands back a ready `googlevideo` URL (or an HLS manifest). Our app
 * just plays that URL natively — no WebView, no token, no player
 * contract broken: a plain media URL is exactly what the room-sync law
 * requires, and every device resolves its own.
 *
 * This is a FALLBACK lane, never the primary: it runs after the cheap
 * tokenless attempt and before the expensive on-device mint, and its
 * verdict is reported (`mirror: ok:pipedapi.kavin.rocks` / `http=…`), so
 * a dead instance is visible instead of silent.
 */

import { http } from '../http';

export interface MirrorStream {
  url: string;
  type: 'mp4' | 'hls';
  /** Vertical resolution when known (0 = auto). */
  quality: number;
}

/** One public instance. Order = preference; the first that answers wins. */
export interface MirrorInstance {
  kind: 'piped' | 'invidious';
  /** Base URL, no trailing slash. */
  base: string;
}

export const MIRROR_INSTANCES: MirrorInstance[] = [
  { kind: 'piped', base: 'https://pipedapi.kavin.rocks' },
  { kind: 'invidious', base: 'https://inv.nadeko.net' },
  { kind: 'piped', base: 'https://pipedapi.adminforge.de' },
  { kind: 'invidious', base: 'https://invidious.nerdvpn.de' },
  { kind: 'invidious', base: 'https://yewtu.be' },
];

/**
 * googlevideo URLs minted on an instance can carry `ip=<instance ip>`,
 * which binds the URL to that server and fails on the phone. Stripping
 * the parameter is the standard client-side fix (the signature covers
 * the path and sparams, not the ip cache key).
 */
export const stripIpBinding = (url: string): string => {
  if (!/googlevideo\.com/.test(url)) return url;
  return url.replace(/([?&])ip=[^&]*(&|$)/, (_all, head: string, tail: string) =>
    tail === '&' ? head : head === '?' ? '?' : '',
  ).replace(/[?&]$/, '');
};

const qualityFromLabel = (label: string | null | undefined, fallback = 0): number => {
  if (!label) return fallback;
  const match = /(\d{3,4})p/.exec(label);
  return match ? Number(match[1]) : fallback;
};

interface PipedStream {
  url?: string;
  quality?: string;
  mimeType?: string;
  videoOnly?: boolean;
}

/**
 * Piped `/streams/{id}`: `videoStreams` holds muxed AND video-only rows;
 * only muxed ones can play without a second audio track. `hls` is the
 * manifest fallback (it carries the whole ladder in one URL).
 */
export const parsePipedStreams = (json: unknown): MirrorStream[] => {
  const data = json as { videoStreams?: PipedStream[]; hls?: string } | null;
  if (!data) return [];
  const out: MirrorStream[] = [];
  for (const row of data.videoStreams ?? []) {
    if (!row?.url) continue;
    if (row.videoOnly) continue;
    out.push({
      url: stripIpBinding(row.url),
      type: 'mp4',
      quality: qualityFromLabel(row.quality, 720),
    });
  }
  out.sort((a, b) => b.quality - a.quality);
  if (data.hls) {
    out.push({ url: data.hls, type: 'hls', quality: 0 });
  }
  return out;
};

interface InvidiousFormat {
  url?: string;
  qualityLabel?: string;
  type?: string;
}

/**
 * Invidious `/api/v1/videos/{id}`: `formatStreams` is the muxed ladder;
 * `adaptiveFormats` is video-only (unusable alone); `hlsUrl` is the
 * manifest fallback.
 */
export const parseInvidiousFormats = (json: unknown): MirrorStream[] => {
  const data = json as
    | { formatStreams?: InvidiousFormat[]; hlsUrl?: string }
    | null;
  if (!data) return [];
  const out: MirrorStream[] = [];
  for (const row of data.formatStreams ?? []) {
    if (!row?.url) continue;
    out.push({
      url: stripIpBinding(row.url),
      type: /mpegurl/i.test(row.type ?? '') ? 'hls' : 'mp4',
      quality: qualityFromLabel(row.qualityLabel, 720),
    });
  }
  out.sort((a, b) => b.quality - a.quality);
  if (data.hlsUrl) {
    out.push({ url: data.hlsUrl, type: 'hls', quality: 0 });
  }
  return out;
};

/** v3.7.0 — one-line verdict for the source report. */
let mirrorDiagnostic: string | null = null;

export const getMirrorDiagnostic = (): string | null => mirrorDiagnostic;

export const resetMirrorDiagnostic = (): void => {
  mirrorDiagnostic = null;
};

/**
 * Ask the instances in order. Each gets a short budget: a mirror lane
 * that takes 20 s is worse than no lane (the walk is waiting).
 */
export const resolveYouTubeViaMirrors = async (
  videoId: string,
  timeoutMs = 7_000,
): Promise<MirrorStream | null> => {
  mirrorDiagnostic = 'none';
  // v3.7.1 — every verdict is kept. The 3.7.0 report showed only
  // `http=403@https://yewtu.be` (the LAST instance tried) which reads as
  // "one instance refused" when in fact all five had failed.
  const attempts: string[] = [];
  for (const instance of MIRROR_INSTANCES) {
    const host = instance.base.replace(/^https?:\/\//, '');
    const url =
      instance.kind === 'piped'
        ? `${instance.base}/streams/${encodeURIComponent(videoId)}`
        : `${instance.base}/api/v1/videos/${encodeURIComponent(videoId)}?fields=formatStreams,hlsUrl,title`;
    try {
      const res = await http(url, {
        headers: { Accept: 'application/json' },
        timeoutMs,
      });
      if (!res.ok) {
        attempts.push(`http=${res.status}@${host}`);
        mirrorDiagnostic = attempts.join('|');
        continue;
      }
      let json: unknown;
      try {
        json = JSON.parse(res.text);
      } catch {
        attempts.push(`json@${host}`);
        mirrorDiagnostic = attempts.join('|');
        continue;
      }
      const streams =
        instance.kind === 'piped'
          ? parsePipedStreams(json)
          : parseInvidiousFormats(json);
      if (streams.length) {
        mirrorDiagnostic = `ok:${host}`;
        return streams[0]; // highest quality (or the manifest fallback)
      }
      attempts.push(`empty@${host}`);
      mirrorDiagnostic = attempts.join('|');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      attempts.push(
        /timeout|abort/i.test(message) ? `timeout@${host}` : `net@${host}`,
      );
      mirrorDiagnostic = attempts.join('|');
    }
  }
  mirrorDiagnostic = attempts.join('|').slice(0, 160) || 'none';
  return null;
};

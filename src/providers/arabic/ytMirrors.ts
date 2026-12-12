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
import { loadRemoteConfig } from '../remoteConfig';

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

/**
 * v3.7.2 — STATIC SEEDS (verified 2026-12-12 from this sandbox).
 *
 * The 3.7.0 list was a guess and the report proved it: 502, 403, 410,
 * 401, 403 — five dead ends in a row. The reason is now known:
 * `api.invidious.io/instances.json` marks most public Invidious instances
 * `"api": false`, and those answer 401/403 by design. Only instances with
 * `api: true` can serve `/api/v1/videos`.
 *
 * `yt.chocolatemoo53.com` was verified end-to-end: it returns the real
 * stream for «ورود في تربة مالحة الحلقة ١» (videoId pCUJqqLxDzQ), and
 * with `local=true` every media URL is proxied by the instance itself
 * (`https://instance/videoplayback?...`), which is exactly what the phone
 * needs — no IP binding, no PO token, no WebView.
 *
 * The seeds are a floor, not the plan: `discoverInvidiousInstances()`
 * reads the live health-sorted list at runtime and prefers it.
 */
export const MIRROR_INSTANCES: MirrorInstance[] = [
  { kind: 'invidious', base: 'https://yt.chocolatemoo53.com' },
];

/** The public health feed: `[[name, {api, type, uri}], …]`. */
const INVIDIOUS_DISCOVERY =
  'https://api.invidious.io/instances.json?sort_by=health';

/**
 * Keep only instances that can actually serve the API. `api !== true`
 * is the 401/403 trap the field report walked into.
 */
export const parseInvidiousInstanceList = (json: unknown): string[] => {
  if (!Array.isArray(json)) return [];
  const out: string[] = [];
  for (const row of json) {
    if (!Array.isArray(row)) continue;
    const info = row[1] as
      | { api?: boolean; type?: string; uri?: string }
      | undefined;
    if (!info?.uri) continue;
    if (info.type !== 'https') continue;
    if (info.api !== true) continue;
    const uri = String(info.uri).replace(/\/$/, '');
    if (/(\.onion|\.i2p|\.ygg)/.test(uri)) continue;
    if (!out.includes(uri)) out.push(uri);
  }
  return out;
};

/**
 * v3.7.3 — a mirror can be supplied from `providers.json` (the same remote
 * file that already carries the pot server). A user who runs their own
 * Invidious instance gets it tried FIRST, without waiting for a release.
 * Shape: `{ "id": "mirror", "mainUrl": "https://inv.example" }`.
 */
const configuredMirrors = async (): Promise<MirrorInstance[]> => {
  try {
    const overrides = await loadRemoteConfig();
    return overrides
      .filter((entry) => entry.id === 'mirror' && entry.mainUrl)
      .map((entry) => ({
        kind: 'invidious' as const,
        base: String(entry.mainUrl).replace(/\/$/, ''),
      }));
  } catch {
    return [];
  }
};

let discoveredInstances: string[] = [];
let discoveredAt = 0;

/** Runtime discovery, cached 30 min; failures keep the last good list. */
const discoverInvidiousInstances = async (): Promise<string[]> => {
  if (discoveredInstances.length && Date.now() - discoveredAt < 30 * 60_000) {
    return discoveredInstances;
  }
  try {
    const res = await http(INVIDIOUS_DISCOVERY, {
      headers: { Accept: 'application/json' },
      timeoutMs: 6_000,
    });
    if (!res.ok) return discoveredInstances;
    const list = parseInvidiousInstanceList(JSON.parse(res.text));
    if (list.length) {
      discoveredInstances = list;
      discoveredAt = Date.now();
    }
  } catch {
    // keep the last good list / the static seed
  }
  return discoveredInstances;
};

/** Absolute URL from an instance-relative one (`/videoplayback?…`). */
export const absolutize = (url: string, base: string): string =>
  url.startsWith('/') ? `${base}${url}` : url;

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
  timeoutMs = 8_000,
): Promise<MirrorStream | null> => {
  mirrorDiagnostic = 'none';
  const attempts: string[] = [];
  // Discovered (api:true, health-sorted) first, then the verified seeds.
  const configured = await configuredMirrors();
  const discovered = await discoverInvidiousInstances();
  const bases: MirrorInstance[] = [
    ...configured,
    ...discovered.filter(
      (base) => !configured.some((entry) => entry.base === base),
    )
      .filter((base) => !MIRROR_INSTANCES.some((seed) => seed.base === base))
      .map((base) => ({ kind: 'invidious' as const, base })),
    ...MIRROR_INSTANCES,
  ].slice(0, 6);

  for (const instance of bases) {
    const host = instance.base.replace(/^https?:\/\//, '');
    const url =
      instance.kind === 'piped'
        ? `${instance.base}/streams/${encodeURIComponent(videoId)}`
        : // `local=true` is the whole trick: the instance proxies every
          // media URL (`/videoplayback?…`, `/api/manifest/…`) so the phone
          // never touches a googlevideo URL signed for the server's IP.
          `${instance.base}/api/v1/videos/${encodeURIComponent(videoId)}?local=true`;
    try {
      // v3.7.3 — one retry on a 5xx. The field report's `500` came from a
      // single request each: instances answer 500 transiently (their own
      // upstream token failure), and a second ask usually succeeds.
      let res = await http(url, {
        headers: { Accept: 'application/json' },
        timeoutMs,
      });
      if (res.status >= 500) {
        await new Promise((resolve) => setTimeout(resolve, 800));
        res = await http(url, {
          headers: { Accept: 'application/json' },
          timeoutMs,
        });
      }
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
      const playable = streams
        .map((stream) => ({
          ...stream,
          url: absolutize(stream.url, instance.base),
        }))
        // Muxed mp4 first (one URL, sound included), manifest second.
        .sort((a, b) => Number(a.type === 'hls') - Number(b.type === 'hls'));
      if (playable.length) {
        mirrorDiagnostic = `ok:${host}`;
        return playable[0];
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
  // v3.7.3 — LAST RESORT: the instance's redirect endpoint. It streams the
  // muxed 360p track without needing the full video document, which is
  // precisely what fails for some ids (verified: mdvsxRsXvFY 500s on the
  // API while the upload itself is a normal 37-minute episode).
  //
  // v3.7.4 — PROBED, not assumed. The v3.7.3 report proved the cost of
  // emitting it blind: `mirror: http=500|latest_version` counted as a
  // source («YouTube: 2») and the player had nothing to open — the exact
  // «it says there are sources but nothing plays» complaint. The endpoint
  // sits behind the SAME gate as the JSON one (a bot-checked video redirects
  // to an error page), so one ranged GET decides it, and only real media
  // bytes (video/*, audio/*, octet-stream — never text/html or JSON) earn a
  // link. Dead endpoints now say `latest_version=dead@host` and the lane
  // honestly reports zero, instead of handing the player a corpse.
  const fallbackBases: MirrorInstance[] = [
    ...configured,
    ...MIRROR_INSTANCES.filter(
      (seed) => !configured.some((entry) => entry.base === seed.base),
    ),
  ].slice(0, 3);
  for (const seed of fallbackBases) {
    const host = seed.base.replace(/^https?:\/\//, '');
    const fallback = `${seed.base}/latest_version?id=${encodeURIComponent(
      videoId,
    )}&itag=18&local=true`;
    const alive = await probeMediaUrl(fallback).catch(() => false);
    attempts.push(`latest_version${alive ? '=ok' : '=dead'}@${host}`);
    mirrorDiagnostic = attempts.join('|').slice(0, 180);
    if (alive) return { url: fallback, type: 'mp4', quality: 360 };
  }
  mirrorDiagnostic = attempts.join('|').slice(0, 180) || 'none';
  return null;
};

/**
 * v3.7.4 — does this media URL answer actual bytes? A ranged GET with a
 * small budget: the mirror lane has already spent its turns, so 5 s is
 * generous. Content-type decides; when the instance omits it we sniff the
 * first byte (`ftyp` box for mp4) rather than trusting the status alone
 * (an HTML error page is served as 200 by several proxies).
 */
const probeMediaUrl = async (url: string, timeoutMs = 5_000): Promise<boolean> => {
  const res = await http(url, {
    headers: { Range: 'bytes=0-1023', Accept: '*/*' },
    timeoutMs,
  });
  return isMediaResponse(res.status, res.headers['content-type'] ?? '', res.text ?? '');
};

/**
 * v3.7.4 — the pure verdict behind `probeMediaUrl` (offline-tested).
 * Status alone is not evidence: proxies serve HTML error pages with 200,
 * and several instances omit content-type entirely — hence the byte sniff
 * (`ftyp` box at offset 4 for mp4, `#EXTM3U` for a manifest).
 */
export const isMediaResponse = (
  status: number,
  contentType: string,
  body: string,
): boolean => {
  if (status !== 200 && status !== 206) return false;
  const type = contentType.toLowerCase();
  if (/^video\/|^audio\/|application\/octet-stream|application\/mp4/.test(type)) {
    return true;
  }
  if (/text\/html|application\/json|text\/plain/.test(type)) return false;
  return body.includes('#EXTM3U') || body.slice(4, 8) === 'ftyp';
};

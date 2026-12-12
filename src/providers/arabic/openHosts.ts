/**
 * v3.6.0 — THE OPEN-HOST FLEET: no attestation, no tokens, no WebView.
 *
 * THE FIELD EVIDENCE (six source reports, v3.5.0 build):
 *
 *   • the TMDB-keyed embed fleet (VidLink, VidSrc, Videasy, Rive,
 *     CineJoy, VidFast, CineSrc, ScreenScape) came back `error` on three
 *     titles and `0` on the other three — it contributed exactly one
 *     link in six attempts;
 *   • YouTube: 60 results, 48 matched, `extracted=0/4`,
 *     `mint: eval-null/timeout`, `tokenless: playability=LOGIN_REQUIRED`
 *     — the search works, the extraction is dead on this device;
 *   • Dailymotion returned a link on the ONE title where everything else
 *     failed («كثير من الحب كثير من العنف»).
 *
 * Dailymotion is the only third-party host that still hands back a
 * stream without a bot wall — so the answer is not "find a magic
 * provider", it is "find the same KIND of provider". Three hosts share
 * Dailymotion's two decisive properties: a public search API and a
 * direct media URL that needs no player attestation.
 *
 *   archive  — Internet Archive. `advancedsearch.php` + `metadata/` →
 *              permanent `archive.org/download/...` files. The classic
 *              Syrian catalogue (باب الحارة, مرايا, حمام القيشاني era) is
 *              archived there by the thousand, and nothing expires.
 *   rutube   — public search API + `play/options/{id}` → a plain m3u8.
 *              A YouTube mirror-site: the same uploads that exist on
 *              YouTube usually exist here too, WITHOUT BotGuard.
 *   okru     — OK.ru. Enormous Arabic catalogue; `videoPlayerMetadata`
 *              answers progressive MP4s with a plain GET.
 *
 * All three are wrapped in ONE gate ladder (the Dailymotion one, lifted):
 * name match on every Arabic spelling → dub gate → year gate → strict
 * containment → episode/season gate → duration sanity. A wrong show is
 * worse than no show, so every gate is mandatory.
 *
 * Every adapter is total: a network failure, a changed response shape, a
 * dead id — all degrade to "no hits", never to a thrown error that could
 * poison the walk.
 */

import { httpGet, httpJson } from '../http';
import { parse } from '../html';
import { nameCandidates } from '../tmdbBridge';
import { pickOpenHostHit, secondsFromText, type OpenHostHit } from './gates';
import type { ExtractorLink, TmdbDirectProvider, TmdbMeta } from '../types';

export type { OpenHostHit };

export interface OpenHostStream {
  url: string;
  type: 'mp4' | 'hls';
  quality: number;
}

export interface OpenHostAdapter {
  /** `open:archive` style id — namespaced so the UI can label it. */
  id: string;
  name: string;
  mainUrl: string;
  priority: number;
  search(query: string): Promise<OpenHostHit[]>;
  resolve(hit: OpenHostHit): Promise<OpenHostStream | null>;
}

const MAX_EMITTED = 2;

/** Episode wordings worth one request each (the YouTube ladder, reused). */
const episodeQueries = (
  names: string[],
  meta: TmdbMeta,
): string[] => {
  const out: string[] = [];
  const episode = meta.episode;
  if (meta.mediaType !== 'tv' || episode == null) {
    return names.slice(0, 2);
  }
  for (const name of names.slice(0, 2)) {
    if (meta.season != null && meta.season > 1) {
      out.push(`${name} الموسم ${meta.season} الحلقة ${episode}`);
    }
    out.push(`${name} الحلقة ${episode}`);
    out.push(`${name} حلقة ${episode}`);
  }
  return Array.from(new Set(out)).slice(0, 4);
};

// ------------------------------------------------------------------ archive

interface ArchiveDoc {
  identifier?: string;
  title?: string;
  year?: string | number;
  creator?: string | string[];
}

/**
 * Internet Archive. Two JSON calls per candidate, both public and
 * unauthenticated; the file URL is a permanent plain GET.
 */
const archiveAdapter: OpenHostAdapter = {
  id: 'open:archive',
  name: 'Archive.org',
  mainUrl: 'https://archive.org',
  priority: 62,
  async search(query) {
    const url =
      'https://archive.org/advancedsearch.php?q=' +
      encodeURIComponent(`(${query}) AND mediatype:(movies)`) +
      '&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=year&fl%5B%5D=creator' +
      '&rows=20&page=1&output=json';
    const data = await httpJson<{ response?: { docs?: ArchiveDoc[] } }>(url).catch(
      () => null,
    );
    const docs = data?.response?.docs ?? [];
    return docs
      .filter((doc) => !!doc.identifier)
      .map((doc) => ({
        id: String(doc.identifier),
        title: String(doc.title ?? ''),
        channel:
          typeof doc.creator === 'string'
            ? doc.creator
            : Array.isArray(doc.creator)
              ? String(doc.creator[0] ?? 'Archive.org')
              : 'Archive.org',
        durationSec: null,
        year: doc.year != null ? Number(doc.year) || null : null,
      }));
  },
  async resolve(hit) {
    const meta = await httpJson<{
      files?: Array<{ name?: string; format?: string; length?: string }>;
      metadata?: { title?: string };
    }>(`https://archive.org/metadata/${encodeURIComponent(hit.id)}`).catch(
      () => null,
    );
    const files = meta?.files ?? [];
    // A video file, best quality first: mp4/mkv/m4v, never the .ogv
    // derived preview (low bitrate) while a real mp4 exists.
    const candidates = files
      .filter((file) => /\.(mp4|m4v|mkv)$/i.test(file.name ?? ''))
      .sort((a, b) => {
        const rank = (name?: string) =>
          /512kb|256kb|64kb/i.test(name ?? '') ? 1 : 0;
        const byRank = rank(a.name) - rank(b.name);
        if (byRank) return byRank;
        return (Number(b.length) || 0) - (Number(a.length) || 0);
      });
    const file = candidates[0];
    if (!file?.name) return null;
    return {
      url: `https://archive.org/download/${encodeURIComponent(hit.id)}/${encodeURIComponent(file.name)}`,
      type: 'mp4',
      quality: /1080|hd/i.test(file.name) ? 1080 : 720,
    };
  },
};

// ------------------------------------------------------------------- rutube

interface RutubeHit {
  id?: string;
  title?: string;
  duration?: number;
  author?: { name?: string };
}

/**
 * Rutube — the YouTube mirror that never asks for a PO token. Its public
 * search API returns ids; `play/options` answers a m3u8 that plays
 * straight in the app's player (referer required).
 */
const rutubeAdapter: OpenHostAdapter = {
  id: 'open:rutube',
  name: 'Rutube',
  mainUrl: 'https://rutube.ru',
  priority: 58,
  async search(query) {
    const data = await httpJson<{ results?: RutubeHit[] }>(
      `https://rutube.ru/api/search/video/?query=${encodeURIComponent(query)}&limit=30&offset=0`,
    ).catch(() => null);
    return (data?.results ?? [])
      .filter((row) => !!row.id)
      .map((row) => ({
        id: String(row.id),
        title: String(row.title ?? ''),
        channel: String(row.author?.name ?? 'Rutube'),
        durationSec:
          typeof row.duration === 'number' && row.duration > 0
            ? row.duration
            : null,
      }));
  },
  async resolve(hit) {
    const data = await httpJson<{
      video_balancer?: { m3u8?: string };
      video_url?: string;
    }>(
      `https://rutube.ru/api/play/options/${encodeURIComponent(hit.id)}/?no_404=true`,
    ).catch(() => null);
    const hls = data?.video_balancer?.m3u8;
    if (hls) return { url: hls, type: 'hls', quality: 720 };
    if (data?.video_url) {
      return { url: data.video_url, type: 'mp4', quality: 720 };
    }
    return null;
  },
};

// --------------------------------------------------------------------- okru

interface OkruHit {
  id: string;
  title: string;
  channel: string;
  durationSec: number | null;
}

/**
 * OK.ru — the biggest Arabic upload library outside YouTube. The search
 * page is server-rendered HTML (`/video/<id>` anchors), and
 * `videoPlayerMetadata` answers progressive MP4 URLs as JSON.
 */
const okruAdapter: OpenHostAdapter = {
  id: 'open:okru',
  name: 'OK.ru',
  mainUrl: 'https://ok.ru',
  priority: 54,
  async search(query) {
    const res = await httpGet(
      `https://ok.ru/dk?cmd=videoSearch&st.query=${encodeURIComponent(query)}&st.mode=Movies`,
      { headers: { Accept: 'text/html' } },
    ).catch(() => null);
    if (!res || !res.ok) return [];
    const root = parse(res.text);
    const hits: OkruHit[] = [];
    const seen = new Set<string>();
    for (const anchor of root.querySelectorAll('a[href*="/video/"]')) {
      const href = anchor.getAttribute('href') ?? '';
      const id = /\/video\/(\d{6,})/.exec(href)?.[1];
      if (!id || seen.has(id)) continue;
      const title = (anchor.getAttribute('title') ?? anchor.text ?? '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!title) continue;
      seen.add(id);
      hits.push({
        id,
        title,
        channel: 'OK.ru',
        durationSec: secondsFromText(title),
      });
      if (hits.length >= 24) break;
    }
    return hits;
  },
  async resolve(hit) {
    const data = await httpJson<{
      videos?: Array<{ url?: string; name?: string }>;
      hlsManifestUrl?: string;
    }>(
      `https://ok.ru/dk?cmd=videoPlayerMetadata&mid=${encodeURIComponent(hit.id)}`,
    ).catch(() => null);
    const videos = [...(data?.videos ?? [])].sort(
      (a, b) => Number(b.name?.replace(/\D/g, '') ?? 0) - Number(a.name?.replace(/\D/g, '') ?? 0),
    );
    const best = videos.find((video) => !!video.url);
    if (best?.url) {
      return {
        url: best.url,
        type: /\.m3u8(\?|$)/.test(best.url) ? 'hls' : 'mp4',
        quality: Number(best.name?.replace(/\D/g, '') ?? 0) || 720,
      };
    }
    if (data?.hlsManifestUrl) {
      return { url: data.hlsManifestUrl, type: 'hls', quality: 720 };
    }
    return null;
  },
};

// ------------------------------------------------------------------ provider

const makeOpenHostProvider = (adapter: OpenHostAdapter): TmdbDirectProvider => ({
  id: adapter.id,
  name: adapter.name,
  lang: 'ar',
  kind: 'embed-server',
  mainUrl: adapter.mainUrl,
  priority: adapter.priority,
  async search() {
    return [];
  },
  async load() {
    return null;
  },
  async loadLinks() {},
  async resolveTmdb(meta: TmdbMeta, onLink) {
    const names = nameCandidates(meta);
    if (!names.length) return;
    const queries = episodeQueries(names, meta);
    const emitted: ExtractorLink[] = [];
    for (const query of queries) {
      const hits = await adapter.search(query).catch(() => []);
      if (!hits.length) continue;
      const pick = pickOpenHostHit(hits, meta, names);
      if (!pick) continue;
      const stream = await adapter.resolve(pick).catch(() => null);
      if (!stream) continue;
      emitted.push({
        source: adapter.id,
        sourceName: adapter.name,
        name: `${adapter.name} · ${pick.channel}`.slice(0, 60),
        url: stream.url,
        type: stream.type,
        quality: stream.quality,
        language: 'ar',
        referer: adapter.mainUrl,
        parentUrl: adapter.mainUrl,
      });
      if (emitted.length >= MAX_EMITTED) break;
    }
    emitted.forEach((link) => onLink(link));
  },
});

/** The fleet, in priority order (the registry sorts anyway). */
export const getOpenHostProviders = (): TmdbDirectProvider[] => [
  makeOpenHostProvider(archiveAdapter),
  makeOpenHostProvider(rutubeAdapter),
  makeOpenHostProvider(okruAdapter),
];

export const OPEN_HOST_IDS = [
  archiveAdapter.id,
  rutubeAdapter.id,
  okruAdapter.id,
] as const;

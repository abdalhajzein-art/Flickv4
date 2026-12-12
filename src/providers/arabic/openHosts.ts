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

import { httpGet } from '../http';
import { parse } from '../html';
import { nameCandidates } from '../tmdbBridge';
import {
  queryEchoRatio,
  secondsFromText,
  selectOpenHostHit,
  shortVerdict,
  type OpenHostHit,
} from './gates';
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
  /**
   * v3.6.2 — host-specific query ladder. Archive.org catalogues whole
   * series and plain episode names ("… — الحلقة 1"), not the
   * «مسلسل X الحلقة N» shapes the Arabic sites use, so it is searched
   * name-first.
   */
  queries?(names: string[], meta: TmdbMeta): string[];
}

const MAX_EMITTED = 2;

/**
 * v3.6.2 — PER-HOST DIAGNOSTICS.
 *
 * The first release with the open hosts wired in came back
 * `Archive.org: 0 · Rutube: 0 · OK.ru: 0` — and that single zero hides
 * four completely different situations: the endpoint refused (403/404),
 * the request never left the device (DNS/TLS), the response was not JSON,
 * or the search worked and every hit failed a gate. The YouTube lane
 * taught us the lesson: a lane without a verdict costs a release.
 */
export interface OpenHostDiag {
  id: string;
  name: string;
  /** Search requests actually issued. */
  queries: number;
  /** Raw hits returned before any gate. */
  hits: number;
  /** True when at least one hit survived every gate. */
  matched: boolean;
  /** True when a stream URL was produced. */
  resolved: boolean;
  /** Transport verdict: `http=403`, `json`, `net`, `no-names`… */
  error: string | null;
  /** v3.6.3 — why raw hits were refused, one count per gate. */
  rejects: Record<string, number>;
  /** v3.6.3 — the first raw title the host returned (a report can show it). */
  sample: string | null;
  /** v3.6.3 — the first query actually sent. */
  firstQuery: string | null;
}

const diagnostics = new Map<string, OpenHostDiag>();

/** Read the last pass' per-host verdicts (debug UI / report). */
export const getOpenHostDiagnostics = (): OpenHostDiag[] =>
  Array.from(diagnostics.values());

/** Test-time escape hatch. */
export const resetOpenHostDiagnostics = (): void => {
  diagnostics.clear();
};

const beginDiag = (adapter: OpenHostAdapter): OpenHostDiag => {
  const entry: OpenHostDiag = {
    id: adapter.id,
    name: adapter.name,
    queries: 0,
    hits: 0,
    matched: false,
    resolved: false,
    error: null,
    rejects: {},
    sample: null,
    firstQuery: null,
  };
  diagnostics.set(adapter.id, entry);
  return entry;
};

/** GET + parse, THROWING a short verdict instead of swallowing it. */
const fetchJson = async <T,>(
  url: string,
  opts: { referer?: string; headers?: Record<string, string> } = {},
): Promise<T> => {
  const res = await httpGet(url, {
    headers: { Accept: 'application/json', ...(opts.headers ?? {}) },
    referer: opts.referer,
  });
  if (!res.ok) throw new Error(`http=${res.status}`);
  try {
    return JSON.parse(res.text) as T;
  } catch {
    throw new Error(`json(${res.text.slice(0, 24).replace(/\s+/g, ' ')})`);
  }
};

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
      encodeURIComponent(
        query.includes(':') ? `(${query}) AND mediatype:(movies)` : query,
      ) +
      '&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=year&fl%5B%5D=creator' +
      '&rows=20&page=1&output=json&sort%5B%5D=downloads+desc';
    const data = await fetchJson<{ response?: { docs?: ArchiveDoc[] } }>(url);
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
  queries(names, meta) {
    // v3.6.2 — Archive.org is a LIBRARY, not a video site: items are
    // «ورود في تربة مالحة 2023» or a whole-series collection, almost
    // never «مسلسل X الحلقة 1». Searching the site's own shapes is the
    // difference between 0 hits and a real item.
    const out: string[] = [];
    for (const name of names.slice(0, 2)) {
      // Phrase-quoted: unquoted Lucene ORs the words, matching every item
      // that contains «في» — thousands of rows, none of them ours.
      out.push(`title:"${name.replace(/"/g, '')}"`);
      if (meta.episode != null) {
        out.push(
          `title:"${name.replace(/"/g, '')}" AND title:"الحلقة ${meta.episode}"`,
        );
      }
      out.push(name);
    }
    return Array.from(new Set(out)).slice(0, 3);
  },
  async resolve(hit) {
    const meta = await fetchJson<{
      files?: Array<{ name?: string; format?: string; length?: string }>;
      metadata?: { title?: string };
    }>(`https://archive.org/metadata/${encodeURIComponent(hit.id)}`, {
      referer: 'https://archive.org/',
    });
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
    // v3.7.0 — Rutube's first endpoint answered thirty unrelated Russian
    // channels for an Arabic query (`sample: Телеканал "Беларусь 1"`):
    // the query was ignored, not searched. Three endpoint shapes are
    // tried, and a response is only accepted when at least one returned
    // title actually echoes a word from the query.
    const endpoints = [
      `https://rutube.ru/api/search/video/?query=${encodeURIComponent(query)}&limit=30&offset=0`,
      `https://rutube.ru/api/search/video/?q=${encodeURIComponent(query)}&limit=30`,
      `https://rutube.ru/api/search/?query=${encodeURIComponent(query)}&limit=30`,
    ];
    let lastError: string | null = null;
    for (const url of endpoints) {
      let data: { results?: RutubeHit[] } | null = null;
      try {
        data = await fetchJson<{ results?: RutubeHit[] }>(url, {
          referer: 'https://rutube.ru/',
        });
      } catch (error) {
        lastError = shortVerdict(error);
        continue;
      }
      const rows = (data?.results ?? []).filter((row) => !!row.id);
      if (!rows.length) continue;
      const hits: OpenHostHit[] = rows.map((row) => ({
        id: String(row.id),
        title: String(row.title ?? ''),
        channel: String(row.author?.name ?? 'Rutube'),
        durationSec:
          typeof row.duration === 'number' && row.duration > 0
            ? row.duration
            : null,
      }));
      if (queryEchoRatio(hits.map((hit) => hit.title), query) < 0.1) {
        lastError = 'query-ignored';
        continue;
      }
      return hits;
    }
    throw new Error(lastError ?? 'empty');
  },
  async resolve(hit) {
    const data = await fetchJson<{
      video_balancer?: { m3u8?: string };
      video_url?: string;
    }>(
      `https://rutube.ru/api/play/options/${encodeURIComponent(hit.id)}/?no_404=true`,
      { referer: 'https://rutube.ru/' },
    );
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
/** Pull `/video/<id>` rows out of an OK.ru search page. */
const parseOkruAnchors = (html: string): OkruHit[] => {
  const root = parse(html);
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
};

const okruAdapter: OpenHostAdapter = {
  id: 'open:okru',
  name: 'OK.ru',
  mainUrl: 'https://ok.ru',
  priority: 54,
  async search(query) {
    // v3.6.3 — the desktop search page is a SPA that can answer 200 with
    // zero anchors (the reference report: `OK.ru[q=4 hits=0]`, no error —
    // the request succeeded and there was nothing to parse). The mobile
    // host still server-renders old-style pages, so it is the fallback.
    const paths = [
      `https://ok.ru/dk?cmd=videoSearch&st.query=${encodeURIComponent(query)}&st.mode=Movies`,
      `https://m.ok.ru/dk?cmd=videoSearch&st.query=${encodeURIComponent(query)}`,
    ];
    for (const url of paths) {
      const res = await httpGet(url, {
        headers: { Accept: 'text/html' },
        referer: 'https://ok.ru/',
      });
      if (!res.ok) continue;
      const hits = parseOkruAnchors(res.text);
      if (hits.length) return hits;
    }
    // v3.7.0 — both endpoints answered and neither had a video row: the
    // page is a SPA (or the query matched nothing). Either way the typed
    // verdict belongs in the report; `0` alone says nothing.
    throw new Error('no-anchors');
  },
  async resolve(hit) {
    const data = await fetchJson<{
      videos?: Array<{ url?: string; name?: string }>;
      hlsManifestUrl?: string;
    }>(
      `https://ok.ru/dk?cmd=videoPlayerMetadata&mid=${encodeURIComponent(hit.id)}`,
      { referer: 'https://ok.ru/' },
    );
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
    const diag = beginDiag(adapter);
    const names = nameCandidates(meta);
    if (!names.length) {
      diag.error = 'no-names';
      return;
    }
    const queries = adapter.queries
      ? adapter.queries(names, meta)
      : episodeQueries(names, meta);
    diag.firstQuery = queries[0] ?? null;
    const emitted: ExtractorLink[] = [];
    for (const query of queries) {
      diag.queries += 1;
      let hits: OpenHostHit[];
      try {
        hits = await adapter.search(query);
      } catch (error) {
        // v3.6.2 — a refusal is a VERDICT, not an empty result. The
        // report has to say `http=403` / `net` / `json`, otherwise every
        // failure looks like "the site has nothing" and we tune the wrong
        // thing for a release.
        diag.error = shortVerdict(error);
        continue;
      }
      if (!hits.length) continue;
      diag.hits += hits.length;
      const selection = selectOpenHostHit(hits, meta, names);
      if (selection.sample && !diag.sample) diag.sample = selection.sample;
      for (const [reason, count] of Object.entries(selection.rejects)) {
        diag.rejects[reason] = (diag.rejects[reason] ?? 0) + (count ?? 0);
      }
      const pick = selection.hit;
      if (!pick) continue;
      diag.matched = true;
      let stream: OpenHostStream | null = null;
      try {
        stream = await adapter.resolve(pick);
      } catch (error) {
        diag.error = shortVerdict(error);
        continue;
      }
      if (!stream) {
        diag.error = diag.error ?? 'no-stream';
        continue;
      }
      diag.resolved = true;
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

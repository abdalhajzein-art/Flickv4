/**
 * v3.2.0 BENCH — step 2: THE COVERAGE MATRIX.
 *
 * The user's directive: test every provider's gates against a wide field
 * of series — old, new, classic, historical, the 90-episode class — and
 * see who picks up what, who plays what, and where the chain breaks.
 *
 * Per corpus entry this script runs:
 *   • the REAL engine (resolveAllLinks) — per-provider statuses, emitted
 *     links (discovery), and the probe-gated healthy count. عرب سيد and
 *     وي سيما and Dailymotion all run in wave 1 together, so their
 *     discovery is recorded for every show.
 *   • a separate YouTube CANDIDATE trace (search + duration + title +
 *     episode gates — the discovery that the device would mint against;
 *     the BotGuard mint itself needs a WebView, impossible headless).
 *   • for the 90-episode class (ليل، ستيلتو، كريستال): E30 and E90 deep
 *     episodes, where numbering drift breaks lesser engines.
 *
 * Sandbox honesty note: Dailymotion's CDN rejects datacenter IPs (403
 * on cdndirector manifests) so its HEALTH column is device-relevant
 * only; DISCOVERY (links emitted) is fully valid. عرب سيد's cdn.makeup
 * answers real 206s from this sandbox.
 *
 * Run: npx tsx --env-file=.env scripts/bench-matrix-v320.ts
 */

/* ---------------- fetch-backed XHR (the REAL wire verdicts) */
class FetchXhr {
  onreadystatechange: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  readyState = 0;
  responseText = '';
  private headers: Record<string, string> = {};
  private ac = new AbortController();
  private ct = '';
  private url = '';

  open(_method: string, url: string): void {
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  getResponseHeader(name: string): string | null {
    return name.toLowerCase() === 'content-type' ? this.ct : null;
  }

  abort(): void {
    try {
      this.ac.abort();
    } catch {
      // already done
    }
  }

  send(): void {
    void fetch(this.url, {
      headers: this.headers,
      redirect: 'follow',
      signal: this.ac.signal,
    })
      .then(async (res) => {
        this.status = res.status;
        this.ct = res.headers.get('content-type') ?? '';
        this.readyState = 2;
        this.onreadystatechange?.();
        const text = await res.text().catch(() => '');
        this.responseText = text.slice(0, 4096);
        this.readyState = 4;
        this.onreadystatechange?.();
      })
      .catch(() => {
        this.onerror?.();
      });
  }
}

const asStore = new Map<string, string>();
const asShim = {
  getItem: async (k: string) => asStore.get(k) ?? null,
  setItem: async (k: string, v: string) => {
    asStore.set(k, v);
  },
  removeItem: async (k: string) => {
    asStore.delete(k);
  },
};
// @ts-expect-error runtime shim for the probe
globalThis.XMLHttpRequest = FetchXhr;
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asShim,
} as unknown as (typeof require.cache)[string];

import fs = require('node:fs');
import path = require('node:path');
const { resolveAllLinks, resetActiveProviders } = require('../src/providers/registry');
const { clearProbeVerdicts } = require('../src/providers/linkHealth');
const { searchYouTubeInnertube } = require('../src/providers/arabic/youtube');
const { fallbackTitleMatches, parseTitleHints } = require('../src/providers/tmdbBridge');

interface CorpusEntry {
  wanted: string;
  tmdbId: number;
  arabicTitle: string | null;
  originalTitle: string;
  englishName: string | null;
  year: string | null;
  episodes: number | null;
  origin: string;
  tag: string;
}

interface EpisodeRow {
  show: string;
  episode: number;
  tag: string;
  year: string | null;
  episodes: number | null;
  arabseedLinks: { quality: number; name: string }[];
  mycimaLinks: { quality: number; name: string }[];
  dailymotionLinks: { quality: number; name: string }[];
  youtubeEngineLinks: number;
  youtubeCandidates: number;
  statuses: Record<string, string>;
  engineHealthy: number;
  wallMs: number;
}

const summarizeProvider = (links: { source: string; name: string; quality: number }[], id: string) =>
  links
    .filter((l) => l.source === id)
    .map((l) => ({ quality: l.quality, name: l.name.slice(0, 60) }));

/** v3.2.0 — the عرب سيد LANE: the watch page's own server list. «سيرفر
 *  1/2/3» emit under their extractor names (vidara/voe/vidmoly) and the
 *  native one under 'arabseed' — one provider's servers, one column. */
const ARABSEED_LANE = new Set(['arabseed', 'vidara', 'voe', 'vidmoly']);
const summarizeArabseedLane = (links: { source: string; name: string; quality: number }[]) =>
  links
    .filter((l) => ARABSEED_LANE.has(l.source))
    .map((l) => ({ quality: l.quality, name: l.name.slice(0, 60) }));

async function runEpisode(
  entry: CorpusEntry,
  episode: number,
): Promise<EpisodeRow> {
  clearProbeVerdicts();
  resetActiveProviders();
  const statuses: Record<string, string> = {};
  const t0 = Date.now();
  const meta = {
    tmdbId: entry.tmdbId,
    title: entry.englishName ?? entry.originalTitle,
    mediaType: 'tv',
    season: 1,
    episode,
  };
  const result = await resolveAllLinks(meta as never, {
    userLang: 'ar',
    onProgress: (progress: { providerId: string; status: string }[]) => {
      for (const p of progress) statuses[p.providerId] = p.status;
    },
  }).catch((e: unknown) => {
    console.error(`   engine error: ${String(e).slice(0, 120)}`);
    return { links: [] as { source: string; name: string; quality: number }[] };
  });
  const wallMs = Date.now() - t0;
  const links = result.links as { source: string; name: string; quality: number }[];

  // YouTube candidate discovery (the mint is device-only; gates are not).
  const showName = entry.arabicTitle || entry.originalTitle;
  let youtubeCandidates = 0;
  try {
    const videos = await searchYouTubeInnertube(`مسلسل ${showName} الحلقة ${episode}`);
    youtubeCandidates = videos.filter((v: { durationSec: number; title: string }) => {
      if (v.durationSec < 600 || v.durationSec > 7200) return false;
      if (!fallbackTitleMatches(v.title, showName, { mediaType: 'tv', season: 1 })) return false;
      return parseTitleHints(v.title).episode === episode;
    }).length;
  } catch {
    // search lane failures count as zero candidates
  }

  return {
    show: entry.arabicTitle ?? entry.originalTitle,
    episode,
    tag: entry.tag,
    year: entry.year,
    episodes: entry.episodes,
    arabseedLinks: summarizeArabseedLane(links),
    mycimaLinks: summarizeProvider(links, 'mycima'),
    dailymotionLinks: summarizeProvider(links, 'dailymotion'),
    youtubeEngineLinks: links.filter((l) => l.source === 'youtube').length,
    youtubeCandidates,
    statuses: {
      arabseed: statuses.arabseed ?? '-',
      mycima: statuses.mycima ?? '-',
      dailymotion: statuses.dailymotion ?? '-',
      youtube: statuses.youtube ?? '-',
    },
    engineHealthy: links.length,
    wallMs,
  };
}

async function main(): Promise<void> {
  const corpus = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'bench-corpus-v320.json'), 'utf8'),
  ) as CorpusEntry[];

  const rows: EpisodeRow[] = [];
  for (const entry of corpus) {
    const eps = [1];
    // The 90-episode class: deep-episode probes (numbering drift lives there).
    if (entry.episodes && entry.episodes >= 40) eps.push(30, entry.episodes);
    for (const ep of eps) {
      process.stdout.write(`» ${entry.arabicTitle ?? entry.originalTitle} E${ep} … `);
      const row = await runEpisode(entry, ep);
      rows.push(row);
      const a = row.arabseedLinks.length;
      const m = row.mycimaLinks.length;
      const d = row.dailymotionLinks.length;
      const y = row.youtubeCandidates;
      console.log(
        `عرب سيد=${a} سيما=${m} DM=${d} يوتيوب-مرشح=${y} صحي=${row.engineHealthy} (${(row.wallMs / 1000).toFixed(0)}ث)`,
      );
    }
  }

  fs.writeFileSync(
    path.join(__dirname, 'bench-matrix-v320-results.json'),
    JSON.stringify(rows, null, 2),
  );

  // ---------------- the coverage matrix ----------------
  console.log('\n============ مصفوفة التغطية (E1) ============');
  console.log(
    'المسلسل'.padEnd(26),
    'السنة',
    'الحلقات',
    'عرب سيد',
    'سيما',
    'DM',
    'يوتيوب',
    'صحي',
  );
  for (const r of rows.filter((x) => x.episode === 1)) {
    console.log(
      r.show.padEnd(26).slice(0, 26),
      (r.year ?? '?').padEnd(4),
      String(r.episodes ?? '?').padEnd(7),
      String(r.arabseedLinks.length).padEnd(8),
      String(r.mycimaLinks.length).padEnd(5),
      String(r.dailymotionLinks.length).padEnd(3),
      String(r.youtubeCandidates).padEnd(6),
      String(r.engineHealthy),
    );
  }

  const byTag = new Map<string, { shows: number; as: number; dm: number; yt: number; dead: number }>();
  for (const r of rows.filter((x) => x.episode === 1)) {
    const t = byTag.get(r.tag) ?? { shows: 0, as: 0, dm: 0, yt: 0, dead: 0 };
    t.shows++;
    if (r.arabseedLinks.length) t.as++;
    if (r.dailymotionLinks.length) t.dm++;
    if (r.youtubeCandidates) t.yt++;
    if (!r.arabseedLinks.length && !r.mycimaLinks.length && !r.dailymotionLinks.length && !r.youtubeCandidates)
      t.dead++;
    byTag.set(r.tag, t);
  }
  console.log('\n========= التغطية حسب الفئة =========');
  for (const [tag, t] of byTag) {
    console.log(
      `${tag}: ${t.shows} مسلسلاً | عرب سيد ${t.as} | DM ${t.dm} | يوتيوب ${t.yt} | بلا أي ملتقط ${t.dead}`,
    );
  }
  console.log('\nالنتائج الكاملة: scripts/bench-matrix-v320-results.json');
}

main().catch((e) => {
  console.error('BENCH FAILED', e);
  process.exit(1);
});

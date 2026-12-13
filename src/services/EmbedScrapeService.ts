/**
 * EmbedScrapeService — the playback-side scrape scheduler (v2.7.0).
 *
 * The provider engine's new "embed server" lane (Rive, VidLink, VidSrc,
 * VidFast, CineJoy, CineSrc, Videasy, ScreenScape, plus the user's own
 * custom servers) extracts a real stream URL from an embed page through
 * the same battle-tested hidden `WebViewScraper` the download resolver
 * has always used. This module is the QUEUE and CONTRACT between that
 * engine lane and the root-level `EmbedScrapeHost` that actually mounts
 * the hidden WebViews.
 *
 * Design constraints (why this is not DownloadService.setResolver):
 *  - DownloadService's resolver is single-flight ("Resolver busy") — the
 *    engine resolves N embed servers in parallel, so it needs a small
 *    scheduler with MORE than one slot.
 *  - Scrapes are EXPENSIVE (a hidden Chromium page + autoplay loop).
 *    A per-session result cache + an in-flight de-dup means a second
 *    consumer (SourcePickerSheet mounts its own engine run) reuses the
 *    SAME scrape instead of doubling the work, and a failed server is
 *    skipped for the rest of the session instead of burning 24s again
 *    on every failover re-resolve.
 *  - The registry's per-provider budget is 45s; scrapes are capped at
 *    EMBED_SCRAPE_CAP_SECONDS (below that budget) so a provider is
 *    never killed mid-scrape by its own timeout. Late landings still
 *    surface progressively through `onLink` (the registry's timeout
 *    only stops AWAITING, it never cancels the work).
 */

import { originOf, type ServerUrlConfig } from '@/src/utils/streamUrl';

/** Everything the hidden scraper needs to build the embed URL + extract. */
export interface EmbedServerConfig extends ServerUrlConfig {
  /** Stable provider-facing id, e.g. `rive` (provider id: `embed:rive`). */
  id: string;
  /** Display name for the server chips UI, e.g. `Rive`. */
  name: string;
  /** Seconds the WebViewScraper waits after page load (0 = none). */
  scraperTimeoutSeconds?: number;
}

/** The scrape request the host receives (media identity + server config). */
export interface EmbedScrapeRequest {
  server: EmbedServerConfig;
  tmdbId: number;
  imdbId?: string | null;
  type: 'movie' | 'tv';
  season?: number;
  episode?: number;
  /** Raw media title — fills the `{slug}` pattern placeholder when used. */
  title?: string;
}

export interface EmbedScrapeResult {
  videoUrl: string;
  isWebM: boolean;
}

/** One host slot: single-flight, refuses with 'slot-busy' when occupied. */
export type EmbedSlotResolver = (
  req: EmbedScrapeRequest,
  timeoutSeconds: number,
) => Promise<EmbedScrapeResult>;

/** Hard cap for a single embed scrape — the registry gives a provider 45s;
 * staying below it keeps the provider status honest ("done" vs "error"). */
export const EMBED_SCRAPE_CAP_SECONDS = 24;

/** Page-load allowance ABOVE the scrape cap before the queue gives up on a
 * slot that never even reached onLoadEnd (dead domain, stalled network). */
const PAGE_LOAD_ALLOWANCE_MS = 15_000;

/** How long a POSITIVE scrape result stays reusable per session key. */
const RESULT_TTL_MS = 20 * 60 * 1000;

/** How long a NEGATIVE verdict (scrape failed) blocks that server+content
 * pair — every failover re-resolve would otherwise re-burn ~24s on it. */
const NEGATIVE_TTL_MS = 10 * 60 * 1000;

/** How many hidden scraper slots the host mounts (see EmbedScrapeHost). */
export const EMBED_SCRAPE_SLOTS = 2;

interface QueueEntry {
  key: string;
  request: EmbedScrapeRequest;
  resolve: (result: EmbedScrapeResult) => void;
  reject: (error: Error) => void;
}

const slots: EmbedSlotResolver[] = [];
const busySlots = new Set<EmbedSlotResolver>();
const queue: QueueEntry[] = [];

/** Session result cache: contentKey -> {result, at}. */
const results = new Map<string, { result: EmbedScrapeResult; at: number }>();
/** Session failure cache: contentKey -> failedAt timestamp. */
const failures = new Map<string, number>();
/** In-flight de-dup: contentKey -> the shared promise. */
const inflight = new Map<string, Promise<EmbedScrapeResult>>();

const contentKeyOf = (req: EmbedScrapeRequest): string =>
  `${req.server.id}:${req.type}:${req.tmdbId}:` +
  `${req.season ?? 'x'}:${req.episode ?? 'x'}`;

const scrapeTimeoutFor = (server: EmbedServerConfig): number => {
  const raw = server.scraperTimeoutSeconds;
  const configured =
    typeof raw === 'number' && Number.isFinite(raw) && raw > 0
      ? raw
      : EMBED_SCRAPE_CAP_SECONDS;
  return Math.min(configured, EMBED_SCRAPE_CAP_SECONDS);
};

/** Dispatch one queued entry to a free slot (FIFO = priority order: the
 * registry already hands us providers sorted by their priority). */
const pump = (): void => {
  while (queue.length) {
    const slot = slots.find((s) => !busySlots.has(s));
    if (!slot) return;
    const entry = queue.shift()!;
    busySlots.add(slot);
    const timeoutSeconds = scrapeTimeoutFor(entry.request.server);
    slot(entry.request, timeoutSeconds)
      .then((result) => {
        busySlots.delete(slot);
        results.set(entry.key, { result, at: Date.now() });
        entry.resolve(result);
      })
      .catch((error: unknown) => {
        busySlots.delete(slot);
        failures.set(entry.key, Date.now());
        entry.reject(
          error instanceof Error ? error : new Error('scrape-failed'),
        );
      })
      .finally(() => {
        // The slot is free the moment its promise settles — pump the tail.
        pump();
      });
  }
};

/** Host registration — EmbedScrapeHost calls this per hidden slot. */
export const registerEmbedScrapeSlot = (
  resolver: EmbedSlotResolver,
): (() => void) => {
  slots.push(resolver);
  pump();
  return () => {
    const idx = slots.indexOf(resolver);
    if (idx >= 0) slots.splice(idx, 1);
    busySlots.delete(resolver);
  };
};

/**
 * Ask an embed server for the real stream URL of a title. Deduplicated by
 * content key: concurrent callers (the player + the source sheet both run
 * the engine for the same meta) share ONE scrape; the first positive
 * result is reused for the whole TTL window; a failure is remembered so a
 * failover re-resolve skips the server instead of re-burning 24 seconds.
 */
export const scrapeEmbedServer = (
  request: EmbedScrapeRequest,
): Promise<EmbedScrapeResult> => {
  const key = contentKeyOf(request);

  // Fresh positive result — reuse it.
  const cached = results.get(key);
  if (cached && Date.now() - cached.at < RESULT_TTL_MS) {
    return Promise.resolve(cached.result);
  }

  // Recent failure — do not re-burn a slot on it this session window.
  const failedAt = failures.get(key);
  if (failedAt != null && Date.now() - failedAt < NEGATIVE_TTL_MS) {
    return Promise.reject(new Error('scrape-recently-failed'));
  }

  // Already scraping this exact content — piggyback on the in-flight one.
  const existing = inflight.get(key);
  if (existing) return existing;

  const promise = new Promise<EmbedScrapeResult>((resolve, reject) => {
    queue.push({ key, request, resolve, reject });
    // Outer guard — fires no matter what state the entry is in (still
    // queued behind occupied slots, dispatched to a slot, or the page
    // itself stalled before its own timeout armed). The provider's
    // per-item budget must never depend on WebView internals; a LATE
    // slot success still lands in the session result cache, so nothing
    // is lost for later resolves.
    setTimeout(
      () => {
        const idx = queue.findIndex((e) => e.key === key);
        if (idx >= 0) {
          queue.splice(idx, 1);
          failures.set(key, Date.now());
        }
        reject(new Error('scrape-timeout'));
      },
      scrapeTimeoutFor(request.server) * 1000 + PAGE_LOAD_ALLOWANCE_MS,
    );
    pump();
  })
    .then((result) => {
      inflight.delete(key);
      return result;
    })
    .catch((error: unknown) => {
      inflight.delete(key);
      throw error;
    });

  inflight.set(key, promise);
  return promise;
};

/** Test-only: wipe all session caches + queue state. */
export const resetEmbedScrapeService = (): void => {
  queue.length = 0;
  results.clear();
  failures.clear();
  inflight.clear();
  busySlots.clear();
};

/**
 * Sniff what kind of media a scraped URL actually serves. Embed players
 * hand out playlists and files with NO file extension (VidLink's proxied
 * masters, ScreenScape's video.js sources) — `inferLinkType` would file
 * them as generic MP4s and ExoPlayer would try a progressive source on an
 * HLS manifest. One tiny ranged GET (~first KB) settles it; on any error
 * we return `null` and let the extension-based inference stand (the
 * health probe will filter true corpses anyway).
 */
export const sniffLinkKind = (
  url: string,
  headers?: Record<string, string>,
): Promise<'hls' | 'mp4' | null> =>
  new Promise((resolve) => {
    if (!/^https?:\/\//i.test(url)) {
      resolve(null);
      return;
    }
    let done = false;
    const finish = (verdict: 'hls' | 'mp4' | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        xhr.abort();
      } catch {
        /* already complete */
      }
      resolve(verdict);
    };
    const timer = setTimeout(() => finish(null), 4_000);
    const xhr = new XMLHttpRequest();
    try {
      xhr.open('GET', url, true);
      xhr.setRequestHeader('Range', 'bytes=0-1023');
      if (headers) {
        for (const [name, value] of Object.entries(headers)) {
          try {
            xhr.setRequestHeader(name, value);
          } catch {
            /* some headers are protected on native XHR */
          }
        }
      }
      xhr.onreadystatechange = () => {
        if (done || xhr.readyState !== 4) return;
        const status = xhr.status;
        if (status !== 200 && status !== 206) {
          finish(null);
          return;
        }
        const ct = (xhr.getResponseHeader('content-type') ?? '').toLowerCase();
        if (ct.includes('mpegurl') || ct.includes('dash')) {
          finish('hls');
          return;
        }
        const body = String(xhr.responseText ?? '');
        if (body.trimStart().startsWith('#EXTM3U')) {
          finish('hls');
          return;
        }
        finish('mp4');
      };
      xhr.onerror = () => finish(null);
      xhr.onabort = () => finish(null);
      xhr.send(null);
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });

/** Default headers an embed's CDN generally wants: the embed page origin. */
export const embedPlaybackHeaders = (
  server: EmbedServerConfig,
): Record<string, string> => {
  const origin = originOf(server.url);
  return { Referer: `${origin}/`, Origin: origin };
};

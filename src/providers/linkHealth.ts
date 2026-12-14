/**
 * Pre-flight link health probing (v2.6.24).
 *
 * The engine sorts every discovered link by quality and the player used
 * to feed the FIRST one straight to ExoPlayer. Dead/slow links then
 * stalled the player for a long time before erroring, and auto-failover
 * walked the list ONE broken hop at a time — the reported "long server
 * journey" before Arabic/foreign content finally played.
 *
 * `probeLink` does the check ExoPlayer would do anyway — a tiny ranged
 * GET (~2KB) with the link's own headers — but in ~1–4 seconds and
 * without mounting a player. Auto-play and failover now skip links that
 * answer with 403/404/5xx or an HTML challenge page, and pick the first
 * link that actually serves media bytes.
 *
 * v2.6.26: the probe is now a raw `XMLHttpRequest` and decides from the
 * STATUS + CONTENT-TYPE at readyState 2 (HEADERS_RECEIVED), aborting
 * before a single body byte is buffered. The previous `fetch()` version
 * was a silent data-eater on React Native: RN's fetch (whatwg-fetch over
 * XHR) resolves only after the WHOLE response body has been downloaded
 * by the native networking layer — and several provider CDNs answer a
 * ranged GET with `HTTP 200` + the entire file (MySeed's CDN was
 * observed answering a 2KB range with the full 636MB movie). Each probe
 * then downloaded the whole movie in the background for up to
 * PROBE_TIMEOUT_MS (×4 links in parallel), starved ExoPlayer's own
 * connection (CDN per-IP throttling) — the reported "duration loads but
 * playback stays at 0:00 on a black screen" — and the 4.5s abort then
 * marked the perfectly healthy link as UNHEALTHY via the catch path.
 * RN's XHR fires readyState 2 the moment headers arrive, so the verdict
 * needs no body at all for direct files; HLS playlists (tiny) still read
 * their text to detect `#EXTM3U` behind a wrong content-type.
 */

import type { ExtractorLink } from './types';
import { linkHeaders } from './types';
import { PROVIDER_UA } from './http';

const PROBE_TIMEOUT_MS = 4_500;

/**
 * v2.8.0 — HONEST VERDICT CACHE. The v2.7.x cache stored one boolean per
 * URL for the WHOLE APP SESSION, and every negative — including a mere
 * 4.5s TIMEOUT — was final. Two field-fatal consequences, both
 * live-audited on the user's reports:
 *
 *  1. THE RETRY TRAP: the wecima-family cddn hashes and other stable
 *     URLs re-resolve to the SAME address, so "Try again" re-read the
 *     SAME stale "dead" verdict back — a transient timeout (slow first
 *     byte on Arab ISPs is normal) permanently buried a playable link,
 *     and the only recovery was killing the app.
 *  2. THE TIER-GATE ROT: the engine's playable-gate reads this cache — a
 *     cached-dead wave buried the last-resort wave behind a corpse.
 *
 * Rules now:
 *  • HEALTHY verdicts cache for HEALTHY_TTL (10 min) — re-probing a link
 *    that just answered media bytes is pure waste.
 *  • DEFINITIVE dead verdicts (4xx/5xx status, HTML/JSON content-type)
 *    cache for DEAD_TTL (60s) — long enough to keep the failover walk
 *    fast, short enough that a CDN that heals mid-session comes back.
 *  • TIMEOUTS ARE NEVER CACHED — a slow CDN is "unknown", not dead:
 *    the caller treats it as unhealthy for THIS pick, but the next
 *    probe (retry, failover, next episode) re-verdicts from the wire.
 */
interface VerdictEntry {
  ok: boolean;
  at: number;
}
const HEALTHY_TTL_MS = 10 * 60 * 1000;
const DEAD_TTL_MS = 60 * 1000;
const verdicts = new Map<string, VerdictEntry>();

const cachedVerdict = (url: string): boolean | undefined => {
  const entry = verdicts.get(url);
  if (!entry) return undefined;
  if (Date.now() - entry.at > (entry.ok ? HEALTHY_TTL_MS : DEAD_TTL_MS)) {
    verdicts.delete(url);
    return undefined;
  }
  return entry.ok;
};

/** Cache a DEFINITIVE verdict (never a timeout — see the module doc). */
const cacheVerdict = (url: string, ok: boolean): void => {
  verdicts.set(url, { ok, at: Date.now() });
};

/**
 * v2.8.0 — drop every cached verdict (the retry button and every fresh
 * resolution cycle call this). Keeps the map bounded and makes "Try
 * again" deterministic: every link re-verdicts from the wire.
 */
export const clearProbeVerdicts = (): void => {
  verdicts.clear();
};

const isMediaBody = (contentType: string, body: string): boolean => {
  const ct = contentType.toLowerCase();
  if (ct.includes('mpegurl')) return true;
  if (/text\/html|application\/json|application\/xhtml/.test(ct)) return false;
  if (ct.startsWith('text/')) return body.trimStart().startsWith('#EXTM3U');
  // video/*, application/octet-stream, application/dash+xml, empty type…
  return true;
};

const settle = (url: string, verdict: boolean, cache: boolean, resolve: (v: boolean) => void): void => {
  if (cache) cacheVerdict(url, verdict);
  resolve(verdict);
};

/**
 * v2.6.45 — the session verdict cache must never outlive the link it
 * describes. arabseed's cdn.makeup URLs carry short-TTL tokens: a link
 * that probed HEALTHY at resolve time can be a corpse minutes later,
 * and the failover walk was re-picking it straight from the warm cache
 * (the زوج الست death spiral: player fails → walk probes → cache says
 * healthy → same dead URL remounted → dies again until "No qualities").
 * PlayerScreen calls this when a link fails AT PLAYBACK; a later probe
 * re-verdicts honestly instead of trusting the stale one.
 */
export const markLinkDead = (url: string): void => {
  verdicts.delete(url);
};

/**
 * v3.8.2 — THE PROBE VERDICT, WITH ITS REASON.
 *
 * The field report («الموجات ال٣ ما عم يشتغلوا حتى لو وجدوا المحتوى… حتى لو
 * العمل اشتغل ما بينتقدم بيمشي او بيقلب السيرفر»): on a congested device
 * network the walk's 4.5s probe TIMEOUTS were being punished exactly like
 * definitive deaths — `probeFirstHealthy` resolves null, the walk burned
 * all four candidates, walked the whole list that way, re-resolved, burned
 * the fresh tokens too, and ended at «لا مصادر» while every link was alive
 * (the search pages themselves had loaded fine seconds earlier). A timeout
 * means UNKNOWN, not dead — the verdict cache has honoured that law since
 * v2.8.0, but `probeFirstHealthy`'s null said nothing about WHY, so the
 * callers couldn't tell "all corpses" from "network too slow to verdict".
 *
 * `probeLinkDetailed` exposes the reason so the failover laws
 * (src/providers/failover.ts) can act on it: only `dead` verdicts burn a
 * candidate; `timeout` verdicts keep it alive, and an all-timeout probe
 * round flips the walk into the blind slow-network law instead of the
 * burn cascade.
 */
export interface ProbeVerdict {
  ok: boolean;
  reason: 'ok' | 'dead' | 'timeout';
}

export const probeLinkDetailed = (link: ExtractorLink): Promise<ProbeVerdict> =>
  new Promise((resolve) => {
    const { url } = link;
    // v4.3.0 — YouTube identities are not media files: there is nothing
    // to range-probe. PlayerCore resolves them to a real HTTP(S) URL and
    // reports readiness through ExoPlayer's own onLoad/onError events.
    // Local/offline files keep their existing "already healthy" shortcut.
    if (link.type === 'youtube' || !/^https?:\/\//i.test(url)) {
      resolve({ ok: true, reason: 'ok' });
      return;
    }
    const cached = cachedVerdict(url);
    if (cached !== undefined) {
      resolve({ ok: cached, reason: cached ? 'ok' : 'dead' });
      return;
    }

    const isHls = link.type === 'hls';
    let done = false;
    const xhr = new XMLHttpRequest();
    // `reason` keeps the timeout verdict OUT of the cache ('timeout' —
    // unknown, re-verdict next time) while definitive answers cache.
    const finish = (ok: boolean, reason: 'ok' | 'dead' | 'timeout') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        xhr.abort();
      } catch {
        // already complete — nothing to abort
      }
      settle(url, ok, reason !== 'timeout', () => resolve({ ok, reason }));
    };
    const timer = setTimeout(() => finish(false, 'timeout'), PROBE_TIMEOUT_MS);

    try {
      xhr.open('GET', url, true);
      const headers: Record<string, string> = {
        ...linkHeaders(link),
        'User-Agent': PROVIDER_UA,
        ...(isHls ? {} : { Range: 'bytes=0-2047' }),
      };
      for (const [name, value] of Object.entries(headers)) {
        xhr.setRequestHeader(name, value);
      }
      xhr.onreadystatechange = () => {
        if (done || xhr.readyState !== 2) return; // HEADERS_RECEIVED
        const status = xhr.status;
        // The verdict for direct files comes from status + content-type
        // alone — abort before the body starts buffering. (See the module
        // doc: some CDNs answer a ranged GET with 200 + the whole file.)
        if (isHls) {
          const ct = xhr.getResponseHeader('content-type') ?? '';
          if (ct.toLowerCase().includes('mpegurl')) {
            finish(true, 'ok');
            return;
          }
          // Playlist behind a wrong/opaque content-type — read the (small)
          // body and look for the #EXTM3U signature.
          xhr.onreadystatechange = () => {
            if (done || xhr.readyState !== 4) return; // DONE
            const okStatus = xhr.status === 200 || xhr.status === 206;
            const bodyOk = okStatus && isMediaBody(ct, String(xhr.responseText ?? ''));
            finish(bodyOk, bodyOk ? 'ok' : 'dead');
          };
          return;
        }
        const okStatus = status === 200 || status === 206;
        const ct = xhr.getResponseHeader('content-type') ?? '';
        const mediaOk = okStatus && isMediaBody(ct, '');
        finish(mediaOk, mediaOk ? 'ok' : 'dead');
      };
      xhr.onerror = () => finish(false, 'timeout');
      xhr.onabort = () => {
        if (!done) finish(false, 'timeout');
      };
      xhr.send(null);
    } catch {
      clearTimeout(timer);
      settle(url, false, false, () => resolve({ ok: false, reason: 'timeout' }));
    }
  });

/** Boolean view of the verdict (the pre-v3.8.2 signature, unchanged). */
export const probeLink = (link: ExtractorLink): Promise<boolean> =>
  probeLinkDetailed(link).then((v) => v.ok);

/**
 * Probe the first `budget` links in parallel and return the first
 * HEALTHY one (list order = playback priority). Resolves `null` when
 * none answers in time — callers fall back to their original pick.
 *
 * v2.6.25: this is a RACE, not a barrier — `Promise.all` waited for the
 * FULL budget (up to PROBE_TIMEOUT_MS × the slowest straggler) before
 * handing the winner back, adding the whole probe latency to
 * time-to-first-frame even when link #1 answered in 300ms. The moment
 * any probe turns up healthy we return it; later probes keep running
 * and their verdicts still seed the session cache (a failed-over walk
 * starts warm).
 */
/**
 * Probe the first `budget` links and resolve with the first HEALTHY one.
 * Resolves `null` only when none of the probed candidates serves media.
 *
 * v2.6.42: callers previously fell back to `links[0]` on a `null` here —
 * feeding ExoPlayer a link the probe just PROVED dead (the الست
 * موناليزا slide: wecima's 502 hash won auto-play over arabseed's
 * live cdn.makeup file because the dead probe's null verdict was
 * ignored). A `null` now MEANS "nothing healthy yet" — auto-play
 * waits for more links instead of playing a corpse.
 */
export const probeFirstHealthy = async (
  links: ExtractorLink[],
  budget = 4,
): Promise<ExtractorLink | null> => {
  const candidates = links.slice(0, budget);
  if (!candidates.length) return null;
  return new Promise((resolve) => {
    let settled = false;
    let pendingProbes = candidates.length;
    const finish = (link: ExtractorLink | null) => {
      if (settled) return;
      settled = true;
      resolve(link);
    };
    candidates.forEach((l, idx) => {
      probeLink(l)
        .catch(() => false)
        .then((healthy) => {
          if (healthy && !settled) {
            finish(candidates[idx]);
            return;
          }
          pendingProbes -= 1;
          if (pendingProbes === 0) finish(null);
        });
    });
  });
};

/**
 * v2.7.4 — the engine's tier gate uses this (registry.ts): a tier ends
 * the walk only when one of its links answers actual media — the
 * under-سابع أرض root, where a lone dead cddn hash gated the walk away
 * from the YouTube tier that plays. The verdict cache is shared with the
 * player's own auto-play probe, so a gate decision is instantly reused
 * by the pick that follows.
 */

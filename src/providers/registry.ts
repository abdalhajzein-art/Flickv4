/**
 * The unified provider registry — the replacement for the legacy
 * "Server-First" resolution model.
 *
 * Old model: pick a server → resolve ONE stream → if HLS, hope it has
 * variants; if the server only serves one quality, that's all you get.
 *
 * New model (CloudStream's `loadLinks` philosophy, GPL-3.0): ask EVERY
 * enabled provider in parallel, collect EVERY link each one finds, sort
 * them all by quality, and let the user pick from one flat list — for
 * both playback and download.
 */

import { hydrateCookieJar } from './http';
import { arabicProviders } from './arabic';
import { setArabseedMatched } from './arabic/arabseed';
import { englishProviders } from './english';
import { getFlixQuestProviders } from './english/flixquest';
import { getEmbedServerProviders } from './embedServers';
import { getOpenHostProviders } from './arabic/openHosts';
import {
  fetchTmdbTitles,
  findProviderMatches,
  mergeScriptAwareTitles,
  resolveWatchUrl,
} from './tmdbBridge';
import { applyOverrides, loadRemoteConfig } from './remoteConfig';
import {
  isArabicOriginContent,
  providerTimeoutMs,
  strategyWaveFor,
  type StrategyWave,
} from './strategy';
import { probeFirstHealthy } from './linkHealth';
import type {
  ExtractorLink,
  Provider,
  TmdbMeta,
} from './types';
import { isTmdbDirectProvider } from './types';

export type ProviderStatus =
  | 'idle'
  | 'searching'
  | 'resolving'
  | 'done'
  | 'error';

export interface ProviderProgress {
  providerId: string;
  providerName: string;
  lang: 'ar' | 'en';
  status: ProviderStatus;
  linkCount: number;
}

export interface ResolveSession {
  meta: TmdbMeta;
  links: ExtractorLink[];
  progress: Map<string, ProviderProgress>;
  startedAt: number;
}

const allProviders: Provider[] = [...englishProviders, ...arabicProviders];

let activeProviders: Provider[] | null = null;

/**
 * The static list plus every enabled external server (the v2.7.0 embed
 * lane: Rive, VidLink, VidSrc, VidFast, CineJoy, CineSrc, Videasy,
 * ScreenScape + the user's custom servers) and every enabled FlixQuest
 * provider (the legacy "foreign servers": Rive, VidLink, VidSrc, CineJoy…).
 * They are ordinary providers now — same flat list, same quality sort,
 * same remote config.
 */
export const getActiveProviders = async (): Promise<Provider[]> => {
  if (activeProviders) return activeProviders;
  // v3.6.1 — the fleet is assembled from GROUPS, flattened. The v3.6.0
  // draft destructured a four-promise Promise.all into three names, so
  // `getOpenHostProviders()` was awaited and then thrown away: the open
  // hosts never reached the walk, never appeared in the progress list and
  // never appeared in a source report. A user tested the release and saw
  // exactly the v3.5.0 provider list. Flattening the groups makes that
  // class of mistake impossible — a new group needs no new name.
  const overrides = await loadRemoteConfig();
  const groups = await Promise.all([
    getFlixQuestProviders(),
    getEmbedServerProviders(),
    getOpenHostProviders(),
  ]);
  const { active } = applyOverrides(
    [...allProviders, ...groups.flat()],
    overrides,
    (p) => p.mainUrl,
    (p, url) => ({ ...p, mainUrl: url }),
  );
  activeProviders = active.sort(
    (a, b) => (b.priority ?? 0) - (a.priority ?? 0),
  );
  return activeProviders;
};

/** Test-time escape hatch. */
export const resetActiveProviders = (): void => {
  activeProviders = null;
};

const makeProgress = (
  provider: Provider,
  status: ProviderStatus,
  linkCount = 0,
): ProviderProgress => ({
  providerId: provider.id,
  providerName: provider.name,
  lang: provider.lang,
  status,
  linkCount,
});

/**
 * Deduplicate links (same URL from two providers) keeping the first
 * (higher priority) occurrence.
 */
export const dedupeLinks = (links: ExtractorLink[]): ExtractorLink[] => {
  const seen = new Set<string>();
  const out: ExtractorLink[] = [];
  for (const link of links) {
    const key = `${link.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(link);
  }
  return out;
};

/**
 * v2.6.31: a link whose URL carries a signed short-TTL token
 * (`…mp4?s=…`, `?sig=`, `?token=`, `?exp=` — signed-host MP4s are
 * the observed case) plays fine at probe time and dies MID-STREAM when
 * the token expires: the user saw "plays a few seconds, then the server
 * flips and breaks". Untokenized MP4s (arabseed's cdn.makeup) and HLS
 * manifests stay alive for the whole session.
 */
const isVolatileLink = (l: ExtractorLink): boolean =>
  l.type !== 'hls' && /[?&](s|sig|signature|token|exp|expires)=/i.test(l.url);

/**
 * Sort links for display: quality desc, then user-language first, then
 * provider priority. Auto (HLS, quality 0) sinks to the bottom of its
 * quality group since its real ladder appears in-player.
 *
 * v2.6.31: STABILITY FIRST within a reachable quality gap — a stable
 * source beats a volatile one unless the volatile link is meaningfully
 * sharper (>300p higher). Auto-play used to pick a volatile signed 760p
 * over arabseed's rock-solid 480p and die mid-stream minutes later; the
 * failover walk then cycled sources — the reported instability.
 *
 * v2.6.42: equal-quality ties break by OBSERVED source stability
 * (sourceStabilityRank below) — arrival order alone let a dead wecima
 * 720p outrank the live arabseed 480p in the probe list.
 */

/**
 * v2.6.42 — observed source stability rank for equal-quality ties.
 * Measured live 2026-12 across the fleet: arabseed's cdn.makeup files
 * and the wecima-family ednlink/download/* files answer 200
 * consistently, while link.cddn.space HASH files 502 on every fresh
 * upload (the الست موناليزa mid-play slide). Lower = more stable;
 * used ONLY when quality and language tie.
 */
const sourceStabilityRank = (source: string): number => {
  if (source === 'arabseed') return 0; // cdn.makeup direct files
  if (source === 'dailymotion') return 1; // api.dailymotion HLS — no wall
  if (source === 'vidara') return 1; // myseed's HLS API
  if (source === 'wecima-ss') return 1; // decoded ednlink/download files
  if (source === 'mycima' || source === 'shahid4u') return 2; // cddn hashes
  return 3; // embed extractors (voe, vidmoly…, youtube) — unranked middle ground
};

export const sortLinks = (
  links: ExtractorLink[],
  userLang: 'ar' | 'en',
): ExtractorLink[] =>
  [...links].sort((a, b) => {
    const aVolatile = isVolatileLink(a);
    const bVolatile = isVolatileLink(b);
    if (aVolatile !== bVolatile && Math.abs(b.quality - a.quality) <= 300) {
      return aVolatile ? 1 : -1;
    }
    if (b.quality !== a.quality) return b.quality - a.quality;
    const aLang = a.language?.slice(0, 2) ?? '';
    const bLang = b.language?.slice(0, 2) ?? '';
    const aPref = aLang === userLang ? 1 : 0;
    const bPref = bLang === userLang ? 1 : 0;
    if (aPref !== bPref) return bPref - aPref;
    const aRank = sourceStabilityRank(a.source);
    const bRank = sourceStabilityRank(b.source);
    if (aRank !== bRank) return aRank - bRank;
    return 0;
  });

/**
 * A provider must never stall the whole cycle: a site that hangs (or a
 * challenge that never clears) gets this hard cap and is marked as an
 * error, so the "X/N searched" progress always completes — the stuck
 * "3/9 forever" bug.
 *
 * v2.8.0: the budget is PER PROVIDER (strategy.ts → providerTimeoutMs):
 * 45s fleet default (v2.6.25's tuning — CF solves run parallel per host,
 * slow embed pages and multi-page season walks land well under it),
 * 60s Dailymotion (episode queries + the channel sweep), 120s YouTube
 * (the BotGuard mint's honest budget — see strategy.ts). 75s-everything
 * kept whole cycles hostage to a single dead site; the per-link probe
 * and the player watchdog catch the rest.
 */

const withTimeout = async <T,>(
  work: Promise<T>,
  ms: number,
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('provider-timeout')), ms);
    work.finally(() => clearTimeout(timer)).then(resolve, reject);
  });

export interface ResolveOptions {
  /** Called on every newly discovered link (progressive UI). */
  onLink?: (link: ExtractorLink, all: ExtractorLink[]) => void;
  /** Called on every provider state change. */
  onProgress?: (progress: ProviderProgress[]) => void;
  userLang?: 'ar' | 'en';
  /** Cap per-provider link emission to keep lists sane. */
  maxLinksPerProvider?: number;
}

/**
 * Resolve every playable link for a TMDB item across all providers.
 * Progressive: `onLink`/`onProgress` fire as things land; the returned
 * promise settles when every provider finished (or failed).
 */
export const resolveAllLinks = async (
  metaInput: TmdbMeta,
  opts: ResolveOptions = {},
): Promise<{ links: ExtractorLink[]; progress: ProviderProgress[] }> => {
  await hydrateCookieJar();
  const providers = await getActiveProviders();
  const maxPer = opts.maxLinksPerProvider ?? 12;

  // Enrich with the Arabic + English + original titles (best-effort) —
  // Arab sites index Arabic titles, English names for western shows and
  // original-language names, whichever applies.
  // v2.6.29: also carries the TMDB season name (resolveWatchUrl's
  // single-season fallback needs it to prove an unnumbered entry IS the
  // wanted season).
  // v2.6.31: also carries the ORIGINAL LANGUAGE (the query builder and
  // scorer gate Latin queries for Arabic/Turkish-origin shows — the
  // reported wrong-foreign-content for ليل/كريستال came from the English
  // TMDB titles matching foreign shows on the sites).
  let meta = metaInput;
  if (
    meta.mediaType &&
    (!meta.arabicTitle ||
      !meta.englishTitle ||
      !meta.originalTitle ||
      !meta.originalLanguage ||
      !meta.seasonName ||
      !meta.altTitles?.length ||
      !meta.castNames?.length)
  ) {
    const titles = await fetchTmdbTitles(meta).catch(() => null);
    if (
      titles &&
      (titles.arabic ||
        titles.english ||
        titles.original ||
        titles.originalLanguage ||
        titles.seasonName ||
        titles.alternatives.length ||
        titles.castNames.length)
    ) {
      // v3.7.7 — SCRIPT-AWARE merge (tmdbBridge.mergeScriptAwareTitles):
      // a Latin `arabicTitle` the caller stuffed with the display title
      // is REPLACED by the real Arabic name, not preserved by `??`. That
      // poisoned field is what made every Arabic lane search Latin
      // («results=77 matched=0» for Roses in salty soil).
      meta = mergeScriptAwareTitles(meta, titles);
    }
  }

  // v3.3.0 — the FOCUS strategy (src/providers/strategy.ts): the
  // content's ORIGIN language routes the walk. Arabic originals run the
  // three proven-stable lanes (arabseed + Dailymotion, YouTube as the
  // last resort); foreign content runs vidrock ALONE.
  //
  // The un-enriched fallback (v3.3.0): when TMDB enrichment failed and
  // originalLanguage is MISSING, route to the ARABIC fleet — its lanes
  // are a coverage superset (arabseed indexes translated foreign titles
  // too), while the foreign lane's single provider would leave an
  // Arabic original with literally nothing. Never-lost, restated for
  // the focused era.
  const isArabic =
    isArabicOriginContent(meta) || !meta.originalLanguage;
  const waveOfProvider = (p: Provider): StrategyWave | null =>
    strategyWaveFor(p, isArabic);
  // Only participating providers surface in the progress list — a skipped
  // lane must not pollute "جارٍ البحث… X/N" with dead counters.
  const participants = providers.filter(
    (p) => waveOfProvider(p) != null,
  );

  const links: ExtractorLink[] = [];
  const progress = new Map<string, ProviderProgress>(
    participants.map((p) => [p.id, makeProgress(p, 'idle')]),
  );
  const emitProgress = () =>
    opts.onProgress?.(
      participants.map((p) => progress.get(p.id) ?? makeProgress(p, 'idle')),
    );
  const pushLink = (provider: Provider, link: ExtractorLink) => {
    const current = progress.get(provider.id);
    if (current && current.linkCount >= maxPer) return;
    links.push(link);
    if (current) current.linkCount += 1;
    opts.onLink?.(link, sortLinks(dedupeLinks([...links]), opts.userLang ?? 'ar'));
  };

  emitProgress();

  // The wave list comes from the strategy layer (strategyWaveFor),
  // never from per-provider fields — one table, the whole strategy.
  //
  // Wave semantics (v2.8.0): wave 2 runs only when wave 1 finished with
  // zero HEALTHY links (the probe-gated law); a wave that yields a
  // healthy link ends the walk. A provider that exceeds its budget keeps
  // RUNNING in the background — its late links still surface through
  // `onLink` (progressive UI) — the walk's early exit never drops them.
  const runOne = async (provider: Provider) => {
    const setStatus = (status: ProviderStatus) => {
      const current = progress.get(provider.id);
      if (current) current.status = status;
      emitProgress();
    };
    const run = async () => {
      if (isTmdbDirectProvider(provider)) {
        // English TMDB-keyed sources: direct resolution.
        setStatus('resolving');
        await provider.resolveTmdb(meta, (link) => pushLink(provider, link));
        setStatus('done');
        return;
      }

      // Arabic scraping sources: search → match → episode → links.
      // v2.6.24: findProviderMatches returns the TOP entries (not just
      // the best) and the engine retries them in order until one
      // yields links — a wrong-season/wrong-sequel pick used to end the
      // provider silently even though the right entry was sitting in
      // the same search results.
      setStatus('searching');
      const matches = await findProviderMatches(meta, [provider]);
      // v3.7.8 — the arabseed lane's trace (the «عرب سيد: 0» blind spot:
      // the report now says whether search, match or the watch page died).
      if (provider.id === 'arabseed') setArabseedMatched(matches.length);
      if (!matches.length) {
        setStatus('done'); // No results is a normal outcome, not an error.
        return;
      }
      setStatus('resolving');
      for (const match of matches) {
        const watch = await resolveWatchUrl(match, meta);
        if (!watch) continue;
        const before = progress.get(provider.id)?.linkCount ?? 0;
        try {
          await provider.loadLinks(watch.url, (link) => pushLink(provider, link));
        } catch {
          // try the next matched entry
        }
        const after = progress.get(provider.id)?.linkCount ?? 0;
        if (after > before) break; // links found — this candidate works
      }
      setStatus('done');
    };
    try {
      // v2.8.0 — the budget is per-provider (strategy.ts): the fleet
      // default 45s, YouTube 120s (the BotGuard mint's honest budget —
      // under the fleet cap the mint was killed mid-flight whenever it
      // was slow, the live-audited root of the flaky YouTube lane),
      // Dailymotion 60s (per-episode queries + the channel sweep).
      await withTimeout(run(), providerTimeoutMs(provider));
    } catch {
      setStatus('error');
    }
  };

  // v3.7.8 — the walk IS the user's order: عرب سيد (1) → Dailymotion (2) →
  // YouTube (3), each lane strictly alone, each ending the walk the moment
  // it answers a healthy link (the gate law below).
  const waves: StrategyWave[] = [1, 2, 3];
  let walkEndedHealthy = false;
  for (const wave of waves) {
    const waveProviders = participants.filter(
      (p) => waveOfProvider(p) === wave,
    );
    if (!waveProviders.length) continue;
    await Promise.all(waveProviders.map(runOne));
    // v2.7.4's gate law, now per wave — a wave ends the walk only when
    // it yielded a PLAYABLE link (the same ranged-GET the player's
    // auto-play uses, shared session verdict cache). Dead links STAY in
    // the list: the source sheet still offers them for manual picks, and
    // a site that heals mid-session keeps them as candidates.
    if (links.length) {
      const probeBudget = Math.min(links.length, 16);
      let healthy: ExtractorLink | null = null;
      // v2.8.0 — up to THREE probe rounds before opening the next wave:
      // a slow-first-byte CDN (measured live: cold edge ~1s, congested
      // paths >4.5s on Arab ISPs) must not start the expensive next wave
      // for content the sites serve. Probe TIMEOUTS are never
      // verdict-cached (linkHealth), so later rounds re-verdict them
      // from the wire; definitive corpses answer instantly from the
      // 60s cache and cost nothing but the small delays.
      // v3.7.8 — the gaps tightened (2.2/4.5s → 1.5/3s): the strict
      // priority order made every wave transition user-visible, and the
      // field report called exactly that out («التبديل بين الموجات
      // الثلاث بطيء جداً»). The retries still give a slow CDN its second
      // and third chance before the next lane is paid for.
      for (const delayMs of [0, 1_500, 3_000]) {
        if (delayMs) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
        healthy = await probeFirstHealthy([...links], probeBudget).catch(
          () => null,
        );
        if (healthy) break;
      }
      if (healthy) {
        walkEndedHealthy = true;
        break;
      }
      // All dead so far → the next wave runs (a worse-but-alive source
      // beats a dead best-wave corpse — the guaranteed-playback law).
    }
  }

  if (walkEndedHealthy) {
    // The walk ended early on a healthy link — providers that never ran
    // (wave 2 behind a live wave 1) must not leave the "X/N searched"
    // counter stuck mid-count forever: mark them done. Their late links
    // still surface through `onLink`; if the healthy link dies at
    // playback, the player's rescue leg re-runs the never-run providers
    // explicitly (runYoutubeRescue in PlayerScreen).
    for (const p of participants) {
      const current = progress.get(p.id);
      if (current && current.status === 'idle') {
        current.status = 'done';
      }
    }
    emitProgress();
  }

  return {
    links: sortLinks(dedupeLinks(links), opts.userLang ?? 'ar'),
    progress: participants.map(
      (p) => progress.get(p.id) ?? makeProgress(p, 'idle'),
    ),
  };
};

/** A stable display id for a link (used for tried/failed sets in the player). */
export const linkId = (link: ExtractorLink): string =>
  `${link.source}:${link.quality}:${link.url.slice(0, 48)}`;

/**
 * The v3.3.0 FOCUS strategy — ONE place that decides which provider
 * runs, in which WAVE, for which content.
 *
 * THE USER'S DIRECTIVE (2026-12-12, after the "the app is stuffed with
 * providers" report — a foreign title walked up to 13 lanes, played a
 * few seconds, died, then the failover walk cycled servers): stop
 * breadth-first enumeration, bet on the PROVEN-STABLE lanes only, run
 * them to their maximum, and gather clean observations.
 *
 *  ARABIC-ORIGINAL content — exactly THREE lanes, the three the user's
 *  field experience crowned most stable:
 *    WAVE 1 (parallel): arabseed (عرب سيد وتفريعاته — its whole
 *      extractor family: cdn.makeup native + byse + vidara + vidmoly +
 *      the Dailymotion/YouTube embeds its watch pages carry) and
 *      Dailymotion (the official-upload API lane).
 *    WAVE 2 (only when wave 1 ends with zero HEALTHY links): the
 *      YouTube bridge (جسر يوتيوب) — the PO-token mint lane, both as
 *      the standalone provider and for the embeds the sites carry.
 *    Everything else — mycima, the external/embed servers, custom
 *      servers, FlixQuest, vidrock — is SKIPPED for Arabic originals.
 *
 *  FOREIGN content — vidrock ONLY (wave 1). The embed-server swarm
 *  (Rive, VidLink, VidSrc, VidFast, CineJoy, CineSrc, Videasy,
 *  ScreenScape), FlixQuest, the Arabic sites and YouTube are ALL
 *  skipped: one lane, one quality ladder (vidrock's Atlas rungs),
 *  zero flip-flop. If vidrock lacks a title the walk says so plainly —
 *  that IS the observation the user wants.
 *
 *  THE GATE LAW (unchanged): a wave ends the walk ONLY with a link that
 *  answers actual media bytes (the shared health-probe verdict cache —
 *  registry.ts / linkHealth.ts). A wave whose every link is a corpse
 *  does NOT gate the next wave away; a worse-but-ALIVE source beats a
 *  dead best-tier corpse.
 *
 *  THE PLAYER-RESCUE EXCEPTION (kept, deliberately): when the focused
 *  fleet exhausts with nothing playable, the screens' direct YouTube
 *  rescue (runYoutubeRescue) may still fire as the absolute last
 *  resort — it never joins the normal walk, so the focused lanes stay
 *  clean data, and its links carry the `youtube` source label so the
 *  observation stays separable.
 *
 *  NATIVE-ONLY PLAYBACK (the v2.7.4 field law, kept): every link any
 *  provider emits is a direct media URL the app's OWN player plays —
 *  never a WebView surface (it desyncs watch-party rooms).
 *
 *  WATCH-PARTY LAW (kept): every participating device resolves its OWN
 *  links (RoomScreen runs the same engine for host and guests alike),
 *  so IP-bound tokens (Dailymotion's sec, googlevideo's pot) are
 *  minted per-device and rooms stay in sync.
 *
 *  `null` return = the provider is skipped for this content.
 */

import type { Provider, TmdbMeta } from './types';

/** Resolution waves: 1 = the focused fleet, 2 = the last resort. */
export type StrategyWave = 1 | 2;

/** `true` when the content itself is an Arabic ORIGINAL. Routing trusts
 * TMDB's `original_language` — never the displayed title, which is Arabic
 * for EVERY title when the app language is Arabic (the v2.6.31 lesson:
 * "ليل"/"كريستال" matched foreign shows through their English TMDB names).
 * Missing enrichment defaults to `false` (foreign lane: vidrock). */
export const isArabicOriginContent = (meta: TmdbMeta): boolean =>
  (meta.originalLanguage ?? '').slice(0, 2).toLowerCase() === 'ar';

/** Is this provider part of the external-servers (embed/API) lane? */
export const isExternalServerProvider = (provider: Provider): boolean =>
  provider.kind === 'embed-server' ||
  provider.id === 'vidrock' ||
  provider.id.startsWith('fq:');

/**
 * The wave a provider runs in for this content — or `null` to skip it.
 * One table, the whole strategy, nothing hidden in provider files.
 *
 * v3.3.0 — the FOCUS strategy: Arabic = the three proven-stable lanes
 * (arabseed + dailymotion, youtube last); foreign = vidrock alone.
 * Unknown/future providers join NOTHING by default — the fleet stays
 * exactly what the user directed until the strategy table says
 * otherwise.
 */
export const strategyWaveFor = (
  provider: Provider,
  isArabicContent: boolean,
): StrategyWave | null => {
  if (isArabicContent) {
    switch (provider.id) {
      case 'arabseed':
        // The stablest Arabic site + its whole extractor family (the
        // native cdn.makeup files, byse, vidara, vidmoly and every
        // Dailymotion/YouTube embed its watch pages carry).
        return 1;
      case 'dailymotion':
        // Official uploads, zero walls — clean parallel leg.
        return 1;
      case 'youtube':
        // جسر يوتيوب — WAVE 2, the last resort: the PO-token mint is
        // too expensive to run for content the sites carry.
        return 2;
      default:
        // mycima, the embed swarm, FlixQuest, custom servers… skipped
        // for Arabic originals (the focus directive).
        return null;
    }
  }

  // Foreign content: vidrock ONLY (the user's stability pick) — its
  // Atlas ladder is emitted in full (every quality rung).
  return provider.id === 'vidrock' ? 1 : null;
};

/**
 * v2.8.0 — per-provider wall-clock budget. The fleet default (45s) was
 * tuned for site scrapes; two legs need their own, measured live:
 *
 *  • youtube: the extraction chain is tokenless battery (≤12s) →
 *    on-device BotGuard mint (WebView solve + eval + one fresh-page
 *    retry) → optional pot server. The mint ALONE needs up to ~80s;
 *    under the fleet's 45s cap the provider timed out BEFORE the mint
 *    could ever answer — the live-audited root of "YouTube sometimes
 *    plays, mostly fails": whenever the mint was slow it was killed
 *    mid-flight, and when it was fast it worked. 120s gives the whole
 *    chain (tokenless battery + mint + the one fresh-page retry) its
 *    honest budget on the last-resort wave only.
 *  • dailymotion: up to 3 episode queries (50-result windows) + the
 *    channel-catalog sweep + per-candidate manifest mints. 60s.
 */
export const providerTimeoutMs = (provider: Provider): number => {
  switch (provider.id) {
    case 'youtube':
      return 120_000;
    case 'dailymotion':
      return 60_000;
    default:
      return 45_000;
  }
};

/**
 * Display name for a link's `source` id — the server chips and the
 * labelled source rows read this. Providers may carry their own
 * `sourceName` on links (the embed servers do — names come from the
 * server list); this map covers the static fleet so the UI never shows
 * a raw id like `mycima`.
 */
const STATIC_DISPLAY_NAMES: Record<string, string> = {
  arabseed: 'عرب سيد',
  mycima: 'وي سيما',
  dailymotion: 'Dailymotion',
  youtube: 'YouTube',
  vidrock: 'Vidrock',
};

export const providerDisplayName = (
  sourceId: string,
  sourceName?: string | null,
): string => {
  if (sourceName && sourceName.trim()) return sourceName.trim();
  const staticName = STATIC_DISPLAY_NAMES[sourceId];
  if (staticName) return staticName;
  if (sourceId.startsWith('embed:')) return sourceId.slice('embed:'.length);
  if (sourceId.startsWith('fq:')) return sourceId.slice('fq:'.length);
  if (sourceId.startsWith('custom:')) return sourceId.slice('custom:'.length);
  return sourceId;
};

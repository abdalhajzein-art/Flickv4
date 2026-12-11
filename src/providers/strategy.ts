/**
 * The v2.8.0 resolution strategy — ONE place that decides which provider
 * runs, in which WAVE, for which content. This replaces the v2.7.x
 * four-tier ladder, whose sequential gates serialized the walk (an
 * Arabic-original show that arabseed did not carry waited up to 45s per
 * tier before Dailymotion/YouTube even STARTED — the live-audited
 * root of the "waits forever, then No qualities available" reports).
 *
 * THE WAVE MODEL (field-audited 2026-12 against the user's failing
 * screenshots — تحت سابع أرض / الكندوش / أهل الراية):
 *
 *  WAVE 1 — every "wall-free" source, IN PARALLEL:
 *    • ARABIC-origin content (original language = ar — Syrian/Egyptian
 *      drama, Arabic movies): arabseed + Dailymotion + mycima together.
 *      The embed servers / English APIs are SKIPPED ENTIRELY — they do
 *      not carry Arabic originals and their hidden-WebView scrapes would
 *      burn tens of seconds before wave 1 could even settle.
 *    • FOREIGN content (western movies, anime, Turkish/Korean dramas…):
 *      the EXTERNAL SERVERS lane (Rive, VidLink, VidSrc, VidFast,
 *      CineJoy, CineSrc, Videasy, ScreenScape + custom servers + the
 *      direct-API sources Vidrock / FlixQuest) TOGETHER WITH the Arabic
 *      sites (they carry translated foreign titles too).
 *
 *  WAVE 2 — YouTube, ALONE, the absolute last resort. It only runs when
 *    wave 1 settled with ZERO HEALTHY links (same gate law as v2.7.4,
 *    now between waves instead of between tiers). Rationale: the
 *    golden-age/official uploads (FLARE's أهل الراية, MBC/Viu/Al Haram's
 *    تحت سابع أرض, Kaband's الكندوش — all live-verified) live ONLY
 *    there, but its extraction needs the BotGuard PO-token mint, an
 *    expensive attestation that must not run for content the sites
 *    serve, and that needs a LARGER time budget than the fleet default.
 *
 *  THE GATE LAW (unchanged from v2.7.4, now per wave): a wave ends the
 *  walk ONLY with a link that answers actual media bytes (the shared
 *  health-probe verdict cache — registry.ts / linkHealth.ts). A wave
 *  whose every link is a corpse does NOT gate the next wave away; a
 *  worse-but-ALIVE source beats a dead best-tier corpse. The FIRST
 *  healthy link also releases the player's auto-play immediately — the
 *  walk's remaining providers keep finishing in the background and their
 *  links keep surfacing through the progressive onLink callback.
 *
 *  NATIVE-ONLY PLAYBACK (the v2.7.4 field law, kept): every link any
 *  provider emits is a direct media URL the app's OWN player plays —
 *  never a WebView surface (it desyncs watch-party rooms). A YouTube
 *  upload whose stream mint is refused is a dead link exactly like a
 *  dead site CDN.
 *
 *  WATCH-PARTY LAW (the user's explicit constraint): every participating
 *  device resolves its OWN links (RoomScreen runs the same engine for
 *  host and guests alike), so IP-bound tokens (Dailymotion's sec,
 *  googlevideo's pot) are minted per-device and rooms stay in sync.
 *  Because of that, providers must emit links that die honestly (probe
 *  verdicts TTL-bound — a transient timeout must not poison a session)
 *  so a guest's failover walk never dead-ends on a stale "dead" verdict.
 *
 *  `null` return = the provider is skipped for this content (the embed
 *  lane for Arabic content).
 */

import type { Provider, TmdbMeta } from './types';

/** Resolution waves: 1 = the wall-free fleet, 2 = YouTube last resort. */
export type StrategyWave = 1 | 2;

/** `true` when the content itself is an Arabic ORIGINAL. Routing trusts
 * TMDB's `original_language` — never the displayed title, which is Arabic
 * for EVERY title when the app language is Arabic (the v2.6.31 lesson:
 * "ليل"/"كريستال" matched foreign shows through their English TMDB names).
 * Missing enrichment defaults to `false` (foreign lane): Arabic sites
 * still run at wave 1 there, so an un-enriched Arabic title only costs
 * the embed lane's seconds — it is never lost. */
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
 */
export const strategyWaveFor = (
  provider: Provider,
  isArabicContent: boolean,
): StrategyWave | null => {
  // External servers/APIs only make sense for foreign content.
  if (isExternalServerProvider(provider)) {
    return isArabicContent ? null : 1;
  }

  switch (provider.id) {
    case 'arabseed':
      // The stablest Arabic site: leads the Arabic walk, backs up the
      // foreign walk too (translated foreign titles live there).
      return 1;
    case 'dailymotion':
      // Official uploads, zero walls — clean parallel leg everywhere.
      return 1;
    case 'mycima':
      // The wecima family — fleet redundancy (سكر بنات lives only here).
      return 1;
    case 'youtube':
      // WAVE 2, the ABSOLUTE last resort: its wrong-content risk may
      // only touch a title NO wave-1 source serves, and its PO-token
      // mint is too expensive to run for content the sites carry.
      return 2;
    default:
      // Unknown/future providers: the wall-free wave.
      return 1;
  }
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

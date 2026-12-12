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

/**
 * Resolution waves.
 *   1 = the proven site lanes (Arabic) / vidrock (foreign)
 *   2 = the OPEN HOSTS (v3.6.0) — Archive.org, Rutube, OK.ru: public
 *       search + a direct media URL, no attestation of any kind
 *   3 = the TMDB-keyed embed fleet (v3.5.0) — keyed, but `error`/0 in
 *       every field report, so it sits behind the open hosts now
 *   4 = YouTube (only when its extraction lane is actually healthy)
 */
export type StrategyWave = 1 | 2 | 3 | 4;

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
/**
 * v3.5.0 — THE EVIDENCE-DRIVEN TABLE.
 *
 * The 3.4.x field traces settled the YouTube question: searching works
 * (115 uploads matched one episode), but EXTRACTION fails on the user's
 * device/network (0 extracted of 14 attempts, mint diagnostic captured
 * from 3.5.0 onward). A bridge that can find but never open a stream
 * cannot be the only net for classic Syrian drama — which is exactly the
 * catalogue the sites do not carry.
 *
 * So the walk is re-ordered around what actually PLAYS:
 *
 *   WAVE 1 — the Arabic site lanes (arabseed + Dailymotion). Unchanged:
 *     they are the fastest, and the probe gate ends the walk here the
 *     moment one link answers real bytes.
 *   WAVE 2 — mycima + the TMDB-KEYED EMBED FLEET (VidLink, VidSrc, Videasy, Rive,
 *     CineJoy, VidFast, CineSrc, ScreenScape). These are the
 *     "encyclopedia" lanes: they take a TMDB id and return a stream with
 *     NO bot attestation, so they cannot fail the way the PO-token mint
 *     does, and their catalogues include Arabic drama. Previously they
 *     were skipped entirely for Arabic content — the reason a YouTube
 *     failure meant total failure.
 *   WAVE 3 — YouTube, kept because it is the only source for many
 *     rights-holder uploads, but now the LAST resort and auto-skipped
 *     while its mint is in cooldown (see isYouTubeWorthTrying).
 *
 * Foreign content keeps vidrock first and gains the same embed wave as a
 * fallback instead of ending with "no sources".
 */
export const strategyWaveFor = (
  provider: Provider,
  isArabicContent: boolean,
): StrategyWave | null => {
  if (provider.id.startsWith('open:')) {
    // v3.6.0 — Archive.org / Rutube / OK.ru: the Dailymotion-shaped lanes.
    // Public search API + a direct media URL, no PO token, no WebView.
    return 2;
  }
  if (provider.kind === 'embed-server' || provider.id.startsWith('embed:')) {
    // TMDB-keyed (VidLink, VidSrc, …). Demoted to wave 3 in v3.6.0: six
    // field reports produced `error` or 0 from every one of them.
    return 3;
  }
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
      case 'mycima':
        // v3.5.0 — wave 3 (same rung as the embed fleet). ماي سيما carries the classic Syrian library
        // (الحارة، باب الحارة، ليالي الحلمية era) that عرب سيد covers
        // thin; running it only after wave 1 dies keeps the fast path
        // fast without handing a whole generation of drama to YouTube.
        return 3;
      case 'youtube':
        // جسر يوتيوب — the LAST resort (wave 4): `extracted=0` with
        // `eval-null/timeout` on the device, while its search still works.
        return 4;
      default:
        // mycima, FlixQuest, custom servers… still outside the focus.
        return null;
    }
  }

  // Foreign content: vidrock first; the open hosts (wave 2) and the embed
  // fleet (wave 3) follow as fallbacks, exactly as for Arabic content.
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
  'open:archive': 'Archive.org',
  'open:rutube': 'Rutube',
  'open:okru': 'OK.ru',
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

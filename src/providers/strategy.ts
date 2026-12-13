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
export type StrategyWave = 1 | 2 | 3;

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
/**
 * v3.7.8 — THE USER'S ORDER, VERBATIM (2026-12-13):
 * «دائماً الأولوية بالبحث عرب سيد، بعدها ديلي موشن، بعدها يوتيوب».
 *
 * The 3.7.x table ran عرب سيد and Dailymotion as ONE parallel wave, so
 * the walk waited for the SLOWER of the two before its gate could end
 * anything — the field complaint «التبديل بين الموجات الثلاث بطيء جداً».
 * The lanes are now STRICTLY SEQUENTIAL, each in its own wave, in exactly
 * the order the user dictated:
 *
 *   WAVE 1 — عرب سيد ALONE. When it answers a healthy link the walk ends
 *     right there: the two proven-fast official lanes never burn each
 *     other's clock again.
 *   WAVE 2 — Dailymotion ALONE (only when عرب سيد ended with zero healthy
 *     links).
 *   WAVE 3 — YouTube (only when Dailymotion also ended empty — the
 *     last-resort law, unchanged).
 *
 * Foreign content is unchanged: vidrock → embed fleet → open hosts.
 */
export const strategyWaveFor = (
  provider: Provider,
  isArabicContent: boolean,
): StrategyWave | null => {
  if (isArabicContent) {
    switch (provider.id) {
      case 'arabseed':
        return 1;
      case 'dailymotion':
        return 2;
      case 'youtube':
        return 3;
      default:
        return null;
    }
  }

  // FOREIGN content: vidrock first, then the embed fleet, then the open
  // hosts. Nothing changed here.
  if (provider.id.startsWith('open:')) return 3;
  if (provider.kind === 'embed-server' || provider.id.startsWith('embed:')) {
    return 2;
  }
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
    case 'arabseed':
      // v3.8.0 — 60s (was 25). The 25s cap was the REASON the CF solve
      // never landed on the challenged device: http.ts fires the solver
      // reactively after a 403, the solve alone needs up to 45s, and the
      // provider budget killed the lane mid-solve — `search=http=403`
      // forever. arabseed's search() now drives its own three-pass
      // strategy (native → WebView-solve-and-replay → wp-json REST) and
      // needs the honest headroom for the 30s solve wait. The «التبديل
      // بطيء» cost of a longer wave-1 is paid for by the hedged next-wave
      // prep in registry.ts (the next lane searches WHILE this one
      // resolves), so the user never waits the budget serially.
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

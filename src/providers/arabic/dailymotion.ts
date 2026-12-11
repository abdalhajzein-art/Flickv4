/**
 * Dailymotion provider (v2.6.36) — the second official-source leg for
 * golden-age Arabic drama, next to the YouTube POT provider.
 *
 * Why: Dailymotion hosts full old Syrian/Arab series episodes uploaded
 * by the production companies themselves (the same uploads mirrored from
 * their YouTube channels — عائلتي وأنا from "Future Cinema & TV
 * Productions", كسر الخواطر full episodes…), and its extraction path is
 * STILL OPEN: a public JSON search API and a player/metadata endpoint
 * that hands back a signed m3u8 manifest — no attestation, no po_token,
 * no Cloudflare (verified live from the sandbox).
 *
 * The app can therefore keep native playback (an ordinary HLS manifest —
 * the player's own variant ladder shows every quality) with zero
 * WebView involvement, for content the pirate sites no longer carry.
 *
 * Fallback-tier provider (like YouTube): only runs when the site
 * providers came back empty, so modern drama never risks a stray upload.
 */

import { httpJson } from '../http';
import {
  episodeOrdinalAr,
  fallbackTitleMatches,
  nameCandidates,
  parseTitleHints,
  seasonDigitAfterName,
  toAsciiDigits,
} from '../tmdbBridge';
import { isArabicOriginContent } from '../strategy';
import type {
  ExtractorLink,
  ProviderLoadResponse,
  TmdbMeta,
  TmdbDirectProvider,
} from '../types';

const MAIN_URL = 'https://www.dailymotion.com';
const API = 'https://api.dailymotion.com';

const MAX_EMITTED = 2;
/** Wider result window than the old limit=20 — the true episode upload
 * often sits below rank #20 for the digit query (verified: عائلتي وأنا
 * E1 at #21+), and the gates (duration/title/episode) make extra
 * candidates free to scan. */
const SEARCH_LIMIT = 50;
/** A real episode: ≥10 min, ≤2 h. */
const MIN_EPISODE_SEC = 600;
const MAX_EPISODE_SEC = 7200;
/** A real (old) movie: ≥40 min, ≤3.5 h. */
const MIN_MOVIE_SEC = 2400;
const MAX_MOVIE_SEC = 12600;

/** Titles that mean "this is a clip/song/promo", not a full episode. */
const CLIP_NOISE =
  /شارة|أغنيه|اغنيه|أغنية|استعراض|مقتطف|لقطات|تقرير|مقابلة|بودكاست|رأي|تحليل|إعلان|اعلان|مقطع|كليب/i;

/**
 * v3.1.0 — the DUB GATE (بوابة المدبلج). An ARABIC-ORIGINAL show is
 * never a dub: an upload or channel carrying مدبلج for an Arabic-origin
 * request is, by definition, OTHER content. The ليل field report
 * (live-audited from this sandbox): a Turkish-dubbed series' channel
 * («مسلسل فضيلة وبناتها الجزء الثاني مدبلج عربي», owner x2dabzs) titles
 * EVERY episode «مسلسل ليل الحلقه (N» — the title passes every
 * name/episode/duration gate because the uploader SEO-farms the wanted
 * show's name — and the only surviving tell was مدبلج in the CHANNEL
 * name. Foreign-origin shows keep their مدبلج uploads: dubbed-to-Arabic
 * IS their product (فضيلة وبناتها itself resolves fine when wanted).
 */
const DUBBED_RE = /مدبلج/i;

/** v3.1.0 — exported for the v3.1.0 regression suite. */
export const isWrongContentDub = (
  title: string,
  channel: string,
  meta: TmdbMeta,
): boolean =>
  isArabicOriginContent(meta) &&
  (DUBBED_RE.test(title) || DUBBED_RE.test(channel));

/**
 * v3.1.0 — the YEAR GATE. A title carrying a 19xx/20xx year that
 * conflicts with TMDB's year (±1, the same tolerance the site lane's
 * scorer uses) is a different-era upload of a same-named show. Uploads
 * rarely carry years, so this only fires on the conflicting minority —
 * the ليل البنفسج look-alike class that DOES carry years in titles.
 * Exported for the regression suite.
 */
const YEAR_TOKEN_RE = /\b((?:19|20)\d{2})\b/;

export const yearConflicts = (
  title: string,
  meta: TmdbMeta,
): boolean => {
  if (!meta.year) return false;
  // v3.1.1 — Hindi-digit years («٢٠٢٤») read through the shared digit law.
  const m = YEAR_TOKEN_RE.exec(toAsciiDigits(title));
  return m != null && Math.abs(Number(m[1]) - meta.year) > 1;
};

interface DmApiVideo {
  id: string;
  title: string;
  duration: number;
  'owner.screenname'?: string;
  /** v2.6.48: the channel's verification flag — the official production
   * houses run verified channels (Toumeh Art Production for كسر
   * الخواطر); the same-named look-alike uploads sit on unverified ones
   * (شبكة جميرا مون — the wrong-content field report). */
  'owner.verified'?: boolean;
  'owner.id'?: string;
}

interface DmVideo {
  id: string;
  title: string;
  duration: number;
  channel: string;
  verified: boolean;
}

/** Search Dailymotion's public JSON API. v2.6.48: owner.verified comes
 * along — it orders the emission below (verified official channels
 * first). v2.7.2: owner.id too, and an optional owners= filter (the
 * catalog sweep asks a channel for its uploads). */
export const searchDailymotion = async (
  query: string,
  ownerId?: string,
): Promise<DmVideo[]> => {
  const owners = ownerId ? `&owners=${encodeURIComponent(ownerId)}` : '';
  const data = await httpJson<{ list?: DmApiVideo[] }>(
    `${API}/videos?search=${encodeURIComponent(query)}&fields=id,title,duration,owner.id,owner.screenname,owner.verified&limit=${SEARCH_LIMIT}${owners}`,
  ).catch(() => null);
  const list = data?.list ?? [];
  return list.map((v) => ({
    id: v.id,
    title: v.title,
    duration: v.duration,
    channel: v['owner.screenname'] ?? 'Dailymotion',
    verified: v['owner.verified'] === true,
  }));
};

/** v2.7.2 — the BROAD query's channel candidates (one row per owner). */
export const searchDailymotionChannels = async (
  query: string,
): Promise<Array<DmVideo & { ownerId: string }>> => {
  const data = await httpJson<{ list?: DmApiVideo[] }>(
    `${API}/videos?search=${encodeURIComponent(query)}&fields=id,title,duration,owner.id,owner.screenname,owner.verified&limit=100`,
  ).catch(() => null);
  const list = data?.list ?? [];
  return list
    .filter((v) => !!v['owner.id'])
    .map((v) => ({
      id: v.id,
      title: v.title,
      duration: v.duration,
      channel: v['owner.screenname'] ?? 'Dailymotion',
      verified: v['owner.verified'] === true,
      ownerId: v['owner.id'] as string,
    }));
};

export interface DmStream {
  /** Master m3u8 — full quality ladder. */
  hlsUrl?: string;
  mp4Url?: string;
  mp4Quality: number;
}

/**
 * Resolve direct streams for one videoId via the player/metadata
 * endpoint. The manifest's `sec` token is bound to the requesting IP —
 * on-device this is the player's own IP, exactly right. The CDN may be
 * picky about datacenter IPs (sandbox-observed); the engine's
 * pre-playback health check filters dead links before they reach the
 * player, so a refused manifest costs nothing.
 */
export const extractDailymotionStream = async (
  videoId: string,
): Promise<DmStream | null> => {
  const data = await httpJson<{
    qualities?: Record<string, { url?: string }[]>;
  }>(
    `${MAIN_URL}/player/metadata/video/${videoId}?embedder=${encodeURIComponent(
      `${MAIN_URL}`,
    )}`,
  ).catch(() => null);
  const qualities = data?.qualities ?? {};
  const auto = qualities.auto?.[0]?.url;
  const mp4Keys = Object.keys(qualities)
    .filter((k) => k !== 'auto' && /^\d+$/.test(k))
    .sort((a, b) => Number(b) - Number(a));
  const mp4Key = mp4Keys[0];
  const mp4Url = mp4Key ? qualities[mp4Key]?.[0]?.url : undefined;
  if (!auto && !mp4Url) return null;
  const mp4Quality = mp4Key ? Number(mp4Key) : 720;
  return {
    hlsUrl: auto,
    mp4Url,
    mp4Quality: auto ? Math.max(mp4Quality, 720) : mp4Quality,
  };
};

export const dailymotionProvider: TmdbDirectProvider = {
  id: 'dailymotion',
  name: 'Dailymotion',
  lang: 'ar',
  mainUrl: MAIN_URL,
  priority: 1,
  // v2.8.0 — WAVE 1 (runs in parallel with the sites): zero walls,
  // zero attestation, strict matching — the cleanest official-upload
  // leg. Routing lives in strategy.ts (strategyWaveFor).

  async search() {
    return []; // TMDB-keyed — no catalog search.
  },
  async load() {
    return null;
  },
  async loadLinks() {
    // TMDB-direct provider; the registry calls resolveTmdb instead.
  },

  async resolveTmdb(meta: TmdbMeta, onLink) {
    // v3.4.1 — every known spelling (Arabic first): the DM uploads use
    // the regional name, and one string was all the ladder used to have.
    const names = nameCandidates(meta);
    if (!names.length) return;
    const showName = names[0];
    const isTv =
      meta.mediaType === 'tv' &&
      meta.season != null &&
      meta.episode != null;

    const queries: string[] = [];
    if (isTv) {
      const { season, episode } = meta;
      if (season != null && season > 1) {
        queries.push(`مسلسل ${showName} الموسم ${season} الحلقة ${episode}`);
      }
      queries.push(`مسلسل ${showName} الحلقة ${episode}`);
      // v2.6.37 — the ordinal-word query. Dailymotion's relevance can
      // rank the true upload OUTSIDE the result window for the digit
      // query (verified live: عائلتي وأنا E1 "الحلقة 1 الأولى" sits
      // #21+ for the digit query but #4 for the ordinal one). Arab
      // uploads conventionally title "الحلقة N <الترتيبي>". Ordered
      // AFTER the digit query: shows whose digit query already emits
      // never pay for it.
      const ordinal = episode != null ? episodeOrdinalAr(episode) : null;
      if (ordinal) {
        queries.push(`مسلسل ${showName} الحلقة ${ordinal}`);
      }
      for (const alias of names.slice(1, 3)) {
        queries.push(`مسلسل ${alias} الحلقة ${episode}`);
      }
    } else if (meta.mediaType === 'movie') {
      queries.push(`فيلم ${showName} كامل`);
    } else {
      return;
    }

    const minSec = isTv ? MIN_EPISODE_SEC : MIN_MOVIE_SEC;
    const maxSec = isTv ? MAX_EPISODE_SEC : MAX_MOVIE_SEC;

    for (const query of queries) {
      let videos: DmVideo[];
      try {
        videos = await searchDailymotion(query);
      } catch {
        continue;
      }
      if (!videos.length) continue;

      // v2.6.48 — verified channels first: when two same-named shows
      // exist (the Gulf كسر الخواطر vs the Syrian one), the official
      // production channel (verified) is the wanted one and the
      // ambiguous look-alike is not. Emission order decides auto-play at
      // equal quality, so the verified link leads the list.
      const ordered = [...videos].sort(
        (a, b) => Number(b.verified) - Number(a.verified),
      );

      const emitted: ExtractorLink[] = [];
      for (const video of ordered) {
        if (emitted.length >= MAX_EMITTED) break;
        if (video.duration < minSec || video.duration > maxSec) continue;
        if (CLIP_NOISE.test(video.title)) continue;
        // v2.6.48 — part uploads ("الحلقة 4/2" = episode 4, part 2) are
        // HALF an episode; the duration gate lets them through and the
        // player stops mid-plot. The uploader split them for monetization
        // (go24go's أهل الراية channel) — skip them entirely.
        // v2.7.2 — the same channel ALSO ships the space form
        // ("الحلقة 2 2" = episode 2, part 2 — live-verified emitting for
        // أهل الراية S1E2 as a 15-minute half). A bare second digit is a
        // part marker when it is 1-5 and NOT the start of a longer number
        // ("الحلقة 1 1080p" / "الحلقة 12 2024" stay legal titles).
        if (SPLIT_PART_RE.test(video.title)) continue;
        // v3.1.0 — the DUB + YEAR gates (see their docs above): an
        // Arabic-origin request never accepts a مدبلج upload, and a
        // title carrying a conflicting production year is another era's
        // same-named show.
        if (isWrongContentDub(video.title, video.channel, meta)) continue;
        if (yearConflicts(video.title, meta)) continue;
        // v2.6.38 — STRICT containment (fallbackTitleMatches): a
        // DIFFERENT show whose name merely CONTAINS ours ("ليل البنفسج"
        // for "ليل") must never match again.
        const matchedName = names.find((candidateName) =>
          fallbackTitleMatches(video.title, candidateName, {
            mediaType: isTv ? 'tv' : 'movie',
            season: meta.season,
          }),
        );
        if (!matchedName) continue;
        if (isTv) {
          // The season gate reasons about the spelling that MATCHED (a
          // sequel digit follows that name, not the primary one).
          if (!episodeAndSeasonPass(video.title, matchedName, meta)) continue;
        }
        const stream = await extractDailymotionStream(video.id);
        if (!stream) continue;
        const name = `Dailymotion · ${video.channel}`.slice(0, 60);
        if (stream.hlsUrl) {
          emitted.push({
            source: 'dailymotion',
            name,
            url: stream.hlsUrl,
            type: 'hls',
            quality: stream.mp4Quality,
            language: 'ar',
            referer: MAIN_URL,
            parentUrl: MAIN_URL,
          });
        } else if (stream.mp4Url) {
          emitted.push({
            source: 'dailymotion',
            name,
            url: stream.mp4Url,
            type: 'mp4',
            quality: stream.mp4Quality,
            language: 'ar',
            referer: MAIN_URL,
            parentUrl: MAIN_URL,
          });
        }
      }
      if (emitted.length) {
        emitted.forEach(onLink);
        return;
      }
    }

    // v2.7.2 — the CHANNEL-CATALOG SWEEP, only when every episode query
    // came back empty. Dailymotion's relevance engine leaves the true
    // upload OUTSIDE the top-50 window for a per-episode query far more
    // often than YouTube does (live-verified: عائلتي وأنا E1 at #21+, and
    // whole channels whose uploads never surface for the exact-episode
    // query at all). The sweep asks the CHANNEL instead of the search
    // box: broad query → channels carrying ≥2 of our show's titles →
    // their full catalog (targeted owners= search) → the same gates.
    // It costs 2-4 extra requests ONLY when a show is about to come
    // back empty anyway.
    if (isTv && meta.season != null && meta.episode != null) {
      const sweepLinks = await sweepChannelCatalogs(
        meta,
        showName,
        minSec,
        maxSec,
      );
      if (sweepLinks.length) {
        sweepLinks.forEach(onLink);
        return;
      }
    }
  },
};

/** Part-upload titles: "الحلقة 4/2" (slash) and "الحلقة 2 2" (space,
 * single-digit part 1-5 only — longer numbers are years/resolutions).
 * Exported for the v2.7.2 regression suite. */
export const SPLIT_PART_RE =
  /(?:الحلقة\s*\d+\s*\/\s*\d+|الحلقة\s*\d+\s+[1-5](?!\d))/;

/**
 * The TV gates shared by the episode-query pass and the channel sweep:
 * exact episode equality + the v2.7.2 STRICT season rule.
 *
 * Season > 1 now REQUIRES a positive season signal in the title — an
 * explicit marker that resolves to the wanted season (الجزء/الموسم word,
 * or the name-adjacent sequel digit). Unmarked titles used to slip
 * through as "season unknown, assume it fits" — which handed S1
 * re-uploads (go24go's unmarked أهل الراية halves) to S2 requests as
 * wrong-season content. Season 1 stays lenient (unmarked ≈ S1, the
 * convention everywhere): tightening it would break the majority of
 * first-season uploads that never mention a season.
 */
const episodeAndSeasonPass = (
  title: string,
  showName: string,
  meta: TmdbMeta,
): boolean => {
  const hints = parseTitleHints(title);
  if (hints.episode == null || hints.episode !== meta.episode) return false;
  const digitSeason = seasonDigitAfterName(title, showName);
  const digitPinsSeason =
    digitSeason != null && meta.season != null && digitSeason === meta.season;
  if (meta.season != null && meta.season > 1) {
    if (digitPinsSeason) return true;
    return hints.season != null && hints.season === meta.season;
  }
  if (
    hints.season != null &&
    meta.season != null &&
    hints.season !== meta.season
  ) {
    return false;
  }
  return true;
};
export { episodeAndSeasonPass };

/** v2.7.2 — the channel-catalog sweep (see the call site). */
const sweepChannelCatalogs = async (
  meta: TmdbMeta,
  showName: string,
  minSec: number,
  maxSec: number,
): Promise<ExtractorLink[]> => {
  let broad: Array<DmVideo & { ownerId: string }>;
  try {
    broad = await searchDailymotionChannels(`مسلسل ${showName}`);
  } catch {
    return [];
  }
  if (!broad.length) return [];

  // Channels with ≥2 of our show's titles (the containment gate keeps
  // look-alikes out; ≥2 keeps one-clip promo channels out — verified
  // channels with a single clip are exactly that, clips).
  const hitsByOwner = new Map<string, { channel: string; verified: boolean; hits: number }>();
  for (const v of broad) {
    // v3.1.0 — the dub gate first (see isWrongContentDub): a مدبلج farm
    // channel must not even COUNT as a hit owner — the ليل spam channel
    // carried 20 «مسلسل ليل الحلقه (N» titles and would otherwise win the
    // ≥2-hits filter, then waste the catalog request on guaranteed rejects.
    if (isWrongContentDub(v.title, v.channel, meta)) continue;
    if (
      !fallbackTitleMatches(v.title, showName, {
        mediaType: 'tv',
        season: meta.season,
      })
    ) {
      continue;
    }
    const cur = hitsByOwner.get(v.ownerId);
    if (cur) cur.hits++;
    else
      hitsByOwner.set(v.ownerId, {
        channel: v.channel,
        verified: v.verified,
        hits: 1,
      });
  }
  const owners = [...hitsByOwner.entries()]
    .filter(([, h]) => h.hits >= 2)
    .sort((a, b) => Number(b[1].verified) - Number(a[1].verified))
    .slice(0, 3)
    .map(([id]) => id);
  if (!owners.length) return [];

  const emitted: ExtractorLink[] = [];
  for (const ownerId of owners) {
    let catalog: DmVideo[];
    try {
      catalog = await searchDailymotion(`مسلسل ${showName}`, ownerId);
    } catch {
      continue;
    }
    // Longest first: when a channel holds both a full episode and a
    // half-split of the same number, the FULL one leads (a half is a
    // last-resort link, never the auto-pick).
    catalog = [...catalog].sort((a, b) => b.duration - a.duration);
    for (const video of catalog) {
      if (emitted.length >= MAX_EMITTED) break;
      if (video.duration < minSec || video.duration > maxSec) continue;
      if (CLIP_NOISE.test(video.title)) continue;
      if (SPLIT_PART_RE.test(video.title)) continue;
      // v3.1.0 — the dub + year gates, same law as the episode-query pass.
      if (isWrongContentDub(video.title, video.channel, meta)) continue;
      if (yearConflicts(video.title, meta)) continue;
      if (
        !fallbackTitleMatches(video.title, showName, {
          mediaType: 'tv',
          season: meta.season,
        })
      ) {
        continue;
      }
      if (!episodeAndSeasonPass(video.title, showName, meta)) continue;
      const stream = await extractDailymotionStream(video.id);
      if (!stream) continue;
      const name = `Dailymotion · ${video.channel}`.slice(0, 60);
      if (stream.hlsUrl) {
        emitted.push({
          source: 'dailymotion',
          name,
          url: stream.hlsUrl,
          type: 'hls',
          quality: stream.mp4Quality,
          language: 'ar',
          referer: MAIN_URL,
          parentUrl: MAIN_URL,
        });
      } else if (stream.mp4Url) {
        emitted.push({
          source: 'dailymotion',
          name,
          url: stream.mp4Url,
          type: 'mp4',
          quality: stream.mp4Quality,
          language: 'ar',
          referer: MAIN_URL,
          parentUrl: MAIN_URL,
        });
      }
    }
    if (emitted.length) break;
  }
  return emitted;
};

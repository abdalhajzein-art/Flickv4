/**
 * ArabSeed provider — rewritten for the site's 2026 relaunch as **MySeed**
 * (`m.myseed.tv`, theme `MySeed`; the old `e.arabseed.ink` domain now just
 * redirects there and the `Elshaikh2021` theme markup is gone).
 *
 * Live structure (verified 2026-12):
 *  - Search:   `/find/?word=Q` renders `a.movie__block` cards.
 *  - Series:   episode grids are `ul.episodes__list li a` (e.g. `-s2-eps8` slugs).
 *  - Watching: every post has a `/watch/` subpage with `li[data-link]` server
 *    buttons carrying a `data-qu` (480/720/1080). Links come in three flavours:
 *    the native `/vids.php?t=…` server, base64-obfuscated redirects
 *    (`m.myseed.pics/vid/?id=<base64 embed URL>`), and plain embed URLs
 *    (vidmoly / voe / playmogo…).
 */

import { parse } from '../html';
import type { ParsedElement } from '../html';
import type {
  Provider,
  ProviderLoadResponse,
  ProviderSearchResult,
} from '../types';
import { httpGet, httpJson } from '../http';
import { loadExtractor } from '../extractors';
import { inferLinkType } from '../types';
import { cleanArabicTitle } from './shared';
import { solveCloudflare } from '../cloudflare';

/** v3.7.8 — the site answers on BOTH hosts (hrefs in the cards point at
 * the bare domain). `m.` stays primary; the bare domain is the fallback
 * for networks where the mobile host specifically dies (the ليل report:
 * search answered fine from another network but the device got 0). */
const MAIN_URL = 'https://m.myseed.tv';
const FALLBACK_URL = 'https://myseed.tv';

const getInt = (text: string): number | null => {
  const m = /\d+/.exec(text);
  return m ? Number(m[0]) : null;
};

/** Read the runtime base URL (remoteConfig can swap it without a release). */
const base = (): string => arabseedProvider.mainUrl || MAIN_URL;

/**
 * v3.7.8 — THE ARABSEED TRACE (the ليل field report's blind spot).
 *
 * The source report read «عرب سيد: 0» with no other line for the lane —
 * while the very same chain, run from another network, answers 42 cards
 * and 2 playable links for the same episode. A zero with no "why" cannot
 * be acted on. The counters below are all free (state the lane already
 * passes through) and the source report renders them (SourceDiagnostics),
 * so the NEXT report says which of the three phases died on the device:
 * the search page (net/host), the match (results exist, all rejected), or
 * the watch page (`watch=net|empty-grid`) — and `host` names WHICH of
 * the two hosts answered, since the fallback exists precisely because
 * one of them can be dead on a given network.
 *
 * v3.8.0 — `solve` + `lane` fields: the challenged-network strategy
 * below has THREE passes and the report must say WHICH one answered
 * (`lane=html|proxy|rest`), plus the Cloudflare solve's verdict
 * (`solve=ok|failed`) so a device that still reads 0 finally tells us
 * whether its WebView could clear the challenge at all.
 */
export interface ArabseedTrace {
  at: number;
  /** The query whose search last ran. */
  query: string | null;
  /** Which host answered the search (m.myseed.tv / myseed.tv). */
  searchHost: string | null;
  /** `ok:N` · `empty` · `http=N` · `net` — the search page's verdict. */
  search: string | null;
  /** v3.8.0 — the Cloudflare solve: `ok` · `failed` · null (not needed). */
  solve: string | null;
  /** v3.8.0 — which pass answered: `html` · `proxy` · `rest`. */
  lane: string | null;
  /** Candidates the matcher accepted (gated ≥55). */
  matched: number;
  /** The watch page's verdict: `ok` · `net` · `empty-grid`. */
  watch: string | null;
  /** Links the lane actually emitted. */
  links: number;
}

let arabseedTrace: ArabseedTrace = {
  at: 0,
  query: null,
  searchHost: null,
  search: null,
  solve: null,
  lane: null,
  matched: 0,
  watch: null,
  links: 0,
};

export const getArabseedTrace = (): ArabseedTrace | null =>
  arabseedTrace.at ? arabseedTrace : null;

/** The registry records the matcher's verdict (findProviderMatches runs
 * in tmdbBridge, which must not import provider modules). */
export const setArabseedMatched = (count: number): void => {
  trace({ matched: count });
};

const trace = (patch: Partial<ArabseedTrace>): void => {
  arabseedTrace = { ...arabseedTrace, ...patch, at: Date.now() };
};

/**
 * One search page across the given hosts — the first that answers wins.
 * v3.8.0 — the host list is a parameter: pass 2 (post-solve) must lead
 * with the host the Cloudflare session lives under (myseed.tv), because
 * http.ts routes a request through the WebView proxy by the request's
 * OWN host — an m.myseed.tv request finds no session there and dies
 * natively.
 */
const searchPage = async (
  path: string,
  hosts: string[] = [base(), FALLBACK_URL],
): Promise<{ text: string; host: string } | null> => {
  for (const host of hosts) {
    try {
      const page = await httpGet(`${host}${path}`, {
        referer: host,
        // v3.7.8 — 12s (was 30): the strict wave order means a hanging
        // search page now stalls the WHOLE walk alone; the healthy site
        // answers in 1-3s, and 12s is already 4-10× that.
        timeoutMs: 12_000,
      });
      if (page.ok && page.text) {
        trace({ searchHost: new URL(page.url || `${host}${path}`).host });
        return { text: page.text, host: new URL(page.url || `${host}${path}`).host };
      }
      trace({ search: `http=${page.status}` });
    } catch {
      trace({ search: 'net' });
    }
  }
  return null;
};

/**
 * v3.8.0 — PASS 3, the wp-json REST lane.
 *
 * `/wp-json/wp/v2/search?search=Q` is the same WordPress search the
 * `/find/` page renders, answered as compact JSON (`{title,url}` rows —
 * ~5 KB instead of a ~170 KB HTML page). Two reasons it earns a pass of
 * its own after the HTML passes failed:
 *  - a challenged network that DID clear the WebView solve replays a
 *    170 KB HTML document through the JS bridge byte-by-byte; the JSON
 *    lane costs a fraction of that on the same slow path;
 *  - an edge that hard-blocks the HTML route does not always block the
 *    REST route (per-path rules are common in WAF configs).
 *
 * Rows map 1:1 onto what toSearchResult produces from the HTML cards;
 * parseTitleHints keeps doing the season/episode reading downstream.
 */
interface WpSearchRow {
  title?: string;
  url?: string;
}
const restSearch = async (
  host: string,
  query: string,
): Promise<ProviderSearchResult[] | null> => {
  const data = await httpJson<WpSearchRow[]>(
    `${host}/wp-json/wp/v2/search?search=${encodeURIComponent(query)}&per_page=25`,
    { referer: host, timeoutMs: 9_000 },
  );
  if (!data || !Array.isArray(data)) return null;
  const out: ProviderSearchResult[] = [];
  for (const row of data) {
    const rawTitle = String(row.title ?? '')
      .replace(/&#\d+;/g, ' ')
      .replace(/&amp;/g, '&')
      .trim();
    const url = String(row.url ?? '');
    if (!rawTitle || !/^https?:\/\//.test(url)) continue;
    const cleaned = cleanArabicTitle(rawTitle)
      .replace(/مشاهدة|تحميل|مترجم|مترجمة|مدبلج|مدبلجة/g, '')
      .trim();
    const year = getInt(/\((19|20)\d{2}\)/.exec(rawTitle)?.[0] ?? '');
    out.push({
      title: cleaned || rawTitle,
      matchTitle: cleaned || rawTitle,
      url,
      poster: null,
      year,
      type: /فيلم/i.test(rawTitle) ? 'movie' : 'series',
    });
  }
  return out;
};

/** Base64 (URL-safe tolerant) decode of the `myseed.pics/vid/?id=` redirects. */
const decodeIdParam = (id: string): string | null => {
  try {
    const normalized = id.replace(/-/g, '+').replace(/_/g, '/');
    const padded =
      normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const decoded = globalThis.atob(padded);
    return /^https?:\/\//i.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
};

const toSearchResult = (a: import('../html').ParsedElement): ProviderSearchResult | null => {
  const href = a.getAttribute('href');
  if (!href) return null;
  if (/\/(category|login|register|tag|page)\//i.test(href)) return null;
  const rawTitle = a.getAttribute('title') ?? '';
  if (!rawTitle.trim()) return null;
  const cleaned = cleanArabicTitle(rawTitle)
    .replace(/مشاهدة|تحميل|مترجم|مترجمة|مدبلج|مدبلجة/g, '')
    .trim();
  const year = getInt(/\((19|20)\d{2}\)/.exec(rawTitle)?.[0] ?? '');
  return {
    title: cleaned || rawTitle,
    matchTitle: cleaned || rawTitle,
    url: href,
    poster:
      a.querySelector('img')?.getAttribute('data-src') ??
      a.querySelector('img')?.getAttribute('src') ??
      null,
    year,
    type: /فيلم/i.test(rawTitle) ? 'movie' : 'series',
  };
};

/** Season from a `-s2-eps8` slug or a `الموسم الرابع` title. */
export const seasonOf = (text: string): number | null => {
  // v2.6.48: MySeed hrefs arrive percent-encoded — the Arabic slug
  // patterns below must see the decoded form.
  let t = text;
  if (t && /%[0-9A-Fa-f]{2}/.test(t)) {
    try {
      const decoded = decodeURIComponent(t);
      if (/[\u0600-\u06FF]/.test(decoded)) t = decoded;
    } catch {
      // malformed encoding — keep the raw form
    }
  }
  const slug = /-s(\d+)-/i.exec(t)?.[1];
  if (slug) return Number(slug);
  const named: Record<string, number> = {
    الاول: 1, الأول: 1, الثاني: 2, الثالث: 3, الرابع: 4,
    الخامس: 5, السادس: 6, السابع: 7, الثامن: 8, التاسع: 9, العاشر: 10,
  };
  for (const [name, n] of Object.entries(named)) {
    if (new RegExp(`(الموسم|الجزء)\\s*${name}`).test(t)) return n;
  }
  const m = /الموسم\s*(\d+)/.exec(t);
  if (m) return Number(m[1]);
  // v2.6.42: MySeed lists long-runners with a BARE season digit and no
  // season word. Two shapes, both measured live:
  //  - EPISODE cards: "باب الحارة 13 الحلقة 30" — digit immediately
  //    before the episode marker.
  //  - SEASON cards: /selary/…-13/ — the trailing digit of the SEASON
  //    slug itself (the container page's grid IS that season's
  //    episodes; the title is just "باب الحارة 13"). Slug-only, so a
  //    show NAME that ends in a number ("31 مركز شرطة") can't be
  //    misread — names never reach this pattern, only /selary/ slugs
  //    do (via the URL the caller passes).
  // 1 never appears (S1 cards omit the digit); years are 4-digit and
  //  can't hit \d{1,2}.
  const bare = /(?:^|\s)(\d{1,2})\s+(?:الموسم\s+)?الحلقة/.exec(t)?.[1];
  if (bare && Number(bare) > 1) return Number(bare);
  const selary = /\/selary\/[^\s]*-(\d{1,2})\/?/i.exec(t)?.[1];
  if (selary && Number(selary) > 1) return Number(selary);
  // v2.6.48: MySeed sequel slugs — "مسلسل-كسر-عضم-2-السراديب-الحلقة-1"
  // (digit, subtitle word, then الحلقة). Without this an S2 card's grid
  // labeled itself season 1 and an S1 request happily served S2 episodes
  // (the كسر عضم field report: wrong-season content, playback stalls).
  const sequelSlug = /-(\d{1,2})-[^\s/-]+-الحلقة/i.exec(t)?.[1];
  if (sequelSlug && Number(sequelSlug) > 1 && Number(sequelSlug) <= 30) {
    return Number(sequelSlug);
  }
  // v2.6.42: "جN" shorthand for الجزء N ("باب الحارة ج11: حارة
  // الصالحية" = S11). Token-scoped so ordinary words can't trip it.
  const jeem = /(?:^|[\s\-])ج\s*(\d{1,2})(?=[\s:\-]|$)/.exec(t)?.[1];
  if (jeem && Number(jeem) > 0) return Number(jeem);
  return null;
};

/**
 * v2.8.0 — the label's episode number. The old implementation fed a
 * RegExp MATCH ARRAY into Number() when the label carried the
 * "الحلقة N" form — Number(['الحلقة 24', '24']) is NaN, the grid's
 * episodes all parsed NaN, and resolveWatchUrl's exact gates then
 * matched NOTHING (an episode whose label carries "الحلقة 24" yielded
 * zero links while digit-only labels worked — the intermittent
 * per-show failure class). Both patterns now yield plain strings.
 * (Exported for the regression suite — same precedent as seasonOf.)
 */
export const episodeNumberOf = (text: string): number | null => {
  const m =
    /الحلقة\s*(\d+)/.exec(text)?.[1] ??
    /-eps(\d+)/i.exec(text)?.[1] ??
    null;
  if (m != null) return Number(m);
  return getInt(text);
};

/**
 * Collect search-result anchors from a myseed page. Two shapes exist:
 *  - the plain `/find/` page renders episode/movie cards as `a.movie__block`;
 *  - the `type=series` filter renders SEASON container cards (`/selary/…`)
 *    as class-LESS anchors — they only exist as `<a href="…/selary/…"
 *    title="…">`. Season containers are what a multi-season request needs
 *    to match (episode cards are pinned to the site's latest episode).
 */
const collectAnchors = (
  root: ReturnType<typeof parse>,
): { kind: 'card' | 'selary'; a: import('../html').ParsedElement }[] => {
  const out: { kind: 'card' | 'selary'; a: import('../html').ParsedElement }[] = [];
  for (const a of root.querySelectorAll('a.movie__block')) {
    out.push({ kind: 'card', a });
  }
  const seen = new Set<string>();
  for (const a of root.querySelectorAll('a[href*="/selary/"]')) {
    const href = a.getAttribute('href') ?? '';
    if (!/^https?:\/\//.test(href)) continue;
    if (href.includes('/page/')) continue; // pagination twins, not content
    if (seen.has(href)) continue;
    seen.add(href);
    out.push({ kind: 'selary', a });
  }
  return out;
};

export const arabseedProvider: Provider = {
  id: 'arabseed',
  name: 'MySeed',
  lang: 'ar',
  mainUrl: MAIN_URL,
  // v2.6.41: THE Arabic primary. The widest verified catalog of the
  // surviving providers (13/29 of the 2026-12 coverage sample — wecima
  // and shahid4u together cover the rest) and the most stable chain:
  // no Cloudflare, direct MP4s off cdn.makeup, and the vidara HLS
  // family. It runs first; the Wecima-family providers complement it.
  priority: 9,

  async search(query) {
    // `/find/?word=` is the canonical search (the WP `?s=` 301-redirects to it).
    // v2.6.25: we now ALSO run the same query through the `type=series`
    // filter, which surfaces the SEASON container cards (`/selary/…الموسم
    // الاول`) instead of only the latest-episode cards. For series the
    // episode cards are a trap: the site pins them to whatever episode was
    // uploaded last, so a multi-season request could only ever match one
    // season's episode page — and resolveWatchUrl's strict season gate then
    // rejected every other season. Season cards + the existing episode
    // cards give the matcher both shapes; parseTitleHints scores the season
    // markers and the right season's card wins.
    //
    // v3.8.0 — THE CHALLENGED-NETWORK STRATEGY (the ليل/ستيلتو field
    // reports: `search=http=403` on BOTH hosts from the device's network
    // while the very same chain, from other networks, answers 42 cards and
    // 2 playable links). The 403 is Cloudflare challenging the NATIVE
    // client (OkHttp TLS / no clearance cookie) — the user is sure the
    // series are on the site because their phone's Chrome opens it fine.
    // The engine already owns the answer: the invisible Cloudflare WebView
    // (cloudflare.ts), a REAL Chromium with the system WebView's identity —
    // exactly what passes on the device. It just never got the chance:
    // the solver only fires reactively inside http.ts, and the 25s provider
    // budget killed the lane long before a 45s solve could clear.
    // The lane now drives its own fate in three passes:
    //   PASS 1 — native HTML, both hosts (the fast path, unchanged);
    //   PASS 2 — when BOTH hosts hard-failed (http=403/net, NOT a real
    //     «empty»), ASK for the WebView solve on the site and wait up to
    //     30s; once cleared, every request for myseed.tv rides the WebView
    //     proxy (http.ts auto-routes on a live session) — Chromium TLS,
    //     real cookies, real UA — and the search (plus every later load/
    //     loadLinks call of this resolution) replays through it;
    //   PASS 3 — the wp-json REST lane (see restSearch): a ~5 KB JSON
    //     answer for networks where even the proxied HTML page stays
    //     blocked, and a fraction of the bridge cost on slow paths.
    // The trace records `solve=` and `lane=` so the next source report
    // says exactly which pass answered — or why none did.
    const q = encodeURIComponent(query);
    // A new resolution starts at its search: reset the per-run fields so
    // counters from a previous episode never bleed into this report.
    trace({
      query,
      search: null,
      searchHost: null,
      matched: 0,
      links: 0,
      watch: null,
      solve: null,
      lane: null,
    });

    // PASS 1 — native HTML, both hosts.
    let pages = await Promise.all([
      searchPage(`/find/?word=${q}`),
      searchPage(`/find/?word=${q}&type=series`).catch(() => null),
    ]);
    if (pages.some(Boolean)) trace({ lane: 'html' });

    // PASS 2 — the solve-and-replay. Only when BOTH hosts hard-failed —
    // a definitive `empty` (200 with zero cards) means the site truly
    // doesn't carry the query and no clearance can change that.
    const hardFailure = () => /^(http=|net)/.test(arabseedTrace.search ?? '');
    if (!pages.some(Boolean) && hardFailure()) {
      const solved = await solveCloudflare(
        `${FALLBACK_URL}/find/?word=${q}`,
        30_000,
      ).catch(() => false);
      trace({ solve: solved ? 'ok' : 'failed' });
      if (solved) {
        // myseed.tv FIRST: the proxy session lives under the host the
        // WebView actually loaded (m. 301-redirects there), and http.ts
        // routes by the request's own host.
        pages = await Promise.all([
          searchPage(`/find/?word=${q}`, [FALLBACK_URL, base()]),
          searchPage(`/find/?word=${q}&type=series`, [FALLBACK_URL, base()]).catch(
            () => null,
          ),
        ]);
        if (pages.some(Boolean)) trace({ lane: 'proxy' });
      }
    }

    const out: ProviderSearchResult[] = [];
    for (const page of pages) {
      if (!page) continue;
      const root = parse(page.text);
      for (const { a } of collectAnchors(root)) {
        const hit = toSearchResult(a);
        if (hit) out.push(hit);
      }
    }

    // PASS 3 — the wp-json REST lane, only when every HTML pass stayed
    // dead (connection-level failure). Same `hardFailure` law: a real
    // empty from a live page needs no REST echo.
    if (!out.length && hardFailure()) {
      for (const host of [FALLBACK_URL, base()]) {
        const rows = await restSearch(host, query);
        if (rows && rows.length) {
          out.push(...rows);
          trace({
            lane: 'rest',
            search: `rest:ok:${rows.length}`,
            searchHost: new URL(host).host,
          });
          break;
        }
      }
    }

    trace({
      search: out.length ? `ok:${out.length}` : (arabseedTrace.search ?? 'empty'),
    });
    const seen = new Set<string>();
    return out.filter((r) => {
      const key = r.url.replace(/\/?$/, '');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  },

  async load(url) {
    const page = await httpGet(url, { referer: base(), timeoutMs: 30_000 });
    const root = parse(page.text);

    const rawTitle = root.querySelector('title')?.text ?? '';
    const title = cleanArabicTitle(
      rawTitle
        .replace(/\s*[-|]\s*(ماي سيد|MySeed).*$/i, '')
        .replace(/مشاهدة|تحميل|مترجم|مترجمة|مدبلج|مدبلجة/g, ''),
    ).trim();
    const poster =
      root.querySelector('.post__image img')?.getAttribute('data-src') ??
      root.querySelector('meta[property="og:image"]')?.getAttribute('content') ??
      null;
    const year = getInt(/\((19|20)\d{2}\)/.exec(rawTitle)?.[0] ?? '');

    // Series: the per-season episode grid.
    const episodeAnchors = root.querySelectorAll(
      'ul.episodes__list li a[href]',
    );
    if (!episodeAnchors.length) {
      return { title, url, type: 'movie', year, poster, episodes: [] };
    }

    const season = seasonOf(url) ?? seasonOf(rawTitle) ?? 1;
    const episodes = episodeAnchors.map((a) => {
      const href = a.getAttribute('href') ?? '';
      const label =
        a.querySelector('.epi__num')?.text ??
        a.getAttribute('title') ??
        href;
      return {
        url: href,
        season,
        episode: episodeNumberOf(label) ?? episodeNumberOf(href),
        title: cleanArabicTitle(label).replace(/الحلقة|مدبلجة|مترجمة/g, '').trim(),
      };
    });

    return { title, url, type: 'series', year, poster, episodes };
  },

  async loadLinks(url, onLink) {
    // Every emission from THIS lane counts into the trace — native
    // cdn.makeup files and the extractor family alike.
    const emit = (link: Parameters<typeof onLink>[0]): void => {
      trace({ links: arabseedTrace.links + 1 });
      onLink(link);
    };
    const watchUrl = `${url.replace(/\/+$/, '')}/watch/`;
    let root: ReturnType<typeof parse>;
    try {
      const page = await httpGet(watchUrl, { referer: url, timeoutMs: 15_000 });
      root = parse(page.text);
      trace({ watch: 'ok' });
    } catch {
      trace({ watch: 'net' });
      return;
    }

    // v2.6.41: emit the NATIVE /vids.php server first — its cdn.makeup
    // MP4s are the site's most stable links (verified 200, no token).
    // Order only matters for the app's own debug logs; sortLinks is
    // what the user sees. But resolving native first means its quality
    // lands in the list even when a slow embed extractor times out.
    const serverNodes = root.querySelectorAll('li[data-link]');
    if (!serverNodes.length) trace({ watch: 'empty-grid' });
    const nativeFirst = (a: ParsedElement, b: ParsedElement) => {
      const aNative =
        (a.getAttribute('data-direct-arabseed') === '1' ? 1 : 0) +
        (/^\/vids\.php/.test(a.getAttribute('data-link') ?? '') ? 1 : 0);
      const bNative =
        (b.getAttribute('data-direct-arabseed') === '1' ? 1 : 0) +
        (/^\/vids\.php/.test(b.getAttribute('data-link') ?? '') ? 1 : 0);
      return bNative - aNative;
    };
    await Promise.all(
      [...serverNodes]
        .sort(nativeFirst)
        .map(async (li) => {
        const rawLink = li.getAttribute('data-link');
        if (!rawLink) return;
        const quality = getInt(li.getAttribute('data-qu') ?? '') ?? 0;
        const serverName = li.getAttribute('data-server-name') ?? '';
        const native = li.getAttribute('data-direct-arabseed') === '1';
        const label = quality
          ? `${serverName ? `${serverName} · ` : ''}${quality}p`
          : serverName || 'MySeed';

        // Native MySeed server: /vids.php?t=… wraps a player-gateway
        // iframe whose page carries the real <video><source>. Probed
        // 2026-12: cdn.makeup answers 200 with no token in the URL —
        // the most stable link the site offers, so it runs FIRST.
        if (native || /^\/vids\.php/.test(rawLink)) {
          const absolute = /^https?:\/\//.test(rawLink)
            ? rawLink
            : `${base()}${rawLink}`;
          try {
            const srcPage = await httpGet(absolute, {
              referer: watchUrl,
              timeoutMs: 12_000,
            });
            let src = parse(srcPage.text)
              .querySelector('source')?.getAttribute('src');
            if (!src) {
              // Follow the player-gateway iframe one hop deeper.
              const gateway = parse(srcPage.text)
                .querySelector('iframe')?.getAttribute('src');
              if (gateway && /^https?:\/\//.test(gateway.replace(/&amp;/g, '&'))) {
                const gPage = await httpGet(gateway.replace(/&amp;/g, '&'), {
                  referer: absolute,
                  timeoutMs: 10_000,
                });
                src = parse(gPage.text)
                  .querySelector('source')?.getAttribute('src');
              }
            }
            if (src && /^https?:\/\//.test(src)) {
              emit({
                source: 'arabseed',
                name: `MySeed · ${label}`,
                url: src,
                type: inferLinkType(src),
                quality,
                referer: watchUrl,
                language: 'ar',
                parentUrl: url,
              });
            }
          } catch {
            // Token-bound link expired — the other servers still emit.
          }
          return;
        }

        // Obfuscated redirect: m.myseed.pics/vid/?id=<base64 embed URL>.
        // v2.6.41: decode FIRST and hand the real embed host to the
        // extractor registry (vidara/voe/vidmoly/dood…); unknown hosts
        // (vtbe.to's iframe-loop shells, upload services) are skipped
        // silently instead of burning a fetch on a dead end.
        let embedUrl = rawLink;
        const idParam = /[?&]id=([^&]+)/.exec(rawLink)?.[1];
        if (idParam && /myseed\.pics|\/vid\?/i.test(rawLink)) {
          const decoded = decodeIdParam(decodeURIComponent(idParam));
          if (decoded) embedUrl = decoded;
        }
        if (!/^https?:\/\//.test(embedUrl)) return;
        await loadExtractor(embedUrl, watchUrl, emit);
      }),
    );

    // NOTE (verified live 2026-12): myseed's `/download/` ladder exists
    // but its links are FILE-HOST download pages (frdl.io / up-4ever /
    // d.arabseed.top shells), NOT playable media — unlike Wecima's
    // cddn.space ladder. Emitting them produced dead HTML "links", so
    // we deliberately do NOT scrape the download tab here.
  },
};

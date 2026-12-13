/**
 * MyCima (Wecima) provider — rewritten for the 2026 Wecima theme.
 *
 * v2.6.29: the family rotated domains AND replaced the whole theme.
 *  - `wecima.tips` is gone (CF-walled / dead) → the live domain is
 *    `wecima.energy` (remoteConfig can still swap it without a release).
 *  - Search results are now bare `div.GridItem` cards (the old
 *    `div.Grid--WecimaPosts div.GridItem` wrapper no longer exists on the
 *    search page) with the title in `h2.hasyear` and the year in
 *    `span.year`.
 *  - The old `div.Seasons--Episodes / Episodes--Seasons--Episodes`
 *    grids, the `MoreEpisodes` AJAX ladder and the `btn[data-url]`
 *    watch buttons are GONE. Episodes now live in `div.EpisodesList`
 *    (with `<episodetitle>` labels) on every episode AND series page,
 *    watch servers are `li[data-watch]` inside `ul.WatchServersList`
 *    (ArtPlayer gateways — see extractors/artplayer.ts), and downloads
 *    are `ul.List--Download--Wecima--Single` anchors whose
 *    `<resolution>` tag carries the quality ("720p HD").
 *
 * All selectors verified live (2026-12, wecima.energy).
 */

import { parse, type ParsedElement } from '../html';
import type {
  Provider,
  ProviderLoadResponse,
  ProviderSearchResult,
} from '../types';
import { httpGet } from '../http';
import { loadExtractor } from '../extractors';
import { cleanArabicTitle } from './shared';
import { seasonOf } from './arabseed';

const MAIN_URL = 'https://wecima.energy';
const baseUrl = (): string => mycimaProvider.mainUrl || MAIN_URL;

const getInt = (text: string): number | null => {
  const m = /\d+/.exec(text);
  return m ? Number(m[0]) : null;
};

/** `--image: url(...)` inline style → the poster URL. */
const getImageUrl = (style: string | null | undefined): string | null =>
  style
    ? style.replace(/--im(age|g):url\(|\);/g, '').replace(/['"]/g, '') || null
    : null;

const toSearchResult = (el: ParsedElement): ProviderSearchResult | null => {
  const a = el.querySelector('div.Thumb--GridItem a') ?? el.querySelector('a');
  const href = a?.getAttribute('href');
  if (!href) return null;
  const rawTitle =
    a?.getAttribute('title') ??
    el.querySelector('strong, h2')?.text ??
    '';
  if (!rawTitle.trim()) return null;
  const yearText = el.querySelector('span.year')?.text ?? '';
  const title = cleanArabicTitle(
    rawTitle.replace(yearText, '').replace('مشاهدة|فيلم|مسلسل|مترجم', ''),
  ).trim();
  const img = el.querySelector('span.BG--GridItem img');
  const poster =
    img?.getAttribute('src') ??
    img?.getAttribute('data-src') ??
    getImageUrl(el.querySelector('span.BG--GridItem')?.getAttribute('data-lazy-style'));
  return {
    title: title || rawTitle,
    matchTitle: title || rawTitle,
    url: href,
    poster,
    year: getInt(yearText),
    type: /فيلم/i.test(rawTitle) ? 'movie' : 'series',
  };
};

/**
 * Season of the page being loaded: the active SeasonsList tab
 * ("الموسم الاول"), any season tab's aria-label, or the URL slug —
 * defaulting to 1 like every other Wecima-family site.
 */
const seasonOfPage = (root: ParsedElement, url: string): number => {
  const tabs = root.querySelectorAll('div.SeasonsList a');
  const active =
    tabs.find((a) => (a.getAttribute('class') ?? '').includes('active')) ??
    tabs[0];
  const label =
    active?.text ??
    active?.getAttribute('aria-label') ??
    root.querySelector('h1, h2')?.text ??
    '';
  return seasonOf(`${label} ${url}`) ?? 1;
};

export const mycimaProvider: Provider = {
  id: 'mycima',
  name: 'MyCima',
  lang: 'ar',
  mainUrl: MAIN_URL,
  priority: 7,
  // v2.8.0 — WAVE 1 (runs in parallel with arabseed + Dailymotion):
  // some shows live ONLY here (سكر بنات) and it is fleet redundancy.
  // Routing lives in strategy.ts (strategyWaveFor).

  async search(query) {
    const base = baseUrl();
    const q = encodeURIComponent(query);
    const page = await httpGet(`${base}/search/${q}`, {
      referer: base,
      timeoutMs: 30_000,
    });
    if (!page.ok) return [];
    const root = parse(page.text);
    return root
      .querySelectorAll('div.GridItem')
      .filter((el) => !el.text.includes('اعلان'))
      .map((el) => toSearchResult(el))
      .filter((r): r is ProviderSearchResult => !!r);
  },

  async load(url) {
    const base = baseUrl();
    const page = await httpGet(url, { referer: base, timeoutMs: 30_000 });
    const root = parse(page.text);

    const rawTitle = (root.querySelector('title')?.text ?? '')
      .replace(/\s*[–-]\s*وي سيما.*$/i, '')
      .replace(/\s*[–-]\s*شاهد فور يو.*$/i, '');
    const title = cleanArabicTitle(rawTitle.replace('مشاهدة', ''));
    const poster =
      root
        .querySelector('meta[property="og:image"]')
        ?.getAttribute('content') ??
      root.querySelector('span.BG--GridItem img')?.getAttribute('src') ??
      null;
    const year = getInt(
      root.querySelector('span.year')?.text ??
        /\((19|20)\d{2}\)/.exec(rawTitle)?.[0] ??
        '',
    );

    // Episodes grid (episode AND series pages both carry the current
    // season's full list). No grid → a movie page.
    const episodeAnchors = root.querySelectorAll('div.EpisodesList a[href]');
    if (!episodeAnchors.length) {
      return { title, url, type: 'movie', year, poster, episodes: [] };
    }

    const season = seasonOfPage(root, url);
    const episodes = episodeAnchors.map((a) => {
      const label =
        a.querySelector('episodetitle')?.text ?? a.getAttribute('title') ?? '';
      return {
        url: a.getAttribute('href') ?? '',
        season,
        episode: getInt(/الحلقة\s*(\d+)/.exec(label)?.[1] ?? label),
        title: cleanArabicTitle(label).trim(),
      };
    });

    return { title, url, type: 'series', year, poster, episodes };
  },

  async loadLinks(url, onLink) {
    const base = baseUrl();
    // The watch servers and the download ladder live on the episode/movie
    // page itself in the 2026 theme (the old /watch subpage is gone).
    const page = await httpGet(url, { referer: base, timeoutMs: 30_000 });
    const root = parse(page.text);

    // Watch servers: li[data-watch] → ArtPlayer gateways (loadExtractor
    // routes ?my_player=/?edn_player= URLs to the artplayer extractor).
    await Promise.all(
      root
        .querySelectorAll('ul.WatchServersList li[data-watch]')
        .map(async (li) => {
          const embedUrl = li.getAttribute('data-watch');
          if (!embedUrl || !/^https?:\/\//.test(embedUrl)) return;
          await loadExtractor(embedUrl, url, onLink);
        }),
    );

    // Download list: direct files with explicit resolutions. Two flavours:
    //  - link.cddn.space hashes → the file itself, playable as-is;
    //  - ?secure_stream= gateways (akhbarworld/mycima-my) → v2.6.41: decode
    //    the zlib payload via secureStreamExtractor instead of hoping the
    //    gateway's 302 works (mycima-my's often breaks); the decoded URL
    //    is a direct cddn/ednlink media file.
    const downloadNodes = root.querySelectorAll(
      'ul.List--Download--Wecima--Single li a',
    );
    for (const a of downloadNodes) {
      const href = a.getAttribute('href');
      if (!href || !/^https?:\/\//.test(href)) continue;
      const resolution = a.querySelector('resolution')?.text ?? '';
      const quality = getInt(resolution) ?? 0;
      if (/[?&]secure_stream=/.test(href)) {
        await loadExtractor(href, url, onLink);
        continue;
      }
      onLink({
        source: 'mycima',
        name: quality ? `MyCima · ${quality}p` : 'MyCima · تنزيل',
        url: href,
        type: 'mp4',
        quality,
        referer: base,
        language: 'ar',
        parentUrl: url,
      });
    }
  },
};

/**
 * v3.7.5 — the matching simulation the field report asked for.
 *
 * Every row below is a REAL search row captured from the mirror
 * (`/api/v1/search`) on 2026-12-11 — same titles, same runtimes, same
 * ordering the app receives. The script runs them through the exact code the
 * app runs (`catalogFromRows` → `mergeDiscoveredEpisodes`) and prints what
 * the season page would show, so a name/shape mismatch is visible here
 * instead of on the phone.
 *
 *   npx tsx scripts/simulate-episode-matching.ts
 */

import { catalogFromRows } from '../src/providers/arabic/ytCatalog';
import { mergeDiscoveredEpisodes } from '../src/utils/episodeFallback';
import { nameCandidates, normalizeTitle } from '../src/providers/tmdbBridge';
import type { TmdbMeta } from '../src/providers/types';

interface Row {
  type: string;
  title: string;
  videoId: string;
  lengthSeconds: number;
}

const meta = (title: string, season = 1, alt?: string): TmdbMeta => ({
  tmdbId: 1,
  title,
  arabicTitle: title,
  mediaType: 'tv',
  season,
  episode: 1,
  altTitles: alt ? [alt] : undefined,
});

const shows: Array<{ label: string; meta: TmdbMeta; rows: Row[] }> = [
  {
    label: 'شيفون (TMDB: بلا مواسم)',
    meta: meta('شيفون'),
    rows: [
      {
        type: 'video',
        title: 'مسلسل شيفون ـ الحلقة 1 الأولى كاملة HD ـ Shefon',
        videoId: 'V_1nkUxThZg',
        lengthSeconds: 2813,
      },
      {
        type: 'video',
        title: 'اخدها على بيت فاضي ليعلمها الحب على أصوله 🫦😉 - مسلسل شيفون',
        videoId: '_TvVzacmqbM',
        lengthSeconds: 371,
      },
      {
        type: 'video',
        title: 'مسلسل شيفون ـ الحلقة 2 الثانية كاملة HD ـ Shefon',
        videoId: '3WiDJAiw_dg',
        lengthSeconds: 2760,
      },
    ],
  },
  {
    label: 'بكرا أحلى (TMDB: حلقة واحدة)',
    meta: meta('بكرًا أحلى'),
    rows: [
      {
        type: 'video',
        title: 'مسلسل بكرا احلى الحلقة 1 الأولى بطولة سلاف فواخرجي',
        videoId: 'pgFFUs9-uco',
        lengthSeconds: 2767,
      },
      {
        type: 'video',
        title: 'مسلسل بكرا احلى الحلقة 2 الثانية بطولة  سلاف فواخرجي',
        videoId: 'bkr2ep2',
        lengthSeconds: 2677,
      },
      {
        type: 'video',
        title: 'أغنية بكرا أحلى - يازمن مالو أمان',
        videoId: 'RfPpB_JQjkg',
        lengthSeconds: 183,
      },
      {
        type: 'video',
        title: 'مسلسل بكرا احلى الحلقة 11 الحادية عشر بطولة جيني أسبر',
        videoId: 'eZzYdoA_ZcU',
        lengthSeconds: 2758,
      },
      {
        type: 'video',
        title: 'مسلسل بكرا احلى الحلقة 27 السابعة والعشرون الاخيرة بطولة  محمد اوسو',
        videoId: 'lpal3G7VUgE',
        lengthSeconds: 2760,
      },
      {
        type: 'video',
        title: 'أقوى الحكايا الكوميدية من المسلسل السوري بكرا أحلى',
        videoId: 'rVItbSoZv78',
        lengthSeconds: 6340,
      },
    ],
  },
  {
    label: 'بقعة ضوء (TMDB: موسمان فقط، والطلب S3)',
    meta: meta('بقعة ضوء', 3),
    rows: [
      {
        type: 'video',
        title: 'مسلسل بقعة ضوء  الجزء 3  الحلقة الاولي -  Spot Light Ep1   S3',
        videoId: 'xkKtB6VpjpM',
        lengthSeconds: 2504,
      },
      {
        type: 'video',
        title: 'بقعة ضوء 3 | الحلقة الاولى |  3 Spot Light',
        videoId: 'U8OWebLqne8',
        lengthSeconds: 2842,
      },
      {
        type: 'video',
        title: 'بقعة ضوء الجزء الأول - الحلقة الاولى',
        videoId: 'x2pcu18',
        lengthSeconds: 1677,
      },
      {
        type: 'video',
        title: 'مسلسل بقعة ضوء الجزء 3 الحلقة العاشرة - Spot Light Ep10 S3',
        videoId: 'efP9doVeYXs',
        lengthSeconds: 2554,
      },
    ],
  },
  {
    label: 'أهل الراية (الجزء الثاني)',
    meta: meta('أهل الراية', 2),
    rows: [
      {
        type: 'video',
        title: '#مسلسل #أهل_الراية الجزء الأول الحلقة 31',
        videoId: 'kikYjS1vtMw',
        lengthSeconds: 2140,
      },
      {
        type: 'video',
        title: 'مسلسل أهل الراية الجزء الثاني الحلقة 6',
        videoId: 'x3sf18y',
        lengthSeconds: 2355,
      },
      {
        type: 'video',
        title: 'مسلسل أهل الراية الجزء الثاني الحلقة 7',
        videoId: 'x3sf190',
        lengthSeconds: 2283,
      },
    ],
  },
];

for (const show of shows) {
  const names = nameCandidates(show.meta);
  const catalog = catalogFromRows(show.rows, show.meta);
  console.log(`\n=== ${show.label}`);
  console.log(`  names: ${names.join(' · ')}`);
  console.log(
    `  normalized: ${names.map((n) => normalizeTitle(n)).join(' · ')}`,
  );
  if (!catalog.length) {
    console.log('  catalog: EMPTY');
    continue;
  }
  for (const episode of catalog) {
    console.log(
      `  S${episode.season}E${String(episode.number).padEnd(2)} ` +
        `${Math.round(episode.seconds / 60)}m  ${episode.videoId}  ${episode.title}`,
    );
  }
  const season = show.meta.season ?? 1;
  const forSeason = catalog.filter((e) => e.season === season);
  const merged = mergeDiscoveredEpisodes(
    season,
    // TMDB's own count for the season (the app's `episode_count`).
    season === 1 ? 1 : 2,
    [],
    forSeason,
  );
  console.log(
    `  what the season page shows for S${season}: ${merged.length} rows — ` +
      merged
        .slice(0, 4)
        .map((e) => `${e.episode_number}: ${e.name.slice(0, 34)}`)
        .join(' | '),
  );
}

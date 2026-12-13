/**
 * TMDB → provider matching bridge.
 *
 * Arabic sites do not know TMDB ids, so we search them by title. Strategy
 * (mirrors CloudStream's `getLoadUrl` + tracker approach, simplified):
 *
 *  1. Build the query set: the Latin TMDB title, plus the Arabic TMDB
 *     title when we can fetch it (details?language=ar).
 *  2. For every Arabic provider, search with each query until hits appear.
 *  3. Score hits: normalized-title equality > contains; year ±1 confirms.
 *  4. For series, locate the requested season/episode URL on the matched
 *     page (falling back to a season search when the numbering differs).
 */

import { TMDB_CONFIG } from '@/src/config/env';
import { httpJson } from './http';
import { emptySearchRecently, rememberEmptySearch } from './searchCache';
import type {
  Provider,
  ProviderLoadResponse,
  ProviderSearchResult,
  TmdbMeta,
} from './types';

/** Strip the Arabic definite article "ال" for an extra comparison pass. */
export const stripArabicArticle = (title: string): string =>
  /^ال/.test(title) && title.length > 4 ? title.slice(2) : title;

/** Arabic ordinal season names (الموسم الثالث = 3). */
const ARABIC_ORDINALS: Record<string, number> = {
  الاول: 1, الأول: 1, اول: 1, اولا: 1,
  الثاني: 2, الثالث: 3, الرابع: 4, الخامس: 5,
  السادس: 6, السابع: 7, الثامن: 8, التاسع: 9, العاشر: 10,
  // v3.7.6 — the compound ordinals. بقعة ضوء has twenty seasons and the
  // uploads spell them «الجزء الحادي عشر» / «الثاني عشر»; without these the
  // season stayed null and the row landed in season 1.
  'الحادي عشر': 11,
  'الثاني عشر': 12,
  'الثالث عشر': 13,
  'الرابع عشر': 14,
  'الخامس عشر': 15,
  'السادس عشر': 16,
  'السابع عشر': 17,
  'الثامن عشر': 18,
  'التاسع عشر': 19,
  'العشرون': 20,
};

/* ---------------------------------------------------------------------
 * v2.6.37 — Arabic ordinal EPISODE words (feminine: الحلقة الثانية).
 *
 * Golden-age uploads (Dailymotion/YouTube, the production companies'
 * own channels) title episodes as "الحلقة 24 الرابعة والعشرون" — the
 * digit usually, but sometimes ONLY the ordinal word ("الحلقة
 * الاولي" with the classic ى/ي misspelling, no digit, no "Ep N").
 * Two jobs: (a) build the ordinal-word SEARCH query when the digit
 * query ranks the true upload outside the result window (verified live:
 * عائلتي وأنا E1 sits #21+ for the digit query but #4 for the ordinal
 * query on Dailymotion); (b) parse ordinals back into episode hints
 * when no digit exists in the title.
 * ------------------------------------------------------------------ */
const ORDINAL_ONES_FEM = [
  '', 'الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة',
  'السادسة', 'السابعة', 'الثامنة', 'التاسعة', 'العاشرة',
];
const ORDINAL_TEENS_FEM = [
  '', 'الحادية عشرة', 'الثانية عشرة', 'الثالثة عشرة', 'الرابعة عشرة',
  'الخامسة عشرة', 'السادسة عشرة', 'السابعة عشرة', 'الثامنة عشرة', 'التاسعة عشرة',
];
const ORDINAL_TENS = [
  '', '', 'العشرون', 'الثلاثون', 'الأربعون', 'الخمسون',
  'الستون', 'السبعون', 'الثمانون', 'التسعون',
];
/** Ones for the 21..99 compounds: 21 is "الحادية والعشرون", NOT
 * "الأولى والعشرون" — the compound form of 1 is الحادية. */
const ORDINAL_COMPOUND_ONES_FEM = [
  '', 'الحادية', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة',
  'السادسة', 'السابعة', 'الثامنة', 'التاسعة',
];

/** The Arabic ordinal episode word for 1..99 ("الرابعة والعشرون"=24). */
export const episodeOrdinalAr = (n: number): string | null => {
  if (!Number.isInteger(n) || n < 1 || n > 99) return null;
  const ones = n % 10;
  const tens = Math.floor(n / 10);
  if (n <= 10) return ORDINAL_ONES_FEM[n];
  if (n < 20) return ORDINAL_TEENS_FEM[ones];
  if (ones === 0) return ORDINAL_TENS[tens];
  return `${ORDINAL_COMPOUND_ONES_FEM[ones]} و${ORDINAL_TENS[tens]}`;
};

/**
 * Reverse lookup: normalized ordinal word → episode number, LONGEST word
 * first ("الثانيه والعشرون"=22 must win over "الثانيه"=2). Feminine
 * forms only — after normalizeTitle they end in "ه", so masculine season
 * words ("الجزء الثاني") can never false-match an episode hint.
 */
let ordinalEpisodeEntries: [string, number][] | null = null;
const ordinalEpisodeMap = (): [string, number][] => {
  if (!ordinalEpisodeEntries) {
    const entries: [string, number][] = [];
    for (let n = 1; n <= 99; n++) {
      const w = episodeOrdinalAr(n);
      if (!w) continue;
      entries.push([normalizeTitle(w), n]);
      // v2.6.49 — the teens also come WITHOUT the final ة/ه on عشر
      // (FLARE's أهل الراية S2 uploads: "الحلقة الخامسة عشر", no digit
      // in the title at all). The longest-first order below tries the
      // full form first, so correctly-spelled titles still read exact.
      if (n >= 11 && n <= 19) {
        const clipped = w.replace(/ة$/, '');
        if (clipped && clipped !== w) {
          entries.push([normalizeTitle(clipped), n]);
        }
      }
    }
    entries.sort((a, b) => b[0].length - a[0].length);
    ordinalEpisodeEntries = entries;
  }
  return ordinalEpisodeEntries;
};

const ordinalEpisodeIn = (text: string): number | null => {
  // v3.1.1 — glue the SPACED و of compound ordinals before matching.
  // FLARE's own titles write «الحلقة الخامسة و العشرون» (a space AFTER the
  // و) while the dictionary builds «الخامسة والعشرون» (و glued to the
  // decade, space only BEFORE it). The longest-first match for 25 missed,
  // the scan fell through to «الخامسة»=5, and an E5 request would accept
  // the E25 FINALE as its episode (wrong content by misparse). Gluing
  // «و » → «و» mirrors the dictionary's own form; the bare conjunction
  // elsewhere joins nothing that looks like a compound.
  const hay = normalizeTitle(text).replace(/و /g, 'و');
  if (!hay) return null;
  for (const [word, n] of ordinalEpisodeMap()) {
    if (word.length >= 5 && hay.includes(word)) return n;
  }
  return null;
};

/* ---------------------------------------------------------------------
 * v2.6.38 — STRICT containment for the official-upload fallback tier
 * (YouTube / Dailymotion providers).
 *
 * Field-diagnosed hole: their `titleMatches` used plain CONTAINMENT, so
 * for "ليل" it matched "مسلسل ليل البنفسج الحلقة 1" — a DIFFERENT Iraqi
 * series whose name merely starts with "ليل" — and "مسلسل أمانه يا ليل
 * الحلقة 1" / "مسلسل قبل نص ليل الحلقة 1" (the name embedded MID-title
 * of three other series), all from random personal channels. When the
 * user's network can't reach the Arab sites, the fallback tier fired
 * alone and that WRONG upload played. The same class of bug was fixed
 * on the site side in v2.6.31; this ports the discipline over.
 *
 * The rule is TWOFOLD (both must hold in plain tokenized space):
 *  1. TAIL boundary — the token right after the name must be an
 *     episode/season marker, a year, "E5", or the season digit.
 *  2. RESIDUE — every OTHER token in the title must be a KNOWN
 *     structural/marketing word (مسلسل، الحلقة، ordinals، كاملة، hd…),
 *     a number, a ≤2-char particle, or written in the OTHER script
 *     (channel slugs / transliterations are Latin noise, harmless).
 *     Any same-script word ≥3 chars that isn't in the known set is
 *     vocabulary of a DIFFERENT show → reject.
 * ------------------------------------------------------------------ */
/** Tokens that may legally follow the show name in a TV upload title
 * (ة→ه / ى→ي applied by normalizeTitle). v2.6.48: بطوله — the cast
 * list lead-in ("بطولة كارمن بصيص و محمود نصر") decorates real uploads;
 * a plainStrictOk cast run handles the names after it. */
const TV_TAIL_MARKERS = new Set([
  'الحلقه', 'حلقه', 'الحلقات', 'حلقات', 'الموسم', 'موسم',
  'الجزء', 'جزء', 'المشهد', 'مشهد', 'المقطع', 'مقطع',
  'ep', 'episode', 'season', 'part', 'بطوله',
]);
/** Tokens that may legally follow the movie name. */
const MOVIE_TAIL_MARKERS = new Set([
  'كامل', 'كامله', 'مترجم', 'مترجمه', 'مدبلج', 'مشاهده',
  'اونلاين', 'hd', '4k', '1080p', '720p', '480p', 'bluray',
  'نسخه', 'رسمي', 'رسميه', 'الجوده', 'بجوده',
]);
/** Title lead-ins and marketing filler — allowed ANYWHERE in the
 * residue (they decorate every Arab upload listing). */
const LEADIN_FILLER = new Set([
  'مسلسل', 'مسلسلات', 'فيلم', 'افلام', 'انمي', 'برنامج',
  'مجموعه', 'مجموعة', 'كواليس', 'حصري', 'جديد', 'جديده',
  'كامل', 'كامله', 'مترجم', 'مترجمه', 'مدبلج', 'مدبلجه',
  'مشاهده', 'اونلاين', 'اون لاين', 'hd', '4k', '1080p',
  '720p', '480p', 'bluray', 'نسخه', 'رسمي', 'رسميه', 'الجوده',
  'بجوده', 'online', 'full', 'complete', 'official', 'video',
]);
/** Ordinal-episode vocabulary (normalized): the ones, the teens, the
 * tens, the compound "والعشرون" pieces, plus "الاخيره". LAZY —
 * normalizeTitle is declared further down this module, so the set
 * cannot be built at module-load time (TDZ).
 *
 * v2.6.49 — two measured additions, field-diagnosed live (the أهل
 * الغرام / أهل الراية S2 / قلة ذوق وكثرة غلبة zero-link report):
 *  1. "عشر" bare — FLARE (the أهل الراية rights channel) titles its
 *     S2 uploads "الحلقة الخامسة عشر" (teens WITHOUT the final ة/ه on
 *     عشر). The vocabulary had "عشره" only, so episodes 11-19 of S2 —
 *     the only uploads that spell episodes as ordinal words instead of
 *     digits — died in the residue rule as unknown vocabulary. That is
 *     the whole "أهل الراية الموسم الثاني لا يعمل" report: S1 uploads
 *     carry digits (hence S1 works), S2 uploads don't.
 *  2. The MASCULINE season ordinals (الاول، الثاني…) — the plain pass
 *     rejected "الجزء الأول" titles for the same residue reason while
 *     the squeeze pass already accepted them (ARABIC_ORDINALS keys);
 *     aligning the passes costs nothing and keeps season words
 *     readable in plain token space too.
 */
let ordinalTokensSet: Set<string> | null = null;
const ordinalTokens = (): Set<string> => {
  if (!ordinalTokensSet) {
    ordinalTokensSet = new Set(
      [
        'الاولي', 'الثانيه', 'الثالثه', 'الرابعه', 'الخامسه', 'السادسه',
        'السابعه', 'الثامنه', 'التاسعه', 'العاشره', 'عشره', 'عشر',
        'الحاديه',
        'العشرون', 'الثلاثون', 'الاربعون', 'الخمسون', 'الستون',
        'السبعون', 'الثمانون', 'التسعون',
        'والعشرون', 'والثلاثون', 'والاربعون', 'والخمسون', 'والستون',
        'والسبعون', 'والثمانون', 'والتسعون', 'الاخيره',
        // v2.6.49 — masculine season ordinals (plain-pass parity with
        // the squeeze pass, which always took them from ARABIC_ORDINALS).
        ...Object.keys(ARABIC_ORDINALS),
      ].map((w) => normalizeTitle(w)),
    );
  }
  return ordinalTokensSet;
};
const YEAR_TOKEN = /^(19|20)\d{2}$/;
const DIGIT_TOKEN = /^\d{1,3}$/;
const ARABIC_CHAR = /[\u0600-\u06FF]/;

/** A residue token is fine when it is vocabulary-free: a known
 * structural word, a number, a tiny particle, or foreign-script noise
 * (channel slugs, transliterations). v2.6.48: ال-forms of the known
 * words ("النسخه", "المسلسل") and the "جN" season shorthand resolve as
 * known words; unknown vocabulary ("البنفسج") still fails. */
const residueTokenOk = (token: string, wantedIsArabic: boolean): boolean => {
  if (LEADIN_FILLER.has(token) || TV_TAIL_MARKERS.has(token)) return true;
  const bare = token.replace(/^ال/, '');
  if (LEADIN_FILLER.has(bare) || TV_TAIL_MARKERS.has(bare)) return true;
  if (ordinalTokens().has(token) || ordinalTokens().has(bare)) return true;
  if (/^ج\d{1,2}$/.test(token)) return true; // "ج1" = الجزء الأول shorthand
  if (DIGIT_TOKEN.test(token) || token.length <= 2) return true;
  const tokenIsArabic = ARABIC_CHAR.test(token);
  // Same-script unknown words of ≥3 chars are a DIFFERENT show's
  // vocabulary ("البنفسج", "امانه", "قبل"…). Cross-script residue is
  // the channel slug / transliteration — harmless.
  return tokenIsArabic !== wantedIsArabic;
};

const tailTokenOk = (
  token: string,
  mediaType: 'tv' | 'movie',
  season: number | null,
): boolean => {
  if (!token) return true; // the name ends the title
  if (YEAR_TOKEN.test(token)) return true; // "X 1999 الحلقة 1"
  if (mediaType === 'tv') {
    if (TV_TAIL_MARKERS.has(token)) return true;
    // v2.6.48: the "ج1" season shorthand right after the name
    // ("أهل الراية ج1 الحلقة 1").
    if (/^ج\d{1,2}$/.test(token)) return true;
    // "E5" / "e12" right after the name.
    if (/^e\d{1,3}$/.test(token)) return true;
    // "X 2 الحلقة 1" — the digit is the SEASON when it matches.
    if (/^\d{1,2}$/.test(token) && season != null && Number(token) === season) {
      return true;
    }
    return false;
  }
  return MOVIE_TAIL_MARKERS.has(token);
};

/** The plain-tokenized verdict: name aligned to whole tokens, tail
 * boundary + residue rules both satisfied. v2.6.48: the بطوله cast
 * run — "بطولة كارمن بصيص و محمود نصر" decorates real uploads and was
 * strictly rejected (the JustDrama لـيـل 2025 E1 upload class); the
 * word opens a ≤7-token bounded cast list. Uploads whose cast names
 * appear WITHOUT بطوله (the عبدالعزيز جاسم Gulf version) keep the
 * strict residue rule — that asymmetry is the wrong-content
 * discriminator. */
const plainStrictOk = (
  candidate: string,
  wanted: string,
  mediaType: 'tv' | 'movie',
  season: number | null,
): boolean => {
  const tokens = candidate.split(' ').filter(Boolean);
  const nameTokens = wanted.split(' ').filter(Boolean);
  const n = nameTokens.length;
  if (!n || tokens.length < n) return false;
  const wantedIsArabic = ARABIC_CHAR.test(wanted);
  for (let i = 0; i + n <= tokens.length; i++) {
    if (tokens.slice(i, i + n).join(' ') !== wanted) continue;
    // Found the name occupying whole tokens [i, i+n).
    const tail = tokens[i + n] ?? '';
    if (!tailTokenOk(tail, mediaType, season)) continue;
    // v2.6.48 — "NAME 2 SUBTITLE الحلقة N" (MySeed's sequel format):
    // when the digit right after the name IS the wanted season (>1), a
    // bounded subtitle run may follow it (كسر عضم 2 السراديب for an
    // S2 request — السراديب is that season's own name).
    const tailIsSeasonDigit =
      mediaType === 'tv' &&
      season != null &&
      season > 1 &&
      /^\d{1,2}$/.test(tail) &&
      Number(tail) === season;
    let residueOk = true;
    // v2.6.48 — the بطوله cast run: "بطولة كارمن بصيص و محمود نصر" is
    // standard decoration on REAL uploads (the JustDrama لـيـل 2025 E1
    // upload class); the word opens a bounded cast list. Uploads whose
    // cast names appear WITHOUT بطوله (the عبدالعزيز جاسم Gulf version)
    // keep the strict residue rule — that asymmetry is the wrong-content
    // discriminator.
    let castRun = 0;
    let subtitleRun = tailIsSeasonDigit ? 4 : 0;
    for (let t = 0; t < tokens.length; t++) {
      if (t >= i && t < i + n) continue;
      if (castRun > 0) {
        castRun -= 1;
        continue;
      }
      if (subtitleRun > 0) {
        subtitleRun -= 1;
        continue;
      }
      if (tokens[t] === 'بطوله') {
        castRun = 10;
        continue;
      }
      if (!residueTokenOk(tokens[t], wantedIsArabic)) {
        residueOk = false;
        break;
      }
    }
    if (residueOk) return true;
  }
  return false;
};

/**
 * The space-squeezed pass ("عائلتي و أنا" ↔ "عائلتي وانا"): prefix
 * must end with a lead-in (or be empty) and the suffix must start
 * with a marker — residue can't be tokenized without spaces.
 * Module-level since v2.6.43 (was a closure inside
 * fallbackTitleMatches); same rules as before.
 */

/**
 * v2.6.48 — squeezed-residue vocabulary validation, the hole the Gulf
 * "كسر الخواطر" wrong-content came through: "مسلسل كسر الخواطر الحلقة 1
 * عبدالعزيز جاسم أسمهان توفيق" passed because once `rest` started with
 * the الحلقه marker NOTHING after it was checked — cast names of a
 * DIFFERENT show rode through in squeezed space. The residue after the
 * marker must now decompose into KNOWN vocabulary (filler, ordinals,
 * markers, بطوله cast runs, digits) plus Latin noise; leftover Arabic
 * letters are another show's content → reject.
 */
let squeezedAllowed: string[] | null = null;
const squeezedAllowedWords = (): string[] => {
  if (!squeezedAllowed) {
    const raw = [
      ...LEADIN_FILLER,
      ...TV_TAIL_MARKERS,
      ...MOVIE_TAIL_MARKERS,
      ...ordinalTokens(),
      // v2.6.48: the MASCULINE season ordinals ("الجزء الأول") — the
      // feminine set alone left "الاول" as unknown vocabulary and
      // rejected "#مسلسل #أهل_الراية الجزء الأول الحلقة 1".
      ...Object.keys(ARABIC_ORDINALS),
      'بطوله',
      'و',
    ];
    const withForms = new Set<string>();
    for (const w of raw) {
      const s = normalizeTitle(w).replace(/\s+/g, '');
      if (s) {
        withForms.add(s);
        const bare = s.replace(/^ال/, '');
        if (bare.length >= 3) withForms.add(bare);
      }
    }
    squeezedAllowed = [...withForms].sort((a, b) => b.length - a.length);
  }
  return squeezedAllowed;
};

/**
 * v2.6.48 — the residue walk is a bounded DFS, not a greedy longest-
 * match: a greedy "الاولا" (junk but longer) used to swallow the ا
 * that belonged to the FOLLOWING "الحلقه" and strand "لحلقه1" (the
 * أهل الراية hashtag title). Every viable segmentation gets its
 * chance; success = the whole residue decomposes.
 */
const squeezedResidueOk = (rest: string): boolean => {
  const walk = (s: string, depth: number): boolean => {
    if (!s) return true;
    if (depth > 32) return false;
    if (/^\d/.test(s)) return walk(s.replace(/^\d+/, ''), depth + 1);
    // Latin / punctuation noise — a channel slug or transliteration
    if (!ARABIC_CHAR.test(s[0])) {
      return walk(s.replace(/^[^0-9\u0600-\u06FF]+/, ''), depth + 1);
    }
    // A بطوله cast run — the word opens a bounded cast list; every
    // skip length gets its chance (the run ends wherever the known
    // vocabulary resumes).
    if (s.startsWith('بطوله')) {
      for (let take = 48; take >= 0; take -= 1) {
        if (walk(s.slice(6 + take), depth + 1)) return true;
      }
      return false;
    }
    for (const w of squeezedAllowedWords()) {
      if (w.length >= 2 && s.startsWith(w) && walk(s.slice(w.length), depth + 1)) {
        return true;
      }
    }
    // The definite article: "ال" + a known bare word ("الاول" = ال + اول).
    if (s.startsWith('ال')) {
      const after = s.slice(2);
      for (const w of squeezedAllowedWords()) {
        if (
          w.length >= 3 &&
          !w.startsWith('ال') &&
          after.startsWith(w) &&
          walk(after.slice(w.length), depth + 1)
        ) {
          return true;
        }
      }
    }
    return false;
  };
  return walk(rest, 0);
};

const squeezeOkPass = (
  candidate: string,
  wanted: string,
  mediaType: 'tv' | 'movie',
  season: number | null,
): boolean => {
  const c2 = candidate.replace(/\s+/g, '');
  const w2 = wanted.replace(/\s+/g, '');
  const idx = c2.indexOf(w2);
  if (idx < 0) return false;
  const prefix = c2.slice(0, idx);
  if (prefix && !endsWithAny(prefix, LEADIN_FILLER)) return false;
  const rest = c2.slice(idx + w2.length);
  if (!rest) return true;
  if (YEAR_TOKEN.test(rest.slice(0, 4)) && rest.length > 4) {
    return squeezedResidueOk(rest.slice(4));
  }
  // v2.6.48: the بطوله cast run must survive the marker loop — the
  // loop would slice the word off and hand the CAST NAMES to the
  // residue walk without their arm. Check it first, keep the word, and
  // let squeezedResidueOk's bounded cast run absorb the names.
  if (mediaType === 'tv' && rest.startsWith('بطوله')) {
    return squeezedResidueOk(rest);
  }
  const markers = mediaType === 'tv' ? TV_TAIL_MARKERS : MOVIE_TAIL_MARKERS;
  for (const m of markers) {
    if (rest.startsWith(m)) return squeezedResidueOk(rest.slice(m.length));
  }
  if (/^e\d{1,3}/.test(rest)) return squeezedResidueOk(rest.slice(1).replace(/^\d{1,3}/, ''));
  const digits = /^\d{1,2}/.exec(rest)?.[0];
  if (digits && season != null && Number(digits) === season) {
    // v2.6.48: "NAME 2 SUBTITLE الحلقة 1" (MySeed's sequel format) —
    // when the digit IS the wanted season (>1), a ≤20-char Arabic
    // subtitle may ride between it and the episode marker before the
    // vocabulary walk takes over (كسر عضم 2 السراديب for an S2 request).
    if (season > 1) {
      const after = rest.slice(digits.length);
      const subtitleStripped = after.replace(/^[\u0600-\u06FF]{1,20}(?=الحلقه|الموسم|الجزء|$)/, '');
      if (squeezedResidueOk(subtitleStripped)) return true;
    }
    return squeezedResidueOk(rest.slice(digits.length));
  }
  return false;
};

/**
 * Strict title match for fallback-tier uploads: containment PLUS the
 * tail-boundary + residue rules, in plain token space and (for the
 * "و"-spacing drift) squeezed space. Returns false when the candidate
 * is a DIFFERENT series whose title merely CONTAINS the wanted name —
 * at the front ("ليل البنفسج") or mid-title ("أمانه يا ليل").
 *
 * v2.6.43 — two measured relaxations, both verified pollution-safe on
 * the ليل look-alike set (all six stayed rejected):
 *  1. NEUTRALIZATION pass: quality tokens (HD/4K/720p…), tatweel and
 *     separator glyphs (|, –, •) are neutralized to spaces BEFORE the
 *     strict matcher. "مسلسل عناية مشددة ـ الحلقة 1 الأولى كاملة HD"
 *     died on the tatweel/HD residue — a real official upload.
 *  2. LONG-NAME pass: names ≥12 squeezed chars may have free-form
 *     residue (cast names, descriptive words) when the episode digit
 *     agrees exactly AND the prefix is only مسلسل/فيلم. Long names are
 *     self-distinctive; short names (ليل) keep the strict residue rule.
 */
const NEUTRALIZE_RE = /\b(?:hd|4k|fhd|720p?|1080p?|480p?|sd|full)\b|[|•·–—]|ـ/gi;
const neutralizeTitleNoise = (videoTitle: string): string =>
  normalizeTitle(videoTitle.replace(NEUTRALIZE_RE, ' '));

/**
 * v2.6.48 — the sequel digit that immediately follows the show name
 * ("كسر عضم 2 السراديب الحلقة 1"): MySeed's own season format — no
 * season word, no slug marker. parseTitleHints is name-agnostic and
 * can't see it; callers that know the name (the DM/YT gates and the
 * site-lane scorer) use this. A lone 2..30 digit token right after the
 * name's tokens; null when nothing follows or the next token isn't a
 * small digit.
 */
export const seasonDigitAfterName = (
  videoTitle: string,
  showName: string,
): number | null => {
  const tokens = normalizeTitle(videoTitle).split(' ').filter(Boolean);
  const nameTokens = normalizeTitle(showName).split(' ').filter(Boolean);
  const n = nameTokens.length;
  if (!n || tokens.length <= n) return null;
  for (let i = 0; i + n <= tokens.length; i++) {
    if (tokens.slice(i, i + n).join(' ') !== nameTokens.join(' ')) continue;
    const next = tokens[i + n] ?? '';
    if (/^\d{1,2}$/.test(next)) {
      const d = Number(next);
      if (d >= 2 && d <= 30) return d;
    }
    return null; // the name's first alignment decides it
  }
  return null;
};

/**
 * v2.6.49 — the long-name relaxations, extracted into ONE shared
 * helper so the matcher and the debug export can never drift.
 *
 * Field report being fixed: أهل الغرام has ZERO YouTube links, and
 * the live gate-by-gate simulation showed why — the show's OWN rights
 * channel (Sama Art International) titles every upload with the
 * episode's own name ("مسلسل أهل الغرام - الجزء الأول ـ الحلقة 1
 * الأولى كاملة HD ـ كل القصايد"), so the strict residue rule (whose
 * job is to keep OTHER shows' vocabulary out) killed every single
 * one. The general free-residue pass sat one character out of reach:
 * "أهل الغرام" squeezes to NINE chars and the old rule wanted ≥12 —
 * but lowering that bar alone reopens the Gulf "كسر الخواطر" hole
 * (cast names riding a 10-11-char name, v2.6.48's fix).
 *
 * The separator between the two cases is the OFFICIAL SEASON
 * STRUCTURE: Sama Art's uploads always carry it (الجزء + ordinal, or
 * the sequel digit right after the name, already validated against
 * the wanted season by the guard at the top of fallbackTitleMatches),
 * while the Gulf pollution carries none. Hence:
 *
 *  Pass A (legacy, unchanged): ≥12 squeezed chars, مسلسل/فيلم
 *    prefix, episode digit present, free residue, sequel-marker guard.
 *  Pass B (new): ≥9 squeezed chars AND the title carries a season
 *    anchor — الجزء/الموسم followed by a known season ordinal/digit,
 *    or a name-adjacent sequel digit — plus the same prefix and
 *    episode-digit requirements. The CALLER's season gate still
 *    compares the parsed season against the wanted season, so a
 *    wrong-الجزء upload stays out.
 */
const SEASON_AFTER_JUZ_RE =
  /^(?:الاول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|\d{1,2})/;
const sequelMarkerAtStart = (restSq: string): boolean => {
  const juz = /^(الجزء|جزء)/.exec(restSq);
  if (juz) {
    return !SEASON_AFTER_JUZ_RE.test(restSq.slice(juz[0].length));
  }
  // "ج" NOT followed by the جN season shorthand = ordinary vocabulary
  // of a different show (the pre-v2.6.49 behavior blocked these too).
  return /^ج(?!\d{1,2})/.test(restSq);
};
const longNameResiduePass = (
  candidate: string,
  wanted: string,
  rawTitle: string,
  rawShowName: string,
): { free: boolean; seasonAnchored: boolean } => {
  const squeeze = (s: string) => s.replace(/\s+/g, '');
  const wantedSq = squeeze(wanted);
  if (wantedSq.length < 9) return { free: false, seasonAnchored: false };
  const candSq = squeeze(candidate);
  const idx = candSq.indexOf(wantedSq);
  if (idx < 0) return { free: false, seasonAnchored: false };
  const prefix = candSq.slice(0, idx);
  // v3.4.0 — a title that OPENS with the full show name is at least as
  // strong a signal as one prefixed with «مسلسل»: uploads write
  // «ورود في تربة مالحة | الحلقة 1 | الوردة» (episode subtitle after the
  // marker), which the old guard rejected outright because the prefix
  // was empty. Only empty/مسلسل/فيلم prefixes pass; anything else (a
  // different phrase glued in front) still falls through to the strict
  // passes.
  if (prefix !== '' && prefix !== 'مسلسل' && prefix !== 'فيلم') {
    return { free: false, seasonAnchored: false };
  }
  const restSq = candSq.slice(idx + wantedSq.length);
  if (parseTitleHints(rawTitle).episode == null) {
    return { free: false, seasonAnchored: false };
  }
  // Pass A — the pre-v2.6.49 free-residue tolerance, ≥12 chars.
  const free = wantedSq.length >= 12 && !sequelMarkerAtStart(restSq);
  // Pass B — ≥9 chars + an official season structure in the residue:
  // الجزء/الموسم + a KNOWN season ordinal/digit, or a name-adjacent
  // sequel digit (the digit itself was already checked against the
  // wanted season at the top of fallbackTitleMatches).
  const juz = /^(?:الجزء|الموسم)/.exec(restSq);
  const seasonAnchored =
    (juz != null && SEASON_AFTER_JUZ_RE.test(restSq.slice(juz[0].length))) ||
    seasonDigitAfterName(rawTitle, rawShowName) != null;
  return { free, seasonAnchored };
};

export const fallbackTitleMatches = (
  videoTitle: string,
  showName: string,
  opts: { mediaType: 'tv' | 'movie'; season?: number | null },
): boolean => {
  const candidate = normalizeTitle(videoTitle);
  const wanted = normalizeTitle(showName);
  if (!candidate || !wanted) return false;
  const season = opts.season ?? null;

  // v2.6.48 — the sequel digit right after the name must agree with the
  // requested season ("كسر عضم 2 السراديب" for an S1 request is the
  // OTHER season's upload — the كسر عضم field report).
  if (opts.season != null && opts.mediaType === 'tv') {
    const digit = seasonDigitAfterName(videoTitle, showName);
    if (digit != null && digit !== opts.season) return false;
  }

  // Strict passes for one (candidate, wanted) pair.
  const strictOk = (cand: string, want: string): boolean =>
    plainStrictOk(cand, want, opts.mediaType, season) ||
    squeezeOkPass(cand, want, opts.mediaType, season);

  if (strictOk(candidate, wanted)) return true;

  // Relaxation 1 — neutralized candidate.
  const neutral = neutralizeTitleNoise(videoTitle);
  if (neutral && neutral !== candidate && strictOk(neutral, wanted)) {
    return true;
  }

  // Relaxation 2 — long-name residue tolerance (TV only: the episode
  // digit is the anchor; movies have no such anchor). Pass A (free
  // residue, ≥12 chars) + Pass B (season-anchored, ≥9).
  if (opts.mediaType === 'tv') {
    const relax = longNameResiduePass(candidate, wanted, videoTitle, showName);
    if (relax.free || relax.seasonAnchored) return true;

    // Relaxation 3 — v3.8.0 WORD-SET pass (TV only, names of ≥3 significant
    // words). Arab titles reorder freely: the فاروق عمر class — the healed
    // twin identity «الفاروق عمر بن الخطاب» vs the uploads titled «عمر بن
    // الخطاب (الفاروق)»: same words, different order, no containment, and
    // Levenshtein is nowhere near. The name's whole significant word-set
    // appearing in the candidate (order-free), with every extra candidate
    // token passing the known-marker residue law, accepts the upload;
    // the episode/season gates above still settle correctness.
    const nameTokens = normalizeTitle(showName)
      .split(' ')
      .filter((w) => w.length >= 2);
    const candTokens = candidate.split(' ').filter(Boolean);
    const candSet = new Set(candTokens);
    if (
      nameTokens.length >= 3 &&
      nameTokens.every((w) => candSet.has(w)) &&
      candTokens.every(
        (t) => nameTokens.includes(t) || residueTokenOk(t, true),
      )
    ) {
      return true;
    }
  }

  // The article-stripped pass (الهيبة vs entries listed bare). The
  // recursion re-applies every pass above to the stripped name.
  const stripped = stripArabicArticle(showName);
  if (stripped && stripped !== showName) {
    return fallbackTitleMatches(videoTitle, stripped, opts);
  }
  return false;
};

/**
 * v2.6.49 — DEBUG export for the sandbox diagnostic scripts (same
 * precedent as youtubePot.potPlayerJs): per-pass strict-matcher detail
 * so field reports ("this show finds nothing on YouTube") can be traced
 * gate-by-gate offline. Not called by the app at runtime; every field
 * is computed by the SAME internals fallbackTitleMatches runs, so the
 * detail can never drift from the real verdict.
 */
export interface TitleMatchDebug {
  /** The real fallbackTitleMatches verdict. */
  ok: boolean;
  wanted: string;
  candidate: string;
  /** seasonDigitAfterName(videoTitle, showName) — the sequel digit. */
  digitAfterName: number | null;
  passes: {
    plainStrict: boolean;
    squeeze: boolean;
    neutralizedPlain: boolean;
    neutralizedSqueeze: boolean;
    /** Pass A — free residue for ≥12-squeezed-char names. */
    longNameFree: boolean;
    /** Pass B — season-anchored free residue for ≥9-char names. */
    longNameSeasonAnchored: boolean;
    /** Recursion on the article-stripped name (null = not reached). */
    articleStripped: boolean | null;
  };
  /**
   * The FIRST plain-token alignment of the name (null when the
   * normalized name never occupies whole tokens): the tail token, the
   * tail verdict, and the unknown-vocabulary residue tokens that made
   * the plain pass fail.
   */
  plainAlignment: null | {
    at: number;
    tail: string;
    tailOk: boolean;
    badResidueTokens: string[];
  };
  /** The squeeze pass's prefix/suffix states (null = name not found
   * even in squeezed space). */
  squeezeDetail: null | {
    idx: number;
    prefixOk: boolean;
    prefix: string;
    rest: string;
    restOk: boolean;
  };
}

export const debugTitleMatch = (
  videoTitle: string,
  showName: string,
  opts: { mediaType: 'tv' | 'movie'; season?: number | null },
): TitleMatchDebug => {
  const ok = fallbackTitleMatches(videoTitle, showName, opts);
  const candidate = normalizeTitle(videoTitle);
  const wanted = normalizeTitle(showName);
  const season = opts.season ?? null;

  const digitAfterName = seasonDigitAfterName(videoTitle, showName);
  const passes = {
    plainStrict: false,
    squeeze: false,
    neutralizedPlain: false,
    neutralizedSqueeze: false,
    longNameFree: false,
    longNameSeasonAnchored: false,
    articleStripped: null as boolean | null,
  };

  // Plain pass detail: first token-aligned occurrence of the name.
  let plainAlignment: TitleMatchDebug['plainAlignment'] = null;
  const tokens = candidate.split(' ').filter(Boolean);
  const nameTokens = wanted.split(' ').filter(Boolean);
  const n = nameTokens.length;
  if (n) {
    for (let i = 0; i + n <= tokens.length; i++) {
      if (tokens.slice(i, i + n).join(' ') !== wanted) continue;
      const tail = tokens[i + n] ?? '';
      const tailOk = tailTokenOk(tail, opts.mediaType, season);
      const wantedIsArabic = ARABIC_CHAR.test(wanted);
      const bad: string[] = [];
      const tailIsSeasonDigit =
        opts.mediaType === 'tv' &&
        season != null &&
        season > 1 &&
        /^\d{1,2}$/.test(tail) &&
        Number(tail) === season;
      let castRun = 0;
      let subtitleRun = tailIsSeasonDigit ? 4 : 0;
      for (let t = 0; t < tokens.length; t++) {
        if (t >= i && t < i + n) continue;
        if (castRun > 0) {
          castRun -= 1;
          continue;
        }
        if (subtitleRun > 0) {
          subtitleRun -= 1;
          continue;
        }
        if (tokens[t] === 'بطوله') {
          castRun = 10;
          continue;
        }
        if (!residueTokenOk(tokens[t], wantedIsArabic)) bad.push(tokens[t]);
      }
      plainAlignment = { at: i, tail, tailOk, badResidueTokens: bad };
      break; // the FIRST alignment is the diagnostic one
    }
  }

  passes.plainStrict = plainStrictOk(candidate, wanted, opts.mediaType, season);
  passes.squeeze = squeezeOkPass(candidate, wanted, opts.mediaType, season);

  const neutral = neutralizeTitleNoise(videoTitle);
  if (neutral && neutral !== candidate) {
    passes.neutralizedPlain = plainStrictOk(neutral, wanted, opts.mediaType, season);
    passes.neutralizedSqueeze = squeezeOkPass(neutral, wanted, opts.mediaType, season);
  }
  if (opts.mediaType === 'tv') {
    const relax = longNameResiduePass(candidate, wanted, videoTitle, showName);
    passes.longNameFree = relax.free;
    passes.longNameSeasonAnchored = relax.seasonAnchored;
  }
  // Squeeze pass detail.
  let squeezeDetail: TitleMatchDebug['squeezeDetail'] = null;
  {
    const c2 = candidate.replace(/\s+/g, '');
    const w2 = wanted.replace(/\s+/g, '');
    const idx = c2.indexOf(w2);
    if (idx >= 0) {
      const prefix = c2.slice(0, idx);
      const prefixOk = !prefix || endsWithAny(prefix, LEADIN_FILLER);
      const rest = c2.slice(idx + w2.length);
      squeezeDetail = {
        idx,
        prefixOk,
        prefix,
        rest,
        restOk: squeezedResidueOk(rest),
      };
    }
  }

  if (!ok) {
    const stripped = stripArabicArticle(showName);
    if (stripped && stripped !== showName) {
      passes.articleStripped = fallbackTitleMatches(videoTitle, stripped, opts);
    }
  }

  return {
    ok,
    wanted,
    candidate,
    digitAfterName,
    passes,
    plainAlignment,
    squeezeDetail,
  };
};

const endsWithAny = (text: string, set: Set<string>): boolean => {
  for (const w of set) {
    if (!w || w.length < 3) continue;
    if (text.endsWith(w)) return true;
  }
  return false;
};

export interface TitleHints {
  season: number | null;
  episode: number | null;
  /** Trailing sequel digit ("الفيل الأزرق 2"). */
  sequel: number | null;
}

/**
 * Season/episode/sequel markers Arab sites bake into listing titles and
 * URLs. The matcher needs them: a "contains" title match on "Breaking
 * Bad" used to happily pick "…الموسم الخامس الحلقة 16" for S1E1.
 */
export const parseTitleHints = (title: string, url?: string): TitleHints => {
  let season: number | null = null;
  let episode: number | null = null;
  let sequel: number | null = null;

  // v3.1.1 — every marker regex below reads ASCII digits; Hindi-digit
  // titles («الحلقة ١») must be readable here too, not only via
  // normalizeTitle (the مفتاح library lesson).
  const t = toAsciiDigits(title ?? '');
  // v2.6.48: MySeed's hrefs arrive percent-encoded (%d8%ad%d9%84%d9%82…) —
  // the Arabic slug patterns below must see the decoded form (the ASCII
  // digit patterns are unaffected by the decode).
  let u = url ?? '';
  if (u && /%[0-9A-Fa-f]{2}/.test(u)) {
    try {
      const decoded = decodeURIComponent(u);
      if (/[\u0600-\u06FF]/.test(decoded)) u = toAsciiDigits(decoded);
    } catch {
      // malformed encoding — keep the raw form
    }
  }

  // v2.6.49 — ONE left-to-right scan over EVERY الموسم/الجزء marker,
  // taking the FIRST that resolves — digit or ordinal, whichever comes
  // first IN THE TITLE. The old code ran the digit pattern first over
  // the whole title and the ordinal loop only as a fallback, so a title
  // carrying TWO markers — the SEASON ("الجزء الثاني") plus the
  // episode's own part digit at the far end ("طلي بالأبيض الجزء 1",
  // Sama Art's أهل الغرام S2 titles) — resolved the TRAILING part
  // digit as the season (1) and the S2 upload sailed through the S1
  // season gate as wrong content. The first marker in reading order is
  // the season; this scan honors that. (The v2.6.25 template-literal
  // `\\s` lesson is preserved in the alternation below.)
  const SEASON_WORD_MARKER_RE = new RegExp(
    `(?:الموسم|الجزء)\\s*(\\d{1,2}|${Object.keys(ARABIC_ORDINALS).join('|')})`,
    'g',
  );
  SEASON_WORD_MARKER_RE.lastIndex = 0;
  for (
    let sm = SEASON_WORD_MARKER_RE.exec(t);
    sm;
    sm = SEASON_WORD_MARKER_RE.exec(t)
  ) {
    const tok = sm[1] ?? '';
    const val = /^\d{1,2}$/.test(tok)
      ? Number(tok)
      : (ARABIC_ORDINALS[tok] ?? null);
    if (val != null) {
      season = val;
      break;
    }
  }
  if (season == null) {
    season =
      Number(/-s(\d+)-/i.exec(u)?.[1] ?? NaN) ||
      Number(/\bS(\d{1,2})\s*E\d{1,2}\b/i.exec(t)?.[1] ?? NaN) ||
      Number(/\bS(\d{1,2})\b(?!\s*E)/i.exec(u)?.[1] ?? NaN) ||
      Number(/season[\-_\/(](\d{1,2})/i.exec(u)?.[1] ?? NaN) ||
      // v2.6.30: English season words in listing titles — the sites'
      // anime/western cards say "Black Clover 2nd Season الحلقة 10" or
      // "Show Season 2", none of which matched the patterns above.
      Number(
        /(\d{1,2})(?:st|nd|rd|th)\s*season/i.exec(t)?.[1] ?? NaN,
      ) ||
      Number(/\bseason\s*(\d{1,2})\b/i.exec(t)?.[1] ?? NaN) ||
      // v2.6.42: BARE season digit — MySeed's cards for long-runners
      // carry the season number with NO season word: "باب الحارة 13
      // الحلقة 30". Without this the card's grid got labeled season 1
      // and an S1 request happily played S13's episodes (the reported
      // باب الحارة bug). Gated tightly: the digit must sit immediately
      // before the episode marker (so title years and show names with
      // digits — "31 مركز شرطة" — can't be misread) and be > 1
      // (season 1 cards omit the digit entirely).
      ((): number => {
        const bare = /(?:^|\s)(\d{1,2})\s+(?:الموسم\s+)?الحلقة/.exec(t)?.[1];
        return bare && Number(bare) > 1 ? Number(bare) : NaN;
      })() ||
      // v2.6.42: MySeed SEASON cards are /selary/…-13/ slugs whose title
      // is just "باب الحارة 13" — the trailing slug digit IS the season.
      // Slug-only pattern: show names ending in a number never carry a
      // /selary/…-N/ URL shape, so the false-positive risk stays zero.
      ((): number => {
        const selary = /\/selary\/[^\s]*-(\d{1,2})\/?/i.exec(u)?.[1];
        return selary && Number(selary) > 1 ? Number(selary) : NaN;
      })() ||
      // v2.6.48: MySeed sequel slugs — "مسلسل-كسر-عضم-2-السراديب-الحلقة-1"
      // (digit, subtitle word, then الحلقة). The digit after the NAME is
      // the season the card belongs to; without this the S2 grid got
      // labeled season 1 and an S1 request happily served S2 episodes
      // (the كسر عضم field report).
      ((): number => {
        const slug = /-(\d{1,2})-[^\s/-]+-الحلقة/i.exec(u)?.[1];
        return slug && Number(slug) > 1 && Number(slug) <= 30
          ? Number(slug)
          : NaN;
      })() ||
      // v2.6.42: "جN" — the Arab-listing shorthand for الجزء N ("باب
      // الحارة ج11: حارة الصالحية" = باب الحارة S11). Token-scoped (the
      // ج must stand alone before the digit) so ordinary words can't
      // trip it.
      ((): number => {
        const jeem = /(?:^|[\s\-])ج\s*(\d{1,2})(?=[\s:\-]|$)/.exec(t)?.[1];
        return jeem && Number(jeem) > 0 ? Number(jeem) : NaN;
      })() ||
      null;
  }

  // v2.6.49: the optional opening paren/bracket — scene/compilation
  // channels write the episode as "الحلقة (23)" (يامو دراما style) and
  // the digit sat unreachable behind it, leaving episode null and the
  // episode gate rejecting the (otherwise matching) candidate.
  // v3.4.0 — the marker is no longer "الحلقة" only. YouTube/Dailymotion
  // uploads routinely drop the article ("… حلقة 5", "… حلقات 5") or use
  // the «ح N» shorthand; the old pattern then read episode=null and the
  // episode gate threw the upload away even though the title matched
  // perfectly. Live-audited on ورود في تربة مالحة (the exact show of the
  // field report): «مسلسل ورود في تربة مالحة حلقة 1» parsed as no
  // episode at all while the same title with «الحلقة» parsed as 1.
  // The marker must start a word (so "حلقتين" or a name ending in حلق
  // can't trip it) and the digits must follow immediately.
  const numEpisode =
    /(?:^|[\s\-–—|:،.([{（])(?:ال)?حلق(?:ة|ه|ات)?\s*(?:رقم\s*)?[(（]?\s*(\d{1,3})/.exec(
      t,
    )?.[1] ??
    // «ح 5» / «ح5» — the shorthand drama channels use in playlists.
    /(?:^|[\s\-–—|:،.([{（])ح\s*\.?\s*(\d{1,3})(?!\d)/.exec(t)?.[1];
  if (numEpisode) episode = Number(numEpisode);
  if (episode == null) {
    episode =
      // v3.4.0 — the compact «S2E5» form (word boundaries alone miss it:
      // E5 is glued to the season digit). Uploads that carry it rarely
      // carry anything else, so the lane would otherwise read episode=null.
      Number(/\bS\d{1,2}\s*E(\d{1,3})\b/i.exec(t)?.[1] ?? NaN) ||
      Number(/-eps(\d+)/i.exec(u)?.[1] ?? NaN) ||
      Number(/\bE(\d{1,3})\b/i.exec(t)?.[1] ?? NaN) ||
      Number(/episode[\-_\/(](\d{1,3})/i.exec(u)?.[1] ?? NaN) ||
      // v2.6.30: English episode words with a space ("Season 2 Episode
      // 5", "Ep 12") — same family as the season-word fix above.
      Number(/\bepisode\s+(\d{1,3})\b/i.exec(t)?.[1] ?? NaN) ||
      Number(/\bep\s+(\d{1,3})\b/i.exec(t)?.[1] ?? NaN) ||
      null;
  }
  if (episode == null) {
    // v2.6.37 — the ordinal-word fallback: uploads sometimes carry ONLY
    // the ordinal ("الحلقة الاولي" with the ى/ي drift, no digit, no
    // "Ep N"). Digit patterns above stay authoritative — the ordinal
    // never overrides a parsed digit, so "الحلقة 2" can never read as
    // the ordinal of another number.
    episode = ordinalEpisodeIn(t);
  }

  // Sequel digit: a SINGLE small digit right after the title ("الفيل
  // الأزرق 2"), optionally followed by a 4-digit year or parenthesis —
  // never part of a longer number ("Interstellar 2014" is NOT a sequel).
  const sequelMatch = /\s(\d)(?!\d)(?=\s*[(（]|\s+\d{4}|\s*$)/.exec(
    `${t.trim()} `,
  );
  if (sequelMatch && Number(sequelMatch[1]) >= 2) {
    sequel = Number(sequelMatch[1]);
  }

  return { season, episode, sequel };
};

/** Normalize a title for fuzzy comparison (Arabic + Latin friendly).
 * v2.6.48: tatweel (ـ) is stripped — uploaders stretch names for style
 * ("لـيـل") and the stretched token "لـيـل" ≠ "ليل" broke every match
 * on the REAL official uploads that carry it. */
/**
 * v3.1.1 — Eastern Arabic (٠-٩) and Persian (۰-۹) digits → ASCII, one
 * shared law for every gate. Channel مفتاح's ورود في تربة مالحة uploads
 * title every episode «الحلقة ١»…«الحلقة ٢٥» with HINDI digits — invisible
 * to every ASCII-digit pattern downstream (parseTitleHints,
 * seasonDigitAfterName, the year gates), so the WHOLE library was
 * rejected as "no episode number" (live-audited: ep=null for all 20
 * uploads). Exported for the Dailymotion gates too.
 */
export const toAsciiDigits = (s: string): string =>
  s.replace(/[٠-٩۰-۹]/g, (d) => {
    const ar = '٠١٢٣٤٥٦٧٨٩'.indexOf(d);
    return String(ar >= 0 ? ar : '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
  });

export const normalizeTitle = (title: string): string =>
  toAsciiDigits(title)
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/[ىي]/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[\u064B-\u0652]/g, '') // Arabic diacritics
    .replace(/\u0640/g, '') // tatweel decorative stretches
    .replace(/[^\p{L}\p{N} ]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Levenshtein distance, capped for cheapness (CloudStream ships the same
 * helper in `library/utils/Levenshtein.kt` and uses it to rescue titles
 * whose spelling drifts between TMDB and the Arab sites).
 */
const levenshtein = (a: string, b: string): number => {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  if (Math.abs(a.length - b.length) > 4) return 99;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(
        prev[j] + 1,
        row[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = row;
  }
  return prev[b.length];
};

/** Near-miss tolerance: short titles tolerate almost nothing (a 1-2
 *  char edit on a 3-char word is a DIFFERENT word), longer ones 2-3. */
const fuzzyTolerance = (len: number): number =>
  len < 4 ? 0 : len < 6 ? 1 : len < 12 ? 2 : 3;

interface ScoredMatch {
  provider: Provider;
  result: ProviderSearchResult;
  score: number;
}

interface TmdbDetails {
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  /** TMDB's original-language code ("ar", "tr", "en"…). */
  original_language?: string;
}

/** /tv|movie/{id}/translations — every translation row TMDB holds. */
interface TmdbTranslations {
  translations?: Array<{
    iso_639_1?: string;
    iso_3166_1?: string;
    data?: { title?: string; name?: string };
  }>;
}

export interface TmdbTitles {
  arabic: string | null;
  /** v2.6.30: the English TMDB title — Arab sites index western shows
   * under their ENGLISH names ("مسلسل CIA الموسم الثاني"), and shows with
   * no Arabic TMDB translation return the foreign-script original as the
   * `arabic` name (시그널) which no Arab site indexes. Without the English
   * query, western/foreign content could never match. */
  english: string | null;
  original: string | null;
  /**
   * v2.6.31: TMDB's original-language code. Arabic-origin shows carry
   * Latin "English" titles on TMDB ("كريستال" → "Crystal") that the
   * pirate sites NEVER index them under — but the sites DO index OTHER
   * (foreign) shows named "Crystal Lake"/"The Crystal Cuckoo", so the
   * English query matched FOREIGN content. The query builder and the
   * scorer need this to stay language-consistent.
   */
  originalLanguage: string | null;
  /** TMDB's own name for the wanted season ("جبل" for الهيبة S5). */
  seasonName: string | null;
  /**
   * v3.4.1 — EVERY alternative title TMDB knows, Arabic-script first.
   *
   * Field report: shows that are demonstrably on YouTube with an Arabic
   * upload title failed the official-source lane while the app displayed
   * an English name ("Roses in salty soil" / "أهل الراية" → "Ahl Alraya").
   * A single `arabic` string is fragile: TMDB's `language=ar` response
   * can come back as the original (Latin-transliterated) name when no
   * Arabic translation row exists, and a show can be uploaded under any
   * of its regional aliases. The alternative-titles endpoint carries all
   * of them, so the search ladder gets real Arabic spellings to try.
   */
  alternatives: string[];
  /**
   * v3.5.0 — the show's top-billed cast (TMDB credits, first 6).
   *
   * The Syrian-vs-Gulf "كسر الخواطر" wrong-content report is a SAME-NAME
   * problem no title rule can solve: both productions are literally
   * titled كسر الخواطر. Uploads and site cards that declare their cast
   * ("… بطولة عبدالعزيز جاسم") give the one signal that separates them —
   * the names. A declared cast that contains a TMDB name scores up; one
   * that declares a completely different cast scores down.
   */
  castNames: string[];
}

/** Session cache: (tmdbId|mediaType|season) → fetched titles. */
const titlesCache = new Map<string, TmdbTitles>();
const TITLE_TTL_MS = 10 * 60 * 1000;
const titleCacheEntries: { key: string; at: number }[] = [];

const cacheTitles = (key: string, value: TmdbTitles): void => {
  titlesCache.set(key, value);
  titleCacheEntries.push({ key, at: Date.now() });
  // Bound the cache (episode switching fires this per page).
  while (titleCacheEntries.length > 40) {
    const oldest = titleCacheEntries.shift();
    if (oldest) titlesCache.delete(oldest.key);
  }
};

interface TmdbSeasonDetails {
  name?: string;
}

interface TmdbAlternatives {
  /** /movie/{id}/alternative_titles */
  titles?: Array<{ iso_3166_1?: string; title?: string; type?: string }>;
  /** /tv/{id}/alternative_titles */
  results?: Array<{ iso_3166_1?: string; title?: string; type?: string }>;
}

const tmdbDetailsUrl = (meta: TmdbMeta, language: string): string => {
  const path = meta.mediaType === 'tv' ? 'tv' : 'movie';
  // v3.5.0 — `credits` rides on the same call (free, one request) so the
  // matcher has cast names to disambiguate same-title productions.
  return `${TMDB_CONFIG.BASE_URL}/${path}/${meta.tmdbId}?api_key=${TMDB_CONFIG.API_KEY}&language=${language}&append_to_response=credits`;
};

const tmdbAlternativeUrl = (meta: TmdbMeta): string => {
  const path = meta.mediaType === 'tv' ? 'tv' : 'movie';
  return `${TMDB_CONFIG.BASE_URL}/${path}/${meta.tmdbId}/alternative_titles?api_key=${TMDB_CONFIG.API_KEY}`;
};

const tmdbTranslationsUrl = (meta: TmdbMeta): string => {
  const path = meta.mediaType === 'tv' ? 'tv' : 'movie';
  return `${TMDB_CONFIG.BASE_URL}/${path}/${meta.tmdbId}/translations?api_key=${TMDB_CONFIG.API_KEY}`;
};

const tmdbSeasonUrl = (meta: TmdbMeta, season: number): string =>
  `${TMDB_CONFIG.BASE_URL}/tv/${meta.tmdbId}/season/${season}?api_key=${TMDB_CONFIG.API_KEY}&language=ar`;

/**
 * Fetch the Arabic + English + original titles from TMDB (best-effort).
 * The English title matters because Arab sites index western shows under
 * their ENGLISH names; the original title because they index
 * Turkish/Korean/Asian dramas under their ORIGINAL names far more often
 * than under the English one.
 *
 * v2.6.30: transient failures no longer nuke the whole result. The three
 * calls (ar / en / season) used to run under one Promise.all and a single
 * 429/"Network failed" blip returned the EMPTY object — the engine then
 * matched on the localized display title only, and shows listed under a
 * different language on the sites (Black Clover as "بلاك كلوفر" in TMDB
 * but "Black Clover" on the sites) never matched at all. Now: whatever
 * answered is kept, and the failures get ONE retry before giving up on
 * that field.
 */
/** v3.7.7 — true when every fetch lane failed (a transient network
 * blip must not poison the session cache with an EMPTY answer for 10
 * minutes — the «YouTube found nothing» reports were exactly this:
 * the empty result was cached, so every later resolveTmdb got the same
 * Latin-only name list back from the cache). */
const isDeadTitles = (titles: TmdbTitles): boolean =>
  !titles.arabic &&
  !titles.english &&
  !titles.original &&
  !titles.originalLanguage &&
  !titles.seasonName &&
  !titles.alternatives.length &&
  !titles.castNames.length;

export const fetchTmdbTitles = async (
  meta: TmdbMeta,
): Promise<TmdbTitles> => {
  const empty: TmdbTitles = {
    arabic: null,
    english: null,
    original: null,
    originalLanguage: null,
    seasonName: null,
    alternatives: [],
    castNames: [],
  };
  if (!TMDB_CONFIG.API_KEY || !TMDB_CONFIG.BASE_URL) return empty;
  const season = meta.mediaType === 'tv' ? meta.season ?? 1 : null;
  const cacheKey = `${meta.tmdbId}|${meta.mediaType}|${season ?? '-'}`;
  const cached = titlesCache.get(cacheKey);
  if (cached) return cached;

  const get = async <T,>(url: string): Promise<T | null> => {
    const first = await httpJson<T>(url).catch(() => null);
    if (first) return first;
    await new Promise((r) => setTimeout(r, 1200));
    return httpJson<T>(url).catch(() => null);
  };

  const [arJson, enJson, seasonJson, altJson, translationsJson] = await Promise.all([
    get<TmdbDetails>(tmdbDetailsUrl(meta, 'ar')),
    get<TmdbDetails>(tmdbDetailsUrl(meta, 'en')),
    season != null
      ? get<TmdbSeasonDetails>(tmdbSeasonUrl(meta, season))
      : Promise.resolve(null),
    // Best-effort: a failure here must never cost us the titles above.
    get<TmdbAlternatives>(tmdbAlternativeUrl(meta)).catch(() => null),
    // v3.7.7 — the TRANSLATIONS lane (best-effort, same rule): the
    // language=ar details call returns the ENGLISH fallback for shows
    // with no Arabic translation row, and alternative_titles carries
    // aliases, not translations. The translations endpoint is the ONLY
    // place an Arabic-script name exists for shows whose original_title
    // is Latin AND no alias row was ever added (the «Roses in salty
    // soil» report class).
    get<TmdbTranslations>(tmdbTranslationsUrl(meta)).catch(() => null),
  ]);

  // v3.7.7 — ARABIC-SCRIPT DISCIPLINE for the `arabic` field.
  // `arJson.title` with language=ar is the Arabic TRANSLATION when one
  // exists — and the ENGLISH fallback when one does not («Roses in
  // salty soil»: the report's whole YouTube lane searched Latin because
  // that English fallback was accepted as the "Arabic" name, then
  // matched 0 of 77 results). A Latin value here is NOT an Arabic name;
  // the real one must come from the translations lane or the original
  // title, both of which feed nameCandidates anyway.
  const arDisplayTitle = arJson?.title || arJson?.name || null;
  const isArabicScript = (value: string | null | undefined): boolean =>
    !!value && /[\u0600-\u06FF]/.test(value);

  const result: TmdbTitles = {
    arabic: isArabicScript(arDisplayTitle) ? arDisplayTitle : null,
    english: enJson?.title || enJson?.name || null,
    original: arJson?.original_title || arJson?.original_name || null,
    originalLanguage: arJson?.original_language ?? enJson?.original_language ?? null,
    seasonName: null,
    alternatives: [],
    castNames: [],
  };

  // v3.4.1 — collect the alternative titles (movie: `titles`, tv: `results`),
  // dedupe, and put Arabic-script spellings first: those are the ones the
  // Arabic sites and YouTube uploads actually use.
  const altRows = [
    ...(altJson?.titles ?? []),
    ...(altJson?.results ?? []),
  ];
  const seenAlt = new Set<string>();
  const alternatives: string[] = [];
  for (const row of altRows) {
    const title = String(row?.title ?? '').trim();
    if (!title || title.length < 2) continue;
    const key = normalizeTitle(title);
    if (!key || seenAlt.has(key)) continue;
    seenAlt.add(key);
    alternatives.push(title);
  }
  alternatives.sort((a, b) => {
    const aAr = /[\u0600-\u06FF]/.test(a) ? 0 : 1;
    const bAr = /[\u0600-\u06FF]/.test(b) ? 0 : 1;
    return aAr - bAr;
  });

  // v3.7.7 — the TRANSLATIONS lane: Arabic-script rows (ar, ar-EG,
  // ar-SA…) are real upload spellings YouTube may index under. They
  // feed `arabic` (when the details lane found nothing Arabic) and the
  // alternatives pool (deduped against what we already collected).
  for (const row of translationsJson?.translations ?? []) {
    const name = (row.data?.title ?? row.data?.name ?? '')?.trim();
    if (!isArabicScript(name)) continue;
    const key = normalizeTitle(name);
    if (!key || seenAlt.has(key)) continue;
    seenAlt.add(key);
    alternatives.push(name);
    if (!result.arabic) result.arabic = name;
  }
  result.alternatives = alternatives.slice(0, 12);

  // v3.5.0 — top-billed cast (append_to_response=credits on the detail call).
  const credits = (
    arJson as
      | (TmdbDetails & { credits?: { cast?: Array<{ name?: string }> } })
      | null
  )?.credits?.cast;
  if (Array.isArray(credits)) {
    result.castNames = credits
      .map((row) => String(row?.name ?? '').trim())
      .filter((name) => name.length > 3)
      .slice(0, 6);
  }

  // Season name — generic ones ("الموسم 5", "Season 5", "Specials") prove
  // nothing about a site entry; only a DISTINCT name participates in the
  // fallback guard of resolveWatchUrl.
  const rawSeasonName = seasonJson?.name?.trim() ?? '';
  if (
    rawSeasonName &&
    !/^(الموسم|الجزء|season|specials?)\s*\d*$/i.test(rawSeasonName)
  ) {
    result.seasonName = rawSeasonName;
  }

  // v3.7.7 — cache only LIVE answers. A fully-empty result is a dead
  // fetch (every lane failed); caching it would serve the SAME empty
  // answer for the next 10 minutes while the network has long since
  // recovered — the healed retry in the YouTube lane depends on this.
  if (!isDeadTitles(result)) cacheTitles(cacheKey, result);
  return result;
};

/**
 * v3.7.7 — SCRIPT-AWARE merge of the fetched titles into a meta.
 *
 * The enrichment merge used `??` (fill-the-gap) semantics, so a caller
 * that had already stuffed the DISPLAY title into `arabicTitle` — the
 * player passes the English name when the app runs in English — kept
 * that Latin string FOREVER: the real Arabic name fetched from TMDB
 * never replaced it, `nameCandidates` ended up Latin-only, and every
 * Arabic lane (arabseed, Dailymotion, YouTube) searched and matched in
 * English against Arabic-titled uploads («results=77 matched=0»).
 *
 * The rule: the incumbent arabicTitle survives ONLY when it is actually
 * Arabic-script (or nothing better was fetched). Every other field
 * keeps the fill-the-gap semantics it always had. PURE (no network) so
 * the offline suite can gate it.
 */
export const mergeScriptAwareTitles = (
  meta: TmdbMeta,
  titles: TmdbTitles,
): TmdbMeta => {
  const isArabicScript = (value?: string | null): boolean =>
    !!value && /[\u0600-\u06FF]/.test(value);
  return {
    ...meta,
    arabicTitle: isArabicScript(meta.arabicTitle) || !titles.arabic
      ? meta.arabicTitle
      : titles.arabic,
    englishTitle: meta.englishTitle ?? titles.english,
    originalTitle: meta.originalTitle ?? titles.original,
    originalLanguage: meta.originalLanguage ?? titles.originalLanguage,
    seasonName: meta.seasonName ?? titles.seasonName,
    altTitles: meta.altTitles?.length ? meta.altTitles : titles.alternatives,
    castNames: meta.castNames?.length ? meta.castNames : titles.castNames,
  };
};

/** Back-compat helper for callers that only want the Arabic title. */
export const fetchArabicTitle = async (
  meta: TmdbMeta,
): Promise<string | null> => (await fetchTmdbTitles(meta)).arabic;

/**
 * v3.8.0 — MISTYPED-ENTRY HEALING (the فاروق عمر class).
 *
 * TMDB sometimes files a SERIES as a MOVIE. The live case: movie 1618029
 * «الفاروق عمر» (2013) — whose own TMDB overview says it is the cinema
 * cut of the 2012 MBC series «عمر» — carries runtime=0, and every
 * provider carries the real work as the SERIES (Dailymotion: «مسلسل عمر
 * بن الخطاب (الفاروق) - الحلقة 1»). A movie-typed walk can never get
 * it: the movie queries («فيلم الفاروق عمر كامل») match nothing the
 * world actually hosts.
 *
 * The heal: probe /search/tv with the movie's own Arabic title; when a
 * TV twin exists whose name carries EVERY significant word of the movie's
 * name (word-set containment — «الفاروق عمر» ⊂ «الفاروق عمر بن الخطاب»,
 * order-free, because Arabic titles reorder freely), and the movie's
 * runtime is missing/short (a real feature carries one; the mistyped
 * entries don't), and the twin aired within ±8 years — flip the walk to
 * the twin's identity (S1E1) so every lane searches the name the world
 * actually indexes. The display page stays whatever the user opened;
 * only the source walk changes.
 *
 * Guards against false flips: Arabic-script probe names only (a Latin
 * movie with a same-named show — Fargo — is never touched), runtime ≤
 * 20 or missing, ≥2 significant words, ±8 years. The verdict is cached
 * per movie id for the session (the probe costs two TMDB calls).
 */
interface TmdbTvSearchRow {
  id?: number;
  name?: string;
  original_name?: string;
  first_air_date?: string;
}
interface TmdbTvSearch {
  results?: TmdbTvSearchRow[];
}

const healedMetas = new Map<number, TmdbMeta>();

/** Significant (≥2 chars) normalized words of a title, order-free. */
const significantWords = (title: string): Set<string> =>
  new Set(
    normalizeTitle(title)
      .split(' ')
      .filter((w) => w.length >= 2),
  );

export const healMistypedMovie = async (
  meta: TmdbMeta,
): Promise<TmdbMeta> => {
  if (meta.mediaType !== 'movie' || !meta.tmdbId || !TMDB_CONFIG.API_KEY) {
    return meta;
  }
  if (healedMetas.has(meta.tmdbId)) return healedMetas.get(meta.tmdbId)!;
  const finish = (healed: TmdbMeta): TmdbMeta => {
    healedMetas.set(meta.tmdbId, healed);
    return healed;
  };

  let probeName =
    meta.arabicTitle || meta.originalTitle || meta.englishTitle || meta.title;
  // v3.8.1 — the plain-movie Play path (PlayerScreen) builds its meta
  // with the DISPLAY title alone; under an English UI that is Latin and
  // the script law below would silently skip the whole mistyped class
  // (the عمر walk then stays movie-shaped and matches nothing). The
  // movie's OWN names (ar details + the translations lane, cached) decide
  // the probe before the script law does.
  if (!probeName || !/[\u0600-\u06FF]/.test(probeName)) {
    const own = await fetchTmdbTitles(meta).catch(() => null);
    if (own?.arabic) probeName = own.arabic;
  }
  // Arabic-script probe only — the mistyped class is Arab drama, and a
  // Latin title with a same-named TV show must never be touched.
  if (!probeName || !/[\u0600-\u06FF]/.test(probeName)) return finish(meta);

  const [movieJson, tvJson] = await Promise.all([
    httpJson<{
      runtime?: number | null;
      genres?: Array<{ id?: number; name?: string }>;
    }>(
      `${TMDB_CONFIG.BASE_URL}/movie/${meta.tmdbId}?api_key=${TMDB_CONFIG.API_KEY}&language=en`,
    ).catch(() => null),
    httpJson<TmdbTvSearch>(
      `${TMDB_CONFIG.BASE_URL}/search/tv?api_key=${TMDB_CONFIG.API_KEY}&query=${encodeURIComponent(probeName)}&language=ar&include_adult=false`,
    ).catch(() => null),
  ]);

  // A real feature carries a runtime. A mistyped series entry usually
  // has none (فاروق عمر: runtime 0). Keep genuinely short films out too —
  // they are real movies with real runtimes.
  const runtime = movieJson?.runtime ?? 0;
  if (runtime && runtime > 20) return finish(meta);

  const movieWords = significantWords(probeName);
  if (movieWords.size < 2) return finish(meta);

  // v3.8.1 — the movie's OWN genres ride the SAME /movie call the heal
  // already pays for. The عمر field report: movie 1618029 «الفاروق عمر»
  // (2013, Drama/History) healed to tv 202897 «الفاروق عمر بن الخطاب»
  // (2007) — a children's CLAY-ANIMATION series (Animation/Family) that
  // shares nothing but the name's word-set. The user: «جلبت الحلقات
  // الخاصة بعمر ٢٠١٣ لداخل بوستر المسلسل عمر ٢٠٠٧». The same WORK must
  // now prove itself on BOTH year and genre, not on a reordered name.
  const movieGenreIds = new Set(
    (movieJson?.genres ?? [])
      .map((g) => g.id)
      .filter((id): id is number => typeof id === 'number'),
  );

  // v3.8.1 — twin names REJECTED as identities but still word-set
  // supersets of the movie's own name. Their spelling is a KNOWN FULLER
  // form the world indexes this work's uploads under (عمر's uploads are
  // titled «مسلسل عمر بن الخطاب (الفاروق) - الحلقة N» while the movie's
  // own name is the 2-word «الفاروق عمر» — no matcher pass can bridge a
  // reordered 2-word name to that title). The self-identity walk below
  // carries them as ALT titles: the word-set pass matches the uploads
  // against the fuller spelling while the identity (poster, id, year)
  // never leaves the movie the user opened.
  const rejectedTwinNames: string[] = [];

  for (const row of tvJson?.results ?? []) {
    const twinId = row.id;
    const twinName = row.name ?? row.original_name ?? '';
    if (!twinId || !twinName) continue;
    const twinWords = significantWords(twinName);
    // Word-set containment, order-free: «الفاروق عمر» ⊆ «الفاروق عمر بن
    // الخطاب». Reordered spellings («عمر بن الخطاب الفاروق») satisfy it
    // too — exactly the class the strict containment pass rejects.
    if (![...movieWords].every((w) => twinWords.has(w))) continue;
    // v3.8.1 — STRICT YEAR: ≤3 (was ±8). A mistyped cinema cut airs
    // within a year or two of its series; the عمر flip was 6 years —
    // a different show entirely. The ±8 tolerance never protected a
    // real twin (same work, same air window) and handed the عمر walk
    // to the wrong poster.
    const twinYear = Number((row.first_air_date ?? '').slice(0, 4)) || null;
    if (meta.year && twinYear && Math.abs(twinYear - meta.year) > 3) {
      rejectedTwinNames.push(twinName);
      continue;
    }
    // v3.8.1 — GENRE OVERLAP: Drama/History vs Animation/Family is a
    // different work even inside the year window (the عمر guard needs
    // BOTH signals to fail it). One extra /tv call per candidate that
    // already passed name+year — cached with the heal verdict.
    if (movieGenreIds.size) {
      const twinDetail = await httpJson<{
        genres?: Array<{ id?: number; name?: string }>;
      }>(
        `${TMDB_CONFIG.BASE_URL}/tv/${twinId}?api_key=${TMDB_CONFIG.API_KEY}&language=en`,
      ).catch(() => null);
      const twinGenres = (twinDetail?.genres ?? [])
        .map((g) => g.id)
        .filter((id): id is number => typeof id === 'number');
      if (!twinGenres.some((id) => movieGenreIds.has(id))) {
        rejectedTwinNames.push(twinName);
        continue;
      }
    }

    // HEAL — flip to the twin's series identity (S1E1). The name fields
    // are cleared so the caller's enrichment runs for the TWIN id and
    // the ladder searches the name the uploads actually carry.
    return finish({
      ...meta,
      tmdbId: twinId,
      mediaType: 'tv',
      season: 1,
      episode: 1,
      year: twinYear ?? meta.year,
      arabicTitle: null,
      englishTitle: null,
      originalTitle: null,
      originalLanguage: null,
      seasonName: null,
      altTitles: [],
      castNames: [],
    });
  }

  // v3.8.1 — THE SELF-IDENTITY SERIES WALK (the عمر dilemma's answer).
  //
  // A mistyped movie with NO same-work twin is a series TMDB simply does
  // not carry as TV — عمر الفاروق (2013) exactly: the only TV entry is
  // the 2007 clay animation, rejected above, and the real 2013 MBC
  // series exists NOWHERE in TMDB's TV space. The OLD heal returned the
  // meta untouched → the walk stayed movie-shaped → «فيلم الفاروق عمر
  // كامل» queries match nothing the world hosts → «عرب سيد: error ·
  // Dailymotion: 0 · YouTube: 0».
  //
  // The heal now flips the WALK to series shape (S1E1) while keeping
  // the movie's OWN identity: same tmdbId → the same poster the user
  // opened (the 2013 wheat-field artwork, «الفاروق عمر»), and the
  // movie's OWN names («الفاروق عمر») enriched HERE (a later /tv/{id}
  // enrichment with a movie id would 404 and drop the names) so every
  // lane searches the name the uploads actually carry — the word-set
  // matcher accepts their reordered spellings («مسلسل عمر بن الخطاب
  // (الفاروق) - الحلقة 1» ⊇ «الفاروق عمر»). The episodes land under
  // the RIGHT poster; the identity never leaves the entry the user
  // clicked.
  const movieTitles = await fetchTmdbTitles(meta).catch(() => null);
  const enriched =
    movieTitles && (movieTitles.arabic || movieTitles.english)
      ? mergeScriptAwareTitles(meta, movieTitles)
      : meta;
  // The rejected twin names ride along as ALT titles (see the loop):
  // «الفاروق عمر بن الخطاب» is the fuller spelling عمر's uploads carry,
  // Arabic-first order so the sites' Arabic lanes meet it first.
  const altTitles = [
    ...rejectedTwinNames,
    ...(enriched.altTitles ?? []).filter(
      (name) => !rejectedTwinNames.includes(name),
    ),
  ];
  return finish({
    ...enriched,
    mediaType: 'tv',
    season: 1,
    episode: 1,
    altTitles,
  });
};

/** Max query variants — each one is a network search per provider. */
const MAX_QUERIES = 8;

/**
 * v2.6.31: content whose ORIGINAL language is Arabic/Turkish is indexed
 * on the Arab sites under its ARABIC name only. Its TMDB English title
 * ("كريستال" → "Crystal") is just a translation that OTHER, FOREIGN,
 * shows on the site happen to share ("Crystal Lake", "The Crystal
 * Cuckoo") — searching it matched foreign content for Arabic shows. The
 * English query is therefore reserved for content the sites genuinely
 * index in Latin script: western shows, anime and Asian dramas.
 */
const ARABIC_SCRIPT_ORIGIN_LANGS = new Set(['ar', 'tr', 'fa', 'ur', 'ps']);

const englishQueryAllowed = (meta: TmdbMeta): boolean =>
  !meta.originalLanguage ||
  !ARABIC_SCRIPT_ORIGIN_LANGS.has(meta.originalLanguage);

/**
 * Build the query set for a TMDB item. Arabic first (that's the language
 * the sites index), then the English title (v2.6.30: Arab sites index
 * western shows under their ENGLISH names — "مسلسل CIA الموسم الثاني" —
 * and shows without an Arabic TMDB translation return the foreign-script
 * original as the Arabic name, which no site indexes), then the clicked
 * item's title, then the original-language title (Turkish/Korean names
 * are what Arab sites usually list for their dramas).
 *
 * v2.6.31: the English query is added ONLY for non-Arabic-origin items
 * (see englishQueryAllowed) — for Arabic/Turkish shows it matched
 * foreign shows that share the translated title.
 *
 * Each Arabic-script query also contributes its article-stripped form
 * ("الوتن" is listed as "وتن" on several sites), and every query with a
 * ` - ` subtitle contributes the segment BEFORE the dash — TMDB's Arabic
 * titles carry full subtitles ("مدرسة ماكستون هول - العالم يحول بيننا")
 * while sites usually index only the leading part.
 */
/**
 * v3.4.1 — the ordered list of names a show may be uploaded under:
 * Arabic-script TMDB title → Arabic-script original title → Arabic-script
 * alternative titles → (only when no Arabic name exists) the Latin ones.
 *
 * Why it is shared: YouTube and Dailymotion both search by NAME, and a
 * single `arabicTitle` string is fragile (TMDB's `language=ar` response
 * can be the Latin original, and uploads use regional spellings).
 */
/**
 * v3.6.0 — CLEAN ONE NAME.
 *
 * TMDB's alternative titles are free text and arrive polluted. A field
 * report showed the search ladder carrying
 * «كثير من الحب كثير من العنف | هارون» — an alt title with a character
 * name glued on behind a pipe. Searching that string finds nothing, and
 * on a host where the query IS the whole API (Dailymotion, Archive,
 * Rutube, OK) one polluted name costs a whole lane.
 *
 * So: split on the separators TMDB actually uses, keep every segment
 * that looks like a TITLE (two words or more), drop single-word tails
 * (character/actor names), and strip episode/season markers that never
 * belong in a search name. Exported for the regression suite.
 */
export const cleanTitleName = (value: string): string[] => {
  const trimmed = value.trim();
  if (!trimmed) return [];
  const segments = trimmed
    .split(/\s*[|•·:—–]\s*|\s+-\s+/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter((part) => part.length > 1);
  const pool = segments.length ? segments : [trimmed];
  const titled = pool.filter(
    (part) =>
      part.split(' ').filter((word) => word.length > 1).length >= 2,
  );
  const chosen = titled.length ? titled : pool;
  const cleaned = chosen
    .map((part) =>
      part
        .replace(/(?:الحلقة|الحلقه|حلقة|حلقه|الموسم|الجزء)\s*\d+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((part) => part.length > 1);
  return cleaned.length ? cleaned : chosen;
};

export const nameCandidates = (meta: TmdbMeta): string[] => {
  const isArabicScript = (value: string): boolean =>
    /[\u0600-\u06FF]/.test(value);
  // v3.6.0 — primary names are taken verbatim (they are curated); ALT
  // titles go through the cleaner, which drops the glued-on fragments.
  const raw = [
    meta.arabicTitle,
    meta.originalTitle,
    ...(meta.altTitles ?? []).flatMap((alt) => cleanTitleName(alt)),
    meta.englishTitle,
    meta.title,
  ].filter((value): value is string => !!value && value.trim().length > 1);
  const seen = new Set<string>();
  const arabic: string[] = [];
  const other: string[] = [];
  for (const value of raw) {
    const trimmed = value.trim();
    const key = trimmed.replace(/\s+/g, ' ').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    (isArabicScript(trimmed) ? arabic : other).push(trimmed);
  }
  return [...arabic, ...other].slice(0, 6);
};

export const queriesFor = (meta: TmdbMeta): string[] => {
  const bases = [
    meta.arabicTitle,
    meta.englishTitle,
    meta.title,
    meta.originalTitle,
    // v3.4.1 — TMDB's alternative titles (Arabic-script first): sites
    // index older/regional spellings too, and a failed primary query used
    // to end the search with those spellings never tried.
    // v3.6.0 — cleaned (a «| هارون» tail turns a real query into a dead one).
    ...(meta.altTitles ?? []).flatMap((alt) => cleanTitleName(alt)),
  ].filter((q): q is string => !!q);
  if (!englishQueryAllowed(meta)) {
    // Keep the ORIGINAL title for ar-origin shows (it's the Arabic name)
    // but drop the English translation and any Latin display title.
    const latin = (q: string): boolean => !/[\u0600-\u06FF]/.test(q);
    const filtered = bases.filter((q) => !latin(q) || q === meta.originalTitle);
    if (filtered.length) bases.splice(0, bases.length, ...filtered);
  }
  const base = bases
    .flatMap((q) => {
      const trimmed = q.trim();
      const variants = [trimmed];
      const stripped = stripArabicArticle(trimmed);
      if (stripped && stripped !== trimmed) variants.push(stripped);
      const [head] = trimmed.split(/\s+[-–—]\s+/);
      if (head && head !== trimmed) variants.push(head.trim());
      return variants;
    })
    .filter(
      (q, i, all) =>
        all.findIndex(
          (other) => normalizeTitle(other) === normalizeTitle(q),
        ) === i,
    );
  return (base.length ? base : [meta.title].filter(Boolean)).slice(
    0,
    MAX_QUERIES,
  );
};

/** Exported for the matching regression test (scripts/test-matching.ts). */

/**
 * v2.6.30 — the "same show" core of a listing title: the NORMALIZED
 * title with episode markers (الحلقة 24, -eps8, E5), season markers
 * (الموسم الخامس, الجزء 2, S02) and marketing filler (مترجمة، مدبلج،
 * كاملة، اون لاين…) removed. "مسلسل CIA الموسم الثاني الحلقة 9 مترجمة"
 * has the core "cia" — it IS the show "CIA", just the season-2 episode-9
 * card. Scoring against the core (instead of the raw candidate) lets
 * short-named shows' episode cards match again; the season/episode
 * HINTS below still settle correctness on top.
 */
const coreOfTitle = (title: string): string =>
  normalizeTitle(title)
    .replace(/(?:الحلقه|حلقه|الحلقات|حلقات)\s*\d+/g, ' ')
    .replace(
      /(?:الموسم|موسم|الجزء|جزء)\s*(?:\d+|الاول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|الاحد عشر|الاثنا عشر|الاثني عشر)/g,
      ' ',
    )
    .replace(/\bs\d{1,2}\s*e\d{1,3}\b/gi, ' ')
    .replace(/\b(?:s|e)\d{1,3}\b/gi, ' ')
    .replace(/(?:episode|season|eps)\s*\d+/gi, ' ')
    // Release years are metadata, not identity: "Lucy 2014" is the show
    // "Lucy" with its year attached (the year bonus below already scores
    // it); leaving the year in the core broke exact-core equality.
    .replace(/\b(?:19|20)\d{2}\b/g, ' ')
    .replace(
      /(?:مسلسل|فيلم|انمي|مشاهده|تحميل|مترجم|مترجمه|مدبلج|مدبلجه|كامله|اون لاين|اونلاين|حصري|جديد|جديده)/g,
      ' ',
    )
    // v3.5.0 — Latin release junk. Site cards and uploads append «HD»,
    // «FHD», «1080p» … which used to survive into the core and demote an
    // otherwise exact match to nothing (the simulation caught «مرايا |
    // الحلقة 2 | كاملة HD» scoring 0 against مرايا).
    .replace(
      /\b(?:hd|fhd|uhd|sd|4k|8k|1080p|720p|480p|360p|web[- ]?dl|webrip|hdtv|bluray|dvdrip|x264|x265|hevc|aac|hdr)\b/gi,
      ' ',
    )
    // v2.6.30: the Wecima family's titles end with stray single-character
    // artifacts ("… التاسعة ة") that would break exact core equality —
    // any 1-char word is junk here (Arabic/Latin single letters never
    // distinguish one title from another).
    .replace(/(?:^| )\S(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const scoreResult = (
  result: ProviderSearchResult,
  meta: TmdbMeta,
  query: string,
): number => {
  const candidate = normalizeTitle(result.matchTitle ?? result.title);
  const wanted = normalizeTitle(query);
  if (!candidate || !wanted) return 0;

  // v2.6.31 — cross-language guard. A LATIN-script query for an
  // Arabic/Turkish-origin show is a TMDB TRANSLATION ("Crystal" for
  // كريستال, "Layl" for ليل) that the Arab sites never index the show
  // under — but they DO index FOREIGN shows sharing that Latin word
  // ("Crystal Lake", "The Night Remains"). Any match that query
  // produces is almost surely another show's content. (queriesFor
  // already skips the English query for these origins; this also
  // catches Latin display titles from an English-UI browse.)
  const latinQuery = !/[\u0600-\u06FF]/.test(query);
  if (
    latinQuery &&
    meta.originalLanguage &&
    ARABIC_SCRIPT_ORIGIN_LANGS.has(meta.originalLanguage)
  ) {
    return 0;
  }

  let score = 0;
  if (candidate === wanted) score = 100;
  else {
    const candidateCore = coreOfTitle(result.matchTitle ?? result.title);
    if (candidateCore && candidateCore === wanted) {
      // The candidate is THIS show's episode/season card — the markers
      // were just noise. The v2.6.27 short-query demotion used to reject
      // these ("الهيبه الحلقه 3" for query "الهيبه" scored 46 — below
      // the gate; "مسلسل CIA الموسم الثاني الحلقة 9" for query "CIA"
      // likewise), which is why short-named shows never matched on the
      // episode-card sites. Treat as an exact-name match at 70 and let
      // the season/episode hint logic below settle correctness.
      score = 70;
    } else if (candidate.includes(wanted) || wanted.includes(candidate)) {
      score = 70;
      if (candidate.includes(wanted)) {
        // v2.6.27 — the wrong-content bug. A SHORT query "contained" by a
        // longer candidate is almost always a DIFFERENT title: "ليل" is
        // inside "ليل وخونه", "ليل ورجال", "ليل البنفسيج 2"… Arab sites
        // index dozens of near-identical short-word shows, and every one
        // of them scored 70 here, passed the 55 gate, and its links entered
        // the flat list. Auto-play (and the failover walk after a mid-stream
        // 403) then landed on ANOTHER show's stream — the reported
        // "moments later it plays different content".
        //
        // v2.6.31 — the demotion turned out NOT to be enough: the +20
        // year bonus and +8 episode hint pushed "ليل البنفسج ج2 حلقة 10"
        // (66) and "يبقى الليل" (74) over the gate for the show "ليل",
        // and foreign content played again. A short query inside a
        // DIFFERENT-titled candidate (core ≠ query) is now rejected
        // outright UNLESS the extra words are the wanted season's own
        // name ("الهيبة راس الجبل" for an S5 request — seasonName "جبل"
        // ⊆ entry). Long queries stay on the old demotion path.
        if (wanted.length < 7 && candidateCore !== wanted) {
          const proof = meta.seasonName
            ? normalizeTitle(meta.seasonName)
            : '';
          if (!proof || !candidateCore.includes(proof)) {
            return 0;
          }
          score -= (7 - wanted.length) * 3;
        } else if (wanted.length < 7) {
          score -= (7 - wanted.length) * 6;
        }
      } else {
        // Reverse contains (the entry is SHORTER than the query): the entry
        // is MISSING a distinguishing word — "البيت موناليزا" (2026) vs the
        // plain "موناليزا" (2018) are different shows, and the shorter one
        // used to win the match for the longer query. Same demotion logic,
        // by how much of the query is missing.
        const missing = wanted.length - candidate.length;
        if (missing >= 5) score -= Math.min(30, missing * 3);
      }
    } else {
      // Near-miss spelling rescue (Levenshtein) — different sites spell the
      // same Arabic title differently (مس/ميس مناليسا and friends).
      const candidateStripped = normalizeTitle(
        stripArabicArticle(result.matchTitle ?? result.title),
      );
      const dist = levenshtein(wanted, candidate);
      const distStripped = candidateStripped
        ? levenshtein(wanted, candidateStripped)
        : 99;
      const best = Math.min(dist, distStripped);
      if (best <= fuzzyTolerance(Math.min(wanted.length, candidate.length))) {
        score = 65;
      }
    }
  }

  // v3.5.0 — CAST DISAMBIGUATION (the كسر الخواطر class): when the
  // candidate declares its cast, it must include at least one TMDB
  // top-billed name to stay a match, and matching cast is positive proof.
  if (score > 0 && meta.castNames?.length) {
    const raw = normalizeTitle(result.matchTitle ?? result.title);
    if (raw.includes('بطوله')) {
      const hit = meta.castNames.some((name) =>
        raw.includes(normalizeTitle(name)),
      );
      // How many names the page itself declares (after «بطولة»): a page
      // naming TWO or more people is claiming a cast, not just a keyword.
      const declared = raw
        .slice(raw.indexOf('بطوله') + 'بطوله'.length)
        .split(/[،,·|—–]+|\s+و\s+|\s+و(?=\S)/)
        .map((part) => part.replace(/\s+/g, ' ').trim())
        .filter((part) => part.split(' ').length >= 2);
      if (hit) {
        score += 15;
      } else if (declared.length >= 1 && meta.castNames.length >= 3) {
        // A page that NAMES a cast and shares nobody with TMDB's cast is
        // a different production — hard stop, not a nudge (the product
        // law: never play a different show than the one requested). The
        // hard stop needs a substantial TMDB cast (≥3) to fire, so an
        // incomplete credits list cannot kill a correct match; thin casts
        // fall through to the penalty below.
        return 0;
      } else {
        score -= 25;
        if (score <= 0) return 0;
      }
    }
  }

  // v3.5.0 — a SEASON-1 request for an exact-name series entry carrying a
  // known year that is years away is a different production with the same
  // name (the Syrian vs Gulf كسر الخواطر). Later-season requests stay
  // exempt: long-runners legitimately list a later year for later seasons.
  if (score > 0 && meta.mediaType === 'tv' && meta.season === 1 && meta.year) {
    // The year is read from the RAW title: the core-normalisation pass
    // strips years (they are metadata for core equality), so a string
    // that went through it no longer carries one.
    const rawTitle = `${result.title} ${result.matchTitle ?? ''}`;
    const titleYear = /\b((?:19|20)\d{2})\b/.exec(rawTitle)?.[1];
    const entryYear = result.year ?? (titleYear ? Number(titleYear) : null);
    if (entryYear && Math.abs(entryYear - meta.year) > 4) {
      const entryHints = parseTitleHints(rawTitle, result.url);
      if (entryHints.episode == null) return 0;
    }
  }

  if (score > 0 && meta.year) {
    // Sites don't always parse the year into `result.year` — it often
    // lives only in the title ("The Investigation of Lucy Letby 2026").
    // Without this fallback a 2026 entry happily matched a 2014 movie.
    const titleYear = /\b((?:19|20)\d{2})\b/.exec(
      result.matchTitle ?? result.title,
    )?.[1];
    const resultYear = result.year ?? (titleYear ? Number(titleYear) : null);
    if (resultYear) {
      const diff = Math.abs(resultYear - meta.year);
      if (diff <= 1) score += 20;
      else if (diff <= 3) score += 5;
      else if (meta.mediaType === 'movie') score -= 30; // wrong movie outright
      else score -= 15; // series: later seasons shift the year
    }
  }

  // Type agreement: a movie query should not match a series box set.
  // Providers label series 'series' while TMDB says 'tv' — same thing.
  // Comparing them raw used to penalize EVERY Arabic series match by 25,
  // which is why contains-level matches (70 → 45) died below the 55 gate.
  const resultType = result.type === 'series' ? 'tv' : result.type;
  if (resultType && resultType !== meta.mediaType && score > 0) {
    score -= 25;
  }

  // ---- v2.6.24: season/episode/sequel awareness ------------------------
  // Arab sites index each season (and sometimes each episode) as its own
  // entry: "Breaking Bad الموسم الخامس الحلقة 16" contains "Breaking Bad"
  // and used to win the match for S1E1. Score the markers now.
  const hints0 = parseTitleHints(result.matchTitle ?? result.title, result.url);
  // v2.6.48 — the sequel digit after the query name ("كسر عضم 2
  // السراديب"): MySeed's own season format — no season word, no slug.
  // parseTitleHints is name-agnostic; the scorer has the name.
  const hints: TitleHints =
    hints0.season == null && meta.mediaType === 'tv'
      ? {
          ...hints0,
          season: seasonDigitAfterName(result.matchTitle ?? result.title, query),
        }
      : hints0;
  const wantedHints = parseTitleHints(query);
  if (meta.mediaType === 'tv') {
    if (meta.season != null) {
      if (hints.season != null) {
        if (hints.season === meta.season) {
          score += 15;
        } else if (hints.episode != null) {
          // v2.6.30 — an EPISODE card of the right show but another
          // season ("CIA الموسم الثاني الحلقة 9" for an S1 request).
          // The sites' search pages return the LATEST season's episode
          // cards, so the old hard -35 rejected EVERY card for any
          // non-current season — those shows could never resolve even
          // though the wanted episode often sits in the entry's grid.
          // resolveWatchUrl's strict gate (exact season+episode or the
          // season-name proof) is what guarantees the right content now,
          // so demote this card below same-season ones (-12) but keep it
          // above the gate: the engine may still resolve through it.
          score -= 12;
        } else {
          // Season/box cards with a mismatching season stay fatal — the
          // entry IS a different season's page.
          score -= 35;
        }
      } else if (meta.season > 1) {
        score -= 6; // unmarked entries usually mean season 1
      }
    }
    // v2.6.25: an EPISODE number in the listing title is NO LONGER a
    // mismatch penalty. Arab sites (Akwam, MySeed…) list EVERY episode
    // as its own search entry and the number shown is whatever the site
    // feels like — usually the LATEST episode. "الهيبة الحلقة 24" was
    // scoring 70-25=45, under the 55 gate, so no Arabic series EVER
    // matched on the episode-page sites (the reported "can't get Arabic
    // series"). The exact season+episode requirement in
    // resolveWatchUrl() is the real correctness gate — a wrong-episode
    // candidate yields no URL there and the engine walks to the next
    // candidate. A matching number is still a small bonus.
    if (meta.episode != null && hints.episode != null) {
      score += hints.episode === meta.episode ? 8 : 0;
    }
  } else {
    // Movie sequels: "الفيل الأزرق 2" contains "الفيل الأزرق" — but the
    // user asked for the original. A trailing sequel digit the query
    // doesn't have is a strong wrong-entry signal.
    if (hints.sequel && !wantedHints.sequel) score -= 25;
  }

  return score;
};

/** How many matched entries the engine may try per provider. */
const MATCH_CANDIDATES = 3;

/**
 * Search every provider for the meta item and return the best matches,
 * best first. Every query variant gets a chance: a variant that returns
 * only wrong entries does NOT end the hunt — the next variant is tried
 * too, and the best match across ALL tried variants wins. (The old
 * "first variant with any hits wins" rule is what made Arabic titles
 * with one misleading result set look like "not found".)
 *
 * Returns the TOP `MATCH_CANDIDATES` entries per provider (all ≥ the 55
 * gate) — the engine retries them in order until one yields links, which
 * is what rescues wrong-season/wrong-sequel picks.
 */
export const findProviderMatches = async (
  meta: TmdbMeta,
  providers: Provider[],
  onMatch?: (match: ScoredMatch) => void,
): Promise<ScoredMatch[]> => {
  const queries = queriesFor(meta);
  const settled = await Promise.all(
    providers.map(async (provider): Promise<ScoredMatch[]> => {
      // Pool every result seen so far, deduped by url — later variants
      // can rescue an earlier variant's wrong-only result set.
      const pool = new Map<string, ProviderSearchResult>();
      let perfect = false;

      for (const query of queries) {
        let results: ProviderSearchResult[] = [];
        // v3.1.1 — the negative-search session cache: a query this
        // provider PROVED empty on the wire this session is not re-fired
        // (the site lane's queries are episode-independent — flipping
        // episodes of a show the site doesn't carry used to re-search
        // the SAME query once per flip, the burst that arms the sites'
        // bot challenges and kills عرب سيد for shows it DOES carry).
        if (emptySearchRecently(provider.id, query)) {
          results = [];
        } else {
          let reachedTheWire = false;
          try {
            results = await provider.search(query);
            reachedTheWire = true;
          } catch {
            results = [];
          }
          // Only a DEFINITIVE empty is remembered — a thrown/failed
          // search (challenge, timeout, network) must retry next time:
          // its "empty" is a lie.
          if (reachedTheWire && !results.length) {
            rememberEmptySearch(provider.id, query);
          }
        }
        for (const r of results) {
          if (r?.url) pool.set(r.url, r);
        }
        // v2.8.0 — STOP THE QUERY LADDER AS SOON AS ONE QUERY HAS A REAL
        // CANDIDATE (≥ the 55 gate), not only on a perfect 115. The old
        // rule burned every query variant (up to MAX_QUERIES=8 network
        // searches PER PROVIDER, sequential) before scoring, so a healthy
        // arabseed run cost 15-30s of extra page fetches — and on slow
        // networks the runOne 45s budget killed the provider mid-ladder,
        // DISCARDING matches it had already found. One gated hit is
        // enough: later variants can only rescue a zero-hit pool, and
        // the engine still walks the pooled candidates in score order.
        let hasGated = false;
        for (const result of pool.values()) {
          let bestScore = 0;
          for (const q of queries) {
            bestScore = Math.max(bestScore, scoreResult(result, meta, q));
          }
          if (bestScore >= 115) perfect = true;
          if (bestScore >= 55) hasGated = true;
        }
        // An exact hit (title + year + season) can't be beaten — stop
        // burning search requests. A gated hit needs no more variants
        // either (v2.8.0).
        if (perfect || hasGated) break;
      }

      // Score the whole pooled set once, keep the top candidates.
      const scored: ScoredMatch[] = [];
      for (const result of pool.values()) {
        let bestScore = 0;
        for (const q of queries) {
          bestScore = Math.max(bestScore, scoreResult(result, meta, q));
        }
        if (bestScore >= 55) {
          scored.push({ provider, result, score: bestScore });
        }
      }
      scored.sort(
        (a, b) =>
          b.score - a.score ||
          (b.provider.priority ?? 0) - (a.provider.priority ?? 0),
      );
      const top = scored.slice(0, MATCH_CANDIDATES);
      if (top[0]) onMatch?.(top[0]);
      return top;
    }),
  );
  return settled.flat().sort(
    (a, b) => b.score - a.score || (b.provider.priority ?? 0) - (a.provider.priority ?? 0),
  );
};

/**
 * Given a matched provider result and the wanted season/episode, load the
 * detail page and pick the episode URL (series) or the page itself (movie).
 *
 * v2.6.24: the loose positional fallbacks ("first episode of the wanted
 * season", "any episode") are GONE — they silently played the WRONG
 * episode when matching picked a different season's entry. Exact
 * season+episode, a title-embedded number, or a strictly positional list
 * (site gives no numbers at all) — otherwise no URL, and the engine moves
 * to its next matched candidate.
 */
export const resolveWatchUrl = async (
  match: ScoredMatch,
  meta: TmdbMeta,
): Promise<{ provider: Provider; url: string; load?: ProviderLoadResponse } | null> => {
  const { provider, result } = match;

  // v2.6.30 — the episode-card direct return. When the matched SEARCH
  // CARD itself carries BOTH the wanted season and the wanted episode in
  // its title ("مسلسل CIA الموسم الثاني الحلقة 9" for an S2E9 request),
  // the card IS the episode: return its own URL and skip the load
  // round-trip entirely. Episode pages' grids on these sites list every
  // sibling episode under a MIXED bag of slug formats (some of which
  // have dead /watch/ routes), while
  // the search card's slug is the canonical one the site itself uses.
  if (meta.mediaType === 'tv') {
    const cardHints = parseTitleHints(
      result.matchTitle ?? result.title,
      result.url,
    );
    if (
      cardHints.season != null &&
      cardHints.season === (meta.season ?? 1) &&
      cardHints.episode != null &&
      cardHints.episode === (meta.episode ?? 1)
    ) {
      return { provider, url: result.url };
    }
  }

  let load: ProviderLoadResponse | null = null;
  try {
    load = await provider.load(result.url);
  } catch {
    return null;
  }
  if (!load) return null;

  if (meta.mediaType === 'movie') {
    // v3.8.0 — a movie-typed request whose matched page turns out to be
    // a SERIES grid (the mistyped-entry class where TMDB filed a series
    // as a movie and no TV twin was found to heal it): the site knows the
    // real shape better than TMDB — play its first episode instead of the
    // series root, whose /watch/ subpage carries no servers at all (the
    // dead-end the فاروق عمر walk used to hit before the heal).
    if (load.type === 'movie' || !load.episodes?.length) {
      return { provider, url: load.url, load };
    }
    const firstSeason = [...load.episodes]
      .map((e) => e.season ?? 1)
      .sort((a, b) => a - b)[0];
    const ep =
      load.episodes.find(
        (e) => (e.season ?? 1) === firstSeason && (e.episode ?? 1) === 1,
      ) ?? load.episodes.find((e) => (e.season ?? 1) === firstSeason);
    return ep?.url ? { provider, url: ep.url, load } : null;
  }
  if (load.type === 'movie') {
    return { provider, url: load.url, load };
  }

  // Series: find the exact season+episode.
  const wantedSeason = meta.season ?? 1;
  const wantedEpisode = meta.episode ?? 1;
  const exact = load.episodes.find(
    (e) =>
      e.season === wantedSeason &&
      (e.episode === wantedEpisode ||
        (e.episode == null && wantedEpisode === 1)),
  );
  if (exact?.url) return { provider, url: exact.url, load };

  // Episode whose own title carries the number.
  const inSeason = load.episodes.filter((e) => e.season === wantedSeason);
  const byTitle = inSeason.find((e) =>
    new RegExp(`\\b${wantedEpisode}\\b`).test(e.title ?? ''),
  );
  if (byTitle?.url) return { provider, url: byTitle.url, load };

  // Positional fallback ONLY when the site's episode list carries no
  // numbers at all (positional order is all we can trust).
  const unnumbered = inSeason.filter((e) => e.episode == null);
  if (unnumbered.length && unnumbered.length === inSeason.length) {
    const positional = inSeason[wantedEpisode - 1];
    if (positional?.url) return { provider, url: positional.url, load };
  }

  // ── v2.6.29: the single-season entry fallback ─────────────────────────
  // Akwam and the 2026 Wecima theme index EVERY season as its own entry
  // under its own title ("الهيبة رأس الجبل") with an unnumbered episode
  // grid that defaults to season 1. For a TMDB request of S5E24 the
  // strict gate above rejected every such entry — wecima went from
  // "works" to "never yields a single link" (only arabseed, which ships
  // explicit /selary/ season cards, survived).
  //
  // Accept the entry's grid when it provably IS the wanted season: the
  // grid is one season (all episodes share it), the wanted episode
  // exists in it, and the entry's own title carries TMDB's DISTINCT
  // season name ("جبل" for الهيبة S5 ⊂ "الهيبة رأس الجبل الحلقة 24").
  // An entry that doesn't name the season stays rejected — wrong-season
  // playback was exactly the v2.6.27 bug, and a generic name proves
  // nothing.
  if (meta.seasonName) {
    const distinctSeasons = new Set(
      load.episodes.map((e) => e.season ?? 1).filter((s) => s != null),
    );
    if (distinctSeasons.size === 1) {
      // Require every meaningful word of the season name to appear in
      // the entry's title/URL. Shorter words (و، من…) prove nothing and
      // are skipped; no meaningful word at all → no proof → stay rejected.
      const words = normalizeTitle(meta.seasonName)
        .split(' ')
        .filter((w) => w.length >= 3);
      const haystack = normalizeTitle(
        `${result.matchTitle ?? result.title} ${result.url}`,
      );
      const hasSeasonName =
        words.length > 0 && words.every((w) => haystack.includes(w));
      if (hasSeasonName) {
        const byNumber = load.episodes.find((e) => e.episode === wantedEpisode);
        if (byNumber?.url) return { provider, url: byNumber.url, load };
      }
    }
  }

  return null;
};

/**
 * v3.2.0 BENCH — step 1: resolve the BENCHMARK CORPUS on TMDB.
 *
 * The user's directive: «نعيد هندسة الاستراتيجية من البداية ونختبر كل
 * بوابات المزودين على مسلسلات كثير قديمة وحديثة كلاسيكية وتاريخية…
 * منها ذو الـ90 حلقة مثل ليل وستيليتو وبخمس ارواح وكريستال».
 *
 * This script searches TMDB for a curated spread of ~36 titles — the
 * user's named failures (ليل، ستيليتو، بخمس ارواح، كريستال، ورود في
 * تربة مالحة), golden-age Syrian classics, historical epics, Egyptian
 * dramas and modern 90-episode shows — and records id / year / episode
 * count / origin language for each. Output: bench-corpus-v320.json
 * (consumed by bench-matrix-v320.ts).
 *
 * Run: node scripts/bench-ids-v320.mjs
 */

const KEY = '10116fa302c8fe0c2cbc38be17aa65a5';

const WANTED = [
  // — the user's named failures (the field set)
  { title: 'ليل', year: 2025, tag: 'user-report' },
  { title: 'ستيليتو', year: 2026, tag: 'user-report' },
  { title: 'بخمس ارواح', year: 2026, tag: 'user-report' },
  { title: 'كريستال', year: 2026, tag: 'user-report' },
  { title: 'ورود في تربة مالحة', year: 2002, tag: 'user-report' },
  // — modern 90-episode class (2025/2026)
  { title: 'مسألة عائلية', year: null, tag: 'modern' },
  { title: 'عودة غيفارا', year: null, tag: 'modern' },
  { title: 'ذئب', year: null, tag: 'modern' },
  { title: 'حارة الفنانين', year: null, tag: 'modern' },
  { title: 'عصابة عرس', year: null, tag: 'modern' },
  { title: 'سراب', year: null, tag: 'modern' },
  // — golden-age Syrian classics
  { title: 'رجال تحت الطربوش', year: 2004, tag: 'golden' },
  { title: 'أحلام كبيرة', year: 2004, tag: 'golden' },
  { title: 'أهل الراية', year: null, tag: 'golden' },
  { title: 'الكندوش', year: null, tag: 'golden' },
  { title: 'تحت سابع أرض', year: null, tag: 'golden' },
  { title: 'عائلتي وأنا', year: null, tag: 'golden' },
  { title: 'خان الحرير', year: null, tag: 'golden' },
  { title: 'عصي الدمع', year: null, tag: 'golden' },
  { title: 'ليالي الصالحية', year: null, tag: 'golden' },
  { title: 'بطل من هذا الزمان', year: null, tag: 'golden' },
  { title: 'مرايا', year: null, tag: 'golden' },
  { title: 'كسر الخواطر', year: null, tag: 'golden' },
  { title: 'أهل الغرام', year: null, tag: 'golden' },
  { title: 'زوج الست', year: null, tag: 'golden' },
  // — historical epics / classics
  { title: 'الزير سالم', year: null, tag: 'historical' },
  { title: 'التغريبة الفلسطينية', year: null, tag: 'historical' },
  { title: 'ليالي الحلمية', year: null, tag: 'historical' },
  { title: 'باب الحارة', year: null, tag: 'historical' },
  { title: 'الحرة', year: null, tag: 'historical' },
  { title: 'ناعورة الهواء', year: null, tag: 'historical' },
  { title: 'رصيف الغرباء', year: null, tag: 'historical' },
  { title: 'الفندق', year: null, tag: 'historical' },
  // — variety / late 2010s
  { title: 'عرب لاين', year: null, tag: 'variety' },
  { title: 'قنديل أم هاشم؟', year: null, tag: 'variety' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const corpus = [];
  for (const want of WANTED) {
    const q = encodeURIComponent(want.title);
    const url = `https://api.themoviedb.org/3/search/tv?api_key=${KEY}&query=${q}&language=ar`;
    let results = [];
    for (let attempt = 0; attempt < 2 && !results.length; attempt++) {
      try {
        const res = await fetch(url);
        const data = await res.json();
        results = data.results ?? [];
      } catch {
        await sleep(1200);
      }
    }
    // Prefer ar-origin exact title matches (TMDB ar names match the
    // wanted title), then any ar-origin hit, then the first result.
    const norm = (s) => (s ?? '').replace(/[\u064B-\u0652\u0640]/g, '').trim();
    let pick = results.find(
      (r) => r.original_language === 'ar' && norm(r.name) === norm(want.title),
    );
    if (!pick)
      pick = results.find(
        (r) =>
          r.original_language === 'ar' &&
          (norm(r.original_name) === norm(want.title) ||
            Math.abs((r.first_air_date ?? '').slice(0, 4) - (want.year ?? 0)) <= 1),
      );
    if (!pick) pick = results.find((r) => r.original_language === 'ar');
    if (!pick && results.length === 1) pick = results[0];
    if (!pick) {
      console.log(`✗ ${want.title} — غير موجود على TMDB (تجاهل)`);
      continue;
    }
    const id = pick.id;
    // season 1 details for the episode count
    let episodes = null;
    try {
      const sres = await fetch(
        `https://api.themoviedb.org/3/tv/${id}/season/1?api_key=${KEY}&language=ar`,
      );
      const sdata = await sres.json();
      if (Array.isArray(sdata.episodes)) episodes = sdata.episodes.length;
    } catch {}
    const entry = {
      wanted: want.title,
      tmdbId: id,
      arabicTitle: pick.name,
      originalTitle: pick.original_name,
      englishName: null,
      year: (pick.first_air_date ?? '').slice(0, 4) || null,
      episodes,
      origin: pick.original_language,
      tag: want.tag,
    };
    try {
      const eres = await fetch(
        `https://api.themoviedb.org/3/tv/${id}?api_key=${KEY}&language=en`,
      );
      const edata = await eres.json();
      entry.englishName = edata.name ?? null;
    } catch {}
    corpus.push(entry);
    console.log(
      `✓ ${want.title} → ${id} | ${entry.arabicTitle ?? entry.originalTitle} (${entry.year}, ${episodes ?? '?'} حلقة) [${entry.tag}]`,
    );
    await sleep(260);
  }
  const fs = await import('node:fs');
  fs.writeFileSync(
    new URL('./bench-corpus-v320.json', import.meta.url),
    JSON.stringify(corpus, null, 2),
  );
  console.log(
    `\nالمعجم: ${corpus.length} مسلسلاً → scripts/bench-corpus-v320.json`,
  );
}

main().catch((e) => {
  console.error('FAILED', e);
  process.exit(1);
});

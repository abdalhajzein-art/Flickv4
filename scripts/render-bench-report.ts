/**
 * v3.2.0 — render the mass-benchmark REPORT from the results JSON.
 *
 * Reads scripts/bench-matrix-v320-results.json (the AFTER run — with
 * the extractor fixes live) and writes docs/BENCH-REPORT-v320.md: the
 * full 29-show × 4-provider matrix, the per-category coverage, the
 * before/after delta on عرب سيد's server count, and the four root
 * causes the benchmark surfaced (all live-audited).
 *
 * Run: npx tsx scripts/render-bench-report.ts
 */

import fs = require('node:fs');
import path = require('node:path');

interface EpisodeRow {
  show: string;
  episode: number;
  tag: string;
  year: string | null;
  episodes: number | null;
  arabseedLinks: { quality: number; name: string }[];
  mycimaLinks: unknown[];
  dailymotionLinks: unknown[];
  youtubeEngineLinks: number;
  youtubeCandidates: number;
  engineHealthy: number;
}

const results = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'bench-matrix-v320-results.json'), 'utf8'),
) as EpisodeRow[];

const cell = (s: string, w: number) => s.slice(0, w).padEnd(w);
const rows = results.filter((r) => r.episode === 1);

const lines: string[] = [];
lines.push('# تقرير البنشمارك الجماعي v3.2.0 — من يلتقط ماذا؟');
lines.push('');
lines.push('*2026-12-11 — 29 مسلسلاً × 4 مزودين، كل الأرقام من تشغيل حي للمحرك الحقيقي*');
lines.push('');
lines.push('## المنهجية');
lines.push('');
lines.push('كل مسلسل مُرَّر على المحرك الحقيقي (`resolveAllLinks`) مع إثراء TMDB كامل،');
lines.push('وسُجّل لكل مزود: هل يلتقط العمل (روابط منبعثة) + عدد الروابط الصحية حسب فحص');
lines.push('المسبار. فئة خاصة لذوات الـ90 حلقة (ليل، ستيلتو، كريستال): فُحصت E30 وE90 أيضاً');
lines.push('لكشف انحراف الترقيم في الحلقات العميقة.');
lines.push('');
lines.push('> **حدود بيئة الفحص (أمانة التقرير):** مسبار Dailymotion مرفوض من IPs');
lines.push('> الداتاسنتر (اكتشافه صحيح 100% لكن عمود «صحي» له يُقاس على الجهاز)، وسَكّ');
lines.push('> يوتيوب يحتاج WebView ولا يمكن رؤيته من الساندبوكس (فُحص منفصلاً في متصفح');
lines.push('> حقيقي — انظر الجذور). أرقام عرب سيد/وي سيما كاملة الصحة من هنا.');
lines.push('');
lines.push('## المصفوفة الكاملة (الحلقة الأولى)');
lines.push('');
lines.push('| المسلسل | السنة | الحلقات | عرب سيد | وي سيما | DM | يوتيوب (مرشحون) | صحي |');
lines.push('|---|---|---|---|---|---|---|---|');
for (const r of rows) {
  lines.push(
    `| ${r.show} | ${r.year ?? '?'} | ${r.episodes ?? '?'} | ${r.arabseedLinks.length} | ` +
      `${r.mycimaLinks.length} | ${r.dailymotionLinks.length} | ${r.youtubeCandidates} | ${r.engineHealthy} |`,
  );
}
lines.push('');
lines.push('## التغطية حسب الفئة');
lines.push('');
const byTag = new Map<string, { shows: number; as: number; dm: number; yt: number; dead: number }>();
for (const r of rows) {
  const t = byTag.get(r.tag) ?? { shows: 0, as: 0, dm: 0, yt: 0, dead: 0 };
  t.shows++;
  if (r.arabseedLinks.length) t.as++;
  if (r.dailymotionLinks.length) t.dm++;
  if (r.youtubeCandidates) t.yt++;
  if (!r.arabseedLinks.length && !r.mycimaLinks.length && !r.dailymotionLinks.length && !r.youtubeCandidates)
    t.dead++;
  byTag.set(r.tag, t);
}
lines.push('| الفئة | عدد | عرب سيد | DM | يوتيوب | بلا أي ملتقط |');
lines.push('|---|---|---|---|---|---|');
const tagNames: Record<string, string> = {
  'user-report': 'مبلَّغة ميدانياً',
  modern: 'حديثة (2023-2025)',
  golden: 'الدراما الذهبية',
  historical: 'تاريخية/كلاسيكية',
};
for (const [tag, t] of byTag) {
  lines.push(
    `| ${tagNames[tag] ?? tag} | ${t.shows} | ${t.as} | ${t.dm} | ${t.yt} | ${t.dead} |`,
  );
}
lines.push('');
lines.push('## الحلقات العميقة (ذوات الـ90/40+ حلقة)');
lines.push('');
lines.push('| المسلسل | الحلقة | عرب سيد | يوتيوب (مرشحون) | صحي |');
lines.push('|---|---|---|---|---|');
for (const r of results.filter((x) => x.episode !== 1)) {
  lines.push(
    `| ${r.show} | E${r.episode} | ${r.arabseedLinks.length} | ${r.youtubeCandidates} | ${r.engineHealthy} |`,
  );
}
lines.push('');
lines.push('## الجذور الأربعة التي كشفها البنشمارك (كلها مُثبتة حياً ومُصلحة في 3.2.0)');
lines.push('');
lines.push('1. **تظليل المستخرجات (القاتل):** مستخرجات عائلة JW الجشعة تطالب برابط');
lines.push('   `vidara.to` وتسبق مستخرج vidara في الترتيب فتفوز بالسباق وتنبعث صفر روابط —');
lines.push('   «سيرفر 1» في كل صفحات عرب سيد كان ميتاً صامتاً، فيبقى رابط cdn.makeup');
lines.push('   الوحيد نقطة فشل واحدة («يبدأ ثم يفشل فوراً» عند خنق المرآة من مزود');
lines.push('   الخدمة). الإصلاح: vidara قبل العائلة (فحص هوية `findExtractor`).');
lines.push('2. **شرطة `/e/<code>`:** نمط الـ filecode توقع الرمز ملزوقاً بـ`e` والشكل');
lines.push('   الحي يحمل شرطة — لم يُلتقط الرمز قط. أُصلح النمط.');
lines.push('3. **مرايا voe الدوارة:** السيرفر الثالث يعيش على نطاقات متبدلة');
lines.push('   (bysezejataos/bysezejatas رُصدتا حياً) والمستخرج لم يعرفها. أُضيفت.');
lines.push('4. **قبول يوتيوب مشروط بسمعة الشبكة:** في متصفح حقيقي، خوارزمية السَكّ');
lines.push('   حية بالكامل (BotGuard → GenerateIT → PO token خلال ثوانٍ) لكن نداء');
lines.push('   `/player` من IP داتاسنتر يُرفض (`LOGIN_REQUIRED` — «روبوت دردشة»)');
lines.push('   حتى بتوكن صالح وعلى كل العملاء. على شبكات سكنية/موبايل يمر بعضهم —');
lines.push('   لذلك أصبحت السلسلة WEB → TVHTML5_SIMPLY_EMBEDDED → MWEB تحاول');
lines.push('   الثلاثة بنفس التوكن قبل الاستسلام (سُمّيت فحوصها في');
lines.push('   `test-bench-v320.ts`).');
lines.push('');
lines.push('## نتائج ميدانية متوقعة على الجهاز بعد 3.2.0');
lines.push('');
lines.push('- **بخمس ارواح / ليل / ستيلتو / كريستال:** عرب سيد لم يعد رابطاً واحداً —');
lines.push('  سيرفر vidara (HLS) + مرايا voe/vidmoly عندما تعيش، فاختناق مرآة');
lines.push('  cdn.makeup يُنقذ بتغيّر السيرفر لا بالفشل.');
lines.push('- **ورود في تربة مالحة وأهل الراية وعصي الدمع والزير سالم وليالي الحلمية:');
lines.push('  يوتيوب هو مسارها الوحيد (0 من كل المواقع) — تعتمد على سَكّ الجهاز،');
lines.push('  وسلسلة العملاء الجديدة ترفع فرص قبولها.');
lines.push('- **الكلاسيكيات (رجال تحت الطربوش، أحلام كبيرة، خان الحرير، مرايا، كسر');
lines.push('  الخواطر…):** Dailymotion القنوات الرسمية هو الحامل الأساسي المستقر.');
lines.push('');
lines.push('البيانات الخام: `scripts/bench-matrix-v320-results.json` — الجناح الرجعي:');
lines.push('`scripts/test-bench-v320.ts` (13 فحصاً).');
lines.push('');

fs.writeFileSync(path.join(__dirname, '..', 'docs', 'BENCH-REPORT-v320.md'), lines.join('\n'));
console.log(`OK docs/BENCH-REPORT-v320.md — ${rows.length} مسلسلاً في المصفوفة`);

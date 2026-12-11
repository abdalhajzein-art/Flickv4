/**
 * v2.6.49 REGRESSION SUITE — the strict title matcher.
 *
 * MUST-REJECT set: every wrong-content look-alike the repo has ever
 * field-diagnosed (the ليل family, the Gulf كسر الخواطر, the الجزء
 * المفقود long-name guard, wrong-season sequel digits, FLARE bait).
 *
 * MUST-ACCEPT set: the user's three failing shows' REAL uploads from
 * the live simulation (Sama Art's أهل الغرام, FLARE's أهل الراية S2,
 * SHAM MEDIA/WatanNetwork's قلة ذوق وكثرة غلبة) + the historical
 * accepts from the previous suites.
 *
 * Run: npx tsx --env-file=.env scripts/test-matching-v2649.ts
 */
import {
  fallbackTitleMatches,
  parseTitleHints,
} from '../src/providers/tmdbBridge';

let failed = 0;
let passed = 0;

const mustAccept = (
  videoTitle: string,
  showName: string,
  opts: { mediaType: 'tv' | 'movie'; season?: number | null },
  why: string,
) => {
  const ok = fallbackTitleMatches(videoTitle, showName, opts);
  if (ok) {
    passed += 1;
    console.log(`  ✓ يقبل: «${videoTitle.slice(0, 58)}» — ${why}`);
  } else {
    failed += 1;
    console.log(`  ✗ يجب أن يقبل لكنه رفض: «${videoTitle}» — ${why}`);
  }
};

const mustReject = (
  videoTitle: string,
  showName: string,
  opts: { mediaType: 'tv' | 'movie'; season?: number | null },
  why: string,
) => {
  const ok = fallbackTitleMatches(videoTitle, showName, opts);
  if (!ok) {
    passed += 1;
    console.log(`  ✓ يرفض: «${videoTitle.slice(0, 58)}» — ${why}`);
  } else {
    failed += 1;
    console.log(`  ✗ يجب أن يرفض لكنه قبل: «${videoTitle}» — ${why}`);
  }
};

console.log('── المجموعة المرجوة (رفض) — تسرب خاطئ مستحيل ──');
// The ليل look-alike family (wanted: ليل S1) — all different shows.
mustReject('مسلسل ليل البنفسج الحلقة 1', 'ليل', { mediaType: 'tv', season: 1 }, 'مسلسل آخر اسمه يبدأ بـ ليل');
mustReject('مسلسل أمانه يا ليل الحلقة 1', 'ليل', { mediaType: 'tv', season: 1 }, 'اسم مغروس وسط العنوان');
mustReject('مسلسل قبل نص ليل الحلقة 1', 'ليل', { mediaType: 'tv', season: 1 }, 'اسم مغروس وسط العنوان');
mustReject('لـيـل 2025 حلقة 1 JustDrama بدون بطولة كارمن بصيص', 'ليل', { mediaType: 'tv', season: 1 }, 'كلمات غير معروفة بدون بطوله');
// The Gulf wrong-content class (wanted: كسر الخواطر S1).
mustReject('مسلسل كسر الخواطر الحلقة 1 عبدالعزيز جاسم أسمهان توفيق', 'كسر الخواطر', { mediaType: 'tv', season: 1 }, 'أسماء ممثلين بدون بطوله');
// The sequel-digit class (wanted: كسر عضم S1 — S2's upload).
mustReject('مسلسل كسر عضم 2 السراديب الحلقة 1', 'كسر عضم', { mediaType: 'tv', season: 1 }, 'رقم الجزء بعد الاسم ≠ الموسم المطلوب');
// The long-name sequel-marker guard (wanted: عائلتي وأنا S1) — a
// DIFFERENT long-titled show whose title carries الجزء + unknown word.
mustReject('مسلسل عائلتي وأنا الجزء المفقود الحلقة 1', 'عائلتي وأنا', { mediaType: 'tv', season: 1 }, 'الجزء + كلمة غريبة = مسلسل آخر');
mustReject('مسلسل عائلتي وأناج النسخة المفقودة الحلقة 3', 'عائلتي وأنا', { mediaType: 'tv', season: 1 }, 'بادئة غير مسلسل/فيلم');
// Spam/clip patterns.
// (spam hashtags are the PROVIDER's gate — youtube.ts SPAM_HASHTAGS —
// not the matcher's; tested by the provider sim, not here.)
// Wrong show: كايتو كيد (wanted المحقق كونان).
mustReject('كايتو كيد الحلقة 1 مدبلج', 'المحقق كونان', { mediaType: 'tv', season: 1 }, 'مسلسل آخر تماماً');
// A 10-char-name DIFFERENT show embedding our name mid-title.
// (NOTE: «كواليس مسلسل X الحلقة N» passes the SQUEEZE pass by design
// since v2.6.43 — كواليس is LEADIN filler and the prefix ends with
// مسلسل; the duration gate is what keeps kulis clips out of the
// player. That is pre-existing behavior, not a v2.6.49 concern.)
mustReject('مسلسل أهل الغرام حلقة كواليس التصوير', 'أهل الغرام', { mediaType: 'tv', season: 1 }, 'لا رقم حلقة');

console.log('\n── المجموعة المرجوة (قبول) — رفع العناوين الحقيقية ──');
// أهل الغرام (Sama Art International — the rights channel):
mustAccept('مسلسل أهل الغرام - الجزء الأول ـ الحلقة 1 الأولى كاملة HD ـ كل القصايد', 'أهل الغرام', { mediaType: 'tv', season: 1 }, 'أهل الغرام E1: عنوان الحلقة الذاتي');
mustAccept('مسلسل أهل الغرام - الجزء الأول ـ الحلقة 12 الثانية عشر كاملة HD ـ وردة الصحراء', 'أهل الغرام', { mediaType: 'tv', season: 1 }, 'أهل الغرام E12 عشراء');
mustAccept('مسلسل أهل الغرام - الجزء الأول ـ الحلقة 15 الخامسة عشر كاملة HD ـ تبات ونبات', 'أهل الغرام', { mediaType: 'tv', season: 1 }, 'عشر بدون ه + عنوان ذاتي');
mustAccept('مسلسل أهل الغرام - الجزء الثاني ـ الحلقة 1 ـ  طلي بالأبيض الجزء 1 - كاملة HD', 'أهل الغرام', { mediaType: 'tv', season: 2 }, 'أهل الغرام S2E1');
mustAccept('مسلسل أهل الغرام - الجزء الثاني ـ الحلقة 7 ـ علموني - كاملة HD', 'أهل الغرام', { mediaType: 'tv', season: 2 }, 'أهل الغرام S2E7');
mustAccept('مسلسل أهل الغرام 3 ـ خماسية الغرام المستحيل ج1 ـ الحلقة 1 الأولى كاملة HD', 'أهل الغرام', { mediaType: 'tv', season: 3 }, 'أهل الغرام S3E1');
// أهل الراية S2 (FLARE Arts & Media):
mustAccept('مسلسل اهل الراية الجزء 2 الحلقة الاولي - Ahl Elraya S2 Ep 1', 'أهل الراية', { mediaType: 'tv', season: 2 }, 'أهل الراية S2E1 (كان يعمل)');
mustAccept('مسلسل اهل الراية الجزء 2 الحلقة الخامسة عشر - Ahl Elraya S2 Ep 15', 'أهل الراية', { mediaType: 'tv', season: 2 }, 'أهل الراية S2E15 — ثقب عشر');
mustAccept('مسلسل اهل الراية الجزء 2 الحلقة الرابعة عشر - Ahl Elraya S2 Ep 14', 'أهل الراية', { mediaType: 'tv', season: 2 }, 'أهل الراية S2E14 — عشر');
mustAccept('مسلسل اهل الراية الجزء 2 الحلقة الحادية عشر - Ahl Elraya S2 Ep 11', 'أهل الراية', { mediaType: 'tv', season: 2 }, 'أهل الراية S2E11');
mustAccept('مسلسل أهل الراية (الجزء الثاني) - الحلقة الخامسة عشر', 'أهل الراية', { mediaType: 'tv', season: 2 }, 'أهل الراية S2E15 نسخة أخرى');
mustAccept('#مسلسل #أهل_الراية الجزء الأول الحلقة 1', 'أهل الراية', { mediaType: 'tv', season: 1 }, 'أهل الراية S1E1 هاشتاغات موضوعية');
mustAccept('Ahel El Raya S1 EP 1 | أهل الراية ج1 الحلقة 1', 'أهل الراية', { mediaType: 'tv', season: 1 }, 'جN بعد الاسم');
// قلة ذوق وكثرة غلبة:
mustAccept('مسلسل قلة ذوق وكثرة غلبة ـ الحلقة 1 الاولى كاملة HD', 'قلة ذوق وكثرة غلبة', { mediaType: 'tv', season: 1 }, 'قلة ذوق E1 (كان يعمل)');
mustAccept('مسلسل قلة ذوق وكثرة غلبة ـ الحلقة 15 الخامسة عشر كاملة HD', 'قلة ذوق وكثرة غلبة', { mediaType: 'tv', season: 1 }, 'قلة ذوق E15 — عشر');
mustAccept('مسلسل قلة ذوق وكثرة غلبة ـ الحلقة 20 العشرون كاملة HD', 'قلة ذوق وكثرة غلبة', { mediaType: 'tv', season: 1 }, 'قلة ذوق E20');
// بطوله cast decoration + Arabic عناية مشددة case (v2.6.43/48 keep):
mustAccept('مسلسل عناية مشددة ـ الحلقة 1 الأولى كاملة HD', 'عناية مشددة', { mediaType: 'tv', season: 1 }, 'تاتويل وHD');
mustAccept('مسلسل ليل بطوله كارمن بصيص و محمود نصر الحلقة 1', 'ليل', { mediaType: 'tv', season: 1 }, 'بطوله (قاعدة بطوله)');
mustAccept('مسلسل باب الحارة 13 الحلقة 30', 'باب الحارة', { mediaType: 'tv', season: 13 }, 'رقم موسم عارٍ');

console.log('\n── قراءة أرقام الحلقات (parseTitleHints) ──');
const hintCases: [string, number | null][] = [
  ['مسلسل اهل الراية الجزء 2 الحلقة الخامسة عشر - Ahl Elraya S2 Ep 15', 15],
  ['مسلسل اهل الراية الجزء 2 الحلقة الثالثة عشر', 13],
  ['مسلسل اهل الراية الجزء 2 الحلقة العشرون', 20],
  ['مسلسل قلة ذوق وكثرة غلبة ـ الحلقة (23) | مقاطع', 23],
  ['مسلسل أهل الغرام - الجزء الأول ـ الحلقة 12 الثانية عشر كاملة HD', 12],
  ['مسلسل اهل الراية الجزء 2 الحلقة الاولي', 1],
  ['مسلسل فاشل أي قناع الحلقة', null],
];
for (const [title, want] of hintCases) {
  const got = parseTitleHints(title).episode;
  if (got === want) {
    passed += 1;
    console.log(`  ✓ hints.episode=${got} «${title.slice(0, 52)}»`);
  } else {
    failed += 1;
    console.log(`  ✗ hints.episode=${got} (المتوقع ${want}) «${title}»`);
  }
}
// Season hints.
const seasonCases: [string, number | null][] = [
  ['مسلسل أهل الغرام - الجزء الأول ـ الحلقة 1', 1],
  ['مسلسل أهل الغرام - الجزء الثاني ـ الحلقة 1', 2],
  ['مسلسل اهل الراية الجزء 2 الحلقة الاولي', 2],
  // v2.6.49 double-الجزء titles: the trailing episode-part digit
  // («طلي بالأبيض الجزء 1») must NOT override the leading season word
  // («الجزء الثاني») — the first marker in reading order wins.
  ['مسلسل أهل الغرام - الجزء الثاني ـ الحلقة 1 ـ طلي بالأبيض الجزء 1 - كاملة HD', 2],
  ['مسلسل أهل الغرام - الجزء الثاني ـ الحلقة 5 ـ بعدو ظريف الجزء 1 - كاملة HD', 2],
  ['مسلسل اهل الراية الجزء 2 الحلقة الخامسة عشر - Ahl Elraya S2 Ep 15', 2],
];
for (const [title, want] of seasonCases) {
  const got = parseTitleHints(title).season;
  if (got === want) {
    passed += 1;
    console.log(`  ✓ hints.season=${got} «${title.slice(0, 52)}»`);
  } else {
    failed += 1;
    console.log(`  ✗ hints.season=${got} (المتوقع ${want}) «${title}»`);
  }
}

console.log(
  `\n▶ النتيجة: ${passed} ناجح، ${failed} فاشل${failed ? ' — الرجوع للنسخة القديمة مطلوب!' : ' — كل شيء سليم.'}`,
);
process.exit(failed ? 1 : 0);

/**
 * v2.7.2 REGRESSION SUITE — the Dailymotion gate upgrades.
 *
 * Covers the three v2.7.2 rules (all live-verified against أهل الرayah's
 * real uploads):
 *   1. SPLIT_PART_RE — go24go's space-form halves («الحلقة 2 2») joined
 *      the slash form («الحلقة 4/2»); «الحلقة 1 1080p» / «الحلقة 12 2024»
 *      must stay legal.
 *   2. The STRICT season rule — S2+ requests demand a positive season
 *      signal (word marker or name-adjacent digit); unmarked titles are
 *      S1-or-unknown and must never satisfy an S2 request.
 *   3. episodeAndSeasonPass — the shared gate, incl. every historical
 *      accept from v2.6.49 (the double-الجزء Sama Art title, FLARE's
 *      ordinal-word S2 titles…).
 *
 * Run: npx tsx --env-file=.env scripts/test-matching-v272.ts
 */
import {
  episodeAndSeasonPass,
  SPLIT_PART_RE,
} from '../src/providers/arabic/dailymotion';

let failed = 0;
let passed = 0;

const tvMeta = (season: number, episode: number) =>
  ({ mediaType: 'tv', season, episode } as any);

const check = (
  ok: boolean,
  why: string,
) => {
  if (ok) {
    passed++;
    console.log(`  ✓ ${why}`);
  } else {
    failed++;
    console.log(`  ✗ ${why}`);
  }
};

console.log('▶ SPLIT_PART_RE — the halves die, the legit formats live');
check(SPLIT_PART_RE.test('مسلسل أهل الراية الحلقة 2 2'), '«الحلقة 2 2» = split half');
check(SPLIT_PART_RE.test('مسلسل أهل الراية الحلقة 4/2'), '«الحلقة 4/2» = split half (slash)');
check(SPLIT_PART_RE.test('مسلسل أهل الراية الحلقة 2 3'), '«الحلقة 2 3» = split half (3rd part)');
check(!SPLIT_PART_RE.test('مسلسل أهل الراية الحلقة 1 1080p'), '«الحلقة 1 1080p» = NOT a split');
check(!SPLIT_PART_RE.test('مسلسل أهل الراية الحلقة 12 2024'), '«الحلقة 12 2024» = NOT a split');
check(!SPLIT_PART_RE.test('مسلسل أهل الراية الحلقة 4'), '«الحلقة 4» clean = NOT a split');
check(!SPLIT_PART_RE.test('مسلسل أهل الغرام الجزء الثاني الحلقة 12 الثانية ع'), 'ordinal-word title = NOT a split');

console.log('\n▶ episodeAndSeasonPass — أهل الرayah live cases');
check(
  episodeAndSeasonPass('مسلسل أهل الراية الحلقة 2 2', 'أهل الراية', tvMeta(1, 2)),
  'S1E2 vs «الحلقة 2 2»: the episode/season gate alone passes it — the half dies at SPLIT_PART_RE upstream (asserted above)',
);
check(
  episodeAndSeasonPass('مسلسل أهل الراية الجزء الثاني الحلقة 12', 'أهل الراية', tvMeta(2, 12)),
  'S2E12 request vs «الجزء الثاني الحلقة 12» full → ACCEPTED',
);
check(
  !episodeAndSeasonPass('مسلسل أهل الراية الحلقة 6', 'أهل الراية', tvMeta(2, 6)),
  'S2E6 request vs UNMARKED «الحلقة 6» → REJECTED (S1 re-upload protection)',
);
check(
  episodeAndSeasonPass('مسلسل أهل الراية الحلقة 6', 'أهل الراية', tvMeta(1, 6)),
  'S1E6 request vs unmarked «الحلقة 6» → accepted (S1 lenient)',
);
check(
  !episodeAndSeasonPass('مسلسل أهل الراية الجزء الثاني الحلقة 6', 'أهل الراية', tvMeta(1, 6)),
  'S1E6 request vs «الجزء الثاني الحلقة 6» → REJECTED (S2 title under S1 request)',
);

console.log('\n▶ episodeAndSeasonPass — the v2.6.49 historical accepts stay green');
check(
  episodeAndSeasonPass('مسلسل أهل الغرام - الجزء الثاني ـ الحلقة 1 ـ طلي بالأبيض الجزء 1', 'أهل الغرام', tvMeta(2, 1)),
  'Sama Art double-الجزء title → S2E1 accepted',
);
check(
  episodeAndSeasonPass('مسلسل اهل الراية الجزء 2 الحلقة الاولي', 'أهل الراية', tvMeta(2, 1)),
  'FLARE «الجزء 2 الحلقة الاولي» → S2E1 accepted',
);
check(
  episodeAndSeasonPass('مسلسل اهل الراية الجزء 2 الحلقة الخامسة عشر - Ahl El', 'أهل الراية', tvMeta(2, 15)),
  'FLARE teen ordinal → S2E15 accepted',
);
check(
  episodeAndSeasonPass('مسلسل قلة ذوق وكثرة غلبة ـ الحلقة (23) | مقاطع', 'قلة ذوق وكثرة غلبة', tvMeta(1, 23)),
  'parenthesized «الحلقة (23)» → S1E23 accepted',
);
check(
  episodeAndSeasonPass('مسلسل أهل الغرام 3 خماسية الغرام المستحيل ج1 ـ الحلقة 1', 'أهل الغرام', tvMeta(3, 1)),
  'name-adjacent sequel digit 3 + internal ج1 → S3E1 accepted (digitPins)',
);
check(
  !episodeAndSeasonPass('مسلسل أهل الغرام 3 خماسية الغرام المستحيل ج1 ـ الحلقة 1', 'أهل الغرام', tvMeta(2, 1)),
  'same title under S2 request → REJECTED (wrong season)',
);

console.log(
  `\n▶ النتيجة: ${passed} ناجح، ${failed} فاشل — ${failed ? 'يوجد كسر!' : 'كل شيء سليم.'}`,
);
process.exit(failed ? 1 : 0);

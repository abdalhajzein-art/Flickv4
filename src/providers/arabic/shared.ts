/**
 * Shared helpers for the Arabic provider family (v2.6.41).
 *
 * `cleanArabicTitle` lived in faselhd.ts since the first port; with
 * faselhd itself deleted (CF-walled for good, see v2.6.41 notes) the
 * five surviving Arabic providers all reach for it here instead.
 */

/** Strip the marketing words Arab sites prepend to titles. */
export const cleanArabicTitle = (title: string): string =>
  title
    .replace(
      /الموسم الأول|برنامج|فيلم|مترجم|اون لاين|مسلسل|مشاهدة|انمي|أنمي|مترجمة/g,
      '',
    )
    .trim();

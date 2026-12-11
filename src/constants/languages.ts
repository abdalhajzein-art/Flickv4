/**
 * Curated list of subtitle languages exposed as the default-language options
 * in Settings. `code` is an ISO 639-1 value understood by the Wyzie API; an
 * empty code represents "None" (no auto-selection).
 *
 * `label` is the canonical ENGLISH name — Wyzie subtitle track labels arrive
 * in English ("English", "English Hi"), so `languageFromLabel` matches
 * against it. `labelAr` is the Arabic display name; `getLanguageLabel`
 * picks per the current app language.
 */
import { getLanguage } from '@/src/i18n';

export interface SubLanguage {
  code: string;
  /** Canonical English name (also the Wyzie label-matching key). */
  label: string;
  /** Arabic display name. */
  labelAr: string;
}

export const SUBTITLE_LANGUAGES: SubLanguage[] = [
  { code: '', label: 'None', labelAr: 'بدون' },
  { code: 'en', label: 'English', labelAr: 'الإنكليزية' },
  { code: 'es', label: 'Spanish', labelAr: 'الإسبانية' },
  { code: 'fr', label: 'French', labelAr: 'الفرنسية' },
  { code: 'de', label: 'German', labelAr: 'الألمانية' },
  { code: 'pt', label: 'Portuguese', labelAr: 'البرتغالية' },
  { code: 'it', label: 'Italian', labelAr: 'الإيطالية' },
  { code: 'ja', label: 'Japanese', labelAr: 'اليابانية' },
  { code: 'ko', label: 'Korean', labelAr: 'الكورية' },
  { code: 'zh', label: 'Chinese', labelAr: 'الصينية' },
  { code: 'ar', label: 'Arabic', labelAr: 'العربية' },
  { code: 'hi', label: 'Hindi', labelAr: 'الهندية' },
];

export const getLanguageLabel = (code: string): string => {
  const entry = SUBTITLE_LANGUAGES.find((l) => l.code === code);
  if (!entry) return getLanguage() === 'ar' ? 'بدون' : 'None';
  return getLanguage() === 'ar' ? entry.labelAr : entry.label;
};

/** Best-effort ISO 639-1 from a human subtitle label (e.g. "English Hi").
 *  Matches the canonical ENGLISH names — Wyzie labels are English. */
export const languageFromLabel = (label: string): string => {
  const lower = String(label || '').toLowerCase();
  const known = SUBTITLE_LANGUAGES.find(
    (l) => l.code && lower.includes(l.label.toLowerCase()),
  );
  if (known) return known.code;
  return lower.slice(0, 2);
};

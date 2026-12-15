import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { t } from '@/src/i18n';
import type { Variant } from '@/src/utils/hlsVariants';

const STORAGE_KEY = 'flick.videoQuality';
/** v4.6.2 — the LIVE tab's own tier (kept separate from the VOD
 *  preference; see `livePreference`). */
const LIVE_STORAGE_KEY = 'flick.liveQuality';

/**
 * Fixed quality tiers exposed in Settings. Actual playback variants come from
 * the HLS master playlist and vary per stream; `pickInitial` maps a tier to
 * the closest available variant.
 */
export type QualityPreference =
  | 'auto'
  | '1080p'
  | '720p'
  | '480p'
  | '360p';

export const QUALITY_PREFERENCES: {
  value: QualityPreference;
  label: string;
  targetHeight: number | null;
}[] = [
  { value: 'auto', label: 'Auto', targetHeight: null },
  { value: '1080p', label: '1080p', targetHeight: 1080 },
  { value: '720p', label: '720p', targetHeight: 720 },
  { value: '480p', label: '480p', targetHeight: 480 },
  { value: '360p', label: '360p', targetHeight: 360 },
];

const DEFAULT_PREFERENCE: QualityPreference = 'auto';

/**
 * v4.6.2 — the LIVE tab's default tier: the medium 480p rung (the field
 * request «لازم القنوات اصلا تبدأ بالجودة الوسطية 480 افتراضيا و اذا
 * المستخدم حب يرفعها بيرفع»). A live ladder's top rungs are the ones an
 * unstable IPTV CDN breaks on; starting mid-ladder keeps cold-join stalls
 * away, and a user who wants more raises it from the player's quality
 * menu (that manual pick stays per-channel — it is not a new default).
 */
const DEFAULT_LIVE_PREFERENCE: QualityPreference = '480p';
export { DEFAULT_LIVE_PREFERENCE };

interface VideoQualityContextValue {
  preference: QualityPreference;
  setPreference: (next: QualityPreference) => void;
  /**
   * Pick the closest variant to the current preference. Returns `null` for
   * `auto` (or when the list is empty) so the caller keeps the original
   * master playlist URI (ABR).
   */
  pickInitial: (variants: Variant[]) => Variant | null;
  /** v4.6.2 — the LIVE tab's own tier (default 480p). */
  livePreference: QualityPreference;
  setLivePreference: (next: QualityPreference) => void;
  /** Same mapping as `pickInitial`, but against `livePreference`. */
  pickInitialLive: (variants: Variant[]) => Variant | null;
}

const VideoQualityContext = createContext<VideoQualityContextValue>({
  preference: DEFAULT_PREFERENCE,
  setPreference: () => {},
  pickInitial: () => null,
  livePreference: DEFAULT_LIVE_PREFERENCE,
  setLivePreference: () => {},
  pickInitialLive: () => null,
});

const targetHeightFor = (pref: QualityPreference): number | null =>
  QUALITY_PREFERENCES.find((p) => p.value === pref)?.targetHeight ?? null;

/**
 * Closest variant whose height is `<= target`. Falls back to the lowest
 * available variant when nothing fits (e.g. target = 1080 but the highest
 * variant is 720).
 */
const closestVariant = (
  variants: Variant[],
  targetHeight: number,
): Variant | null => {
  if (!variants.length) return null;
  const sorted = [...variants].sort((a, b) => b.height - a.height); // tallest -> shortest
  const capped = sorted.find((v) => v.height <= targetHeight);
  return capped ?? sorted[sorted.length - 1] ?? null;
};

/**
 * Map a quality tier to the closest variant in a ladder (closest rung
 * at-or-below the target, else the lowest rung). `auto` (or an empty
 * ladder) maps to null = keep the master ABR. Pure — the offline
 * regression gate pins it directly (scripts/test-live-tv-v462.ts).
 */
export const pickVariantForPreference = (
  pref: QualityPreference,
  variants: Variant[],
): Variant | null => {
  if (!variants.length) return null;
  const target = targetHeightFor(pref);
  if (target == null) return null; // 'auto' -> keep master ABR
  return closestVariant(variants, target);
};

export const VideoQualityProvider = ({ children }: { children: ReactNode }) => {
  const [preference, setPref] = useState<QualityPreference>(DEFAULT_PREFERENCE);
  const [livePreference, setLivePref] = useState<QualityPreference>(
    DEFAULT_LIVE_PREFERENCE,
  );

  useEffect(() => {
    const read = (key: string, apply: (v: QualityPreference) => void) =>
      AsyncStorage.getItem(key)
        .then((raw) => {
          if (!raw) return;
          if (QUALITY_PREFERENCES.some((p) => p.value === raw)) {
            apply(raw as QualityPreference);
          }
        })
        .catch(() => {});
    void read(STORAGE_KEY, setPref);
    void read(LIVE_STORAGE_KEY, setLivePref);
  }, []);

  const setPreference = useCallback((next: QualityPreference) => {
    setPref(next);
    AsyncStorage.setItem(STORAGE_KEY, next).catch(() => {});
  }, []);

  const setLivePreference = useCallback((next: QualityPreference) => {
    setLivePref(next);
    AsyncStorage.setItem(LIVE_STORAGE_KEY, next).catch(() => {});
  }, []);

  const pickInitial = useCallback(
    (variants: Variant[]): Variant | null =>
      pickVariantForPreference(preference, variants),
    [preference],
  );

  const pickInitialLive = useCallback(
    (variants: Variant[]): Variant | null =>
      pickVariantForPreference(livePreference, variants),
    [livePreference],
  );

  const value = useMemo(
    () => ({
      preference,
      setPreference,
      pickInitial,
      livePreference,
      setLivePreference,
      pickInitialLive,
    }),
    [preference, setPreference, pickInitial, livePreference, setLivePreference, pickInitialLive],
  );

  return (
    <VideoQualityContext.Provider value={value}>
      {children}
    </VideoQualityContext.Provider>
  );
};

export const useVideoQuality = () => useContext(VideoQualityContext);

/** Display label for a preference tier, in the current app language. */
export const getQualityLabel = (pref: QualityPreference): string =>
  pref === 'auto'
    ? t('vq.auto')
    : QUALITY_PREFERENCES.find((p) => p.value === pref)?.label ?? t('vq.auto');

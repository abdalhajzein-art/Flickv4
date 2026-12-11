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
import { getLanguage } from '@/src/i18n';

const STORAGE_KEY = 'flick.catalogRegion';
const DEFAULT_REGION = 'US';

export interface CatalogRegion {
  code: string;
  /** English name (canonical). */
  name: string;
  /** Arabic name — shown when the app language is Arabic. */
  nameAr: string;
}

/** Curated TMDB watch/popular regions. Codes are ISO 3166-1 alpha-2. */
export const CATALOG_REGIONS: CatalogRegion[] = [
  { code: 'US', name: 'United States', nameAr: 'الولايات المتحدة' },
  { code: 'GB', name: 'United Kingdom', nameAr: 'المملكة المتحدة' },
  { code: 'CA', name: 'Canada', nameAr: 'كندا' },
  { code: 'AU', name: 'Australia', nameAr: 'أستراليا' },
  { code: 'IN', name: 'India', nameAr: 'الهند' },
  { code: 'PH', name: 'Philippines', nameAr: 'الفلبين' },
  { code: 'SG', name: 'Singapore', nameAr: 'سنغافورة' },
  { code: 'MY', name: 'Malaysia', nameAr: 'ماليزيا' },
  { code: 'ID', name: 'Indonesia', nameAr: 'إندونيسيا' },
  { code: 'TH', name: 'Thailand', nameAr: 'تايلند' },
  { code: 'VN', name: 'Vietnam', nameAr: 'فيتنام' },
  { code: 'JP', name: 'Japan', nameAr: 'اليابان' },
  { code: 'KR', name: 'South Korea', nameAr: 'كوريا الجنوبية' },
  { code: 'TW', name: 'Taiwan', nameAr: 'تايوان' },
  { code: 'DE', name: 'Germany', nameAr: 'ألمانيا' },
  { code: 'FR', name: 'France', nameAr: 'فرنسا' },
  { code: 'ES', name: 'Spain', nameAr: 'إسبانيا' },
  { code: 'IT', name: 'Italy', nameAr: 'إيطاليا' },
  { code: 'BR', name: 'Brazil', nameAr: 'البرازيل' },
  { code: 'MX', name: 'Mexico', nameAr: 'المكسيك' },
  { code: 'AR', name: 'Argentina', nameAr: 'الأرجنتين' },
  { code: 'NG', name: 'Nigeria', nameAr: 'نيجيريا' },
  { code: 'ZA', name: 'South Africa', nameAr: 'جنوب أفريقيا' },
  { code: 'AE', name: 'United Arab Emirates', nameAr: 'الإمارات العربية المتحدة' },
];

const REGION_CODES = new Set(CATALOG_REGIONS.map((r) => r.code));

export const isCatalogRegion = (code: string | null | undefined): boolean =>
  Boolean(code && REGION_CODES.has(code));

/** Region name in the CURRENT app language (fallback: the code). */
export const getRegionName = (code: string): string => {
  const region = CATALOG_REGIONS.find((r) => r.code === code);
  if (!region) return code;
  return getLanguage() === 'ar' ? region.nameAr : region.name;
};

export const getRegionLabel = (code: string): string => {
  const name = getRegionName(code);
  return `${name} · ${code}`;
};

/** Best-effort device country from the runtime locale (e.g. en-PH → PH). */
export const detectDeviceRegion = (): string | undefined => {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale;
    const parts = locale.split(/[-_]/).map((p) => p.toUpperCase());
    return parts.find((p) => p.length === 2 && isCatalogRegion(p));
  } catch {
    // Intl can throw in stripped runtimes.
  }
  return undefined;
};

interface CatalogRegionContextValue {
  region: string;
  loaded: boolean;
  setRegion: (code: string) => void;
}

const CatalogRegionContext = createContext<CatalogRegionContextValue>({
  region: DEFAULT_REGION,
  loaded: false,
  setRegion: () => {},
});

export const CatalogRegionProvider = ({ children }: { children: ReactNode }) => {
  const [region, setRegionState] = useState(DEFAULT_REGION);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    AsyncStorage.getItem(STORAGE_KEY)
      .then((raw) => {
        if (isCatalogRegion(raw)) {
          setRegionState(raw as string);
          return;
        }
        const device = detectDeviceRegion();
        const next = device ?? DEFAULT_REGION;
        setRegionState(next);
        AsyncStorage.setItem(STORAGE_KEY, next).catch(() => {});
      })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  const setRegion = useCallback((code: string) => {
    if (!isCatalogRegion(code)) return;
    setRegionState(code);
    AsyncStorage.setItem(STORAGE_KEY, code).catch(() => {});
  }, []);

  const value = useMemo(
    () => ({ region, loaded, setRegion }),
    [region, loaded, setRegion],
  );

  return (
    <CatalogRegionContext.Provider value={value}>
      {children}
    </CatalogRegionContext.Provider>
  );
};

export const useCatalogRegion = () => useContext(CatalogRegionContext);

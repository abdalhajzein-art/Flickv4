/**
 * v3.1.0 — THE STICKY SOURCE MEMORY (ذاكرة تثبيت المصدر).
 *
 * The ليل field report: episode 1 played from عرب سيد (the user's
 * screenshots show its chip active), then switching to episode 8
 * auto-landed on Dailymotion — because auto-play picks by QUALITY ORDER
 * (a fresh 720p HLS beat عرب سيد's 480p) with ZERO memory of the source
 * that was already serving THIS series correctly. Every episode switch
 * re-rolled the provider dice.
 *
 * The law this module implements: a source that is already serving a
 * series is the series' source. The FIRST link that plays for a show
 * pins that show to its source (in memory + AsyncStorage, LRU-capped);
 * every later episode's auto-play and failover walk then prefer that
 * source's links. A manual chip/source/quality pick re-pins — the user's
 * explicit choice always wins the chain. When the pinned source has no
 * healthy link for an episode (site slow, not yet uploaded, dead), the
 * engine falls back to the quality order as before — the pin steers,
 * it never blocks playback.
 *
 * The pin is keyed by TMDB id: the same show across seasons keeps its
 * source (sites index whole shows, not seasons), while different shows
 * never share a pin.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ExtractorLink } from './types';
import type { ProviderProgress } from './registry';

const STORAGE_KEY = 'flick.sourcePin.v1';
/** Cap the persisted map — a pin older than the last 100 watched shows is
 * dead weight anyway (LRU by last-pinned timestamp). */
const MAX_ENTRIES = 100;

interface PinnedSourceEntry {
  source: string;
  at: number;
}

const pins = new Map<number, PinnedSourceEntry>();

const hydrate = async (): Promise<void> => {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, PinnedSourceEntry>;
    const entries = Object.entries(parsed)
      .map(([k, v]) => [Number(k), v] as const)
      .filter(
        ([id, v]) => Number.isFinite(id) && !!v && typeof v.source === 'string',
      )
      .sort((a, b) => b[1].at - a[1].at);
    for (const [id, v] of entries.slice(0, MAX_ENTRIES)) pins.set(id, v);
  } catch {
    // Corrupt cache — start clean; the next pin rewrites it.
  }
};

// Hydrate at module load (the splash's own storage reads have usually
// warmed the native loader by now) — reads before it settles behave like
// "no pin yet", which only costs the very first auto-play of a session.
void hydrate();

const persist = (): void => {
  void (async () => {
    try {
      const out: Record<string, PinnedSourceEntry> = {};
      const entries = [...pins.entries()]
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, MAX_ENTRIES);
      for (const [id, v] of entries) out[String(id)] = v;
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(out));
    } catch {
      // Storage full/unavailable — the in-memory pin still steers this session.
    }
  })();
};

/**
 * Pin a show to the source that just (started) playing it. Called from
 * the player's single `playProviderLink` choke point — manual picks and
 * auto-picks alike — so the chain always records the last source that
 * actually served the show.
 */
export const pinSource = (tmdbId: number, sourceId: string): void => {
  if (!Number.isFinite(tmdbId) || !sourceId) return;
  const existing = pins.get(tmdbId);
  if (existing && existing.source === sourceId) {
    existing.at = Date.now(); // LRU touch — no rewrite churn needed
    return;
  }
  pins.set(tmdbId, { source: sourceId, at: Date.now() });
  persist();
};

/** The show's pinned source id, or `null` when none is remembered. */
export const getPinnedSource = (tmdbId: number): string | null =>
  pins.get(tmdbId)?.source ?? null;

/** Forget a show's pin (a "wrong source" escape hatch for future UI). */
export const clearSourcePin = (tmdbId: number): void => {
  if (!pins.delete(tmdbId)) return;
  persist();
};

/** Test-only escape hatch (the regression suite resets between cases). */
export const resetSourceMemory = (): void => {
  pins.clear();
};

/**
 * v3.1.0 — the pinned source's links lead, everything else keeps its
 * existing order (quality-sorted by the engine). Pure: the player's
 * auto-play probe and failover walk both feed through this, and the
 * regression suite tests it directly. A pinned source with no links
 * returns the list untouched.
 */
export const pinPreferredOrder = (
  links: ExtractorLink[],
  pinnedSource: string | null,
): ExtractorLink[] => {
  if (!pinnedSource) return links;
  const mine: ExtractorLink[] = [];
  const rest: ExtractorLink[] = [];
  const youtube: ExtractorLink[] = [];
  for (const link of links) {
    // v4.2.0 — the user's Arabic order is absolute: an official YouTube
    // identity is the LAST surface even when a previous episode pinned
    // `youtube` as this show's sticky source. Native direct files from
    // عرب سيد / Dailymotion always get first refusal.
    if (link.type === 'youtube') youtube.push(link);
    else if (link.source === pinnedSource) mine.push(link);
    else rest.push(link);
  }
  if (!mine.length && !youtube.length) return links;
  return [...mine, ...rest, ...youtube];
};

/**
 * v3.1.0 — should auto-play HOLD OFF picking a different source while
 * the pinned provider is still working? True only when the pinned source
 * has no link yet AND its provider is still mid-flight (searching or
 * resolving). Once it settles (done/error) — or it never participated in
 * this content's walk at all — the caller proceeds with the normal
 * order: the pin steers, it never blocks playback.
 */
export const shouldHoldForPinnedSource = (
  links: ExtractorLink[],
  pinnedSource: string | null,
  progress: ProviderProgress[],
): boolean => {
  if (!pinnedSource) return false;
  if (links.some((l) => l.source === pinnedSource)) return false;
  const status = progress.find((p) => p.providerId === pinnedSource)?.status;
  return status === 'searching' || status === 'resolving';
};

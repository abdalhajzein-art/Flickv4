/**
 * CloudStream-style quality presentation (GPL-3.0 spirit, TS port).
 *
 * CloudStream maps every link height onto a small set of buckets
 * (`Qualities`: 144…2160, Unknown=400) and derives both the display label
 * and the sort priority from the bucket — never from the source. Flick
 * adopts the same model: qualities are the user-facing currency, sources
 * stay an implementation detail.
 */

/** Display buckets, low → high (CloudStream `Qualities`). */
export const QUALITY_BUCKETS = [144, 240, 360, 480, 720, 1080, 1440, 2160] as const;

/** CloudStream treats unknown heights as 400 (`Qualities.Unknown`). */
export const UNKNOWN_QUALITY = 400;

/** Map an arbitrary height to its nearest bucket (ties → lower bucket). */
export const closestQualityBucket = (height: number): number => {
  if (!height || height < 0) return 0;
  let best: number = QUALITY_BUCKETS[0];
  let bestDiff = Math.abs(best - height);
  for (const bucket of QUALITY_BUCKETS) {
    const diff = Math.abs(bucket - height);
    if (diff < bestDiff) {
      best = bucket;
      bestDiff = diff;
    }
  }
  return best;
};

/**
 * The user-facing label for a height. Mirrors CloudStream's
 * `Qualities.getStringByInt`: 0 → "Auto", 2160 → "4K", else "1080p".
 */
export const qualityLabel = (height: number): string => {
  if (!height || height <= 0) return 'Auto';
  if (height === 2160) return '4K';
  if (height === UNKNOWN_QUALITY) return 'Auto';
  return `${height}p`;
};

/**
 * Sort priority for a height bucket (CloudStream `defaultPriority`):
 * higher = preferred when the engine auto-picks or fails over.
 */
export const qualityPriority = (height: number): number => {
  const bucket = closestQualityBucket(height || UNKNOWN_QUALITY);
  const table: Record<number, number> = {
    0: 0,
    144: 0,
    240: 2,
    360: 3,
    400: 4,
    480: 4,
    720: 5,
    1080: 6,
    1440: 7,
    2160: 8,
  };
  return table[bucket] ?? 4;
};

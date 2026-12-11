import { Dimensions, ScaledSize } from 'react-native';

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');

/**
 * Tablet detection in density-independent dp (logical points), the same
 * language Android's own window-size-class breakpoints use.
 *
 * The old heuristic multiplied dp by PixelRatio (physical pixels) and
 * compared ≥1000 — but EVERY modern phone crosses that bar (Pixel 6:
 * 412dp × 2.625 = 1081px), so phones were classified as tablets. Two very
 * visible bugs fell out of it: `lockPortrait`/`restoreOrientation` are
 * phone-only and silently no-op'd (the app couldn't return to portrait
 * after the player), and `useDeviceKind` flipped phone→tablet→phone while
 * the window rotated with the player, shrinking list card widths 36%→24%
 * — the reported "زوم للعناصر" on exiting the player.
 *
 * Correct rule: shortest side in DENSITY-INDEPENDENT dp ≥ 600 (Android's
 * own tablet/sw-600dp breakpoint). Portrait phone 412×915 → min 412 →
 * phone. Landscape phone 915×412 → min 412 → phone (rotating must never
 * change the device class). Tablet 800×1280 → min 800 → tablet.
 */
export const isTablet = (
  width: number = SCREEN_WIDTH,
  height: number = SCREEN_HEIGHT,
): boolean => {
  const shortest = Math.min(width, height);
  const longest = Math.max(width, height);
  return shortest >= 600 && longest >= 900;
};

export type DeviceKind = 'phone' | 'tablet';

export const getDeviceKind = (
  size: Pick<ScaledSize, 'width' | 'height'>,
): DeviceKind => {
  return isTablet(size.width, size.height) ? 'tablet' : 'phone';
};

/** Number of poster columns to render in a grid for the given device. */
export const getGridColumns = (kind: DeviceKind): number => {
  switch (kind) {
    case 'tablet':
      return 4;
    default:
      return 3;
  }
};

/** Poster card width (px) for horizontal rows. */
export const getCardWidth = (kind: DeviceKind, screenWidth: number): number => {
  switch (kind) {
    case 'tablet':
      return screenWidth * 0.24;
    default:
      return screenWidth * 0.36;
  }
};

export const POSTER_ASPECT_RATIO = 1.5; // height / width for TMDB posters

/** Poster card width (px) for ranked Top 10 rows — slightly larger than standard. */
export const getTopTenCardWidth = (
  kind: DeviceKind,
  screenWidth: number,
): number => Math.round(getCardWidth(kind, screenWidth) * 1.15);

export const getHorizontalPadding = (kind: DeviceKind): number => {
  switch (kind) {
    case 'tablet':
      return 16;
    default:
      return 16;
  }
};

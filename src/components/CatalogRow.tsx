import { memo } from 'react';
import { ContentRow } from '@/src/components/ContentRow';
import { TopTenRow } from '@/src/components/TopTenRow';
import type { HomeRow } from '@/src/hooks/useHomeData';
import type { MediaItem } from '@/src/types';
import type { DeviceKind } from '@/src/utils/responsive';

interface CatalogRowProps {
  row: HomeRow;
  deviceKind: DeviceKind;
  screenWidth: number;
  onItemPress: (item: MediaItem) => void;
  /** Receives the row itself so HomeScreen can pass ONE stable callback
   *  instead of a fresh closure per row (which would defeat memoization —
   *  see the comment in HomeScreen). */
  onViewMore: (row: HomeRow) => void;
}

// MEMOIZED: HomeScreen re-renders on every Continue-Watching context
// update (the ~5 s progress saves during room playback). With stable
// `onItemPress` / `onViewMore` callbacks and context-stable `row` data,
// every catalog row bails out of those re-renders entirely.
export const CatalogRow = memo(function CatalogRow({
  row,
  deviceKind,
  screenWidth,
  onItemPress,
  onViewMore,
}: CatalogRowProps) {
  // Created only when THIS row re-renders (rare) — the memo above keeps
  // it out of the hot path.
  const openViewMore = () => onViewMore(row);

  return row.variant === 'topTen' ? (
    <TopTenRow
      title={row.title}
      data={row.data}
      deviceKind={deviceKind}
      screenWidth={screenWidth}
      onItemPress={onItemPress}
      onViewMore={openViewMore}
    />
  ) : (
    <ContentRow
      title={row.title}
      data={row.data}
      deviceKind={deviceKind}
      screenWidth={screenWidth}
      onItemPress={onItemPress}
      onViewMore={openViewMore}
    />
  );
});

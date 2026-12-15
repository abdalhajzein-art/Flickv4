/**
 * v4.6.4 — best-ladder feed start for multi-feed live stations.
 *
 * Field context («ليش بعض القنوات بتوفر جودات و بعضها لا؟»): the quality
 * menu is decided by the STREAM, not the player — the app can only offer
 * renditions the feed's master playlist actually lists. Measured on the
 * global index (scripts/measure-richer-feeds.js, v4.6.4): 11,413 of 11,467
 * stations carry exactly ONE feed, and of the 54 multi-feed stations only
 * 6 list a LATER feed that is strictly richer than feed [0] (Bloomberg TV:
 * feed 1 = single 1080p, feed 2 = a 4-rung ladder topping at 2160p).
 *
 * The law this module implements — conservative on purpose:
 *   • ONLY a PROVEN multi-rendition ladder (>= 2 #EXT-X-STREAM-INF rows
 *     parsed) may jump the queue; among ladders, the taller top rung first
 *     (ties keep playlist order).
 *   • Everything else — single-rendition feeds, non-HLS feeds, dead URLs,
 *     probe timeouts — keeps its exact playlist order. A probe result of
 *     `[]` means "no proven ladder" (a media playlist and a failed fetch
 *     look identical from here), and reordering on speculation is how
 *     channels end up starting on a worse feed.
 *
 * Determinism: the ordering is a pure function of the probe results, so
 * every room member that probes successfully starts the SAME feed. A
 * member whose probes all fail keeps playlist order — the same
 * feed-divergence failover already tolerates (live edges differ by
 * seconds between feeds anyway).
 *
 * RN-free on purpose — the Node regression gate
 * (`scripts/test-live-tv-v464.ts`) pins this exact logic.
 */

import type { LiveFeed } from '@/src/services/livePlaylist';
import { fetchHlsVariants } from '@/src/utils/hlsVariants';
import type { Variant } from '@/src/utils/hlsVariants';

/** Channel-start must never wait on a slow CDN. */
export const LIVE_FEED_PROBE_TIMEOUT_MS = 2_500;

export interface FeedLadderInfo {
  /** Parsed rendition count (>= 2 = a real ladder worth starting on). */
  variants: number;
  /** Tallest parsed RESOLUTION height; 0 for bandwidth-only ladders. */
  maxHeight: number;
}

/** The `#EXTVLCOPT` headers the CDN requires, as fetch headers. */
export const headersForLiveFeed = (
  feed: LiveFeed,
): Record<string, string> => ({
  ...(feed.referer ? { Referer: feed.referer } : {}),
  ...(feed.userAgent ? { 'User-Agent': feed.userAgent } : {}),
});

/**
 * The pure ordering law. `ladders[i]` describes feeds[i] (null = unknown:
 * not HLS, probe failed, or single-rendition). Returns the feed indexes in
 * their start order: proven ladders first (tallest first, playlist order
 * on ties), then everything else in original playlist order.
 */
export const orderFeedsByLadder = (
  ladders: ReadonlyArray<FeedLadderInfo | null>,
): number[] => {
  const isLadder = (info: FeedLadderInfo | null): boolean =>
    !!info && info.variants >= 2;
  const ladderIndexes: number[] = [];
  const restIndexes: number[] = [];
  ladders.forEach((info, index) => {
    (isLadder(info) ? ladderIndexes : restIndexes).push(index);
  });
  ladderIndexes.sort((a, b) => {
    const la = ladders[a]!;
    const lb = ladders[b]!;
    return lb.maxHeight !== la.maxHeight ? lb.maxHeight - la.maxHeight : a - b;
  });
  return [...ladderIndexes, ...restIndexes];
};

export type LadderProbe = (
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
) => Promise<Variant[]>;

/**
 * Rank a multi-feed channel's feeds by their proven ladders. Probes only
 * feeds the playlist marks HLS — fetching a raw media URL as "text" would
 * try to slurp the whole file. Never rejects: any per-feed failure degrades
 * to "unknown" (original order); a single feed, or zero ladders proven,
 * returns playlist order untouched.
 */
export const rankLiveFeeds = async (
  feeds: readonly LiveFeed[],
  opts?: {
    timeoutMs?: number;
    /** Injectable for the offline regression gate. */
    probe?: LadderProbe;
  },
): Promise<LiveFeed[]> => {
  if (feeds.length < 2) return [...feeds];
  const probe = opts?.probe ?? fetchHlsVariants;
  const timeoutMs = opts?.timeoutMs ?? LIVE_FEED_PROBE_TIMEOUT_MS;

  const ladders: Array<FeedLadderInfo | null> = await Promise.all(
    feeds.map(async (feed) => {
      if (!feed.hls) return null;
      try {
        const variants = await probe(feed.url, headersForLiveFeed(feed), timeoutMs);
        if (!variants.length) return null;
        return {
          variants: variants.length,
          maxHeight: variants.reduce((tallest, v) => Math.max(tallest, v.height), 0),
        };
      } catch {
        return null;
      }
    }),
  );

  return orderFeedsByLadder(ladders).map((index) => feeds[index]);
};

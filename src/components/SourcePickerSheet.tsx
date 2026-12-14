/**
 * The unified quality picker — ONE flat, quality-sorted list for BOTH
 * playback and download. The user picks a QUALITY, never a server or a
 * source (CloudStream's quality-first presentation): the engine gathers
 * every provider's links in parallel, merges duplicate qualities, and
 * rows carry quality labels only — no provider names anywhere.
 *
 * Behavior:
 *  - While resolving: a single progress line ("Searching… 3/9")
 *    — no provider-name chips, no server jargon.
 *  - Explicit-quality links (MP4 ladders, Arabic hosts): one row per
 *    distinct quality, best link first.
 *  - HLS masters: PLAY keeps one "Auto — all qualities" row (the player's
 *    own quality menu takes over); DOWNLOAD eagerly expands the ladder
 *    into per-quality rows (top masters, fetched in the background).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Download, Globe, Play, RefreshCw } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { Text } from '@/components/ui/text';
import { Heading } from '@/components/ui/heading';
import { VStack } from '@/components/ui/vstack';
import { Pressable } from '@/components/ui/pressable';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Focusable } from '@/src/components/Focusable';
import { useLanguage } from '@/src/i18n';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import { fetchHlsVariants } from '@/src/utils/hlsVariants';
import type { Variant } from '@/src/utils/hlsVariants';
import { useProviderLinks } from '@/src/hooks/useProviderLinks';
import { qualityLabel } from '@/src/providers/quality';
import { providerDisplayName } from '@/src/providers/strategy';
import type { ExtractorLink, TmdbMeta } from '@/src/providers/types';
import { linkHeaders } from '@/src/providers/types';

export interface SourcePick {
  link: ExtractorLink;
  /** Resolved HLS variant when the picked quality came from a ladder. */
  variant?: Variant;
  headers: Record<string, string>;
}

interface SourcePickerSheetProps {
  visible: boolean;
  meta: TmdbMeta | null;
  mode: 'play' | 'download';
  title?: string;
  onPick: (pick: SourcePick) => void;
  onClose: () => void;
}

/** How many HLS masters get their ladder eagerly expanded in download mode. */
const EAGER_LADDER_SOURCES = 3;

interface QualityRow {
  key: string;
  quality: number;
  label: string;
  /** v2.7.0 — the server this link came from (Rive, عرب سيد…), shown as
   *  a muted second line: the quality stays the primary pick, but the
   *  user can finally SEE which server each option rides on. */
  serverName: string;
  isArabic: boolean;
  link: ExtractorLink;
  variant?: Variant;
}

const QualityRowButton = ({
  row,
  mode,
  onPress,
}: {
  row: QualityRow;
  mode: 'play' | 'download';
  onPress: () => void;
}) => (
  <Focusable
    onPress={onPress}
    className="rounded-xl bg-card/95 px-3 py-3"
    focusedClassName={`bg-primary/15 ${TV_FOCUS_BORDER_CLASSNAME}`}
  >
    <HStack className="items-center justify-between" space="sm">
      <HStack className="flex-1 items-center" space="xs">
        <Icon
          as={mode === 'download' ? Download : Play}
          size="xs"
          className="text-primary"
        />
        <VStack className="flex-1">
          <Text className="text-lg font-semibold text-foreground">
            {row.label}
          </Text>
          {row.serverName ? (
            <Text size="2xs" className="text-muted-foreground">
              {row.serverName}
            </Text>
          ) : null}
        </VStack>
      </HStack>
      {row.isArabic ? (
        <View className="rounded-md bg-primary/20 px-2 py-1">
          <Text size="xs" className="font-semibold text-primary">
            عربي
          </Text>
        </View>
      ) : null}
    </HStack>
  </Focusable>
);

export const SourcePickerSheet = ({
  visible,
  meta,
  mode,
  title,
  onPick,
  onClose,
}: SourcePickerSheetProps) => {
  const { tt } = useLanguage();
  const insets = useSafeAreaInsets();
  const { links, progress, loading, error, reload } = useProviderLinks(
    visible ? meta : null,
  );
  /**
   * v4.3.0 — YouTube identities are PLAY links resolved at playback
   * time, never files to download. Hiding them in download mode keeps
   * the queue from receiving a non-HTTP URI through any manual path.
   */
  const visibleLinks = useMemo(
    () =>
      mode === 'download'
        ? links.filter((link) => link.type !== 'youtube')
        : links,
    [links, mode],
  );
  /** Fetched ladders for download mode: master URL -> variants. */
  const [ladders, setLadders] = useState<Record<string, Variant[]>>({});
  const [expanding, setExpanding] = useState(false);
  const expandedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!visible) {
      setLadders({});
      expandedRef.current = new Set();
    }
  }, [visible]);

  // Eagerly expand the top HLS masters' ladders in DOWNLOAD mode so the
  // user sees real qualities instead of "Auto" rows.
  useEffect(() => {
    if (mode !== 'download' || !visible) return;
    const masters = visibleLinks.filter((l) => l.type === 'hls' && l.quality === 0);
    // One master per provider (the best one), capped.
    const picked: ExtractorLink[] = [];
    const seenProviders = new Set<string>();
    for (const l of masters) {
      if (seenProviders.has(l.source)) continue;
      seenProviders.add(l.source);
      picked.push(l);
      if (picked.length >= EAGER_LADDER_SOURCES) break;
    }
    const toFetch = picked.filter(
      (l) => !expandedRef.current.has(l.url) && !(l.url in ladders),
    );
    if (!toFetch.length) return;
    for (const l of toFetch) expandedRef.current.add(l.url);
    setExpanding(true);
    let cancelled = false;
    void Promise.all(
      toFetch.map(async (l) => {
        const variants = await fetchHlsVariants(
          l.url,
          linkHeaders(l),
        ).catch(() => [] as Variant[]);
        return [l.url, variants] as const;
      }),
    )
      .then((entries) => {
        if (cancelled) return;
        setLadders((prev) => {
          const next = { ...prev };
          for (const [url, variants] of entries) next[url] = variants;
          return next;
        });
        setExpanding(false);
      })
      .catch(() => {
        if (!cancelled) setExpanding(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, visible, visibleLinks]);

  /** One row per DISTINCT quality (best link wins), Auto ladder last.
   * v4.3.0 — the ONLY identity rows are controlled YouTube uploads,
   * appended in play mode and hidden from downloads. They resolve to
   * direct media inside the ONE native player. */
  const rows = useMemo<QualityRow[]>(() => {
    const byQuality = new Map<number, QualityRow>();
    const addIfAbsent = (row: QualityRow) => {
      if (!byQuality.has(row.quality)) byQuality.set(row.quality, row);
    };

    // 1. Explicit-quality links (already sorted best first).
    for (const link of visibleLinks) {
      if (link.quality <= 0) continue;
      addIfAbsent({
        key: `q${link.quality}-${link.source}`,
        quality: link.quality,
        label: qualityLabel(link.quality),
        serverName: providerDisplayName(link.source, link.sourceName),
        isArabic: (link.language ?? '').startsWith('ar'),
        link,
      });
    }

    // 2. Download mode: expanded HLS ladders fill missing qualities.
    if (mode === 'download') {
      for (const link of visibleLinks) {
        if (link.type !== 'hls') continue;
        const variants = ladders[link.url];
        if (!variants?.length) continue;
        for (const variant of variants) {
          if (!variant.height) continue;
          addIfAbsent({
            key: `v${variant.height}-${link.source}`,
            quality: variant.height,
            label: qualityLabel(variant.height),
            serverName: providerDisplayName(link.source, link.sourceName),
            isArabic: (link.language ?? '').startsWith('ar'),
            link,
            variant,
          });
        }
      }
    }

    const out = [...byQuality.values()].sort((a, b) => b.quality - a.quality);

    // 3. One Auto row per mode (play: the master's ladder lives in-player;
    //    download: fallback when a ladder couldn't be fetched).
    const auto = visibleLinks.find((l) => l.type === 'hls');
    if (auto) {
      out.push({
        key: `auto-${auto.source}`,
        quality: 0,
        label: tt('src.autoHls'),
        serverName: providerDisplayName(auto.source, auto.sourceName),
        isArabic: (auto.language ?? '').startsWith('ar'),
        link: auto,
      });
    }

    // 4. v4.3.0 — controlled native-stream identity rows (PLAY only):
    // video identities, not qualities or downloadable files.
    if (mode === 'play') {
      for (const link of visibleLinks) {
        if (link.type !== 'youtube') continue;
        out.push({
          key: `youtube-${link.url}`,
          quality: 0,
          label: link.name || tt('src.youtubeEmbed'),
          serverName: providerDisplayName(link.source, link.sourceName),
          isArabic: (link.language ?? '').startsWith('ar'),
          link,
        });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleLinks, ladders, mode, tt]);

  /** v2.7.0 — one chip per server: one tap picks that server's best link
   *  directly (the requested server navigation, also available inside the
   *  player's settings drawer). */
  const serverGroups = useMemo(() => {
    const groups: Array<{
      key: string;
      name: string;
      count: number;
      best: ExtractorLink;
    }> = [];
    for (const link of visibleLinks) {
      const existing = groups.find((g) => g.key === link.source);
      if (existing) {
        existing.count += 1;
        continue;
      }
      groups.push({
        key: link.source,
        name: providerDisplayName(link.source, link.sourceName),
        count: 1,
        best: link,
      });
    }
    return groups;
  }, [visibleLinks]);

  const doneCount = progress.filter(
    (p) => p.status === 'done' || p.status === 'error',
  ).length;
  const failedCount = progress.filter((p) => p.status === 'error').length;

  if (!visible) return null;

  return (
    <Box style={StyleSheet.absoluteFill} className="z-50">
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose}>
        <Box className="h-full w-full bg-background/70" />
      </Pressable>
      <Box
        className="absolute bottom-0 left-0 right-0 max-h-[75%] rounded-t-2xl bg-card px-4 pt-4"
        style={{ paddingBottom: Math.max(24, insets.bottom + 12) }}
      >
        <HStack className="mb-1 items-center justify-between">
          <Heading size="md" className="text-foreground">
            {mode === 'download'
              ? tt('src.downloadTitle')
              : tt('src.playQualityTitle')}
          </Heading>
          <HStack space="xs">
            {loading || expanding ? <Spinner size="small" color="#E50914" /> : null}
            <Focusable
              onPress={reload}
              className="rounded-full p-1.5"
              focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
            >
              <Icon as={RefreshCw} size="xs" className="text-foreground" />
            </Focusable>
          </HStack>
        </HStack>
        {!!title && (
          <Text
            size="xs"
            numberOfLines={1}
            className="mb-2 text-muted-foreground"
          >
            {title}
          </Text>
        )}

        {/* Single progress line while resolving — qualities speak for
            themselves once they land; provider names stay out of sight. */}
        {loading && progress.length > 0 ? (
          <HStack className="mb-2 items-center" space="xs">
            <Spinner size="small" />
            <Text size="xs" className="text-muted-foreground">
              {tt('src.searchingCount', {
                done: String(doneCount),
                total: String(progress.length),
              })}
            </Text>
          </HStack>
        ) : null}
        {!loading && rows.length > 0 && failedCount > 0 ? (
          <HStack className="mb-2 items-center" space="xs">
            <Icon as={Globe} size="xs" className="text-muted-foreground" />
            <Text size="xs" className="text-muted-foreground">
              {tt('src.searchingCount', {
                done: String(doneCount),
                total: String(progress.length),
              })}
            </Text>
          </HStack>
        ) : null}

        {/* v2.7.0 — server chips: one tap = that server's best link. */}
        {serverGroups.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 8, paddingBottom: 10 }}
            className="mb-1"
          >
            {serverGroups.map((group) => (
              <Focusable
                key={group.key}
                onPress={() =>
                  onPick({
                    link: group.best,
                    headers: linkHeaders(group.best),
                  })
                }
                className="rounded-full border border-border bg-background/40 px-3.5 py-2"
                focusedClassName={`border-primary bg-primary/15 ${TV_FOCUS_BORDER_CLASSNAME}`}
              >
                <HStack className="items-center" space="xs">
                  <Text size="sm" className="text-foreground">
                    {group.name}
                  </Text>
                  {group.count > 1 ? (
                    <Text size="2xs" className="text-muted-foreground">
                      ×{group.count}
                    </Text>
                  ) : null}
                </HStack>
              </Focusable>
            ))}
          </ScrollView>
        ) : null}

        <ScrollView>
          {rows.length === 0 && !loading ? (
            <VStack className="items-center py-8" space="sm">
              <Text className="text-center text-muted-foreground">
                {tt('src.noSources')}
              </Text>
              <Pressable
                onPress={reload}
                className="mt-2 rounded-full bg-primary px-6 py-2.5"
              >
                <Text className="font-semibold text-white">
                  {tt('dl.retry')}
                </Text>
              </Pressable>
            </VStack>
          ) : null}
          {loading && rows.length === 0 && progress.length === 0 ? (
            <Text className="py-6 text-center text-muted-foreground">
              {tt('src.gatheringSources')}
            </Text>
          ) : null}

          {rows.map((row) => (
            <QualityRowButton
              key={row.key}
              row={row}
              mode={mode}
              onPress={() =>
                onPick({
                  link: row.link,
                  variant: row.variant,
                  headers: linkHeaders(row.link),
                })
              }
            />
          ))}
        </ScrollView>
      </Box>
    </Box>
  );
};

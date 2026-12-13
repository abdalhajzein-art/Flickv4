/**
 * React hook over the provider registry — one call gives the UI a live,
 * progressively-updating, quality-sorted list of every playable link for
 * a TMDB item. Used by both the player and the download sheet.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  linkId,
  resolveAllLinks,
  dedupeLinks,
  sortLinks,
  type ProviderProgress,
} from '@/src/providers/registry';
import { clearProbeVerdicts } from '@/src/providers/linkHealth';
import type { ExtractorLink, TmdbMeta } from '@/src/providers/types';
import { getLanguage } from '@/src/i18n';

export interface ProviderLinksState {
  links: ExtractorLink[];
  progress: ProviderProgress[];
  loading: boolean;
  error: string | null;
  /** Total links found (before dedupe). */
  rawCount: number;
  reload: () => void;
}

export const useProviderLinks = (meta: TmdbMeta | null): ProviderLinksState => {
  const [links, setLinks] = useState<ExtractorLink[]>([]);
  const [progress, setProgress] = useState<ProviderProgress[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const metaKey = meta
    ? `${meta.tmdbId}:${meta.mediaType}:${meta.season ?? 'x'}:${meta.episode ?? 'x'}`
    : '';
  const cancelledRef = useRef(false);

  useEffect(() => {
    if (!meta || !metaKey) {
      setLinks([]);
      setProgress([]);
      setLoading(false);
      return;
    }
    cancelledRef.current = false;
    setLoading(true);
    setError(null);
    setLinks([]);

    void resolveAllLinks(meta, {
      userLang: getLanguage() === 'ar' ? 'ar' : 'en',
      onLink: (_link, all) => {
        if (cancelledRef.current) return;
        setLinks(all);
      },
      onProgress: (p) => {
        if (cancelledRef.current) return;
        setProgress(p);
      },
    })
      .then((result) => {
        if (cancelledRef.current) return;
        setLinks(result.links);
        setProgress(result.progress);
        setLoading(false);
        if (!result.links.length) {
          setError('no-sources');
        }
      })
      .catch(() => {
        if (cancelledRef.current) return;
        setLoading(false);
        setError('resolve-failed');
      });

    return () => {
      cancelledRef.current = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metaKey, nonce]);

  /** v2.8.0 — the retry button lands here: a fresh resolution cycle
   * must re-verdict every link from the wire. The probe cache's TTLs
   * already keep stale "dead" timeouts from poisoning a session, but
   * clearing on reload makes "Try again" DETERMINISTIC — the exact
   * button in the "No qualities available" screen now always re-probes
   * honestly (the live-audited retry trap: the same dead-cached URL
   * came back every time until the app was killed). */
  const reload = useCallback(() => {
    clearProbeVerdicts();
    setNonce((n) => n + 1);
  }, []);

  return useMemo(
    () => ({
      links: dedupeLinks(links),
      progress,
      loading,
      error,
      rawCount: links.length,
      reload,
    }),
    [links, progress, loading, error, reload],
  );
};

/** Map an ExtractorLink to the tried/failed id used by the player UI. */
export const providerLinkId = linkId;

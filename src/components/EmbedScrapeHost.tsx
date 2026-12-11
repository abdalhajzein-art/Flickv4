import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  WebViewScraper,
  type ExtractedStream,
} from '@/src/components/player/WebViewScraper';
import {
  registerEmbedScrapeSlot,
  type EmbedScrapeRequest,
} from '@/src/services/EmbedScrapeService';

/**
 * Root-level harness (v2.7.0) that lets the provider engine's embed-server
 * lane drive hidden `WebViewScraper`s — the playback twin of
 * `DownloadResolverHost`. `EmbedScrapeService` holds the queue and the
 * session caches; this component only MOUNTS scrapers on demand.
 *
 * Each `EmbedScrapeSlot` registers ONE single-flight slot resolver with the
 * service (`EMBED_SCRAPE_SLOTS` = 2 → two hidden pages scrape in parallel,
 * same as the Cloudflare solver's small cluster). When a scrape resolves
 * or errors the slot unmounts its WebView so the next request starts clean.
 */

interface SlotState {
  request: EmbedScrapeRequest;
  timeoutSeconds: number;
}

const EmbedScrapeSlot = () => {
  const [job, setJob] = useState<SlotState | null>(null);
  const pendingRef = useRef<{
    resolve: (value: ExtractedStream) => void;
    reject: (reason: unknown) => void;
  } | null>(null);

  useEffect(() => {
    const resolver = (
      request: EmbedScrapeRequest,
      timeoutSeconds: number,
    ) =>
      new Promise<ExtractedStream>((resolve, reject) => {
        if (pendingRef.current) {
          // The service tracks busy slots, but never trust a scheduler to
          // a promise that races an unmount — refuse defensively.
          reject(new Error('slot-busy'));
          return;
        }
        pendingRef.current = { resolve, reject };
        setJob({ request, timeoutSeconds });
      });

    const unregister = registerEmbedScrapeSlot(resolver);
    return () => {
      unregister();
      if (pendingRef.current) {
        pendingRef.current.reject(new Error('slot-unmounted'));
        pendingRef.current = null;
      }
      setJob(null);
    };
  }, []);

  const handleExtracted = useCallback((stream: ExtractedStream) => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    setJob(null);
    pending?.resolve(stream);
  }, []);

  const handleError = useCallback((message: string) => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    setJob(null);
    pending?.reject(new Error(message));
  }, []);

  if (!job) return null;

  const { request } = job;
  return (
    <WebViewScraper
      server={request.server}
      tmdbId={request.tmdbId}
      imdbId={request.imdbId}
      type={request.type}
      season={request.season}
      episode={request.episode}
      title={request.title}
      timeoutSeconds={job.timeoutSeconds}
      onDataExtracted={handleExtracted}
      onError={handleError}
    />
  );
};

export const EmbedScrapeHost = () => (
  <View style={styles.hidden} pointerEvents="none">
    <EmbedScrapeSlot />
    <EmbedScrapeSlot />
  </View>
);

const styles = StyleSheet.create({
  // Full-size + opacity 0 (not 1x1): embed pages fingerprint the viewport
  // and silently refuse to serve the real video request to tiny windows —
  // same rationale as DownloadResolverHost's wrapper.
  hidden: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    opacity: 0,
  },
});

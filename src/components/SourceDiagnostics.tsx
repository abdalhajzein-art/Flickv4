import { useMemo } from 'react';
import { Share } from 'react-native';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Text } from '@/components/ui/text';
import { Pressable } from '@/components/ui/pressable';
import { t } from '@/src/i18n';
import { providerDisplayName } from '@/src/providers/strategy';
import { getYoutubeTrace } from '@/src/providers/arabic/youtube';
import { getYoutubeNativeTrace } from '@/src/providers/arabic/youtubeNative';
import { getArabseedTrace } from '@/src/providers/arabic/arabseed';
import { getOpenHostDiagnostics } from '@/src/providers/arabic/openHosts';
import type { ProviderProgress } from '@/src/providers/registry';

interface SourceDiagnosticsProps {
  progress: ProviderProgress[];
  /** Context line (title / S+E) so a pasted report is self-describing. */
  context?: string;
}

/**
 * v3.4.1 — "why did nothing play?" in one muted block under the no-source
 * message.
 *
 * Every empty result used to look identical (search blocked, title not
 * matched, extraction refused) and each field report cost a round-trip of
 * guessing. The engine already knows the answers — this renders them:
 *   • which providers ran and how many links each produced;
 *   • for YouTube: how many videos the searches returned, how many passed
 *     the title/episode gates, and how many extractions succeeded;
 *   • the exact names the resolver searched with (the "Arabic vs English
 *     title" question answered directly).
 * "Share" copies the whole report, so a user can paste it in one tap.
 */
export const SourceDiagnostics = ({
  progress,
  context,
}: SourceDiagnosticsProps) => {
  const trace = getYoutubeTrace();
  // v4.4.0 — the native resolver's lane verdicts (NewPipe / Invidious /
  // Piped / potServer / innertube / on-device mint), for "which lane
  // refused this time" in one pasted line.
  const nativeTrace = getYoutubeNativeTrace();
  // v3.7.8 — the عرب سيد lane's own counters (search / match / watch /
  // links + WHICH host answered): «عرب سيد: 0» was the whole story in the
  // ليل report while the same chain answers 2 links from other networks —
  // the next report carries the reason with it.
  const arabseed = getArabseedTrace();
  // v3.6.2 — one verdict per open host. `Archive.org: 0` used to be the
  // whole story; `Archive.org: 0 (q=3 hits=12 matched=0)` says the site
  // answered and the GATES rejected, while `(err=net)` says the request
  // never left the phone. Different bugs, same zero.
  const openHosts = getOpenHostDiagnostics();

  const arabseedLine = useMemo(() => {
    if (!arabseed) return null;
    const bits = [
      arabseed.search ? `search=${arabseed.search}` : null,
      arabseed.searchHost ? `host=${arabseed.searchHost}` : null,
      arabseed.solve ? `solve=${arabseed.solve}` : null,
      arabseed.lane ? `lane=${arabseed.lane}` : null,
      `matched=${arabseed.matched}`,
      arabseed.watch ? `watch=${arabseed.watch}` : null,
      `links=${arabseed.links}`,
    ].filter(Boolean);
    return `arabseed: ${bits.join(' ')}`;
  }, [arabseed]);

  const providerLine = useMemo(
    () =>
      progress
        .map(
          (entry) =>
            `${providerDisplayName(entry.providerId)}: ${
              entry.status === 'error'
                ? t('src.diag.statusError')
                : String(entry.linkCount)
            }`,
        )
        .join(' · '),
    [progress],
  );

  const youtubeLine = useMemo(() => {
    if (!trace) return t('src.diag.youtubeless');
    if (trace.mode === 'native-stream') {
      if (trace.results === 0) return t('src.diag.empty');
      return t('src.diag.embedStats', {
        results: trace.results,
        matched: trace.matched,
        embeds: trace.embeds,
      });
    }
    if (trace.results === 0) return t('src.diag.empty');
    if (trace.matched > 0 && trace.extractOk === 0) {
      return t('src.diag.zeroExtract');
    }
    return t('src.diag.youtube', {
      results: trace.results,
      matched: trace.matched,
      ok: trace.extractOk,
      tried: trace.extractTried,
    });
  }, [trace]);

  // v4.3.0 — in native-stream mode the provider emits a video identity;
  // playback resolves it to a real HTTP(S) stream through bounded native
  // lanes. Legacy extraction traces keep their old watch/mint lines below.
  const nativeStreamLine = useMemo(
    () =>
      trace?.mode === 'native-stream' ? t('src.diag.embedMode') : null,
    [trace],
  );

  const watchLine = useMemo(() => {
    if (!trace || !trace.watch) return null;
    return t('src.diag.watch', { diag: trace.watch });
  }, [trace]);

  // v3.9.1 — the n-challenge solver's verdict. The one line that
  // separates a SOLVED URL (plays at full speed) from an unsolved one
  // (opens, then throttles to a trickle — the «يحاول التشغيل لكنه
  // يفشل» class).
  const nsigLine = useMemo(
    () => (trace?.nsig ? t('src.diag.nsig', { diag: trace.nsig }) : null),
    [trace],
  );

  /**
   * v3.7.4 — the PLAIN-ARABIC reason. The field reports kept arriving as
   * «ليش ما عم يشتغلو» while the screen showed only `playability=LOGIN_REQUIRED`:
   * true, but unreadable. When every client refused with a sign-in demand,
   * say it in one sentence and name the one thing that fixes it.
   */
  const signInLine = useMemo(() => {
    if (!trace || trace.extractOk > 0) return null;
    if (
      !/LOGIN_REQUIRED/.test(trace.tokenless ?? '') &&
      trace.watch !== 'login-required' &&
      trace.watch !== 'sign-in-wall'
    ) {
      return null;
    }
    return t('src.diag.loginRequired');
  }, [trace]);

  const tokenlessLine = useMemo(
    () =>
      trace?.tokenless
        ? t('src.diag.tokenless', { diag: trace.tokenless })
        : null,
    [trace],
  );

  // v4.1.0 — the revived on-device mint lane's verdict: the one line that
  // separates «السك نجح والروابط جاهزة» (ok:IOS+hls) from a WebView that
  // never loaded (webview-not-live) or a token every client refused.
  const mintLine = useMemo(
    () => (trace?.mint ? t('src.diag.mint', { diag: trace.mint }) : null),
    [trace],
  );

  const report = useMemo(() => {
    const lines = [
      `Flick source report`,
      context ? `title: ${context}` : null,
      `providers: ${providerLine || '-'}`,
      trace
        ? `youtube.names: ${trace.names.join(' | ')}`
        : 'youtube: not run',
      trace ? `youtube.queries: ${trace.queries.join(' | ')}` : null,
      trace && trace.mode === 'native-stream'
        ? `youtube.mode: native-http (search → match → direct HLS/MP4 resolver)`
        : null,
      trace && trace.mode === 'native-stream'
        ? `youtube.results=${trace.results} matched=${trace.matched} identities=${trace.embeds}`
        : trace
          ? `youtube.results=${trace.results} matched=${trace.matched} extracted=${trace.extractOk}/${trace.extractTried}`
          : null,
      openHosts.length
        ? `openHosts: ${openHosts
            .map((host) => {
              const rejects = Object.entries(host.rejects)
                .filter(([, count]) => (count ?? 0) > 0)
                .map(([reason, count]) => `${reason}:${count}`)
                .join(',');
              return (
                `${host.name}[q=${host.queries} hits=${host.hits} matched=${
                  host.matched ? 1 : 0
                } resolved=${host.resolved ? 1 : 0}` +
                `${rejects ? ` rejects={${rejects}}` : ''}` +
                `${host.error ? ` err=${host.error}` : ''}]` +
                `${host.sample ? `\n  sample: ${host.sample}` : ''}` +
                `${host.firstQuery ? `\n  query: ${host.firstQuery}` : ''}`
              );
            })
            .join('\n')}`
        : null,
      trace?.watch ? `youtube.watch: ${trace.watch}` : null,
      trace?.mint ? `youtube.mint: ${trace.mint}` : null,
      trace?.potServer ? `youtube.potServer: ${trace.potServer}` : null,
      trace?.nsig ? `youtube.nsig: ${trace.nsig}` : null,
      trace?.tokenless ? `youtube.tokenless: ${trace.tokenless}` : null,
      nativeTrace
        ? `youtube.native (v4.4.0 lanes): ${Object.entries(
            nativeTrace.lanes,
          )
            .map(([lane, verdict]) => `${lane}=${verdict}`)
            .join(' ')}${nativeTrace.best ? ` best=${nativeTrace.best}` : ''}`
        : null,
      trace &&
      trace.mode !== 'native-stream' &&
      trace.extractOk === 0 &&
      (/LOGIN_REQUIRED/.test(trace.tokenless ?? '') ||
        trace.watch === 'login-required')
        ? 'verdict: youtube demands sign-in for this video (bot check)'
        : null,
      arabseedLine,
    ].filter(Boolean);
    return lines.join('\n');
  }, [context, providerLine, trace, arabseedLine]);

  const share = () => {
    void Share.share({ message: report }).catch(() => {});
  };

  return (
    <Box className="mt-6 w-full max-w-md rounded-lg bg-card/60 p-3">
      <Text size="xs" className="mb-2 text-muted-foreground">
        {t('src.diag.title')}
      </Text>
      <VStack space="xs">
        <Text size="xs" className="text-muted-foreground">
          {t('src.diag.providers')}: {providerLine || '—'}
        </Text>
        {openHosts.map((host) => {
          const topReason = Object.entries(host.rejects)
            .filter(([, count]) => (count ?? 0) > 0)
            .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))[0];
          return (
            <Text key={host.id} size="xs" className="text-muted-foreground">
              {`${host.name}: ${host.matched ? '✓' : String(host.hits)}` +
                ` · q=${host.queries} hits=${host.hits}` +
                (topReason ? ` · ${topReason[0]}×${topReason[1]}` : '') +
                (host.error ? ` · ${host.error}` : '')}
            </Text>
          );
        })}
        <Text size="xs" className="text-muted-foreground">
          {youtubeLine}
        </Text>
        {nativeStreamLine ? (
          <Text size="xs" className="text-muted-foreground">
            {nativeStreamLine}
          </Text>
        ) : null}
        {arabseedLine ? (
          <Text size="xs" className="text-muted-foreground">
            {arabseedLine}
          </Text>
        ) : null}
        {trace ? (
          <>
            <Text size="xs" className="text-muted-foreground">
              {t('src.diag.names', { names: trace.names.join(' · ') })}
            </Text>
            {watchLine ? (
              <Text size="xs" className="text-muted-foreground">
                {watchLine}
              </Text>
            ) : null}
            {nsigLine ? (
              <Text size="xs" className="text-muted-foreground">
                {nsigLine}
              </Text>
            ) : null}
            {tokenlessLine ? (
              <Text size="xs" className="text-muted-foreground">
                {tokenlessLine}
              </Text>
            ) : null}
            {mintLine ? (
              <Text size="xs" className="text-muted-foreground">
                {mintLine}
              </Text>
            ) : null}
            {signInLine ? (
              <Text size="xs" className="text-foreground">
                {signInLine}
              </Text>
            ) : null}
          </>
        ) : null}
      </VStack>
      <HStack className="mt-2 justify-end">
        <Pressable
          onPress={share}
          accessibilityRole="button"
          accessibilityLabel={t('src.diag.copy')}
        >
          <Text size="xs" className="text-primary">
            {t('src.diag.copy')}
          </Text>
        </Pressable>
      </HStack>
    </Box>
  );
};

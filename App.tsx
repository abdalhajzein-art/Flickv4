import { useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { GluestackUIProvider } from '@/components/ui/gluestack-ui-provider';
import { AppNavigator } from '@/src/navigation/AppNavigator';
import { SubtitleSettingsProvider } from '@/src/hooks/useSubtitleSettings';
import { ContinueWatchingProvider } from '@/src/hooks/useContinueWatching';
import { FinishedMoviesProvider } from '@/src/hooks/useFinishedMovies';
import { ServersProvider } from '@/src/hooks/useServers';
import { MyListProvider } from '@/src/hooks/useMyList';
import { CatalogRegionProvider } from '@/src/hooks/useCatalogRegion';
import { HomeDataProvider } from '@/src/hooks/useHomeData';
import { VideoQualityProvider } from '@/src/hooks/useVideoQuality';
import { VideoAspectProvider } from '@/src/hooks/useVideoAspect';
import { PlayerDebugSettingsProvider } from '@/src/hooks/usePlayerDebugSettings';
import { PlaybackSettingsProvider } from '@/src/hooks/usePlaybackSettings';
import { DownloadsProvider } from '@/src/hooks/useDownloads';
import { WatchPartyProvider } from '@/src/hooks/useWatchParty';
import { DownloadResolverHost } from '@/src/components/DownloadResolverHost';
import { EmbedScrapeHost } from '@/src/components/EmbedScrapeHost';
import { CloudflareHost } from '@/src/providers/CloudflareHost';
import { UpdateChecker } from '@/src/components/UpdateChecker';
// v4.7.0 — the render-crash firewall: the field's «احيانا كراش» reports had
// no boundary at all — any render throw killed the process. The boundary
// wraps the visible tree INSIDE the providers, so rooms/downloads/settings
// survive a crash and the recovery card rebuilds the navigator alone.
import { AppErrorBoundary } from '@/src/components/AppErrorBoundary';
import { lockPortrait } from '@/src/utils/orientation';
import { bootstrapDownloadPermissions } from '@/src/utils/downloadPermissions';
import { LanguageProvider, useLanguage } from '@/src/i18n';
import '@/global.css';

/** Re-mounts the whole navigation tree when the app language changes: UI
 *  strings flip instantly via the provider, but TMDB CONTENT (titles,
 *  overviews, episode names, logos) is fetched per language — the key reset
 *  re-runs every screen's fetch in the new language so the app is purely one
 *  language, never a mix. Watch-party sessions, downloads, and every other
 *  provider live ABOVE this boundary and survive the reset; the providers
 *  that cache catalog data (HomeDataProvider) listen to the language
 *  themselves and refetch in place. */
const LocalizedNavigator = () => {
  const { language } = useLanguage();
  return <AppNavigator key={language} />;
};

export default function App() {
  useEffect(() => {
    lockPortrait();
    // Ask for notification permission once, on the very first launch, so
    // downloads can surface progress notifications without silently failing.
    // Subsequent launches are a no-op; the actual Download button re-asks
    // if permission was denied.
    void bootstrapDownloadPermissions();
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <GluestackUIProvider mode="dark">
          {/* LanguageProvider sits ABOVE every data provider: catalog
              fetchers (HomeDataProvider) read the live language to rebuild
              their t()-resolved row titles and refetch TMDB content the
              moment it changes — that is what makes switching languages
              apply WITHOUT a restart. */}
          <LanguageProvider>
          <ServersProvider>
            <MyListProvider>
              <CatalogRegionProvider>
                <HomeDataProvider>
                  <SubtitleSettingsProvider>
                    <VideoQualityProvider>
                      <VideoAspectProvider>
                        <PlayerDebugSettingsProvider>
                          <PlaybackSettingsProvider>
                            <FinishedMoviesProvider>
                              <ContinueWatchingProvider>
                                <DownloadsProvider>
                                  <WatchPartyProvider>
                                      <StatusBar style="light" />
                                      <AppErrorBoundary>
                                      <LocalizedNavigator />
                                      <DownloadResolverHost />
                                      {/* Embed-server scrape slots for the
                                          provider engine's external-servers
                                          lane (v2.7.0) — hidden pages, no
                                          visible UI, same contract as the
                                          download resolver above. */}
                                      <EmbedScrapeHost />
                                      {/* Cloudflare challenge solver for the
                                          provider engine — headless (v2.6.28,
                                          CloudStream's CloudflareKiller
                                          strategy): a 1×1 transparent
                                          touch-through cluster above the
                                          navigator that NEVER renders any
                                          visible UI, especially inside the
                                          player. */}
                                      <CloudflareHost />
                                      <UpdateChecker />
                                      </AppErrorBoundary>
                                  </WatchPartyProvider>
                                </DownloadsProvider>
                              </ContinueWatchingProvider>
                            </FinishedMoviesProvider>
                          </PlaybackSettingsProvider>
                        </PlayerDebugSettingsProvider>
                      </VideoAspectProvider>
                    </VideoQualityProvider>
                  </SubtitleSettingsProvider>
                </HomeDataProvider>
              </CatalogRegionProvider>
            </MyListProvider>
          </ServersProvider>
          </LanguageProvider>
        </GluestackUIProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

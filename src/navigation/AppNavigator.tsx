import { useState } from 'react';
import { Keyboard } from 'react-native';
import {
  NavigationContainer,
  DarkTheme,
  createNavigationContainerRef,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SplashScreen } from '@/src/screens/SplashScreen';
import { DetailScreen } from '@/src/screens/DetailScreen';
import { PlayerScreen } from '@/src/screens/PlayerScreen';
import { RoomScreen } from '@/src/screens/RoomScreen';
import { ViewMoreScreen } from '@/src/screens/ViewMoreScreen';
import { SubtitleSettingsScreen } from '@/src/screens/SubtitleSettingsScreen';
import { ServerSettingsScreen } from '@/src/screens/ServerSettingsScreen';
import { VideoQualitySettingsScreen } from '@/src/screens/VideoQualitySettingsScreen';
import { VideoAspectSettingsScreen } from '@/src/screens/VideoAspectSettingsScreen';
import { RegionSettingsScreen } from '@/src/screens/RegionSettingsScreen';
import { PlaybackPerformanceScreen } from '@/src/screens/PlaybackPerformanceScreen';
import { DisclaimerScreen } from '@/src/screens/DisclaimerScreen';
import { CreditsScreen } from '@/src/screens/CreditsScreen';
import { FinishedMoviesScreen } from '@/src/screens/FinishedMoviesScreen';
import { TabNavigator } from './TabNavigator';
import { PartyLinkHandler } from '@/src/components/party/PartyLinkHandler';
import { PartySessionBar } from '@/src/components/party/PartySessionBar';
import { restoreOrientation } from '@/src/utils/orientation';
import type { RootStackParamList } from './types';

const Stack = createNativeStackNavigator<RootStackParamList>();
const navigationRef = createNavigationContainerRef<RootStackParamList>();

// ORIENTATION OWNERSHIP (fix for the fullscreen rotation loop, the dead
// zones in touch, and the sideways app): exactly ONE mechanism may ever
// call `setRequestedOrientation` on Android — the JS orientation lock in
// `src/utils/orientation.ts` (screens call `lockPortrait` /
// `forceLandscape` / `restoreOrientation` on mount/unmount). The
// per-screen `orientation` option of react-native-screens ALSO maps to
// `setRequestedOrientation`, applied on every push/pop/detach — two
// writers fighting means the activity gets re-created mid-transition and
// touches land on a dead window. So the stack sets NO orientation here;
// the app-level portrait lock in `App.tsx` + each screen's own lock own
// the full lifecycle deterministically. (The option is also what forced
// the standalone Player screen to landscape the moment it was pushed —
// BEFORE playback started, which showed the servers side-nav sideways.)
const navTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: '#000000',
    card: '#000000',
    primary: '#E50914',
    text: '#FFFFFF',
    border: '#1f1f1f',
  },
};

export const AppNavigator = () => {
  const [routeName, setRouteName] = useState<string | undefined>();
  const syncRoute = () => {
    if (!navigationRef.isReady()) return;
    // v3.4.1 — the keyboard was sometimes left floating over the NEXT
    // screen (a search/room-name field kept focus across a transition).
    // Every navigation boundary is a hard dismissal: no screen owns a
    // keyboard it did not open, and a modal that closes without
    // navigating is handled by its own close handler.
    Keyboard.dismiss();
    const current = navigationRef.getCurrentRoute()?.name;
    setRouteName(current);
    // ORIENTATION WATCHDOG (kept): a late force-retry could still land
    // AFTER the player's unmount restore, leaving the whole app sideways.
    // Navigating to a non-playback screen re-asserts the app default so
    // the stuck state heals on the very first navigation. Player and Room
    // own their lock while mounted — never fight them.
    if (current !== 'Player' && current !== 'Room') {
      void restoreOrientation();
    }
  };

  return (
    <NavigationContainer
      ref={navigationRef}
      theme={navTheme}
      onReady={syncRoute}
      onStateChange={syncRoute}
    >
      <PartyLinkHandler />
      <PartySessionBar routeName={routeName} />
        <Stack.Navigator
        initialRouteName="Splash"
        screenOptions={{
          headerShown: false,
          animation: 'slide_from_right',
        }}
      >
        <Stack.Screen
          name="Splash"
          component={SplashScreen}
          options={{ animation: 'fade' }}
        />
        <Stack.Screen
          name="Main"
          component={TabNavigator}
        />
        <Stack.Screen
          name="Detail"
          component={DetailScreen}
          options={{ animation: 'slide_from_bottom' }}
        />
        <Stack.Screen name="ViewMore" component={ViewMoreScreen} />
        <Stack.Screen
          name="SubtitleSettings"
          component={SubtitleSettingsScreen}
        />
        <Stack.Screen name="ServerSettings" component={ServerSettingsScreen} />
        <Stack.Screen
          name="VideoQualitySettings"
          component={VideoQualitySettingsScreen}
        />
        <Stack.Screen
          name="VideoAspectSettings"
          component={VideoAspectSettingsScreen}
        />
        <Stack.Screen name="RegionSettings" component={RegionSettingsScreen} />
        <Stack.Screen
          name="PlaybackPerformance"
          component={PlaybackPerformanceScreen}
        />
        <Stack.Screen name="Disclaimer" component={DisclaimerScreen} />
        <Stack.Screen name="Credits" component={CreditsScreen} />
        <Stack.Screen name="FinishedMovies" component={FinishedMoviesScreen} />
        <Stack.Screen
          name="Room"
          component={RoomScreen}
          options={{ animation: 'fade' }}
        />
        <Stack.Screen
          name="Player"
          component={PlayerScreen}
          options={{ animation: 'fade' }}
        />
      </Stack.Navigator>
    </NavigationContainer>
  );
};

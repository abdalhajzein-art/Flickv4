import { useEffect } from 'react';
import { Linking } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { parsePartyInviteFromUrl } from '@/src/party/protocol';
import type { RootStackParamList } from '@/src/navigation/types';

/**
 * Opens the Room screen when the app is launched (or foregrounded) via
 * `flick://party/<ROOM NAME>?p=<PASSWORD>` or
 * `com.wfrdee.flick://party/…` — the room screen joins with the
 * prefilled password on mount.
 */
export const PartyLinkHandler = () => {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();

  useEffect(() => {
    const open = (url: string | null) => {
      if (!url) return;
      const invite = parsePartyInviteFromUrl(url);
      if (!invite.password && !invite.name) return;
      const roomName = invite.name ?? '';
      const roomPassword = invite.password ?? undefined;
      const state = navigation.getState();
      const current = state?.routes[state.index]?.name;
      if (!current || current === 'Splash') {
        navigation.reset({
          index: 1,
          routes: [
            { name: 'Main' },
            { name: 'Room', params: { roomName, roomPassword } },
          ],
        });
        return;
      }
      navigation.navigate('Room', { roomName, roomPassword });
    };

    void Linking.getInitialURL().then(open);
    const sub = Linking.addEventListener('url', (event) => open(event.url));
    return () => sub.remove();
  }, [navigation]);

  return null;
};

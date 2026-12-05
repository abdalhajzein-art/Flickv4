import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * The "active room" restore entry — persisted when a device is inside a
 * watch party so the app can offer to jump back in after an abrupt exit
 * (Android closes the whole activity when the user dismisses the
 * Picture-in-Picture window, so "PiP X" looks like a crash; the room
 * itself stays alive in the database). Cleared on any proper
 * leave/end and when the room turns out to be dead.
 */
export interface ActiveRoomEntry {
  /** The room's password-derived key (see `roomKeyFromPassword`). */
  code: string;
  /** Display name of the room. */
  name: string;
  /** The room's password — the identity used to re-enter. */
  password: string;
  /** Whether THIS device was the host (host seats are reclaimed). */
  wasHost: boolean;
  at: number;
}

const STORAGE_KEY = 'flick.activeRoom';

export const saveActiveRoom = async (
  entry: Omit<ActiveRoomEntry, 'at'>,
): Promise<void> => {
  await AsyncStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ ...entry, at: Date.now() }),
  ).catch(() => {});
};

export const getActiveRoom = async (): Promise<ActiveRoomEntry | null> => {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveRoomEntry;
    return parsed && parsed.password && parsed.code ? parsed : null;
  } catch {
    return null;
  }
};

export const clearActiveRoom = async (): Promise<void> => {
  await AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
};

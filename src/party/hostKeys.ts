import AsyncStorage from '@react-native-async-storage/async-storage';
import { normalizeRoomKey } from '@/src/party/protocol';

const STORAGE_KEY = 'flick.partyHostKeys';

const readAll = async (): Promise<Record<string, string>> => {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, string>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

/** Saves a host-reclaim key under the room's normalized NAME key. */
export const savePartyHostKey = async (
  roomName: string,
  hostKey: string,
) => {
  const key = normalizeRoomKey(roomName);
  if (!key) return;
  const next = await readAll();
  next[key] = hostKey;
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next)).catch(() => {});
};

export const getPartyHostKey = async (
  roomName: string,
): Promise<string | null> => {
  const key = normalizeRoomKey(roomName);
  if (!key) return null;
  const all = await readAll();
  return all[key] ?? null;
};

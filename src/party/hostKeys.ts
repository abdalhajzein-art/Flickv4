import AsyncStorage from '@react-native-async-storage/async-storage';
import { roomKeyFromPassword } from '@/src/party/protocol';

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

/** Saves a host-reclaim key under the room's password-derived key. */
export const savePartyHostKey = async (
  code: string,
  hostKey: string,
) => {
  if (!code) return;
  const next = await readAll();
  next[code] = hostKey;
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next)).catch(() => {});
};

export const getPartyHostKey = async (code: string): Promise<string | null> => {
  if (!code) return null;
  const all = await readAll();
  return all[code] ?? null;
};

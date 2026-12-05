import AsyncStorage from '@react-native-async-storage/async-storage';
import type { PartyContent } from '@/src/party/protocol';

/** One remembered room, shown on the Rooms tab's "previous rooms" list. */
export interface RoomHistoryEntry {
  code: string;
  title: string;
  posterPath: string | null;
  mediaType: 'movie' | 'tv';
  season?: number;
  episode?: number;
  /** Whether this device hosted the room. */
  wasHost: boolean;
  /** Whether the host set a password (drives the lock icon + join prompt). */
  locked?: boolean;
  at: number;
}

const STORAGE_KEY = 'flick.roomHistory';
const MAX_ENTRIES = 12;

const readAll = async (): Promise<RoomHistoryEntry[]> => {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RoomHistoryEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeAll = async (entries: RoomHistoryEntry[]): Promise<void> => {
  await AsyncStorage.setItem(
    STORAGE_KEY,
    JSON.stringify(entries.slice(0, MAX_ENTRIES)),
  ).catch(() => {});
};

export const getRoomHistory = async (): Promise<RoomHistoryEntry[]> => {
  const entries = await readAll();
  return entries.sort((a, b) => b.at - a.at).slice(0, MAX_ENTRIES);
};

/** Upserts a room by code (newest first, capped) and returns the new list. */
export const saveRoomToHistory = async (
  code: string,
  content: PartyContent | null | undefined,
  wasHost: boolean,
  locked?: boolean,
): Promise<RoomHistoryEntry[]> => {
  const entries = await readAll();
  const prev = entries.find((e) => e.code === code.toUpperCase());
  const next: RoomHistoryEntry = {
    code: code.toUpperCase(),
    title: content?.title || prev?.title || '',
    posterPath: content?.posterPath ?? prev?.posterPath ?? null,
    mediaType: content?.mediaType ?? prev?.mediaType ?? 'movie',
    ...(content?.season != null ? { season: content.season } : {}),
    ...(content?.episode != null ? { episode: content.episode } : {}),
    wasHost: wasHost || !!prev?.wasHost,
    locked: locked ?? prev?.locked ?? false,
    at: Date.now(),
  };
  const merged = [next, ...entries.filter((e) => e.code !== next.code)];
  const sorted = merged.sort((a, b) => b.at - a.at).slice(0, MAX_ENTRIES);
  await writeAll(sorted);
  return sorted;
};

export const removeRoomFromHistory = async (code: string): Promise<void> => {
  const entries = await readAll();
  await writeAll(entries.filter((e) => e.code !== code.toUpperCase()));
};

export const clearRoomHistory = async (): Promise<void> => {
  await AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
};

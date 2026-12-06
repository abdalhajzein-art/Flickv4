import AsyncStorage from '@react-native-async-storage/async-storage';
import { roomKeyFromPassword, type PartyContent } from '@/src/party/protocol';

/**
 * One remembered room, shown on the Rooms tab's "previous rooms" list —
 * each DEVICE keeps its OWN history of the rooms it entered (host or
 * guest). `code` is the room's password-derived key; the password is
 * stored so the entry can re-enter (it is this user's own credential —
 * they typed it to get in).
 */
export interface RoomHistoryEntry {
  code: string;
  name: string;
  title: string;
  posterPath: string | null;
  mediaType: 'movie' | 'tv';
  season?: number;
  episode?: number;
  /** Whether THIS device hosted the room (drives the crown + the REAL
   *  delete; guest entries only ever clean up dead rooms). */
  wasHost: boolean;
  /** The room's password — its identity, kept so the entry can re-enter. */
  password: string;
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

/** Upserts a room by its password-derived key (newest first, capped).
 *  `wasHost` is THIS session's role — never merged with the previous
 *  entry, so joining someone else's room with a recycled password can't
 *  inherit host delete powers. */
export const saveRoomToHistory = async (
  roomName: string,
  content: PartyContent | null | undefined,
  wasHost: boolean,
  password: string,
  locked?: boolean,
): Promise<RoomHistoryEntry[]> => {
  const code = roomKeyFromPassword(password);
  if (!password.trim()) return getRoomHistory();
  const entries = await readAll();
  const prev = entries.find((e) => e.code === code);
  const next: RoomHistoryEntry = {
    code,
    name: roomName.trim() || prev?.name || '',
    title: content?.title || prev?.title || '',
    posterPath: content?.posterPath ?? prev?.posterPath ?? null,
    mediaType: content?.mediaType ?? prev?.mediaType ?? 'movie',
    ...(content?.season != null ? { season: content.season } : {}),
    ...(content?.episode != null ? { episode: content.episode } : {}),
    wasHost,
    password,
    locked: locked ?? prev?.locked ?? false,
    at: Date.now(),
  };
  const merged = [next, ...entries.filter((e) => e.code !== next.code)];
  const sorted = merged.sort((a, b) => b.at - a.at).slice(0, MAX_ENTRIES);
  await writeAll(sorted);
  return sorted;
};

export const removeRoomFromHistory = async (password: string): Promise<void> => {
  const code = roomKeyFromPassword(password);
  const entries = await readAll();
  await writeAll(entries.filter((e) => e.code !== code));
};

/** Removes a room from history by its password-derived KEY — used when a
 *  room dies (host ended it for everyone / last member out / node gone)
 *  so a dead ephemeral room leaves no trace, not even in the Rooms list.
 *  Live rooms (host left via transfer) keep their entry for re-entry. */
export const removeRoomFromHistoryByCode = async (
  code: string,
): Promise<void> => {
  if (!code) return;
  const entries = await readAll();
  await writeAll(entries.filter((e) => e.code !== code));
};

export const clearRoomHistory = async (): Promise<void> => {
  await AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
};

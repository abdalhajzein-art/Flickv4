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
  mediaType: 'movie' | 'tv' | 'youtube' | 'channel';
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

/** Module-level memory of the room this device is CURRENTLY in (set by
 *  useWatchParty on join/create, cleared on leave/end). The Rooms tab uses
 *  it to hide the live room from the "previous rooms" list — the live room
 *  already has its own card at the top (the active-room card / restore
 *  banner), and showing BOTH was the reported duplicate: a host who pressed
 *  back (temporary exit, room still alive) saw the same room twice, and
 *  the history copy could even claim "guest" because
 *  `saveRoomToHistory` re-writes the entry with the current session's role
 *  on later renders. Purely in-memory — AsyncStorage is not touched, so
 *  the entry resurfaces as a normal re-enterable history row the moment
 *  the room actually ends or this device leaves it for good. */
let currentRoomCode: string | null = null;

export const keepOutCurrentRoom = (code: string | null): void => {
  currentRoomCode = code;
};

/** The room this device is currently inside (null when none). */
export const getCurrentRoomCode = (): string | null => currentRoomCode;

/** History entries WITHOUT the live room — what the Rooms tab renders. */
export const getRoomHistoryWithoutCurrent = async (): Promise<
  RoomHistoryEntry[]
> => {
  const entries = await getRoomHistory();
  if (!currentRoomCode) return entries;
  return entries.filter((e) => e.code !== currentRoomCode);
};

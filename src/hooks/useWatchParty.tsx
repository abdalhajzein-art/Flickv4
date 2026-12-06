import { t } from '@/src/i18n';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState } from 'react-native';
import { WATCH_PARTY_CONFIG } from '@/src/config/env';
import { FirebasePartyClient } from '@/src/party/FirebasePartyClient';
import {
  PARTY_LOBBY_CONTENT,
  roomKeyFromPassword,
  type ClientMessage,
  type PartyChatLine,
  type PartyClientKind,
  type PartyClock,
  type PartyContent,
  type PartyRole,
  type PartyRoom,
  type ServerMessage,
} from '@/src/party/protocol';
import { getPartyHostKey, savePartyHostKey } from '@/src/party/hostKeys';
import {
  clearActiveRoom,
  getActiveRoom,
  saveActiveRoom,
} from '@/src/party/activeRoom';
import { removeRoomFromHistoryByCode } from '@/src/party/roomHistory';
import {
  deviceDisplayName,
  getPartyDisplayName,
  savePartyDisplayName,
} from '@/src/party/displayName';

type Listener = (msg: ServerMessage) => void;

interface WatchPartyContextValue {
  enabled: boolean;
  connected: boolean;
  room: PartyRoom | null;
  memberId: string | null;
  role: PartyRole | null;
  error: string | null;
  displayName: string;
  setDisplayName: (next: string) => Promise<string>;
  chat: PartyChatLine[];
  joinNotice: string | null;
  /** Host-hands-off / control-grant toasts ("أصبحت مضيف الغرفة"…). */
  hostNotice: string | null;
  /**
   * Creates a room. The room's identity is its PASSWORD (the key is
   * derived from it); `name` is only a display label. `content` is
   * optional — rooms created from the Rooms tab start empty (lobby,
   * chat-ready) and the host picks a title from inside the room.
   */
  createRoom: (opts: {
    name: string;
    password: string;
    content?: PartyContent;
    clock?: PartyClock;
  }) => Promise<PartyRoom>;
  /**
   * Joins a room by PASSWORD ONLY — the password identifies the room, so
   * guests never type the room's display name.
   */
  joinRoom: (password: string, kind?: PartyClientKind) => Promise<PartyRoom>;
  /** Leave the room. Hosts hand the room to the longest-standing member
   *  (or end it if they're alone); guests just step out. */
  leaveRoom: () => void;
  /** Host-only: end the session for EVERYONE (the node is deleted). */
  endRoom: () => void;
  /** Host-only: let a member control playback (or take it away). */
  grantControl: (memberId: string, canControl: boolean) => void;
  /** Whether this device's member can control playback (host: always). */
  canControl: boolean;
  /** The current room's password (its identity) — for history/restore. */
  roomPassword: string | null;
  /** Checks a room's aliveness without joining (restore banner). */
  peekRoom: (
    password: string,
  ) => Promise<{ name: string; members: number } | null>;
  /**
   * REALLY deletes a room node from the database (the history list's
   * delete). `asHost` = this device created the room (unconditional);
   * guests only delete rooms whose host has gone silent.
   */
  deleteRoom: (password: string, asHost: boolean) => Promise<boolean>;
  send: (msg: ClientMessage) => void;
  subscribe: (listener: Listener) => () => void;
}

const WatchPartyContext = createContext<WatchPartyContextValue>({
  enabled: false,
  connected: false,
  room: null,
  memberId: null,
  role: null,
  error: null,
  displayName: 'Flick user',
  setDisplayName: async () => 'Flick user',
  chat: [],
  joinNotice: null,
  hostNotice: null,
  createRoom: async () => {
    throw new Error('Watch party is not configured');
  },
  joinRoom: async () => {
    throw new Error('Watch party is not configured');
  },
  leaveRoom: () => {},
  endRoom: () => {},
  grantControl: () => {},
  canControl: false,
  roomPassword: null,
  peekRoom: async () => null,
  deleteRoom: async () => false,
  send: () => {},
  subscribe: () => () => {},
});

export const WatchPartyProvider = ({ children }: { children: React.ReactNode }) => {
  const enabled = WATCH_PARTY_CONFIG.enabled;
  const clientRef = useRef<FirebasePartyClient | null>(null);
  const listenersRef = useRef(new Set<Listener>());
  const roomRef = useRef<PartyRoom | null>(null);
  const memberIdRef = useRef<string | null>(null);
  const passwordRef = useRef<string | null>(null);
  const roleRef = useRef<PartyRole | null>(null);
  const [room, setRoom] = useState<PartyRoom | null>(null);
  const [memberId, setMemberId] = useState<string | null>(null);
  const [roomPassword, setRoomPassword] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chat, setChat] = useState<PartyChatLine[]>([]);
  const [joinNotice, setJoinNotice] = useState<string | null>(null);
  const [hostNotice, setHostNotice] = useState<string | null>(null);
  const seenMembersRef = useRef<Set<string> | null>(null);
  roomRef.current = room;
  memberIdRef.current = memberId;
  roleRef.current =
    room && memberId ? (room.hostId === memberId ? 'host' : 'guest') : null;

  const [displayName, setDisplayNameState] = useState(deviceDisplayName);
  const displayNameRef = useRef(displayName);
  displayNameRef.current = displayName;

  useEffect(() => {
    void getPartyDisplayName().then((name) => {
      displayNameRef.current = name;
      setDisplayNameState(name);
    });
  }, []);

  const setDisplayName = useCallback(async (next: string) => {
    const saved = await savePartyDisplayName(next);
    displayNameRef.current = saved;
    setDisplayNameState(saved);
    return saved;
  }, []);

  const role: PartyRole | null = roleRef.current;

  const myMember = useMemo(
    () => (room && memberId ? room.members.find((m) => m.id === memberId) : null),
    [room, memberId],
  );

  const canControl = role === 'host' || !!myMember?.canControl;

  const ensureClient = useCallback(async () => {
    if (!WATCH_PARTY_CONFIG.url) {
      throw new Error('Set EXPO_PUBLIC_WATCH_PARTY_URL to enable watch party.');
    }
    if (!clientRef.current) {
      const client = new FirebasePartyClient(WATCH_PARTY_CONFIG.url);
      client.subscribe((msg) => {
        if (msg.type === 'state') {
          setRoom(msg.room);
          setError((prev) => (prev === 'Host is away' ? null : prev));
        }
        if (msg.type === 'clock' && roomRef.current) {
          setRoom({ ...roomRef.current, clock: msg.clock });
        }
        if (msg.type === 'episode' && roomRef.current) {
          setRoom({
            ...roomRef.current,
            content: {
              ...roomRef.current.content,
              season: msg.season,
              episode: msg.episode,
            },
            source: null,
            embedUrl: null,
            subtitles: null,
            browsing: false,
          });
        }
        if (msg.type === 'browse' && roomRef.current) {
          setRoom({
            ...roomRef.current,
            source: null,
            embedUrl: null,
            subtitles: null,
            browsing: true,
          });
        }
        if (msg.type === 'content' && roomRef.current) {
          setRoom({
            ...roomRef.current,
            content: msg.content,
            source: null,
            embedUrl: null,
            subtitles: null,
            browsing: false,
          });
        }
        if (msg.type === 'source' && roomRef.current) {
          setRoom({
            ...roomRef.current,
            source: msg.source,
            embedUrl: msg.embedUrl,
          });
        }
        if (msg.type === 'subtitles' && roomRef.current) {
          setRoom({ ...roomRef.current, subtitles: msg.subtitles });
        }
        if (msg.type === 'chat') {
          setChat((prev) => [...prev, { from: msg.from, text: msg.text, at: msg.at }]);
        }
        if (msg.type === 'role') {
          setHostNotice(
            msg.role === 'host'
              ? t('room.hostNotice.host')
              : t('room.hostNotice.notHost'),
          );
        }
        if (msg.type === 'granted') {
          setHostNotice(
            msg.canControl
              ? t('room.hostNotice.granted')
              : t('room.hostNotice.revoked'),
          );
        }
        if (msg.type === 'ended') {
          setRoom(null);
          setMemberId(null);
          setRoomPassword(null);
          setConnected(false);
          setChat([]);
          clientRef.current = null;
          void clearActiveRoom();
          // A dead ephemeral room leaves no trace — erase the Rooms tab
          // history entry too (host ended for everyone / last member
          // out / node gone). Live rooms keep their entry for re-entry.
          if (msg.code) void removeRoomFromHistoryByCode(msg.code);
        }
        if (msg.type === 'error') setError(msg.message);
        for (const listener of listenersRef.current) listener(msg);
      });
      clientRef.current = client;
    }
    await clientRef.current.connect();
    setConnected(true);
    return clientRef.current;
  }, []);

  const createRoom = useCallback(
    async ({
      name,
      password,
      content,
      clock,
    }: {
      name: string;
      password: string;
      content?: PartyContent;
      clock?: PartyClock;
    }) => {
      setError(null);
      const client = await ensureClient();
      setChat([]);
      const res = await client.create(
        name,
        displayNameRef.current,
        content ?? PARTY_LOBBY_CONTENT,
        'player',
        clock,
        password,
      );
      if (res.hostKey) void savePartyHostKey(res.room.code, res.hostKey);
      setMemberId(res.memberId);
      setRoom(res.room);
      setRoomPassword(password);
      passwordRef.current = password;
      void saveActiveRoom({
        code: res.room.code,
        name: res.room.name,
        password,
        wasHost: true,
      });
      return res.room;
    },
    [ensureClient],
  );

  const joinRoom = useCallback(
    async (password: string, kind: PartyClientKind = 'player') => {
      setError(null);
      const client = await ensureClient();
      setChat([]);
      // Host seats are reclaimed via the saved host key (kept under the
      // room's password-derived key).
      const hostKey =
        (await getPartyHostKey(roomKeyFromPassword(password))) ?? undefined;
      const res = await client.join(
        displayNameRef.current,
        kind,
        hostKey,
        password,
      );
      const iAmHost = res.room.hostId === res.memberId;
      setMemberId(res.memberId);
      setRoom(res.room);
      setRoomPassword(password);
      passwordRef.current = password;
      void saveActiveRoom({
        code: res.room.code,
        name: res.room.name,
        password,
        wasHost: iAmHost,
      });
      return res.room;
    },
    [ensureClient],
  );

  const send = useCallback((msg: ClientMessage) => {
    clientRef.current?.send(msg);
  }, []);

  const subscribe = useCallback((listener: Listener) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const leaveRoom = useCallback(() => {
    clientRef.current?.send({ type: 'leave' });
    clientRef.current?.disconnect();
    clientRef.current = null;
    setRoom(null);
    setMemberId(null);
    setRoomPassword(null);
    setConnected(false);
    setChat([]);
    void clearActiveRoom();
  }, []);

  const endRoom = useCallback(() => {
    clientRef.current?.send({ type: 'end' });
    clientRef.current?.disconnect();
    clientRef.current = null;
    setRoom(null);
    setMemberId(null);
    setRoomPassword(null);
    setConnected(false);
    setChat([]);
    void clearActiveRoom();
  }, []);

  const grantControl = useCallback((targetId: string, can: boolean) => {
    clientRef.current?.send({
      type: 'grant',
      memberId: targetId,
      canControl: can,
    });
  }, []);

  const peekRoom = useCallback(
    async (password: string) => {
      const client = await ensureClient();
      return client.peek(password);
    },
    [ensureClient],
  );

  /** REALLY deletes a room node from the database (history delete).
   * `asHost` = this device created the room (unconditional); guests only
   * delete rooms whose host has gone silent. */
  const deleteRoom = useCallback(
    async (password: string, asHost: boolean): Promise<boolean> => {
      const client = await ensureClient();
      return client.deleteRoom(password, asHost);
    },
    [ensureClient],
  );

  // Refresh presence the instant the app returns to the foreground —
  // JS timers may have been frozen while backgrounded, and members are
  // waiting on this device's lastSeen (a host must not let its room look
  // dead just because they switched apps).
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        clientRef.current?.refreshPresence();
      }
    });
    return () => sub.remove();
  }, []);

  // Auto-clear a stale toast.
  useEffect(() => {
    if (!hostNotice) return;
    const timer = setTimeout(() => setHostNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [hostNotice]);

  useEffect(() => {
    if (!room) {
      seenMembersRef.current = null;
      setJoinNotice(null);
      return;
    }
    const nextIds = new Set(room.members.map((m) => m.id));
    if (seenMembersRef.current == null) {
      seenMembersRef.current = nextIds;
      return;
    }
    for (const member of room.members) {
      if (!seenMembersRef.current.has(member.id) && member.id !== memberId) {
        setJoinNotice(member.displayName);
      }
    }
    seenMembersRef.current = nextIds;
  }, [memberId, room]);

  useEffect(() => {
    if (!joinNotice) return;
    const timer = setTimeout(() => setJoinNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [joinNotice]);

  const value = useMemo(
    () => ({
      enabled,
      connected,
      room,
      memberId,
      role,
      error,
      displayName,
      setDisplayName,
      chat,
      joinNotice,
      hostNotice,
      createRoom,
      joinRoom,
      leaveRoom,
      endRoom,
      grantControl,
      canControl,
      roomPassword,
      peekRoom,
      deleteRoom,
      send,
      subscribe,
    }),
    [
      enabled,
      connected,
      room,
      memberId,
      role,
      error,
      displayName,
      setDisplayName,
      chat,
      joinNotice,
      hostNotice,
      createRoom,
      joinRoom,
      leaveRoom,
      endRoom,
      grantControl,
      canControl,
      roomPassword,
      peekRoom,
      deleteRoom,
      send,
      subscribe,
    ],
  );

  return (
    <WatchPartyContext.Provider value={value}>
      {children}
    </WatchPartyContext.Provider>
  );
};

export const useWatchParty = () => useContext(WatchPartyContext);

/** The persisted active-room entry helpers (restore banner). */
export { getActiveRoom, clearActiveRoom, saveActiveRoom } from '@/src/party/activeRoom';

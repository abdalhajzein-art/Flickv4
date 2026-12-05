import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { WATCH_PARTY_CONFIG } from '@/src/config/env';
import { FirebasePartyClient } from '@/src/party/FirebasePartyClient';
import {
  PARTY_LOBBY_CONTENT,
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
  /**
   * Creates a room identified by its user-chosen NAME (rooms are joined
   * by name + optional password — no more random codes). `content` is
   * optional — rooms created from the Rooms tab start empty (lobby,
   * chat-ready) and the host picks a title from inside the room.
   */
  createRoom: (opts: {
    name: string;
    password?: string;
    content?: PartyContent;
    clock?: PartyClock;
  }) => Promise<PartyRoom>;
  joinRoom: (
    code: string,
    kind?: PartyClientKind,
    password?: string,
  ) => Promise<PartyRoom>;
  leaveRoom: () => void;
  /**
   * REALLY deletes a room node from the database (the history list's
   * delete). `asHost` = this device created the room (unconditional);
   * guests only delete rooms whose host has gone silent.
   */
  deleteRoom: (name: string, asHost: boolean) => Promise<boolean>;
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
  createRoom: async () => {
    throw new Error('Watch party is not configured');
  },
  joinRoom: async () => {
    throw new Error('Watch party is not configured');
  },
  leaveRoom: () => {},
  deleteRoom: async () => false,
  send: () => {},
  subscribe: () => () => {},
});

export const WatchPartyProvider = ({ children }: { children: ReactNode }) => {
  const enabled = WATCH_PARTY_CONFIG.enabled;
  const clientRef = useRef<FirebasePartyClient | null>(null);
  const listenersRef = useRef(new Set<Listener>());
  const roomRef = useRef<PartyRoom | null>(null);
  const [room, setRoom] = useState<PartyRoom | null>(null);
  const [memberId, setMemberId] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chat, setChat] = useState<PartyChatLine[]>([]);
  const [joinNotice, setJoinNotice] = useState<string | null>(null);
  const seenMembersRef = useRef<Set<string> | null>(null);
  roomRef.current = room;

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

  const role: PartyRole | null = useMemo(() => {
    if (!room || !memberId) return null;
    return room.hostId === memberId ? 'host' : 'guest';
  }, [room, memberId]);

  const ensureClient = useCallback(async () => {
    if (!WATCH_PARTY_CONFIG.url) {
      throw new Error('Set EXPO_PUBLIC_WATCH_PARTY_URL to enable watch party.');
    }
    if (!clientRef.current) {
      const client = new FirebasePartyClient(WATCH_PARTY_CONFIG.url);
      client.subscribe((msg) => {
        if (msg.type === 'state') {
          setRoom(msg.room);
          if (msg.room.members.some((m) => m.id === msg.room.hostId || m.role === 'host')) {
            setError((prev) => (prev === 'Host is away' ? null : prev));
          }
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
        if (msg.type === 'ended') {
          setRoom(null);
          setMemberId(null);
          setConnected(false);
          setChat([]);
          clientRef.current = null;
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
      password?: string;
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
      return res.room;
    },
    [ensureClient],
  );

  const joinRoom = useCallback(
    async (
      code: string,
      kind: PartyClientKind = 'player',
      password?: string,
    ) => {
      setError(null);
      const client = await ensureClient();
      setChat([]);
      const hostKey = (await getPartyHostKey(code)) ?? undefined;
      const res = await client.join(
        code,
        displayNameRef.current,
        kind,
        hostKey,
        password,
      );
      setMemberId(res.memberId);
      setRoom(res.room);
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

  const leaveRoom = useCallback(() => {
    clientRef.current?.send({ type: 'leave' });
    clientRef.current?.disconnect();
    clientRef.current = null;
    setRoom(null);
    setMemberId(null);
    setConnected(false);
    setChat([]);
  }, []);

  /** REALLY deletes a room node from the database (history delete).
   * `asHost` = this device created the room (unconditional); guests only
   * delete rooms whose host has gone silent. */
  const deleteRoom = useCallback(
    async (name: string, asHost: boolean): Promise<boolean> => {
      const client = await ensureClient();
      return client.deleteRoom(name, asHost);
    },
    [ensureClient],
  );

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
      createRoom,
      joinRoom,
      leaveRoom,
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
      createRoom,
      joinRoom,
      leaveRoom,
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

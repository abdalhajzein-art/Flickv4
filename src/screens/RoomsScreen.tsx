import { useCallback, useEffect, useRef, useState } from 'react';
import { useIsFocused } from '@react-navigation/native';
import {
  Lock,
  Plus,
  Users,
  Video,
  Crown,
  Trash2,
  Zap,
} from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Heading } from '@/components/ui/heading';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Image } from '@/components/ui/image';
import { Input, InputField } from '@/components/ui/input';

// Focus-chain ref: gluestack's InputField forwards the ref to the RN
// TextInput at runtime, but its TS prop type mis-declares it as
// TextInputProps (no .focus). This helper bridges the declared type to
// the real instance.
type InputFieldRef = React.ComponentRef<typeof InputField> & {
  focus?: () => void;
};

import { Modal, Pressable, ScrollView, StyleSheet } from 'react-native';
import { Spinner } from '@/components/ui/spinner';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Focusable } from '@/src/components/Focusable';
import { useWatchParty } from '@/src/hooks/useWatchParty';
import { useLanguage } from '@/src/i18n';
import { WATCH_PARTY_CONFIG } from '@/src/config/env';
import { PARTY_DISPLAY_NAME_MAX } from '@/src/party/displayName';
import {
  getRoomHistoryWithoutCurrent,
  clearRoomHistory,
  removeRoomFromHistory,
  type RoomHistoryEntry,
} from '@/src/party/roomHistory';
import {
  clearActiveRoom,
  getActiveRoom,
} from '@/src/party/activeRoom';
import {
  roomNameError,
  roomPasswordError,
  ROOM_NAME_MAX,
} from '@/src/party/protocol';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import type { RootStackParamList } from '@/src/navigation/types';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';

type Nav = NativeStackNavigationProp<RootStackParamList>;

const posterUrl = (entry: RoomHistoryEntry): string | null => {
  if (!entry.posterPath) return null;
  if (/^https?:\/\//i.test(entry.posterPath)) return entry.posterPath;
  return `https://image.tmdb.org/t/p/w185${entry.posterPath}`;
};

/**
 * The "الغرف" tab: previous rooms, a Create button (room without a title,
 * ready to chat) and a Join button (room code only). Entering a room pushes
 * the vertical Room screen.
 */
export const RoomsScreen = () => {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<Nav>();
  const { tt } = useLanguage();
  const isFocused = useIsFocused();
  const {
    enabled,
    room: activeRoom,
    createRoom,
    joinRoom,
    peekRoom,
    deleteRoom,
    displayName,
    setDisplayName,
  } = useWatchParty();

  const [history, setHistory] = useState<RoomHistoryEntry[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);

  // History WITHOUT the room this device is currently inside — the live
  // room already has its own active-room card up top; showing it in both
  // places was the reported duplicate (a host who pressed back — temporary
  // exit — saw the room twice, the history copy even claiming "guest").
  // The hidden entry resurfaces automatically once the room is left for
  // good (see roomHistory.keepOutCurrentRoom).
  const loadHistory = useCallback(() => {
    void getRoomHistoryWithoutCurrent().then(setHistory);
  }, []);

  useEffect(() => {
    if (isFocused) loadHistory();
  }, [isFocused, loadHistory, activeRoom?.content.title, activeRoom?.code]);

  // DEAD-ROOM SWEEP (the reported "ended room still in the list" bug):
  // a room can die while this tab was NOT the screen writing its history
  // (host ended it from another device's dialog, the node vanished, the
  // host went silent). The `ended` broadcast only cleans up on devices
  // that were CONNECTED at that instant — a room that died between this
  // tab's renders leaves a stale entry that will never self-heal.
  // On each focus (and after every history reload), PEEK every entry:
  // a room that no longer answers is deleted from the list AND its node
  // is swept from the database. Live rooms keep their entry untouched.
  const sweepDeadRooms = useCallback(
    (entries: RoomHistoryEntry[]) => {
      if (!enabled) return;
      void Promise.allSettled(
        entries.map(async (entry) => {
          const peek = await peekRoom(entry.password).catch(() => null);
          if (peek) return; // alive — keep it
          // No live host: a guest-side history entry cannot kill a live
          // room, so use the same guarded delete the trash button uses
          // (host entries delete outright, guest entries only dead ones).
          await deleteRoom(entry.password, entry.wasHost).catch(() => {});
          await removeRoomFromHistory(entry.password);
          setHistory((prev) => prev.filter((e) => e.code !== entry.code));
        }),
      );
    },
    [enabled, peekRoom, deleteRoom],
  );

  // Sweep once per focus (when entering the tab). loadHistory above runs
  // in the same effect cycle; the sweep reads the freshly-set entries via
  // a short deferral so it doesn't race the state write.
  useEffect(() => {
    if (!isFocused) return;
    const timer = setTimeout(() => {
      void getRoomHistoryWithoutCurrent().then((entries) => {
        sweepDeadRooms(entries);
      });
    }, 400);
    return () => clearTimeout(timer);
  }, [isFocused, sweepDeadRooms]);

  // ---------------------------------------------------------------- deletes

  /**
   * Deleting a history entry is a REAL delete: rooms this device hosted
   * are removed from the database outright (a host's "delete" ends the
   * room for everyone); guest entries only clean up dead rooms —
   * clearing my own history can never kill someone else's live room.
   */
  const deleteEntry = useCallback(
    (entry: RoomHistoryEntry) => {
      setHistory((prev) => prev.filter((e) => e.code !== entry.code));
      void removeRoomFromHistory(entry.password);
      void deleteRoom(entry.password, entry.wasHost).catch(() => {});
    },
    [deleteRoom],
  );

  const clearAll = useCallback(() => {
    const entries = history;
    setHistory([]);
    void clearRoomHistory();
    // Real deletion from the database, entry by entry (same host/dead
    // guard as the per-room delete). Old entries without a stored
    // password simply drop out of the local history.
    void Promise.allSettled(
      entries.map((e) => deleteRoom(e.password, e.wasHost)),
    );
  }, [history, deleteRoom]);

  // ---------------------------------------------------------------- create

  const [nameDraft, setNameDraft] = useState(displayName);
  const [roomName, setRoomName] = useState('');
  const [roomPassword, setRoomPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Focus chain for the create/join forms: name ↦ room name ↦ password.
  // The `next` return key on each field focuses the next ref; the last
  // field's `go` submits. No "Done" key anywhere on Android (RN 0.86 maps
  // every missing/invalid returnKeyType to IME_ACTION_DONE — the reported
  // button — so forms must chain explicit next/go keys instead).
  const createRoomNameRef = useRef<InputFieldRef>(null);
  const createPasswordRef = useRef<InputFieldRef>(null);
  const joinPasswordRef = useRef<InputFieldRef>(null);

  useEffect(() => {
    setNameDraft(displayName);
  }, [displayName]);

  const onCreate = useCallback(async () => {
    if (!enabled || busy) return;
    const invalid = roomNameError(roomName);
    if (invalid) {
      setError(invalid);
      return;
    }
    // The password is the room's identity — same validation as the client.
    const invalidPassword = roomPasswordError(roomPassword);
    if (invalidPassword) {
      setError(invalidPassword);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await setDisplayName(nameDraft);
      await createRoom({
        name: roomName.trim(),
        password: roomPassword.trim(),
      });
      setCreateOpen(false);
      setRoomName('');
      setRoomPassword('');
      navigation.navigate('Room', {});
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('rooms.err.create'));
    } finally {
      setBusy(false);
    }
  }, [enabled, busy, nameDraft, setDisplayName, createRoom, roomName, roomPassword, navigation]);

  // ------------------------------------------------------------------ join

  const [joinPassword, setJoinPassword] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  /** The room is identified by its PASSWORD — that's all a guest needs
   *  (plus their own display name). */
  const onJoin = useCallback(
    async (rawPassword?: string) => {
      if (!enabled || busy) return;
      const password = (rawPassword ?? joinPassword).trim();
      const invalidPassword = roomPasswordError(password);
      if (invalidPassword) {
        setJoinError(invalidPassword);
        return;
      }
      setBusy(true);
      setJoinError(null);
      try {
        await setDisplayName(nameDraft);
        await joinRoom(password);
        setJoinOpen(false);
        setJoinPassword('');
        setActiveBanner(null);
        // NO roomName param: the join already happened — passing the name
        // re-armed the Room screen's guest-entry gate ("الغرفة «name»" +
        // name/password inputs) even though we're already IN the room.
        // The joined room state (context) is all the screen needs.
        navigation.navigate('Room', {});
      } catch (e) {
        const message = e instanceof Error ? e.message : tt('party.err.joinFailed');
        setJoinError(message);
        // The room is gone — a dead ephemeral room leaves no trace: drop
        // the history entry that pointed at it (manually typed passwords
        // were never in the history list anyway).
        if (message.includes('لا توجد غرفة') || message.includes('No room with')) {
          setHistory((prev) =>
            prev.filter((e) => e.password.trim() !== password),
          );
          void removeRoomFromHistory(password);
        }
      } finally {
        setBusy(false);
      }
    },
    [enabled, busy, nameDraft, joinPassword, setDisplayName, joinRoom, navigation],
  );

  const rejoin = useCallback(
    (entry: RoomHistoryEntry) => {
      if (busy) return;
      // The stored password IS the identity — prefilled, one tap to enter.
      setJoinPassword(entry.password);
      setJoinError(null);
      setJoinOpen(true);
    },
    [busy],
  );

  // --------------------------------------------------- active-room banner

  // After an abrupt exit (Android kills the activity when the user
  // dismisses the PiP window, or the app was killed in the background)
  // the room itself is still alive — offer a one-tap way back in.
  const [activeBanner, setActiveBanner] = useState<{
    name: string;
    password: string;
  } | null>(null);

  useEffect(() => {
    if (!isFocused) return;
    if (activeRoom) {
      setActiveBanner(null);
      return;
    }
    let cancelled = false;
    void getActiveRoom().then((entry) => {
      if (cancelled) return;
      if (!entry) {
        setActiveBanner(null);
        return;
      }
      void peekRoom(entry.password).then((peek) => {
        if (cancelled) return;
        if (peek) {
          setActiveBanner({ name: peek.name || entry.name, password: entry.password });
        } else {
          // The room is gone — stop offering it.
          setActiveBanner(null);
          void clearActiveRoom();
        }
      });
    });
    return () => {
      cancelled = true;
    };
  }, [isFocused, activeRoom, peekRoom]);

  const goActive = useCallback(() => {
    navigation.navigate('Room', {});
  }, [navigation]);

  // ---------------------------------------------------------------- render

  return (
    <Box className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <HStack space="sm" className="items-center px-4 pb-2 pt-3">
        <Icon as={Users} size="lg" className="text-primary" />
        <Heading size="2xl" bold className="text-foreground">
          {tt('rooms.heading')}
        </Heading>
      </HStack>

      <ScrollView
        className="flex-1"
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 24 }}
      >
        {!enabled ? (
          <Box className="mt-6 rounded-xl border border-border bg-card px-4 py-6">
            <Text className="text-center text-muted-foreground">
              {tt('rooms.disabled')}
            </Text>
          </Box>
        ) : (
          <>
            {activeRoom && (
              <Focusable
                onPress={goActive}
                className="mb-4 flex-row items-center rounded-xl border border-primary/50 bg-primary/10 p-3"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                <Icon as={Video} size="lg" className="text-primary" />
                <VStack className="min-w-0 flex-1 px-3">
                  <Text bold className="text-foreground">
                    {tt('rooms.activeRoom', { name: activeRoom.name || activeRoom.code })}
                  </Text>
                  <Text size="xs" numberOfLines={1} className="text-muted-foreground">
                    {activeRoom.content.title || tt('rooms.chatRoom')}
                  </Text>
                </VStack>
                <Text size="sm" bold className="text-primary">
                  {tt('rooms.back')}
                </Text>
              </Focusable>
            )}

            <HStack space="md" className="mb-6">
              <Focusable
                onPress={() => {
                  setError(null);
                  setCreateOpen(true);
                }}
                className="flex-1 items-center rounded-xl bg-primary px-4 py-4"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                <HStack space="sm" className="items-center">
                  <Icon as={Plus} size="lg" className="text-primary-foreground" />
                  <Text bold size="lg" className="text-primary-foreground">
                    {tt('rooms.createTitle')}
                  </Text>
                </HStack>
              </Focusable>
              <Focusable
                onPress={() => {
                  setJoinError(null);
                  setJoinOpen(true);
                }}
                className="flex-1 items-center rounded-xl border border-border px-4 py-4"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                <HStack space="sm" className="items-center">
                  <Icon as={Users} size="lg" className="text-foreground" />
                  <Text bold size="lg" className="text-foreground">
                    {tt('rooms.join')}
                  </Text>
                </HStack>
              </Focusable>
            </HStack>

            {activeBanner && (
              <Pressable
                onPress={() => void onJoin(activeBanner.password)}
                className="mb-3 flex-row items-center rounded-xl border border-primary/40 bg-primary/10 px-4 py-3"
              >
                <Icon as={Zap} size="sm" className="text-primary" />
                <VStack className="min-w-0 flex-1 px-3">
                  <Text bold size="sm" className="text-foreground">
                    {tt('rooms.activeBanner', { name: activeBanner.name })}
                  </Text>
                  <Text size="xs" className="text-muted-foreground">
                    {tt('rooms.tapBack')}
                  </Text>
                </VStack>
                <Text size="sm" bold className="text-primary">
                  {tt('rooms.back')}
                </Text>
              </Pressable>
            )}

            <HStack space="sm" className="mb-3 items-center justify-between">
              <Text size="sm" bold className="text-muted-foreground">
                {tt('rooms.featured')}
              </Text>
              {history.length > 0 && (
                <Pressable
                  onPress={clearAll}
                  hitSlop={8}
                >
                  <HStack space="xs" className="items-center">
                    <Icon as={Trash2} size="xs" className="text-muted-foreground" />
                    <Text size="xs" className="text-muted-foreground">
                      {tt('rooms.clear')}
                    </Text>
                  </HStack>
                </Pressable>
              )}
            </HStack>

            {history.length === 0 ? (
              <Box className="rounded-xl border border-border bg-card px-4 py-6">
                <Text size="sm" className="text-center text-muted-foreground">
                  {tt('rooms.empty')}
                </Text>
              </Box>
            ) : (
              <VStack space="sm">
                {history.map((entry) => {
                  const poster = posterUrl(entry);
                  return (
                    <Focusable
                      key={entry.code}
                      onPress={() => rejoin(entry)}
                      className="flex-row items-center rounded-xl border border-border bg-card p-2"
                      focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                    >
                      <Box className="h-16 w-11 overflow-hidden rounded-md bg-muted">
                        {poster ? (
                          <Image
                            source={{ uri: poster }}
                            alt={entry.title}
                            resizeMode="cover"
                            className="h-full w-full"
                          />
                        ) : (
                          <Box className="h-full w-full items-center justify-center">
                            <Icon
                              as={Video}
                              size="sm"
                              className="text-muted-foreground"
                            />
                          </Box>
                        )}
                      </Box>
                      <VStack className="min-w-0 flex-1 px-3">
                        <Text bold numberOfLines={1} className="text-foreground">
                          {entry.name || entry.title || tt('rooms.chatOnly')}
                        </Text>
                        <HStack space="xs" className="flex-wrap items-center">
                          {entry.wasHost ? (
                            <HStack space="xs" className="items-center">
                              <Icon as={Crown} size="xs" className="text-primary" />
                              <Text size="xs" className="text-muted-foreground">
                                {tt('rooms.host')}
                              </Text>
                            </HStack>
                          ) : (
                            <Text size="xs" className="text-muted-foreground">
                              {tt('rooms.guest')}
                            </Text>
                          )}
                          {entry.locked ? (
                            <Icon as={Lock} size="xs" className="text-muted-foreground" />
                          ) : null}
                          {entry.season != null && entry.episode != null ? (
                            <Text size="xs" className="text-muted-foreground">
                              S{entry.season} E{entry.episode}
                            </Text>
                          ) : null}
                        </HStack>
                      </VStack>
                      <HStack space="sm" className="items-center">
                        <Focusable
                          onPress={() => deleteEntry(entry)}
                          hitSlop={6}
                          className="rounded-full bg-destructive/10 p-2"
                          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                        >
                          <Icon
                            as={Trash2}
                            size="sm"
                            className="text-destructive"
                          />
                        </Focusable>
                        <Text size="sm" bold className="text-primary">
                          {tt('rooms.enter')}
                        </Text>
                      </HStack>
                    </Focusable>
                  );
                })}
              </VStack>
            )}
          </>
        )}
      </ScrollView>

      {/* ----------------------------- create modal ---------------------- */}
      <Modal
        visible={createOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setCreateOpen(false)}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          className="items-center justify-center bg-black/70 px-6"
          onPress={() => setCreateOpen(false)}
        >
          {/* Inner card swallows taps so only OUTSIDE-taps close. */}
          <Pressable
            className="w-full max-w-md rounded-2xl bg-card p-5"
            onPress={() => {}}
          >
            <Heading size="lg" bold className="mb-4 text-foreground">
              {tt('rooms.createTitle')}
            </Heading>
            <VStack space="md">
              <VStack space="xs">
                <Text size="sm" className="text-muted-foreground">
                  {tt('rooms.yourName')}
                </Text>
                <Input>
                  <InputField
                    value={nameDraft}
                    onChangeText={setNameDraft}
                    placeholder={tt('rooms.nameHint')}
                    autoCorrect={false}
                    maxLength={PARTY_DISPLAY_NAME_MAX}
                    editable={!busy}
                    returnKeyType="next"
                    onSubmitEditing={() => createRoomNameRef.current?.focus?.()}
                  />
                </Input>
              </VStack>
              <VStack space="xs">
                <Text size="sm" className="text-muted-foreground">
                  {tt('rooms.roomName')}
                </Text>
                <Input>
                  <InputField
                    ref={createRoomNameRef}
                    value={roomName}
                    onChangeText={setRoomName}
                    placeholder={tt('rooms.nameExample')}
                    autoCorrect={false}
                    maxLength={ROOM_NAME_MAX}
                    editable={!busy}
                    returnKeyType="next"
                    onSubmitEditing={() => createPasswordRef.current?.focus?.()}
                  />
                </Input>
                <Text size="xs" className="text-muted-foreground">
                  {tt('rooms.nameHelp')}
                </Text>
              </VStack>
              <VStack space="xs">
                <Text size="sm" className="text-muted-foreground">
                  {tt('rooms.passwordReq')}
                </Text>
                <Input>
                  <InputField
                    ref={createPasswordRef}
                    value={roomPassword}
                    onChangeText={setRoomPassword}
                    placeholder={tt('rooms.passHint')}
                    secureTextEntry
                    autoCorrect={false}
                    maxLength={64}
                    editable={!busy}
                    returnKeyType="go"
                    onSubmitEditing={() => void onCreate()}
                  />
                </Input>
                <Text size="xs" className="text-muted-foreground">
                  {tt('rooms.passHelp')}
                </Text>
              </VStack>
              {error ? (
                <Text size="sm" className="text-destructive">
                  {error}
                </Text>
              ) : null}
              <HStack space="sm" className="justify-end">
                <Focusable
                  onPress={() => setCreateOpen(false)}
                  className="rounded-md border border-border px-4 py-2"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <Text className="text-foreground">{tt('rooms.cancel')}</Text>
                </Focusable>
                <Focusable
                  onPress={() => void onCreate()}
                  className="rounded-md bg-primary px-4 py-2"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <HStack space="xs" className="items-center">
                    {busy ? <Spinner size="small" color="#ffffff" /> : null}
                    <Text bold className="text-primary-foreground">
                      {busy ? tt('rooms.creating') : tt('rooms.createAction')}
                    </Text>
                  </HStack>
                </Focusable>
              </HStack>
            </VStack>
          </Pressable>
        </Pressable>
      </Modal>

      {/* ------------------------------ join modal ----------------------- */}
      <Modal
        visible={joinOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setJoinOpen(false)}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          className="items-center justify-center bg-black/70 px-6"
          onPress={() => setJoinOpen(false)}
        >
          {/* Inner card swallows taps so only OUTSIDE-taps close. */}
          <Pressable
            className="w-full max-w-md rounded-2xl bg-card p-5"
            onPress={() => {}}
          >
            <Heading size="lg" bold className="mb-4 text-foreground">
              {tt('rooms.joinTitle')}
            </Heading>
            <VStack space="md">
              <VStack space="xs">
                <Text size="sm" className="text-muted-foreground">
                  {tt('rooms.yourName')}
                </Text>
                <Input>
                  <InputField
                    value={nameDraft}
                    onChangeText={setNameDraft}
                    placeholder={tt('rooms.nameHint')}
                    autoCorrect={false}
                    maxLength={PARTY_DISPLAY_NAME_MAX}
                    editable={!busy}
                    returnKeyType="next"
                    onSubmitEditing={() => joinPasswordRef.current?.focus?.()}
                  />
                </Input>
              </VStack>
              <VStack space="xs">
                <Text size="sm" className="text-muted-foreground">
                  {tt('rooms.roomPassword')}
                </Text>
                <Input>
                  <InputField
                    ref={joinPasswordRef}
                    value={joinPassword}
                    onChangeText={setJoinPassword}
                    placeholder={tt('rooms.passHint2')}
                    secureTextEntry
                    autoCorrect={false}
                    maxLength={64}
                    editable={!busy}
                    returnKeyType="go"
                    onSubmitEditing={() => void onJoin()}
                  />
                </Input>
                <Text size="xs" className="text-muted-foreground">
                  {tt('rooms.passHelp2')}
                </Text>
              </VStack>
              {joinError ? (
                <Text size="sm" className="text-destructive">
                  {joinError}
                </Text>
              ) : null}
              <HStack space="sm" className="justify-end">
                <Focusable
                  onPress={() => setJoinOpen(false)}
                  className="rounded-md border border-border px-4 py-2"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <Text className="text-foreground">{tt('rooms.cancel')}</Text>
                </Focusable>
                <Focusable
                  onPress={() => void onJoin()}
                  className="rounded-md bg-primary px-4 py-2"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <HStack space="xs" className="items-center">
                    {busy ? <Spinner size="small" color="#ffffff" /> : null}
                    <Text bold className="text-primary-foreground">
                      {busy ? tt('rooms.joining') : tt('rooms.enter')}
                    </Text>
                  </HStack>
                </Focusable>
              </HStack>
            </VStack>
          </Pressable>
        </Pressable>
      </Modal>
    </Box>
  );
};

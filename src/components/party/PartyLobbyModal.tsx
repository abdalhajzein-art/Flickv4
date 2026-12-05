import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal, Share, StyleSheet, useWindowDimensions } from 'react-native';
import { Users, X } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { VStack } from '@/components/ui/vstack';
import { HStack } from '@/components/ui/hstack';
import { Heading } from '@/components/ui/heading';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Input, InputField } from '@/components/ui/input';
import { Button, ButtonText, ButtonSpinner } from '@/components/ui/button';
import { ScrollView } from '@/components/ui/scroll-view';
import { Focusable } from '@/src/components/Focusable';
import { useWatchParty } from '@/src/hooks/useWatchParty';
import { PARTY_DISPLAY_NAME_MAX } from '@/src/party/displayName';
import type { PartyClock, PartyContent } from '@/src/party/protocol';
import { roomNameError, ROOM_NAME_MAX } from '@/src/party/protocol';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

interface PartyLobbyModalProps {
  visible: boolean;
  content: PartyContent | null;
  clock?: PartyClock;
  playTogetherLabel?: string;
  onPlayTogether: () => void;
  onClose: () => void;
  /** `overlay` draws in-place (player). `modal` is a native Modal (detail/join). */
  presentation?: 'modal' | 'overlay';
}

const wrapPresentation = (
  presentation: 'modal' | 'overlay',
  visible: boolean,
  onRequestClose: () => void,
  children: ReactNode,
) => {
  if (presentation === 'overlay') {
    if (!visible) return null;
    return (
      <Box style={StyleSheet.absoluteFill} className="z-50">
        {children}
      </Box>
    );
  }
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onRequestClose}
    >
      {children}
    </Modal>
  );
};

export const PartyLobbyModal = ({
  visible,
  content,
  clock,
  playTogetherLabel = 'Play together',
  onPlayTogether,
  onClose,
  presentation = 'modal',
}: PartyLobbyModalProps) => {
  const {
    createRoom,
    leaveRoom,
    room,
    error,
    enabled,
    displayName,
    setDisplayName,
  } = useWatchParty();
  const { width, height } = useWindowDimensions();
  const landscape = width > height;
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState(displayName);
  const [roomName, setRoomName] = useState('');
  const [password, setPassword] = useState('');
  const [usedPassword, setUsedPassword] = useState(false);
  // The password the room was created with — the invite carries it (it IS
  // the room's identity; recipients only type their own name).
  const [createdPassword, setCreatedPassword] = useState('');
  const clockRef = useRef(clock);
  clockRef.current = clock;

  useEffect(() => {
    if (visible) setNameDraft(displayName);
  }, [visible, displayName]);

  useEffect(() => {
    if (visible) return;
    setRoomName('');
    setPassword('');
    setUsedPassword(false);
    setLocalError(null);
    setBusy(false);
  }, [visible]);

  const onCreate = async () => {
    if (!content || !enabled || busy) return;
    const invalid = roomNameError(roomName);
    if (invalid) {
      setLocalError(invalid);
      return;
    }
    // Every room has a password — it's how guests enter.
    const nextPassword = password.trim();
    if (!nextPassword) {
      setLocalError('A password is required — guests use it to enter.');
      return;
    }
    setBusy(true);
    setLocalError(null);
    try {
      await setDisplayName(nameDraft);
      await createRoom({
        name: roomName.trim(),
        password: nextPassword,
        content,
        clock: clockRef.current,
      });
      setCreatedPassword(nextPassword);
      setUsedPassword(true);
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : 'Could not create room');
    } finally {
      setBusy(false);
    }
  };

  const onShare = async () => {
    if (!room) return;
    const link = `flick://party/${encodeURIComponent(
      room.name || room.code,
    )}${createdPassword ? `?p=${encodeURIComponent(createdPassword)}` : ''}`;
    try {
      await Share.share({
        message: `Join my Flick watch party «${room.name || room.code}»\nPassword: ${createdPassword}\n${link}`,
      });
    } catch {
      // ignored
    }
  };

  const handleClose = () => {
    if (!room) leaveRoom();
    onClose();
  };

  return wrapPresentation(
    presentation,
    visible,
    handleClose,
    <Box className="flex-1 bg-background/80" style={StyleSheet.absoluteFill}>
        <Box className="flex-1 items-center justify-center px-4 py-3">
          <Box
            className={`w-full rounded-2xl bg-card p-4 ${landscape ? 'max-w-2xl' : 'max-w-md'}`}
            style={{ maxHeight: height * 0.92 }}
          >
            <HStack className="mb-2 items-center justify-between">
              <HStack space="sm" className="items-center">
                <Icon as={Users} className="text-primary" />
                <Heading size="md" bold className="text-foreground">
                  Watch party
                </Heading>
              </HStack>
              <Focusable
                onPress={handleClose}
                className="rounded-full p-1"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                <Icon as={X} className="text-muted-foreground" />
              </Focusable>
            </HStack>

            <ScrollView className="shrink" showsVerticalScrollIndicator={false}>
              {!enabled ? (
                <Text size="sm" className="text-muted-foreground">
                  Set EXPO_PUBLIC_WATCH_PARTY_URL to your Firebase Realtime
                  Database URL to enable watch party.
                </Text>
              ) : !room ? (
                <VStack space="md">
                  <Text size="sm" className="text-muted-foreground">
                    {content?.title
                      ? `Create a room for ${content.title}. Friends can join from Flick or the web.`
                      : 'Create a room. Friends can join from Flick or the web.'}
                  </Text>
                  <VStack space="xs">
                    <Text size="sm" className="text-muted-foreground">
                      Your name
                    </Text>
                    <Input>
                      <InputField
                        value={nameDraft}
                        onChangeText={setNameDraft}
                        placeholder="Shown to others in the room"
                        autoCorrect={false}
                        maxLength={PARTY_DISPLAY_NAME_MAX}
                        editable={!busy}
                      />
                    </Input>
                  </VStack>
                  <VStack space="xs">
                    <Text size="sm" className="text-muted-foreground">
                      Room name
                    </Text>
                    <Input>
                      <InputField
                        value={roomName}
                        onChangeText={setRoomName}
                        placeholder="e.g. Friday Movie Night"
                        autoCorrect={false}
                        maxLength={ROOM_NAME_MAX}
                        editable={!busy}
                        onSubmitEditing={() => void onCreate()}
                      />
                    </Input>
                    <Text size="xs" className="text-muted-foreground">
                      Friends join with this name (plus the password, if any).
                    </Text>
                  </VStack>
                  <VStack space="xs">
                    <Text size="sm" className="text-muted-foreground">
                      Password (required)
                    </Text>
                    <Input>
                      <InputField
                        value={password}
                        onChangeText={setPassword}
                        placeholder="Guests use it to enter"
                        secureTextEntry
                        autoCorrect={false}
                        maxLength={64}
                        editable={!busy}
                        onSubmitEditing={() => void onCreate()}
                      />
                    </Input>
                  </VStack>
                  {(localError || error) && (
                    <Text size="sm" className="text-destructive">
                      {localError || error}
                    </Text>
                  )}
                  <HStack className="justify-end">
                    <Button
                      onPress={() => void onCreate()}
                      isDisabled={busy || !content}
                    >
                      {busy ? <ButtonSpinner /> : null}
                      <ButtonText>
                        {busy ? 'Creating…' : 'Create room'}
                      </ButtonText>
                    </Button>
                  </HStack>
                  {busy ? (
                    <Box className="items-center py-2">
                      <Spinner size="large" color="#E50914" />
                    </Box>
                  ) : null}
                </VStack>
              ) : landscape ? (
                <HStack space="lg" className="items-center">
                  <VStack space="sm" className="min-w-0 flex-1">
                    <Text size="sm" className="text-muted-foreground">
                      Share this name. Each device plays on its own — you only
                      sync play, pause, and seek.
                      {usedPassword
                        ? ' Guests need the password you set.'
                        : ''}
                    </Text>
                    <Text
                      size="3xl"
                      bold
                      className="tracking-widest text-foreground"
                    >
                      {room?.name || room?.code || '—'}
                    </Text>
                    {(localError || error) && (
                      <Text size="sm" className="text-destructive">
                        {localError || error}
                      </Text>
                    )}
                    <HStack space="sm" className="flex-wrap">
                      <Focusable
                        onPress={onShare}
                        className="rounded-md border border-border px-4 py-2"
                        focusedClassName={`bg-primary/10 ${TV_FOCUS_BORDER_CLASSNAME}`}
                      >
                        <Text className="text-foreground">Share</Text>
                      </Focusable>
                      <Button onPress={onPlayTogether} isDisabled={!room}>
                        <ButtonText>{playTogetherLabel}</ButtonText>
                      </Button>
                    </HStack>
                  </VStack>
                </HStack>
              ) : (
                <VStack space="md">
                  <Text size="sm" className="text-muted-foreground">
                    Share this name. Each device plays on its own — you only
                    sync play, pause, and seek.
                    {usedPassword
                      ? ' Guests need the password you set.'
                      : ''}
                  </Text>
                  <Text
                    size="3xl"
                    bold
                    className="text-center tracking-widest text-foreground"
                  >
                    {room?.name || room?.code || '—'}
                  </Text>
                  {(localError || error) && (
                    <Text size="sm" className="text-destructive">
                      {localError || error}
                    </Text>
                  )}
                  <HStack space="sm" className="justify-end">
                    <Focusable
                      onPress={onShare}
                      className="rounded-md border border-border px-4 py-2"
                      focusedClassName={`bg-primary/10 ${TV_FOCUS_BORDER_CLASSNAME}`}
                    >
                      <Text className="text-foreground">Share</Text>
                    </Focusable>
                    <Button onPress={onPlayTogether} isDisabled={!room}>
                      <ButtonText>{playTogetherLabel}</ButtonText>
                    </Button>
                  </HStack>
                </VStack>
              )}
            </ScrollView>
          </Box>
        </Box>
      </Box>,
  );
};

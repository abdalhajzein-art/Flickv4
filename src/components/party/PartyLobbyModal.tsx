import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Keyboard,
  Modal,
  Pressable,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import { Users, X } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { VStack } from '@/components/ui/vstack';
import { HStack } from '@/components/ui/hstack';
import { Heading } from '@/components/ui/heading';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Input, InputField } from '@/components/ui/input';

// Focus-chain ref: gluestack's InputField forwards the ref to the RN
// TextInput at runtime, but its TS prop type mis-declares it as
// TextInputProps (no .focus). This helper bridges the declared type to
// the real instance.
type InputFieldRef = React.ComponentRef<typeof InputField> & {
  focus?: () => void;
};

import { Button, ButtonText, ButtonSpinner } from '@/components/ui/button';
import { ScrollView } from '@/components/ui/scroll-view';
import { Focusable } from '@/src/components/Focusable';
import { useWatchParty } from '@/src/hooks/useWatchParty';
import { PARTY_DISPLAY_NAME_MAX } from '@/src/party/displayName';
import type { PartyClock, PartyContent } from '@/src/party/protocol';
import {
  roomNameError,
  roomPasswordError,
  ROOM_NAME_MAX,
} from '@/src/party/protocol';
import { useLanguage } from '@/src/i18n';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

interface PartyLobbyModalProps {
  visible: boolean;
  content: PartyContent | null;
  clock?: PartyClock;
  /**
   * Called the moment the room is created. There is no intermediate
   * "share this name" step anymore — the name isn't a guest requirement,
   * the password is; sharing lives in the room's own header.
   */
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
  const { tt } = useLanguage();
  const { height } = useWindowDimensions();
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState(displayName);
  const [roomName, setRoomName] = useState('');
  const [password, setPassword] = useState('');
  const clockRef = useRef(clock);
  clockRef.current = clock;
  // Focus chain for the create form: name ↦ room name ↦ password. The
  // `next` return key focuses the next ref; the password's `go` submits.
  // No "Done" key on Android — an unset/invalid returnKeyType falls back
  // to IME_ACTION_DONE (RN 0.86), the exact button the user reported.
  const roomNameRef = useRef<InputFieldRef>(null);
  const passwordRef = useRef<InputFieldRef>(null);

  useEffect(() => {
    if (visible) setNameDraft(displayName);
  }, [visible, displayName]);

  useEffect(() => {
    if (visible) return;
    setRoomName('');
    setPassword('');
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
    const passwordInvalid = roomPasswordError(nextPassword);
    if (passwordInvalid) {
      setLocalError(passwordInvalid);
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
      // The room name is NOT a guest requirement (the password IS the
      // identity) — the intermediate "Share this name" card that used to
      // appear here was removed. Go straight to the room; sharing is
      // available from the room's own header (Share button) with the
      // password embedded in the invite link.
      //
      // NOTE: this runs in the SAME async continuation as createRoom's
      // resolution — React has NOT re-rendered yet, so callers whose
      // onPlayTogether depends on fresh party state must read it from a
      // ref/source-of-truth at CALL time, not from a render-time closure
      // (see PlayerScreen's onEnterRoom + partyStateRef).
      onPlayTogether();
    } catch (e) {
      // Provider errors carry their own (already localized) message;
      // anything else is transport noise, so show the friendly one.
      setLocalError(
        e instanceof Error && e.message ? e.message : tt('party.err.createFailed'),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleClose = () => {
    // v3.4.1 — a modal that closes while an input holds focus used to
    // leave the keyboard floating over the player/room underneath.
    Keyboard.dismiss();
    if (!room) leaveRoom();
    onClose();
  };

  return wrapPresentation(
    presentation,
    visible,
    handleClose,
    // Scrim closes on outside tap; the inner card swallows taps so typing
    // in the form never dismisses the modal.
    <Pressable
      style={StyleSheet.absoluteFill}
      className="flex-1 bg-background/80"
      onPress={handleClose}
    >
        <Box className="flex-1 items-center justify-center px-4 py-3">
          <Pressable
            className="w-full max-w-md rounded-2xl bg-card p-4"
            style={{ maxHeight: height * 0.92 }}
            onPress={() => {}}
          >
            <HStack className="mb-2 items-center justify-between">
              <HStack space="sm" className="items-center">
                <Icon as={Users} className="text-primary" />
                <Heading size="md" bold className="text-foreground">
                  {tt('party.title')}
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
                  {tt('party.disabled')}
                </Text>
              ) : !room ? (
                <VStack space="md">
                  <Text size="sm" className="text-muted-foreground">
                    {content?.title
                      ? tt('party.createWithTitle', { title: content.title })
                      : tt('party.createNoTitle')}
                  </Text>
                  <VStack space="xs">
                    <Text size="sm" className="text-muted-foreground">
                      {tt('party.yourName')}
                    </Text>
                    <Input>
                      <InputField
                        value={nameDraft}
                        onChangeText={setNameDraft}
                        placeholder={tt('party.namePlaceholder')}
                        autoCorrect={false}
                        maxLength={PARTY_DISPLAY_NAME_MAX}
                        editable={!busy}
                        returnKeyType="next"
                        onSubmitEditing={() => roomNameRef.current?.focus?.()}
                      />
                    </Input>
                  </VStack>
                  <VStack space="xs">
                    <Text size="sm" className="text-muted-foreground">
                      {tt('party.roomName')}
                    </Text>
                    <Input>
                      <InputField
                        ref={roomNameRef}
                        value={roomName}
                        onChangeText={setRoomName}
                        placeholder={tt('party.roomNamePlaceholder')}
                        autoCorrect={false}
                        maxLength={ROOM_NAME_MAX}
                        editable={!busy}
                        returnKeyType="next"
                        onSubmitEditing={() => passwordRef.current?.focus?.()}
                      />
                    </Input>
                    <Text size="xs" className="text-muted-foreground">
                      {tt('party.roomNameHint')}
                    </Text>
                  </VStack>
                  <VStack space="xs">
                    <Text size="sm" className="text-muted-foreground">
                      {tt('party.passwordRequired')}
                    </Text>
                    <Input>
                      <InputField
                        ref={passwordRef}
                        value={password}
                        onChangeText={setPassword}
                        placeholder={tt('party.passwordPlaceholder')}
                        secureTextEntry
                        autoCorrect={false}
                        maxLength={64}
                        editable={!busy}
                        returnKeyType="go"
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
                        {busy ? tt('party.creating') : tt('party.createRoom')}
                      </ButtonText>
                    </Button>
                  </HStack>
                  {busy ? (
                    <Box className="items-center py-2">
                      <Spinner size="large" color="#E50914" />
                    </Box>
                  ) : null}
                </VStack>
              ) : null}
            </ScrollView>
          </Pressable>
        </Box>
      </Pressable>,
  );
};

import { useEffect, useRef, useState } from 'react';
import {
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { X } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { Heading } from '@/components/ui/heading';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Input, InputField } from '@/components/ui/input';
import { Focusable } from '@/src/components/Focusable';
import { t } from '@/src/i18n';
import type { PartyChatLine } from '@/src/party/protocol';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

interface PlayerChatDrawerProps {
  visible: boolean;
  chat: PartyChatLine[];
  onSend: (text: string) => void;
  onClose: () => void;
}

export const PlayerChatDrawer = ({
  visible,
  chat,
  onSend,
  onClose,
}: PlayerChatDrawerProps) => {
  const [draft, setDraft] = useState('');
  // Keeps the newest message in view: the drawer's ScrollView never
  // auto-scrolled, so with the keyboard open (or a long history) new lines
  // arrived OFF-SCREEN — the sender/receiver had to drag manually after
  // every message, which read as "laggy chat".
  const scrollRef = useRef<ScrollView>(null);

  // KEYBOARD-AWARE PANEL (Android 15 edge-to-edge) — same fix as the
  // room screen's chat zone: the panel is RESHAPED via paddingBottom =
  // keyboardHeight (the composer rides the keyboard's top edge) instead
  // of translated, which under edge-to-edge pushed the panel's header
  // off-screen while the input still hid behind the keyboard. The
  // listeners are also attached for the whole mount (not just visible)
  // so a keyboard closed mid-animation doesn't leave a stale height.
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      setKeyboardHeight(e.endCoordinates.height);
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboardHeight(0);
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  // A drawer that closes while the keyboard is up must not leave it up.
  useEffect(() => {
    if (!visible) Keyboard.dismiss();
  }, [visible]);

  // Jump to the newest line whenever the history grows while visible.
  useEffect(() => {
    if (!visible) return;
    // Deferred to the next frame so the (possibly keyboard-reshaped)
    // layout settles before the scroll lands.
    const id = setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated: false });
    }, 50);
    return () => clearTimeout(id);
  }, [visible, chat.length]);

  const sendDraft = () => {
    const next = draft.trim();
    if (!next) return;
    onSend(next);
    setDraft('');
  };

  if (!visible) return null;

  return (
    <Box style={StyleSheet.absoluteFill} className="z-50">
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose}>
        <Box className="h-full w-full bg-background/70" />
      </Pressable>
      <Box
        className="absolute bottom-0 right-0 top-0 w-[45%] bg-card"
        // KEYBOARD-AWARE PANEL — same fix as the Room screen's chat zone:
        // the old negative translateY shifted the whole panel up over the
        // player/header while its height stayed full-screen (edge-to-edge
        // never resizes the window), so the title row drifted off-screen
        // and the composer still sat behind the keyboard. paddingBottom
        // reshapes the panel: the header stays put, the message list
        // shrinks, and the composer pins to the keyboard's top edge.
        style={{ paddingBottom: keyboardHeight }}
      >
        <HStack className="items-center justify-between px-4 py-3">
          <Heading size="md" bold className="text-foreground">
            Chat
          </Heading>
          <Focusable
            onPress={onClose}
            className="rounded-full p-1"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <Icon as={X} className="text-foreground" />
          </Focusable>
        </HStack>
        <ScrollView
          ref={scrollRef}
          className="flex-1 px-4"
          // First tap with the keyboard open hits the element, not just
          // the keyboard dismissal (the "needs two taps" lag).
          keyboardShouldPersistTaps="handled"
        >
          <Text size="sm" className="mb-3 text-muted-foreground">
            Messages stay in this room.
          </Text>
          {chat.length === 0 ? (
            <Text size="xs" className="text-muted-foreground">
              No messages yet.
            </Text>
          ) : (
            chat.map((line, i) => (
              <Text
                key={`${line.from}-${i}`}
                size="sm"
                className="mb-1 text-foreground"
              >
                <Text size="sm" bold className="text-foreground">
                  {line.from}
                </Text>{' '}
                {line.text}
              </Text>
            ))
          )}
        </ScrollView>
        <HStack space="sm" className="items-center px-4 py-3">
          <Box className="flex-1">
            <Input>
              <InputField
                value={draft}
                onChangeText={setDraft}
                placeholder={t('party.chatPlaceholder')}
                maxLength={200}
                // TRUE enter key, no "Done"/"Go" action button: multiline
                // Android inputs keep IME_FLAG_NO_ENTER_ACTION (RN 0.86),
                // so the keyboard shows a plain ↵. `newline` makes ↵ insert
                // line breaks; sending stays on the Send button.
                multiline
                textAlignVertical="top"
                submitBehavior="newline"
              />
            </Input>
          </Box>
          <Focusable
            onPress={sendDraft}
            className="items-center rounded-md bg-foreground px-4 py-2"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <Text className="font-semibold text-background">Send</Text>
          </Focusable>
        </HStack>
      </Box>
    </Box>
  );
};

import type { ReactNode } from 'react';
import { Modal, Pressable, StyleSheet } from 'react-native';
import { Users, X } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { VStack } from '@/components/ui/vstack';
import { HStack } from '@/components/ui/hstack';
import { Heading } from '@/components/ui/heading';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Button, ButtonText } from '@/components/ui/button';
import { Focusable } from '@/src/components/Focusable';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import { useLanguage } from '@/src/i18n';

interface WatchPartyIntroModalProps {
  visible: boolean;
  onContinue: () => void;
  onDismiss: () => void;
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

export const WatchPartyIntroModal = ({
  visible,
  onContinue,
  onDismiss,
  presentation = 'modal',
}: WatchPartyIntroModalProps) => {
  const { tt } = useLanguage();
  return wrapPresentation(
    presentation,
    visible,
    onDismiss,
    // Scrim closes on outside tap; the inner card swallows taps.
    <Pressable
      style={StyleSheet.absoluteFill}
      className="flex-1 bg-background/80"
      onPress={onDismiss}
    >
      <Box className="flex-1 items-center justify-center px-6">
        <Pressable className="w-full max-w-md rounded-2xl bg-card p-5" onPress={() => {}}>
          <HStack className="mb-3 items-center justify-between">
            <HStack space="sm" className="items-center">
              <Icon as={Users} className="text-primary" />
              <Heading size="md" bold className="text-foreground">
                {tt('detail.watchParty')}
              </Heading>
            </HStack>
            <Focusable
              onPress={onDismiss}
              className="rounded-full p-1"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <Icon as={X} className="text-muted-foreground" />
            </Focusable>
          </HStack>

          <VStack space="md">
            <Text size="sm" className="text-muted-foreground">
              {tt('watchparty.body')}
            </Text>
            <HStack className="justify-end">
              <Button onPress={onContinue}>
                <ButtonText>{tt('watchparty.continue')}</ButtonText>
              </Button>
            </HStack>
          </VStack>
        </Pressable>
      </Box>
    </Pressable>,
  );
};

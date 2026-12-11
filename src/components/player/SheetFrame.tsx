import { useRef, type ReactNode } from 'react';
import {
  Animated,
  Modal,
  PanResponder,
  Pressable,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Box } from '@/components/ui/box';

interface SheetFrameProps {
  visible: boolean;
  onClose: () => void;
  children: ReactNode;
}

/**
 * A free-floating bottom-sheet modal for the room's compact (vertical)
 * player. The player's settings outgrow the small 16:9 box, so in compact
 * mode they open as this draggable sheet over the whole room instead of
 * being crammed inside the player. Drag the handle down (or tap the scrim)
 * to dismiss.
 */
export const SheetFrame = ({ visible, onClose, children }: SheetFrameProps) => {
  const { height: windowHeight } = useWindowDimensions();
  // Keep the sheet's content clear of the Android gesture/navigation bar:
  // the sheet hugs the very bottom of the screen, and the system bar
  // overlapped the last rows (the same reported issue as the download
  // sheet).
  const insets = useSafeAreaInsets();
  const translate = useRef(new Animated.Value(0)).current;

  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) =>
        g.dy > 8 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderMove: (_, g) => {
        translate.setValue(Math.max(0, g.dy));
      },
      onPanResponderRelease: (_, g) => {
        if (g.dy > 110 || g.vy > 1.2) {
          // Fling past the edge, then close and reset for the next open.
          Animated.timing(translate, {
            toValue: Math.max(400, windowHeight),
            duration: 160,
            useNativeDriver: true,
          }).start(() => {
            onClose();
            translate.setValue(0);
          });
        } else {
          Animated.spring(translate, {
            toValue: 0,
            useNativeDriver: true,
          }).start();
        }
      },
    }),
  ).current;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose}>
        <Box className="h-full w-full bg-black/60" />
      </Pressable>
      <Animated.View
        style={{ transform: [{ translateY: translate }] }}
        className="absolute bottom-0 left-0 right-0"
      >
        <Box
          className="rounded-t-3xl border-t border-border bg-card"
          style={{
            maxHeight: Math.round(windowHeight * 0.82),
            paddingBottom: Math.max(20, insets.bottom + 8),
          }}
        >
          {/* Drag handle — pull down to dismiss. */}
          <Box className="items-center py-2.5" {...pan.panHandlers}>
            <Box className="h-1.5 w-12 rounded-full bg-muted-foreground/40" />
          </Box>
          {/* A DEFINITE height — the menus inside lay their lists out with
              `flex-1`, which collapses to zero inside an auto-height parent
              (which made the sheet show only its header, clipped). */}
          <Box
            style={{ height: Math.round(windowHeight * 0.68) }}
            className="overflow-hidden"
          >
            {children}
          </Box>
        </Box>
      </Animated.View>
    </Modal>
  );
};

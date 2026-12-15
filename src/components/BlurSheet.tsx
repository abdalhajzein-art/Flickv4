import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  Animated,
  BackHandler,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import { BlurTargetView, BlurView } from 'expo-blur';

/**
 * v4.6.2 — frosted-glass action sheets (the field request: «الخلفية تصبح
 * blur خلف النافذة التي تنتج من الضغط على بطاقة معينة… سواء في تبويب
 * يوتيوب او التلفزيون»).
 *
 * The blur has to be REAL (glass over the content the user was just
 * looking at), which dictates a per-platform architecture:
 *
 *  • iOS — the sheet stays a transparent `Modal` + a `BlurView` scrim.
 *    UIKit presents a transparent modal INSIDE the same window that
 *    still composites the presenting screen, so the
 *    `UIVisualEffectView` genuinely blurs the app content behind it
 *    (the system-sheet look). Modal keeps its fade + focus trapping +
 *    `onRequestClose` for free.
 *
 *  • Android — a React Native `Modal` is a separate Dialog window: no
 *    blur library can capture another window, so a frosted modal is
 *    impossible there. Instead the sheet renders as an IN-TREE overlay
 *    (absolute fill, inside the screen's own window) whose `BlurView`
 *    targets a `BlurTargetView` the screen wraps its content in
 *    (`<BlurHost>`): the Dimezis blur snapshots that content behind
 *    the scrim — a genuine frosted glass on Android 12+, and an
 *    automatic dark tint on older devices (`dimezisBlurViewSdk31Plus`
 *    degrades to 'none'). The hardware back button replaces the lost
 *    Modal `onRequestClose`, a 160ms fade replaces the Modal fade, and
 *    the sheet's primary button takes `hasTVPreferredFocus` so TV
 *    D-pad focus lands inside the sheet, not behind it.
 *
 * Both branches render the exact same card frame —
 * `w-full max-w-md rounded-2xl bg-card p-5` — so each screen writes
 * its sheet's CONTENT once.
 */

const BlurHostContext = createContext<RefObject<View | null> | null>(null);

/** Wrap the screen's content (Android only does anything): the region a
 *  `BlurSheet` frosts. Everything the user was looking at belongs here;
 *  the sheets themselves stay OUTSIDE it so the blur never captures
 *  them. */
export const BlurHost = ({ children }: { children: ReactNode }) => {
  const targetRef = useRef<View | null>(null);
  if (Platform.OS !== 'android') {
    // iOS (and web previews): a plain flexed Box — the Modal branch
    // below needs no target.
    return <View style={styles.host}>{children}</View>;
  }
  return (
    <BlurHostContext.Provider value={targetRef}>
      <BlurTargetView ref={targetRef} style={styles.host}>
        {children}
      </BlurTargetView>
    </BlurHostContext.Provider>
  );
};

interface BlurSheetProps {
  visible: boolean;
  onClose: () => void;
  /** The card's content; the shared card frame is rendered here. */
  children: ReactNode;
}

export const BlurSheet = ({ visible, onClose, children }: BlurSheetProps) => {
  const targetRef = useContext(BlurHostContext);
  const fade = useRef(new Animated.Value(0)).current;

  // Android branch: fade the in-tree overlay in (the iOS Modal's
  // animationType="fade" does this natively).
  useEffect(() => {
    if (!visible || Platform.OS !== 'android') return;
    fade.setValue(0);
    Animated.timing(fade, {
      toValue: 1,
      duration: 160,
      useNativeDriver: true,
    }).start();
  }, [visible, fade]);

  // Android branch: hardware back closes the sheet (replaces the Modal
  // onRequestClose we gave up by leaving the Modal).
  useEffect(() => {
    if (!visible || Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [visible, onClose]);

  if (Platform.OS !== 'android') {
    // iOS: transparent Modal + a real UIVisualEffectView scrim.
    return (
      <Modal
        visible={visible}
        transparent
        animationType="fade"
        onRequestClose={onClose}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          className="items-center justify-center px-6"
          onPress={onClose}
        >
          <BlurView
            tint="dark"
            intensity={45}
            style={StyleSheet.absoluteFill}
          />
          <Pressable
            className="w-full max-w-md rounded-2xl bg-card p-5"
            onPress={() => {}}
          >
            {children}
          </Pressable>
        </Pressable>
      </Modal>
    );
  }

  // Android: in-tree overlay — requires a BlurHost above (the one place
  // this component is used without a host, degrade to the tint scrim by
  // passing no target).
  if (!visible) return null;
  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, { opacity: fade }]}
      pointerEvents="box-none"
    >
      <Pressable
        style={StyleSheet.absoluteFill}
        className="items-center justify-center px-6"
        onPress={onClose}
      >
        {targetRef ? (
          <BlurView
            blurMethod="dimezisBlurViewSdk31Plus"
            blurTarget={targetRef}
            tint="dark"
            intensity={50}
            style={StyleSheet.absoluteFill}
          />
        ) : (
          <View
            style={[StyleSheet.absoluteFill, styles.fallbackScrim]}
          />
        )}
        <Pressable
          className="w-full max-w-md rounded-2xl bg-card p-5"
          onPress={() => {}}
        >
          {children}
        </Pressable>
      </Pressable>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  host: { flex: 1 },
  fallbackScrim: { backgroundColor: 'rgba(0,0,0,0.72)' },
});

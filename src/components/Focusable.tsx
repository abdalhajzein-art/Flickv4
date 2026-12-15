import { forwardRef, useState, type ReactNode } from 'react';
import type { Insets, StyleProp, ViewStyle } from 'react-native';
import { Pressable } from '@/components/ui/pressable';

interface FocusableProps {
  children: ReactNode | ((focused: boolean) => ReactNode);
  onPress?: () => void;
  onLongPress?: () => void;
  className?: string;
  /** Applied only while the element holds keyboard/D-pad focus. */
  focusedClassName?: string;
  /** TV/D-pad: this element takes focus when it appears (e.g. the
   *  primary button of an in-tree sheet — v4.6.2). */
  hasTVPreferredFocus?: boolean;
  /** Expands the touch/press target without affecting layout. */
  hitSlop?: Insets | number;
  /** Escape hatch for layout that can't be expressed via className (e.g. dynamic safe-area offsets). */
  style?: StyleProp<ViewStyle>;
  /** Fires whenever this element gains/loses focus. Useful for parents that need to react (e.g. a collapsible rail expanding while one of its rows is focused). */
  onFocusChange?: (focused: boolean) => void;
  /** Spoken label for screen readers (passed through to the Pressable). */
  accessibilityLabel?: string;
  /** Spoken role ("button", "tab"…). Defaults to the Pressable's own. */
  accessibilityRole?: 'button' | 'link' | 'tab' | 'menuitem' | 'none';
  /** Extra spoken guidance ("Opens the details page"). */
  accessibilityHint?: string;
}

/**
 * Pressable wrapper that exposes focus state so callers can render a
 * Netflix-style focus ring / scale. On touch devices it behaves like a
 * Pressable; the ring only shows under keyboard/D-pad navigation.
 */
export const Focusable = forwardRef<
  React.ComponentRef<typeof Pressable>,
  FocusableProps
>(function Focusable(
  {
    children,
    onPress,
    onLongPress,
    className,
    focusedClassName,
    hasTVPreferredFocus,
    hitSlop,
    style,
    onFocusChange,
    accessibilityLabel,
    accessibilityRole,
    accessibilityHint,
  },
  ref,
) {
  const [focused, setFocused] = useState(false);

  return (
    <Pressable
      ref={ref}
      focusable
      hasTVPreferredFocus={hasTVPreferredFocus}
      hitSlop={hitSlop}
      style={style}
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={accessibilityRole ?? 'button'}
      accessibilityHint={accessibilityHint}
      onFocus={() => {
        setFocused(true);
        onFocusChange?.(true);
      }}
      onBlur={() => {
        setFocused(false);
        onFocusChange?.(false);
      }}
      className={`${className ?? ''} ${focused ? (focusedClassName ?? '') : ''}`}
    >
      {typeof children === 'function' ? children(focused) : children}
    </Pressable>
  );
});


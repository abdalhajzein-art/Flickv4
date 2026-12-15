/**
 * v4.7.0 — THE APP ERROR BOUNDARY (the «احيانا كراش» reports).
 *
 * The app shipped with NO React error boundary at all: any render throw
 * anywhere in the navigation tree (a malformed room payload, a provider
 * row with a missing field, a race that renders a half-torn state)
 * took the WHOLE process down — the classic "app just closes" crash
 * the field kept reporting around room create / in-room playback, with
 * no trace left behind to diagnose.
 *
 * This boundary wraps the navigator INSIDE every provider (rooms,
 * downloads, playback settings survive a crash — only the visible tree
 * remounts), renders an honest Arabic recovery card, and appends the
 * error + a stack snippet to a small on-device crash log so the NEXT
 * field report can quote the actual exception instead of "it just
 * crashed".
 */
import React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Text } from '@/components/ui/text';
import { t } from '@/src/i18n';

const CRASH_LOG_KEY = 'flick.crashlog.v1';
const CRASH_LOG_MAX = 20;

interface CrashEntry {
  at: number;
  message: string;
  stack?: string;
}

/** Bounded, best-effort crash memory (newest first). */
export const appendCrashLog = (entry: CrashEntry): void => {
  void AsyncStorage.getItem(CRASH_LOG_KEY)
    .then((raw) => {
      let prev: CrashEntry[] = [];
      try {
        const parsed = raw ? (JSON.parse(raw) as CrashEntry[]) : [];
        if (Array.isArray(parsed)) prev = parsed;
      } catch {
        prev = [];
      }
      const next = [entry, ...prev].slice(0, CRASH_LOG_MAX);
      return AsyncStorage.setItem(CRASH_LOG_KEY, JSON.stringify(next));
    })
    .catch(() => {})
    .then(() => undefined, () => undefined);
};

/** Reads the on-device crash log (the diagnostics surface). */
export const readCrashLog = async (): Promise<CrashEntry[]> => {
  try {
    const raw = await AsyncStorage.getItem(CRASH_LOG_KEY);
    const parsed = raw ? (JSON.parse(raw) as CrashEntry[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

interface State {
  error: Error | null;
  /** Bumping this key remounts the whole wrapped tree (the recovery). */
  resetKey: number;
}

export class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null, resetKey: 0 };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    appendCrashLog({
      at: Date.now(),
      message: String(error?.message ?? error),
      stack: String(info?.componentStack ?? error?.stack ?? '').slice(0, 600),
    });
    // eslint-disable-next-line no-console
    console.warn('[Flick] render crash contained:', error?.message);
  }

  private recover = () => {
    this.setState((prev) => ({ error: null, resetKey: prev.resetKey + 1 }));
  };

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) {
      return (
        <View key={this.state.resetKey} style={{ flex: 1 }}>
          {this.props.children}
        </View>
      );
    }
    const message = String(error.message || error);
    return (
      <View style={{ flex: 1, backgroundColor: '#0A0A0B' }}>
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{
            flexGrow: 1,
            alignItems: 'center',
            justifyContent: 'center',
            padding: 28,
          }}
        >
          <Text bold size="xl" style={{ textAlign: 'center', color: '#FFFFFF' }}>
            {t('app.crashTitle')}
          </Text>
          <Text
            size="sm"
            style={{ marginTop: 10, textAlign: 'center', color: '#9CA3AF' }}
          >
            {t('app.crashBody')}
          </Text>
          <Pressable
            onPress={this.recover}
            accessibilityRole="button"
            accessibilityLabel={t('app.crashHome')}
            style={{
              marginTop: 26,
              paddingHorizontal: 22,
              paddingVertical: 12,
              borderRadius: 10,
              backgroundColor: '#E50914',
            }}
          >
            <Text bold style={{ color: '#FFFFFF' }}>
              {t('app.crashHome')}
            </Text>
          </Pressable>
          {__DEV__ && message ? (
            <Text
              size="xs"
              style={{
                marginTop: 26,
                textAlign: 'center',
                color: '#6B7280',
              }}
            >
              {message.slice(0, 400)}
            </Text>
          ) : null}
        </ScrollView>
      </View>
    );
  }
}

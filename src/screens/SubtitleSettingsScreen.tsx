import type { ReactNode } from 'react';
import { Alert, Linking, Platform } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as IntentLauncher from 'expo-intent-launcher';
import { ArrowLeft } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { VStack } from '@/components/ui/vstack';
import { HStack } from '@/components/ui/hstack';
import { Heading } from '@/components/ui/heading';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { Button, ButtonText } from '@/components/ui/button';
import { ScrollView } from '@/components/ui/scroll-view';
import { Focusable } from '@/src/components/Focusable';
import { t, useLanguage, type StringKey } from '@/src/i18n';
import {
  useSubtitleSettings,
  type SubtitleRenderMode,
} from '@/src/hooks/useSubtitleSettings';
import { SUBTITLE_LANGUAGES } from '@/src/constants/languages';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

/** Open the OS caption / accessibility screen where native subtitle style lives. */
const openDeviceCaptionSettings = async () => {
  try {
    if (Platform.OS === 'android') {
      await IntentLauncher.startActivityAsync(
        IntentLauncher.ActivityAction.CAPTIONING_SETTINGS,
      );
      return;
    }
    // iOS has no public deep link into Captioning Preferences — open the
    // app Settings page; users can jump to Accessibility → Subtitles from there.
    await Linking.openSettings();
  } catch {
    try {
      await Linking.openSettings();
    } catch {
      Alert.alert(t('sub.errTitle'), t('sub.errBody'));
    }
  }
};

const FONT_STEPS = [14, 16, 18, 20, 24, 28, 32];
const TEXT_COLORS = ['#FFFFFF', '#FFE66D', '#00E5FF', '#FF6B6B', '#B8F2E6'];
const BG_COLORS = ['#000000', '#1A1A1A', '#003366', '#4A0000', '#1B4332'];

const RENDER_MODE_OPTIONS: {
  value: SubtitleRenderMode;
  label: StringKey;
  hint: StringKey;
}[] = [
  {
    value: 'component',
    label: 'sub.modeApp',
    hint: 'sub.modeAppHint',
  },
  {
    value: 'native',
    label: 'sub.modeNative',
    hint: 'sub.modeNativeHint',
  },
];

export const SubtitleSettingsScreen = () => {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { settings, update, reset } = useSubtitleSettings();
  const { tt } = useLanguage();

  const bumpFont = (dir: -1 | 1) => {
    const idx = FONT_STEPS.indexOf(settings.fontSize);
    const next =
      FONT_STEPS[
        Math.min(FONT_STEPS.length - 1, Math.max(0, (idx < 0 ? 2 : idx) + dir))
      ];
    update({ fontSize: next });
  };

  const bumpOpacity = (dir: -1 | 1) => {
    const next = Math.min(
      1,
      Math.max(0, Math.round((settings.backgroundOpacity + dir * 0.1) * 10) / 10),
    );
    update({ backgroundOpacity: next });
  };

  const bgAlpha = Math.round(settings.backgroundOpacity * 255)
    .toString(16)
    .padStart(2, '0');

  return (
    <Box className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <HStack space="md" className="items-center px-4 py-3">
        <Focusable
          onPress={() => navigation.goBack()}
          hitSlop={12}
          className="rounded-full"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <Icon as={ArrowLeft} size="xl" className="text-foreground" />
        </Focusable>
        <Heading size="xl" bold className="text-foreground">
          {tt('settings.subtitles')}
        </Heading>
      </HStack>

      <ScrollView className="flex-1 px-4">
        {/* Live preview, only meaningful for our own overlay */}
        {settings.renderMode === 'component' && (
          <Box className="mb-6 items-center rounded-lg bg-card py-8">
            <Box
              className="rounded-md px-3 py-1.5"
              style={{
                backgroundColor: `${settings.backgroundColor}${bgAlpha}`,
              }}
            >
              <Text
                style={{
                  color: settings.textColor,
                  fontSize: settings.fontSize,
                  fontWeight: settings.bold ? '700' : '400',
                  ...(settings.textShadow
                    ? {
                        textShadowColor: 'rgba(0,0,0,0.85)',
                        textShadowOffset: { width: 0, height: 1 },
                        textShadowRadius: 3,
                      }
                    : null),
                }}
              >
                {tt('sub.sample')}
              </Text>
            </Box>
          </Box>
        )}

        <VStack space="xl" className="pb-10">
          <SettingRow label={tt('sub.rendering')}>
            <VStack space="sm">
              <Box className="flex-row flex-wrap" style={{ gap: 8 }}>
                {RENDER_MODE_OPTIONS.map((opt) => {
                  const active = settings.renderMode === opt.value;
                  return (
                    <Button
                      key={opt.value}
                      size="sm"
                      variant={active ? 'default' : 'outline'}
                      onPress={() => update({ renderMode: opt.value })}
                    >
                      <ButtonText
                        className={
                          active
                            ? 'text-primary-foreground'
                            : 'text-foreground'
                        }
                      >
                        {tt(opt.label)}
                      </ButtonText>
                    </Button>
                  );
                })}
              </Box>
              <Text size="xs" className="text-muted-foreground">
                {tt(
                  RENDER_MODE_OPTIONS.find(
                    (o) => o.value === settings.renderMode,
                  )?.hint ?? 'sub.modeAppHint',
                )}
              </Text>
            </VStack>
          </SettingRow>

          <SettingRow label={tt('sub.defaultLanguage')}>
            <Box className="flex-row flex-wrap" style={{ gap: 8 }}>
              {SUBTITLE_LANGUAGES.map((lang) => {
                const active = settings.defaultLanguage === lang.code;
                return (
                  <Button
                    key={lang.code || 'none'}
                    size="sm"
                    variant={active ? 'default' : 'outline'}
                    onPress={() => update({ defaultLanguage: lang.code })}
                  >
                    <ButtonText
                      className={
                        active ? 'text-primary-foreground' : 'text-foreground'
                      }
                    >
                      {lang.label}
                    </ButtonText>
                  </Button>
                );
              })}
            </Box>
          </SettingRow>

          {settings.renderMode === 'component' ? (
            <>
              <SettingRow label={tt('sub.fontSize')}>
                <HStack space="md" className="items-center">
                  <Button
                    size="sm"
                    variant="outline"
                    onPress={() => bumpFont(-1)}
                  >
                    <ButtonText>A-</ButtonText>
                  </Button>
                  <Text className="min-w-10 text-center text-foreground">
                    {settings.fontSize}
                  </Text>
                  <Button
                    size="sm"
                    variant="outline"
                    onPress={() => bumpFont(1)}
                  >
                    <ButtonText>A+</ButtonText>
                  </Button>
                </HStack>
              </SettingRow>

              <SettingRow label={tt('sub.textColor')}>
                <HStack space="sm">
                  {TEXT_COLORS.map((c) => (
                    <ColorSwatch
                      key={c}
                      color={c}
                      selected={settings.textColor === c}
                      onPress={() => update({ textColor: c })}
                    />
                  ))}
                </HStack>
              </SettingRow>

              <SettingRow label={tt('sub.background')}>
                <HStack space="sm">
                  {BG_COLORS.map((c) => (
                    <ColorSwatch
                      key={c}
                      color={c}
                      selected={settings.backgroundColor === c}
                      onPress={() => update({ backgroundColor: c })}
                    />
                  ))}
                </HStack>
              </SettingRow>

              <SettingRow label={tt('sub.backgroundOpacity')}>
                <HStack space="md" className="items-center">
                  <Button
                    size="sm"
                    variant="outline"
                    onPress={() => bumpOpacity(-1)}
                  >
                    <ButtonText>-</ButtonText>
                  </Button>
                  <Text className="min-w-12 text-center text-foreground">
                    {Math.round(settings.backgroundOpacity * 100)}%
                  </Text>
                  <Button
                    size="sm"
                    variant="outline"
                    onPress={() => bumpOpacity(1)}
                  >
                    <ButtonText>+</ButtonText>
                  </Button>
                </HStack>
              </SettingRow>

              <SettingRow label={tt('sub.bold')}>
                <Button
                  size="sm"
                  variant={settings.bold ? 'default' : 'outline'}
                  className={settings.bold ? 'bg-primary' : undefined}
                  onPress={() => update({ bold: !settings.bold })}
                >
                  <ButtonText
                    className={
                      settings.bold
                        ? 'text-primary-foreground'
                        : 'text-foreground'
                    }
                  >
                    {settings.bold ? tt('sub.on') : tt('sub.off')}
                  </ButtonText>
                </Button>
              </SettingRow>

              <SettingRow label={tt('sub.textShadow')}>
                <Button
                  size="sm"
                  variant={settings.textShadow ? 'default' : 'outline'}
                  className={settings.textShadow ? 'bg-primary' : undefined}
                  onPress={() => update({ textShadow: !settings.textShadow })}
                >
                  <ButtonText
                    className={
                      settings.textShadow
                        ? 'text-primary-foreground'
                        : 'text-foreground'
                    }
                  >
                    {settings.textShadow ? tt('sub.on') : tt('sub.off')}
                  </ButtonText>
                </Button>
              </SettingRow>
            </>
          ) : (
            <VStack space="md">
              <Text size="sm" className="text-muted-foreground">
                {tt('sub.nativeNote')}
              </Text>

              <SettingRow label={tt('sub.fontSize')}>
                <HStack space="md" className="items-center">
                  <Button
                    size="sm"
                    variant="outline"
                    onPress={() => bumpFont(-1)}
                  >
                    <ButtonText>A-</ButtonText>
                  </Button>
                  <Text className="min-w-10 text-center text-foreground">
                    {settings.fontSize}
                  </Text>
                  <Button
                    size="sm"
                    variant="outline"
                    onPress={() => bumpFont(1)}
                  >
                    <ButtonText>A+</ButtonText>
                  </Button>
                </HStack>
              </SettingRow>

              <SettingRow label={tt('sub.opacity')}>
                <HStack space="md" className="items-center">
                  <Button
                    size="sm"
                    variant="outline"
                    onPress={() => bumpOpacity(-1)}
                  >
                    <ButtonText>-</ButtonText>
                  </Button>
                  <Text className="min-w-12 text-center text-foreground">
                    {Math.round(settings.backgroundOpacity * 100)}%
                  </Text>
                  <Button
                    size="sm"
                    variant="outline"
                    onPress={() => bumpOpacity(1)}
                  >
                    <ButtonText>+</ButtonText>
                  </Button>
                </HStack>
              </SettingRow>

              <SettingRow label={tt('sub.deviceStyle')}>
                <Button
                  size="sm"
                  variant="outline"
                  onPress={() => {
                    void openDeviceCaptionSettings();
                  }}
                >
                  <ButtonText className="text-foreground">
                    {Platform.OS === 'android'
                      ? tt('sub.openCaptionSettings')
                      : tt('sub.openDeviceSettings')}
                  </ButtonText>
                </Button>
              </SettingRow>
            </VStack>
          )}

          <Button variant="outline" onPress={reset} className="mt-4">
            <ButtonText>{tt('sub.reset')}</ButtonText>
          </Button>
        </VStack>
      </ScrollView>
    </Box>
  );
};

const SettingRow = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <VStack space="sm">
    <Text className="text-muted-foreground">{label}</Text>
    {children}
  </VStack>
);

const ColorSwatch = ({
  color,
  selected,
  onPress,
}: {
  color: string;
  selected: boolean;
  onPress: () => void;
}) => (
  <Focusable
    onPress={onPress}
    className="rounded-full"
    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
  >
    <Box
      className={`h-9 w-9 rounded-full border-2 ${selected ? 'border-primary' : 'border-border'}`}
      style={{ backgroundColor: color }}
    />
  </Focusable>
);

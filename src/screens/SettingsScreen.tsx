import { useCallback, useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { CompositeNavigationProp } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Bug,
  ChevronRight,
  Captions,
  CheckCircle2,
  Download,
  Gauge,
  Info,
  Globe,
  Heart,
  Languages,
  MonitorPlay,
  Ratio,
  Server as ServerIcon,
  Trash2,
  User,
  Users,
} from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { VStack } from '@/components/ui/vstack';
import { HStack } from '@/components/ui/hstack';
import { Heading } from '@/components/ui/heading';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { Input, InputField } from '@/components/ui/input';
import { ScrollView } from '@/components/ui/scroll-view';
import { Focusable } from '@/src/components/Focusable';
import { useServers } from '@/src/hooks/useServers';
import { useSubtitleSettings } from '@/src/hooks/useSubtitleSettings';
import {
  getQualityLabel,
  useVideoQuality,
} from '@/src/hooks/useVideoQuality';
import {
  getAspectLabel,
  useVideoAspect,
} from '@/src/hooks/useVideoAspect';
import { getLanguageLabel } from '@/src/constants/languages';
import { getRegionName, useCatalogRegion } from '@/src/hooks/useCatalogRegion';
import { UpdateModal } from '@/src/components/UpdateModal';
import { updateService } from '@/src/services/UpdateService';
import { useFinishedMovies } from '@/src/hooks/useFinishedMovies';
import { usePlayerDebugSettings } from '@/src/hooks/usePlayerDebugSettings';
import { usePlaybackSettings } from '@/src/hooks/usePlaybackSettings';
import { useWatchParty } from '@/src/hooks/useWatchParty';
import { useContinueWatching } from '@/src/hooks/useContinueWatching';
import { clearRoomHistory } from '@/src/party/roomHistory';
import { clearActiveRoom } from '@/src/party/activeRoom';
import {
  Toast,
  ToastTitle,
  useToast,
} from '@/components/ui/toast';
import { useLanguage, type LanguagePref } from '@/src/i18n';
import { PARTY_DISPLAY_NAME_MAX } from '@/src/party/displayName';
import { formatMemoryGb } from '@/src/utils/deviceRecommendations';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import type { RootStackParamList } from '@/src/navigation/types';
import type { MainTabParamList } from '@/src/navigation/TabNavigator';

type Nav = CompositeNavigationProp<
  NativeStackNavigationProp<RootStackParamList>,
  BottomTabNavigationProp<MainTabParamList>
>;

export const SettingsScreen = () => {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<Nav>();
  const { activeServer } = useServers();
  const { entries: finishedMovies, clearAll: clearFinished } =
    useFinishedMovies();
  const { clearAll: clearContinueWatching } = useContinueWatching();
  const { scraperDebugEnabled, setScraperDebugEnabled } =
    usePlayerDebugSettings();
  const { forwardBufferSeconds, effectiveForwardBufferSeconds, deviceTotalMemory } =
    usePlaybackSettings();
  const { settings: subtitleSettings } = useSubtitleSettings();
  const { preference: videoQuality } = useVideoQuality();
  const { aspect: videoAspect } = useVideoAspect();
  const { pref: languagePref, setPref: setLanguagePref, language, tt } =
    useLanguage();
  const subtitleLangLabel = getLanguageLabel(subtitleSettings.defaultLanguage);
  const videoQualityLabel = getQualityLabel(videoQuality);
  const videoAspectLabel = getAspectLabel(videoAspect);
  const { region } = useCatalogRegion();
  const regionName = getRegionName(region);
  const [updaterOpen, setUpdaterOpen] = useState(false);
  const [languageOpen, setLanguageOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const { displayName, setDisplayName } = useWatchParty();
  const [nameDraft, setNameDraft] = useState(displayName);

  /** Settings' "clear watch data": wipes Continue Watching, the Finished
   *  list, and this device's room history. Downloads, My List, and every
   *  preference are deliberately untouched — this is a watch-data reset,
   *  not an app reset. Runs only after the confirm dialog. */
  const toast = useToast();
  const runClearWatchData = useCallback(() => {
    setClearOpen(false);
    clearContinueWatching();
    clearFinished();
    void clearRoomHistory();
    void clearActiveRoom();
    toast.show({
      placement: 'top',
      duration: 3000,
      render: ({ id }) => (
        <Toast nativeID={id} action="info" variant="solid">
          <ToastTitle>{tt('settings.clearDataDone')}</ToastTitle>
        </Toast>
      ),
    });
  }, [clearContinueWatching, clearFinished, toast, tt]);

  const languagePrefLabel =
    languagePref === 'system'
      ? `${tt('settings.languageSystem')} — ${
          language === 'ar' ? tt('settings.languageArabic') : tt('settings.languageEnglish')
        }`
      : languagePref === 'ar'
        ? tt('settings.languageArabic')
        : tt('settings.languageEnglish');

  useEffect(() => {
    setNameDraft(displayName);
  }, [displayName]);

  return (
    <Box className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <Heading size="2xl" bold className="mb-6 mt-4 px-4 text-foreground">
        {tt('settings.heading')}
      </Heading>

      <ScrollView
        className="flex-1"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        <VStack space="sm" className="px-4">
          <MenuRow
            icon={Users}
            label={tt('settings.watchPartyRooms')}
            value={tt('settings.createOrJoin')}
            onPress={() => navigation.navigate('Rooms')}
          />
          <HStack className="items-center rounded-lg bg-card px-4 py-4">
            <Icon as={User} className="text-foreground" />
            <VStack className="ml-3 flex-1">
              <Text className="text-foreground">{tt('settings.partyName')}</Text>
              <Input className="mt-2">
                <InputField
                  value={nameDraft}
                  onChangeText={setNameDraft}
                  placeholder={tt('settings.partyNameHint')}
                  maxLength={PARTY_DISPLAY_NAME_MAX}
                  autoCorrect={false}
                  // `go` (not the default "Done") — RN 0.86 maps an unset
                  // returnKeyType to IME_ACTION_DONE, the exact reported
                  // keyboard button; `go` submits the name instead.
                  returnKeyType="go"
                  onBlur={() => {
                    void setDisplayName(nameDraft).then(setNameDraft);
                  }}
                  onSubmitEditing={() => {
                    void setDisplayName(nameDraft).then(setNameDraft);
                  }}
                />
              </Input>
            </VStack>
          </HStack>
          <MenuRow
            icon={Languages}
            label={tt('settings.language')}
            value={languagePrefLabel}
            onPress={() => setLanguageOpen(true)}
          />
          <MenuRow
            icon={Globe}
            label={tt('settings.catalogRegion')}
            value={regionName}
            onPress={() => navigation.navigate('RegionSettings')}
          />
          <MenuRow
            icon={MonitorPlay}
            label={tt('settings.videoQuality')}
            value={tt('settings.preferred', { v: videoQualityLabel })}
            onPress={() => navigation.navigate('VideoQualitySettings')}
          />
          <MenuRow
            icon={Ratio}
            label={tt('settings.videoAspect')}
            value={videoAspectLabel}
            onPress={() => navigation.navigate('VideoAspectSettings')}
          />
          <MenuRow
            icon={Captions}
            label={tt('settings.subtitles')}
            value={tt('settings.defaultWith', { v: subtitleLangLabel })}
            onPress={() => navigation.navigate('SubtitleSettings')}
          />
          <MenuRow
            icon={Gauge}
            label={tt('settings.buffering')}
            value={`${effectiveForwardBufferSeconds}s${forwardBufferSeconds == null ? ` · ${tt('settings.auto')}` : ''} · ${formatMemoryGb(deviceTotalMemory)} GB ${tt('settings.ram')}`}
            onPress={() => navigation.navigate('PlaybackPerformance')}
          />
          <MenuRow
            icon={CheckCircle2}
            label={tt('settings.finishedMovies')}
            value={tt('settings.completedCount', { n: finishedMovies.length })}
            onPress={() => navigation.navigate('FinishedMovies')}
          />
          <MenuRow
            icon={Trash2}
            label={tt('settings.clearData')}
            value={tt('settings.clearDataValue')}
            onPress={() => setClearOpen(true)}
          />
          <MenuRow
            icon={Download}
            label={tt('settings.checkUpdates')}
            value={tt('settings.currentVersion', {
              v: updateService.getCurrentVersion(),
            })}
            onPress={() => setUpdaterOpen(true)}
          />
          <MenuRow
            icon={Info}
            label={tt('settings.disclaimer')}
            value={tt('settings.disclaimerValue')}
            onPress={() => navigation.navigate('Disclaimer')}
          />
          <MenuRow
            icon={Heart}
            label={tt('settings.credits')}
            value={tt('settings.creditsValue')}
            onPress={() => navigation.navigate('Credits')}
          />
          <SwitchRow
            icon={Bug}
            label={tt('settings.debugPlayer')}
            hint={tt('settings.debugHint')}
            value={scraperDebugEnabled}
            onToggle={setScraperDebugEnabled}
          />
        </VStack>
      </ScrollView>

      <LanguagePickerDialog
        visible={languageOpen}
        pref={languagePref}
        onSelect={(next) => {
          setLanguagePref(next);
          setLanguageOpen(false);
        }}
        onClose={() => setLanguageOpen(false)}
      />

      <ClearWatchDataDialog
        visible={clearOpen}
        onConfirm={() => runClearWatchData()}
        onClose={() => setClearOpen(false)}
      />

      <UpdateModal
        visible={updaterOpen}
        onClose={() => setUpdaterOpen(false)}
      />
    </Box>
  );
};

const MenuRow = ({
  icon,
  label,
  value,
  onPress,
}: {
  icon: typeof ServerIcon;
  label: string;
  value?: string;
  onPress: () => void;
}) => (
  <Focusable
    onPress={onPress}
    className="rounded-lg"
    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
  >
    <HStack className="items-center rounded-lg bg-card px-4 py-4">
      <Icon as={icon} className="text-foreground" />
      <VStack className="ml-3 flex-1">
        <Text className="text-foreground">{label}</Text>
        {value ? (
          <Text size="xs" className="text-muted-foreground">
            {value}
          </Text>
        ) : null}
      </VStack>
      <Icon as={ChevronRight} className="text-muted-foreground" />
    </HStack>
  </Focusable>
);

const SwitchRow = ({
  icon,
  label,
  hint,
  value,
  onToggle,
}: {
  icon: typeof ServerIcon;
  label: string;
  hint?: string;
  value: boolean;
  onToggle: (next: boolean) => void;
}) => (
  <Focusable
    onPress={() => onToggle(!value)}
    className="rounded-lg"
    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
  >
    <HStack className="items-center rounded-lg bg-card px-4 py-4">
      <Icon as={icon} className="text-foreground" />
      <VStack className="ml-3 flex-1">
        <Text className="text-foreground">{label}</Text>
        {hint ? (
          <Text size="xs" className="text-muted-foreground">
            {hint}
          </Text>
        ) : null}
      </VStack>
      <Box
        className={`h-7 w-12 justify-center rounded-full p-0.5 ${
          value ? 'bg-primary' : 'bg-background'
        }`}
      >
        <Box
          className={`h-6 w-6 rounded-full bg-foreground ${
            value ? 'ml-5' : 'ml-0'
          }`}
        />
      </Box>
    </HStack>
  </Focusable>
);

/** Three-way language picker: system default / Arabic / English. */
const LanguagePickerDialog = ({
  visible,
  pref,
  onSelect,
  onClose,
}: {
  visible: boolean;
  pref: LanguagePref;
  onSelect: (next: LanguagePref) => void;
  onClose: () => void;
}) => {
  const { tt } = useLanguage();
  const options: { key: LanguagePref; label: string }[] = [
    { key: 'system', label: tt('settings.languageSystem') },
    { key: 'ar', label: tt('settings.languageArabic') },
    { key: 'en', label: tt('settings.languageEnglish') },
  ];
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      {/* Scrim closes on outside tap; the inner card swallows taps. */}
      <Pressable
        style={StyleSheet.absoluteFill}
        className="flex-1 bg-background/80"
        onPress={onClose}
      >
        <Box className="flex-1 items-center justify-center px-6">
          <Pressable className="w-full max-w-sm rounded-2xl bg-card p-5" onPress={() => {}}>
            <VStack space="sm">
              <Heading size="md" bold className="text-foreground">
                {tt('settings.language')}
              </Heading>
              {options.map((o) => (
                <Focusable
                  key={o.key}
                  onPress={() => onSelect(o.key)}
                  hasTVPreferredFocus={o.key === pref}
                  className={`w-full flex-row items-center justify-between rounded-xl border px-4 py-3 ${
                    o.key === pref ? 'border-primary/60 bg-primary/10' : 'border-border bg-background/40'
                  }`}
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <Text bold={o.key === pref} className="text-foreground">
                    {o.label}
                  </Text>
                  {o.key === pref ? (
                    <Icon as={CheckCircle2} size="sm" className="text-primary" />
                  ) : null}
                </Focusable>
              ))}
            </VStack>
          </Pressable>
        </Box>
      </Pressable>
    </Modal>
  );
};

/** Confirm-and-run dialog for the "clear watch data" row. */
const ClearWatchDataDialog = ({
  visible,
  onConfirm,
  onClose,
}: {
  visible: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) => {
  const { tt } = useLanguage();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      {/* Scrim closes on outside tap; the inner card swallows taps. */}
      <Pressable
        style={StyleSheet.absoluteFill}
        className="flex-1 bg-background/80"
        onPress={onClose}
      >
        <Box className="flex-1 items-center justify-center px-6">
          <Pressable className="w-full max-w-sm rounded-2xl bg-card p-5" onPress={() => {}}>
            <VStack space="md">
              <Heading size="md" bold className="text-foreground">
                {tt('settings.clearDataTitle')}
              </Heading>
              <Text size="sm" className="text-muted-foreground">
                {tt('settings.clearDataBody')}
              </Text>
              <HStack space="sm" className="justify-end">
                <Focusable
                  onPress={onClose}
                  className="rounded-md border border-border px-4 py-2"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <Text className="text-foreground">
                    {tt('settings.cancel')}
                  </Text>
                </Focusable>
                <Focusable
                  onPress={onConfirm}
                  className="rounded-md bg-destructive px-4 py-2"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <Text bold className="text-primary-foreground">
                    {tt('settings.clearAction')}
                  </Text>
                </Focusable>
              </HStack>
            </VStack>
          </Pressable>
        </Box>
      </Pressable>
    </Modal>
  );
};

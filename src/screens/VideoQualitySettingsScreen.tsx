import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { VStack } from '@/components/ui/vstack';
import { HStack } from '@/components/ui/hstack';
import { Heading } from '@/components/ui/heading';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { ScrollView } from '@/components/ui/scroll-view';
import { Focusable } from '@/src/components/Focusable';
import { useLanguage } from '@/src/i18n';
import {
  QUALITY_PREFERENCES,
  useVideoQuality,
} from '@/src/hooks/useVideoQuality';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

export const VideoQualitySettingsScreen = () => {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { tt } = useLanguage();
  const { preference, setPreference } = useVideoQuality();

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
          {tt('settings.videoQuality')}
        </Heading>
      </HStack>

      <ScrollView className="flex-1 px-4">
        <VStack space="md" className="pb-10">
          <Text className="text-muted-foreground">{tt('vq.explain')}</Text>

          <VStack space="sm">
            {QUALITY_PREFERENCES.map((option) => {
              const active = preference === option.value;
              return (
                <Focusable
                  key={option.value}
                  onPress={() => setPreference(option.value)}
                  className={`rounded-md px-4 py-4 ${active ? 'bg-primary/20' : 'bg-card'}`}
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <HStack className="items-center justify-between">
                    <Text
                      className={
                        active
                          ? 'font-semibold text-foreground'
                          : 'text-foreground'
                      }
                    >
                      {option.value === 'auto'
                        ? tt('vq.auto')
                        : option.label}
                    </Text>
                    {active && (
                      <Text size="xs" className="text-primary">
                        {tt('vq.active')}
                      </Text>
                    )}
                  </HStack>
                </Focusable>
              );
            })}
          </VStack>
        </VStack>
      </ScrollView>
    </Box>
  );
};

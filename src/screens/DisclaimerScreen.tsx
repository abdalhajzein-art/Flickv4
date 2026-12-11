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
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

export const DisclaimerScreen = () => {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { tt } = useLanguage();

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
          {tt('settings.disclaimer')}
        </Heading>
      </HStack>

      <ScrollView className="flex-1 px-4">
        <VStack space="lg" className="pb-10">
          <Section title={tt('disc.noHostedTitle')}>
            <Text className="text-muted-foreground">
              {tt('disc.noHostedBody')}
            </Text>
          </Section>

          <Section title={tt('disc.thirdPartyTitle')}>
            <Text className="text-muted-foreground">
              {tt('disc.thirdPartyBody')}
            </Text>
          </Section>

          <Section title={tt('disc.copyrightTitle')}>
            <Text className="text-muted-foreground">
              {tt('disc.copyrightBody')}
            </Text>
          </Section>

          <Section title={tt('disc.personalTitle')}>
            <Text className="text-muted-foreground">
              {tt('disc.personalBody')}
            </Text>
          </Section>

          <Section title={tt('disc.noWarrantyTitle')}>
            <Text className="text-muted-foreground">
              {tt('disc.noWarrantyBody')}
            </Text>
          </Section>
        </VStack>
      </ScrollView>
    </Box>
  );
};

const Section = ({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) => (
  <VStack space="sm">
    <Heading size="sm" className="text-foreground">
      {title}
    </Heading>
    {children}
  </VStack>
);

import { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, Modal, Platform, StyleSheet } from 'react-native';
import { Check, FlaskConical, Plus, X } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { VStack } from '@/components/ui/vstack';
import { HStack } from '@/components/ui/hstack';
import { Heading } from '@/components/ui/heading';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { Button, ButtonText, ButtonIcon } from '@/components/ui/button';
import { Input, InputField } from '@/components/ui/input';

// Focus-chain ref: gluestack's InputField forwards the ref to the RN
// TextInput at runtime, but its TS prop type mis-declares it as
// TextInputProps (no .focus). This helper bridges the declared type to
// the real instance.
type InputFieldRef = React.ComponentRef<typeof InputField> & {
  focus?: () => void;
};

import { ScrollView } from '@/components/ui/scroll-view';
import { SafeAreaView } from '@/components/ui/safe-area-view';
import { KeyboardAvoidingView } from '@/components/ui/keyboard-avoiding-view';
import {
  Toast,
  ToastDescription,
  ToastTitle,
  useToast,
} from '@/components/ui/toast';
import { Focusable } from '@/src/components/Focusable';
import { useLanguage } from '@/src/i18n';
import {
  WebViewScraper,
  type ExtractedStream,
} from '@/src/components/player/WebViewScraper';
import {
  DEFAULT_SCRAPER_TIMEOUT_SECONDS,
  normalizeUrl,
  type AddServerOptions,
  type PlaybackServer,
} from '@/src/hooks/useServers';
import { previewEmbedUrl } from '@/src/utils/streamUrl';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

// A well-known, always-available TMDB movie used purely as a probe when
// testing a server — "Test" only needs to confirm the server's pattern +
// scraper pipeline resolves *a* stream, not any particular title. The title
// is included (not just the id) so patterns using a `{slug}` placeholder
// resolve to something real (e.g. "inception") instead of an empty string,
// and the IMDb id covers patterns using `{imdbId}`.
const TEST_TMDB_ID = 27205;
const TEST_IMDB_ID = 'tt1375666';
const TEST_TITLE = 'Inception';

// `0` = no timeout (wait indefinitely — e.g. to manually solve a captcha via
// the Debug video player in Settings). Independent of that toggle; see
// `WebViewScraper.tsx` / `useServers.tsx`.
const SCRAPER_TIMEOUT_OPTIONS: number[] = [30, 60, 90, 120, 180, 0];

interface ServerFormModalProps {
  visible: boolean;
  /** `null` = "Add custom server" mode with a blank form; otherwise prefills
   * and edits this server. */
  server: PlaybackServer | null;
  onSubmit: (name: string, url: string, options: AddServerOptions) => void;
  onClose: () => void;
}

/**
 * Full-screen modal for adding/editing a custom playback server. Self
 * contained — owns its own field state (seeded from `server` on open) and
 * its own draft-test flow (WebViewScraper + floating preview + toasts),
 * since testing a not-yet-saved draft only ever happens while this modal is
 * open. See the `flick-player-controls` skill for the sheet/dialog
 * conventions this borrows (hand-rolled RN `Modal`, no Gluestack
 * Modal/Actionsheet exists in this codebase).
 */
export const ServerFormModal = ({
  visible,
  server,
  onSubmit,
  onClose,
}: ServerFormModalProps) => {
  const toast = useToast();
  const { tt } = useLanguage();
  const isEditing = server != null;

  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [movieUrlPattern, setMovieUrlPattern] = useState('');
  const [tvUrlPattern, setTvUrlPattern] = useState('');
  // Focus chain for the form (name ↦ base URL ↦ movie pattern ↦ TV
  // pattern): each field's `next` return key focuses the following ref —
  // no "Done" key anywhere (an unset returnKeyType maps to
  // IME_ACTION_DONE on RN 0.86, the exact reported button).
  const baseUrlRef = useRef<InputFieldRef>(null);
  const moviePatternRef = useRef<InputFieldRef>(null);
  const tvPatternRef = useRef<InputFieldRef>(null);
  const [movieTypeLabel, setMovieTypeLabel] = useState('');
  const [tvTypeLabel, setTvTypeLabel] = useState('');
  const [scraperTimeoutSeconds, setScraperTimeoutSeconds] = useState(
    DEFAULT_SCRAPER_TIMEOUT_SECONDS,
  );

  // Seed the form fresh every time the modal opens — either blank (add) or
  // from the server being edited.
  useEffect(() => {
    if (!visible) {
      // v3.4.1 — never leave the keyboard over the list underneath.
      Keyboard.dismiss();
      return;
    }
    setName(server?.name ?? '');
    setUrl(server?.url ?? '');
    setMovieUrlPattern(server?.movieUrlPattern ?? '');
    setTvUrlPattern(server?.tvUrlPattern ?? '');
    setMovieTypeLabel(server?.movieTypeLabel ?? '');
    setTvTypeLabel(server?.tvTypeLabel ?? '');
    setScraperTimeoutSeconds(
      server?.scraperTimeoutSeconds ?? DEFAULT_SCRAPER_TIMEOUT_SECONDS,
    );
  }, [visible, server]);

  const canSubmit = name.trim().length > 0 && url.trim().length > 0;

  // Draft testing — a single hidden/floating WebViewScraper probing the
  // in-progress (unsaved) form values.
  const [testing, setTesting] = useState(false);
  const [testTarget, setTestTarget] = useState<PlaybackServer | null>(null);
  const canTest = url.trim().length > 0 && !testing;

  const finishTest = useCallback(() => {
    setTesting(false);
    setTestTarget(null);
  }, []);

  const runTest = useCallback(() => {
    if (testing) return;
    setTesting(true);
    setTestTarget({
      id: '__draft__',
      name: name.trim() || tt('sfm.newServer'),
      url: normalizeUrl(url),
      movieUrlPattern: movieUrlPattern || undefined,
      tvUrlPattern: tvUrlPattern || undefined,
      movieTypeLabel: movieTypeLabel || undefined,
      tvTypeLabel: tvTypeLabel || undefined,
      scraperTimeoutSeconds,
    });
  }, [
    testing,
    name,
    url,
    movieUrlPattern,
    tvUrlPattern,
    movieTypeLabel,
    tvTypeLabel,
    scraperTimeoutSeconds,
    tt,
  ]);

  const onTestSuccess = useCallback(
    (_data: ExtractedStream) => {
      const label = testTarget?.name ?? tt('dl.server');
      finishTest();
      toast.show({
        placement: 'top',
        duration: 3500,
        render: ({ id }) => (
          <Toast nativeID={id} action="success" variant="solid">
            <ToastTitle>{tt('srv.works', { name: label })}</ToastTitle>
            <ToastDescription>{tt('srv.testOk')}</ToastDescription>
          </Toast>
        ),
      });
    },
    [testTarget, finishTest, toast, tt],
  );

  const onTestError = useCallback(
    (message: string) => {
      const label = testTarget?.name ?? tt('dl.server');
      finishTest();
      toast.show({
        placement: 'top',
        duration: 4500,
        render: ({ id }) => (
          <Toast nativeID={id} action="error" variant="solid">
            <ToastTitle>{tt('srv.testFailed', { name: label })}</ToastTitle>
            <ToastDescription>{message}</ToastDescription>
          </Toast>
        ),
      });
    },
    [testTarget, finishTest, toast, tt],
  );

  const draftServerConfig = {
    url,
    movieUrlPattern: movieUrlPattern || undefined,
    tvUrlPattern: tvUrlPattern || undefined,
    movieTypeLabel: movieTypeLabel || undefined,
    tvTypeLabel: tvTypeLabel || undefined,
  };
  const draftMoviePreview = previewEmbedUrl(draftServerConfig, 'movie');
  const draftTvPreview = previewEmbedUrl(draftServerConfig, 'tv');

  const handleClose = () => {
    finishTest();
    onClose();
  };

  const handleSubmit = () => {
    if (!canSubmit) return;
    onSubmit(name, url, {
      movieUrlPattern,
      tvUrlPattern,
      movieTypeLabel,
      tvTypeLabel,
      scraperTimeoutSeconds,
    });
    finishTest();
    onClose();
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={handleClose}
    >
      <SafeAreaView style={styles.flex1}>
        <KeyboardAvoidingView
          style={styles.flex1}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <Box className="flex-1 bg-background">
            <HStack className="items-center justify-between px-4 py-3">
              <Heading size="xl" bold className="text-foreground">
                {isEditing ? tt('sfm.editTitle') : tt('srv.addCustom')}
              </Heading>
              <Focusable
                onPress={handleClose}
                hitSlop={12}
                className="rounded-full p-1"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                <Icon as={X} size="lg" className="text-foreground" />
              </Focusable>
            </HStack>

            <ScrollView
              className="flex-1 px-4"
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ paddingBottom: 40 }}
            >
              <Text size="sm" className="mb-4 text-muted-foreground">
                {tt('sfm.explainIntro')}
                {'  '}
                <Text size="sm" className="text-foreground">
                  {'{url}/{type}/{tmdbId}'}
                </Text>
                {'  '}
                {tt('srv.forMovies')}
                {'  '}
                <Text size="sm" className="text-foreground">
                  {'{url}/{type}/{tmdbId}/{season}/{episode}'}
                </Text>
                {'  '}
                {tt('sfm.forTv')}
              </Text>

              <VStack space="md" className="pb-10">
                <Input className="h-12 rounded-md bg-card">
                  <InputField
                    placeholder={tt('sfm.namePh')}
                    value={name}
                    onChangeText={setName}
                    autoCorrect={false}
                    autoCapitalize="words"
                    className="text-foreground"
                    returnKeyType="next"
                    onSubmitEditing={() => baseUrlRef.current?.focus?.()}
                  />
                </Input>
                <Input className="h-12 rounded-md bg-card">
                  <InputField
                    ref={baseUrlRef}
                    placeholder={tt('sfm.urlPh')}
                    value={url}
                    onChangeText={setUrl}
                    autoCorrect={false}
                    autoCapitalize="none"
                    keyboardType="url"
                    className="text-foreground"
                    returnKeyType="next"
                    onSubmitEditing={() => moviePatternRef.current?.focus?.()}
                  />
                </Input>

                <VStack space="xs">
                  <Input className="h-12 rounded-md bg-card">
                    <InputField
                      ref={moviePatternRef}
                      placeholder={tt('sfm.moviePatternPh')}
                      value={movieUrlPattern}
                      onChangeText={setMovieUrlPattern}
                      autoCorrect={false}
                      autoCapitalize="none"
                      keyboardType="url"
                      className="text-foreground"
                      returnKeyType="next"
                      onSubmitEditing={() => tvPatternRef.current?.focus?.()}
                    />
                  </Input>
                  <Input className="h-12 rounded-md bg-card">
                    <InputField
                      ref={tvPatternRef}
                      placeholder={tt('sfm.tvPatternPh')}
                      value={tvUrlPattern}
                      onChangeText={setTvUrlPattern}
                      autoCorrect={false}
                      autoCapitalize="none"
                      keyboardType="url"
                      className="text-foreground"
                      returnKeyType="go"
                    />
                  </Input>
                  <Text size="xs" className="text-muted-foreground">
                    {tt('sfm.patternHintLead')}
                    {' '}
                    {'{url}'} {'{type}'} {'{tmdbId}'} {'{imdbId}'} {'{slug}'}{' '}
                    {'{season}'} {'{episode}'}
                    {'  '}(
                    {'{slug}'} {tt('sfm.patternHintSlug')}
                    {' '}
                    <Text size="xs" className="text-foreground">
                      disclosure-day
                    </Text>
                    {tt('sfm.patternHintUnlike')} {'{season}'}/{'{episode}'}
                    {tt('sfm.patternHintMustInclude')}
                  </Text>
                </VStack>

                <HStack space="sm">
                  <VStack space="xs" className="flex-1">
                    <Input className="h-12 rounded-md bg-card">
                      <InputField
                        placeholder={tt('sfm.movieTypePh')}
                        value={movieTypeLabel}
                        onChangeText={setMovieTypeLabel}
                        autoCorrect={false}
                        autoCapitalize="none"
                        className="text-foreground"
                      />
                    </Input>
                  </VStack>
                  <VStack space="xs" className="flex-1">
                    <Input className="h-12 rounded-md bg-card">
                      <InputField
                        placeholder={tt('sfm.tvTypePh')}
                        value={tvTypeLabel}
                        onChangeText={setTvTypeLabel}
                        autoCorrect={false}
                        autoCapitalize="none"
                        className="text-foreground"
                      />
                    </Input>
                  </VStack>
                </HStack>
                <Text size="xs" className="-mt-2 text-muted-foreground">
                  {tt('sfm.typeHintLead')}
                  {' '}
                  <Text size="xs" className="text-foreground">
                    movie
                  </Text>
                  {' / '}
                  <Text size="xs" className="text-foreground">
                    tv
                  </Text>
                  {' '}
                  {tt('sfm.typeHintTail')}
                </Text>

                <VStack space="xs">
                  <Text size="xs" className="text-muted-foreground">
                    {tt('sfm.scraperTimeout')}
                  </Text>
                  <Box className="flex-row flex-wrap" style={{ gap: 8 }}>
                    {SCRAPER_TIMEOUT_OPTIONS.map((opt) => {
                      const active = scraperTimeoutSeconds === opt;
                      return (
                        <Button
                          key={opt}
                          size="sm"
                          variant={active ? 'default' : 'outline'}
                          onPress={() => setScraperTimeoutSeconds(opt)}
                        >
                          <ButtonText
                            className={
                              active
                                ? 'text-primary-foreground'
                                : 'text-foreground'
                            }
                          >
                            {opt === 0
                              ? tt('srv.noTimeout')
                              : tt('sfm.seconds', { n: opt })}
                          </ButtonText>
                        </Button>
                      );
                    })}
                  </Box>
                  <Text size="xs" className="text-muted-foreground">
                    {tt('sfm.timeoutHint')}
                  </Text>
                </VStack>

                <VStack space="xs">
                  <Text size="xs" className="text-muted-foreground">
                    {tt('sfm.movieResolves', { v: draftMoviePreview })}
                  </Text>
                  <Text size="xs" className="text-muted-foreground">
                    {tt('sfm.tvResolves', { v: draftTvPreview })}
                  </Text>
                </VStack>

                <HStack space="sm">
                  <Button
                    className="flex-1 bg-primary"
                    onPress={handleSubmit}
                    isDisabled={!canSubmit}
                  >
                    <ButtonIcon
                      as={isEditing ? Check : Plus}
                      className="text-primary-foreground"
                    />
                    <ButtonText className="text-primary-foreground">
                      {isEditing ? tt('sfm.save') : tt('sfm.addServer')}
                    </ButtonText>
                  </Button>
                  <Button
                    variant="outline"
                    onPress={testing ? finishTest : runTest}
                    isDisabled={testing ? false : !canTest}
                  >
                    {testing ? (
                      <>
                        <Spinner size="small" color="#E50914" />
                        <ButtonText className="text-foreground">
                          {tt('settings.cancel')}
                        </ButtonText>
                      </>
                    ) : (
                      <>
                        <ButtonIcon
                          as={FlaskConical}
                          className="text-foreground"
                        />
                        <ButtonText className="text-foreground">
                          {tt('sfm.test')}
                        </ButtonText>
                      </>
                    )}
                  </Button>
                </HStack>
              </VStack>
            </ScrollView>
          </Box>
        </KeyboardAvoidingView>

        {/* Small floating preview of the scraper WebView while a test is
            running — visible (and interactive, in case a challenge needs
            solving) instead of fully offscreen, so there's clear feedback
            that something is actually happening. Torn down as soon as the
            test resolves or errors. Only ever probes the movie path (see
            TEST_TMDB_ID above); that's enough to confirm the base URL,
            custom pattern, and scraper pipeline all work end-to-end. */}
        {testTarget && (
          <Box className="absolute bottom-6 right-4 h-56 w-40 overflow-hidden rounded-lg border-2 border-primary bg-black">
            <WebViewScraper
              server={testTarget}
              tmdbId={TEST_TMDB_ID}
              imdbId={TEST_IMDB_ID}
              type="movie"
              title={TEST_TITLE}
              onDataExtracted={onTestSuccess}
              onError={onTestError}
              timeoutSeconds={testTarget.scraperTimeoutSeconds}
              previewStyle={StyleSheet.absoluteFill}
            />
            <HStack
              space="xs"
              className="absolute inset-x-0 bottom-0 items-center justify-between bg-black/70 px-2 py-1"
            >
              <Text
                size="2xs"
                className="flex-1 text-foreground"
                numberOfLines={1}
              >
                {tt('srv.testing', { name: testTarget.name })}
              </Text>
              <Focusable
                onPress={finishTest}
                hitSlop={8}
                className="rounded-full"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                <Text size="2xs" bold className="text-primary">
                  {tt('settings.cancel')}
                </Text>
              </Focusable>
            </HStack>
          </Box>
        )}
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  flex1: { flex: 1 },
});

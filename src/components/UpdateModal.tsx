import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Platform, ScrollView, StyleSheet } from 'react-native';
import { X } from 'lucide-react-native';
import type { File } from 'expo-file-system';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Heading } from '@/components/ui/heading';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Pressable } from '@/components/ui/pressable';
import { ChangelogSection } from '@/src/components/ChangelogMarkdown';
import { Focusable } from '@/src/components/Focusable';
import {
  updateService,
  type UpdateInfo,
} from '@/src/services/UpdateService';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import { t } from '@/src/i18n';

interface UpdateModalProps {
  visible: boolean;
  onClose: () => void;
  /** Pre-fetched update info (from the background checker). */
  initialUpdateInfo?: UpdateInfo | null;
  /** Optional "Skip this version" callback. */
  onSkipVersion?: () => void;
}

type UpdateState =
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'error'
  | 'downloading'
  | 'installing'
  | 'downloaded';

export const UpdateModal = ({
  visible,
  onClose,
  initialUpdateInfo,
  onSkipVersion,
}: UpdateModalProps) => {
  const [state, setState] = useState<UpdateState>('checking');
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  // v4.5.3 — a FAILED update check gets its own heading ("couldn't check")
  // instead of the generic "something went wrong", so the user knows
  // the difference between "GitHub says you're current" and "we couldn't
  // ask GitHub at all".
  const [errorTitle, setErrorTitle] = useState('');

  // In-app download/install flow state (Android only — see `downloadUrl`).
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [downloadedBytes, setDownloadedBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [downloadedFile, setDownloadedFile] = useState<File | null>(null);

  // Tracked so the unmount/close cleanup only cancels a download that's
  // actually still in flight, not one that already finished.
  const stateRef = useRef(state);
  stateRef.current = state;

  const runCheck = useCallback(async () => {
    setState('checking');
    setErrorMessage('');
    try {
      const result = await updateService.checkForUpdates();
      if (result.checkFailed) {
        // v4.5.3 — the check itself failed (API lane + raw CDN lane).
        // NEVER render this as "up to date": the field report had a
        // rate-limited check parrot "Version 4.5.1 is the latest" while
        // v4.5.2 sat published. Keep `info` empty so the primary button
        // becomes "Try again" (re-run the check) instead of a dead
        // release-page link.
        setInfo(null);
        setErrorTitle(t('upd.checkFailed'));
        setErrorMessage(t('upd.checkFailedBody'));
        setState('error');
        return;
      }
      setErrorTitle('');
      setInfo(result);
      setState(result.hasUpdate ? 'available' : 'up-to-date');
    } catch (err) {
      setErrorTitle('');
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to check for updates',
      );
      setState('error');
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    setDownloadProgress(0);
    setDownloadedBytes(0);
    setTotalBytes(0);
    setDownloadedFile(null);
    if (initialUpdateInfo && !initialUpdateInfo.checkFailed) {
      setInfo(initialUpdateInfo);
      setState(initialUpdateInfo.hasUpdate ? 'available' : 'up-to-date');
    } else {
      void runCheck();
    }
  }, [visible, initialUpdateInfo, runCheck]);

  // If the modal is closed/unmounted mid-download, don't leave an orphaned
  // download silently running forever in the background.
  useEffect(() => {
    return () => {
      if (stateRef.current === 'downloading') updateService.cancelDownload();
    };
  }, []);

  const openReleasePage = useCallback(async () => {
    if (!info?.releaseUrl) return;
    await updateService.openReleasePage(info.releaseUrl);
  }, [info]);

  // Hands a downloaded file to the system installer and reacts to the
  // result. A successful install typically kills/replaces this process
  // before the promise below even resolves — if we DO see it resolve, the
  // user most likely backed out of the installer, so offer a retry using
  // the file we already have (no need to re-download).
  const runInstall = useCallback(async (file: File) => {
    setState('installing');
    try {
      // Either outcome lands here in the same place: if the install
      // actually completed, this process is almost certainly about to be
      // replaced anyway; if it was cancelled, `downloaded` lets the user
      // retry without re-fetching the file.
      await updateService.installApk(file);
      setState('downloaded');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to open the installer.',
      );
      setState('error');
    }
  }, []);

  // Primary "Update" action: downloads the APK in-app with progress, then
  // automatically launches the installer — no extra manual step beyond the
  // OS's own install confirmation dialog.
  const startUpdate = useCallback(async () => {
    if (Platform.OS !== 'android' || !info?.downloadUrl) {
      await openReleasePage();
      return;
    }
    setState('downloading');
    setDownloadProgress(0);
    setDownloadedBytes(0);
    setTotalBytes(info.assetSize ?? 0);
    try {
      const file = await updateService.downloadApk(
        info.downloadUrl,
        ({ bytesWritten, totalBytes: total }) => {
          setDownloadedBytes(bytesWritten);
          if (total > 0) {
            setTotalBytes(total);
            setDownloadProgress(Math.min(100, (bytesWritten / total) * 100));
          }
        },
      );
      setDownloadedFile(file);
      await runInstall(file);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to download the update.',
      );
      setState('error');
    }
  }, [info, openReleasePage, runInstall]);

  const cancelDownloadFlow = useCallback(() => {
    updateService.cancelDownload();
    setState('available');
  }, []);

  const retryInstall = useCallback(() => {
    if (downloadedFile) void runInstall(downloadedFile);
  }, [downloadedFile, runInstall]);

  const canDownload =
    Platform.OS === 'android' && Boolean(info?.downloadUrl);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      {/* Scrim closes on outside tap; the inner card swallows taps. */}
      <Pressable style={StyleSheet.absoluteFill} className="bg-background/90" onPress={onClose}>
        <Box className="flex-1 items-center justify-center px-6">
          <Pressable className="h-[90vh] w-full max-w-md overflow-hidden rounded-2xl bg-card p-6" onPress={() => {}}>
            <HStack className="mb-4 items-center justify-between">
              <Heading size="lg" bold className="text-foreground">
                {t('upd.title')}
              </Heading>
              <Focusable
                onPress={onClose}
                className="rounded-full bg-background/40 p-2"
                focusedClassName={`bg-primary ${TV_FOCUS_BORDER_CLASSNAME}`}
              >
                <Icon as={X} size="lg" className="text-foreground" />
              </Focusable>
            </HStack>

            <ScrollView className="flex-1" showsVerticalScrollIndicator={false}>
              {state === 'checking' && (
                <VStack space="md" className="items-center py-8">
                  <Spinner size="large" color="#E50914" />
                  <Text className="text-foreground">
                    {t('upd.checking')}
                  </Text>
                  <Text size="xs" className="text-muted-foreground">
                    {t('upd.currentVersionLine', {
                      version: updateService.getCurrentVersion(),
                    })}
                  </Text>
                </VStack>
              )}

              {state === 'up-to-date' && (
                <VStack space="md">
                  <VStack space="sm" className="items-center py-4">
                    <Text size="3xl" className="text-primary">
                      ✓
                    </Text>
                    <Heading size="md" className="text-foreground">
                      {t('upd.upToDate')}
                    </Heading>
                    <Text
                      size="sm"
                      className="text-center text-muted-foreground"
                    >
                      {/* v4.5.3 — what GitHub actually reported as latest,
                          never the app's own version echoed back (the old
                          line masked failed checks as "4.5.1 is latest"). */}
                      {t('upd.upToDateBody', {
                        version:
                          info?.latestVersion ?? info?.currentVersion ?? '',
                      })}
                    </Text>
                    {!!info?.releaseDate && (
                      <Text size="xs" className="text-muted-foreground">
                        {t('upd.released', {
                          date: updateService.formatDate(info.releaseDate),
                        })}
                      </Text>
                    )}
                  </VStack>
                  <ChangelogSection
                    title={t('upd.changelog')}
                    notes={info?.releaseNotes || t('upd.noNotes')}
                  />
                </VStack>
              )}

              {state === 'available' && info && (
                <VersionSummary info={info} showDownloadSize={canDownload} />
              )}

              {state === 'downloading' && info && (
                <VersionSummary info={info} showDownloadSize />
              )}

              {state === 'installing' && (
                <VStack space="md" className="items-center py-8">
                  <Spinner size="large" color="#E50914" />
                  <Text className="text-foreground">
                    {t('upd.openingInstaller')}
                  </Text>
                  <Text size="xs" className="text-center text-muted-foreground">
                    {t('upd.installerHint')}
                  </Text>
                </VStack>
              )}

              {state === 'downloaded' && info && (
                <VStack space="md">
                  <VersionSummary info={info} />
                  <Text size="xs" className="text-center text-muted-foreground">
                    {t('upd.downloadedBody')}
                  </Text>
                </VStack>
              )}

              {state === 'error' && (
                <VStack space="md" className="items-center py-8">
                  <Text size="3xl" className="text-primary">
                    !
                  </Text>
                  <Heading size="md" className="text-foreground">
                    {errorTitle || t('upd.errorTitle')}
                  </Heading>
                  <Text size="sm" className="text-center text-muted-foreground">
                    {errorMessage || t('upd.errorBody')}
                  </Text>
                </VStack>
              )}
            </ScrollView>

            {state === 'up-to-date' && (
              <Focusable
                onPress={runCheck}
                className="mt-4 items-center rounded-md border border-border px-4 py-3"
                focusedClassName={`bg-primary/10 ${TV_FOCUS_BORDER_CLASSNAME}`}
              >
                <Text className="text-foreground">{t('upd.checkAgain')}</Text>
              </Focusable>
            )}

            {state === 'available' && info && (
              <VStack space="sm" className="mt-4">
                {canDownload ? (
                  <>
                    <Focusable
                      onPress={startUpdate}
                      hasTVPreferredFocus
                      className="items-center rounded-md bg-primary px-4 py-3"
                      focusedClassName="border-2 border-foreground"
                    >
                      <Text className="font-semibold text-primary-foreground">
                        {t('upd.downloadInstall')}
                      </Text>
                    </Focusable>
                    <Focusable
                      onPress={openReleasePage}
                      className="items-center rounded-md border border-border px-4 py-3"
                      focusedClassName={`bg-primary/10 ${TV_FOCUS_BORDER_CLASSNAME}`}
                    >
                      <Text className="text-foreground">
                        {t('upd.releasePage')}
                      </Text>
                    </Focusable>
                  </>
                ) : (
                  <Focusable
                    onPress={openReleasePage}
                    hasTVPreferredFocus
                    className="items-center rounded-md bg-primary px-4 py-3"
                    focusedClassName="border-2 border-foreground"
                  >
                    <Text className="font-semibold text-primary-foreground">
                      {t('upd.viewOnGithub')}
                    </Text>
                  </Focusable>
                )}
                {onSkipVersion && (
                  <Pressable onPress={onSkipVersion}>
                    <Box className="items-center py-2">
                      <Text size="sm" className="text-muted-foreground">
                        {t('upd.skipVersion')}
                      </Text>
                    </Box>
                  </Pressable>
                )}
              </VStack>
            )}

            {state === 'downloading' && (
              <VStack space="sm" className="mt-4">
                <VStack space="sm">
                  <HStack className="items-center justify-between">
                    <Text size="sm" className="text-foreground">
                      {t('upd.downloading')}
                    </Text>
                    <Text size="sm" className="text-muted-foreground">
                      {Math.round(downloadProgress)}%
                    </Text>
                  </HStack>
                  <Box className="h-2 w-full overflow-hidden rounded-full bg-background/60">
                    <Box
                      className="h-2 rounded-full bg-primary"
                      style={{
                        width: `${Math.min(100, Math.max(0, downloadProgress))}%`,
                      }}
                    />
                  </Box>
                  <Text size="xs" className="text-muted-foreground">
                    {updateService.formatFileSize(downloadedBytes)}
                    {totalBytes > 0
                      ? ` / ${updateService.formatFileSize(totalBytes)}`
                      : ''}
                  </Text>
                </VStack>
                <Focusable
                  onPress={cancelDownloadFlow}
                  className="items-center rounded-md border border-border px-4 py-3"
                  focusedClassName={`bg-primary/10 ${TV_FOCUS_BORDER_CLASSNAME}`}
                >
                  <Text className="text-foreground">{t('upd.cancel')}</Text>
                </Focusable>
              </VStack>
            )}

            {state === 'downloaded' && (
              <Focusable
                onPress={retryInstall}
                hasTVPreferredFocus
                className="mt-4 items-center rounded-md bg-primary px-4 py-3"
                focusedClassName="border-2 border-foreground"
              >
                <Text className="font-semibold text-primary-foreground">
                  {t('upd.install')}
                </Text>
              </Focusable>
            )}

            {state === 'error' && (
              <VStack space="sm" className="mt-4">
                <Focusable
                  onPress={
                    info
                      ? canDownload
                        ? startUpdate
                        : openReleasePage
                      : runCheck
                  }
                  className="items-center rounded-md bg-primary px-4 py-3"
                  focusedClassName="border-2 border-foreground"
                >
                  <Text className="font-semibold text-primary-foreground">
                    {info && !canDownload
                      ? t('upd.viewOnGithub')
                      : t('upd.tryAgain')}
                  </Text>
                </Focusable>
                {info?.releaseUrl && canDownload && (
                  <Focusable
                    onPress={openReleasePage}
                    className="items-center rounded-md border border-border px-4 py-3"
                    focusedClassName={`bg-primary/10 ${TV_FOCUS_BORDER_CLASSNAME}`}
                  >
                    <Text className="text-foreground">
                      {t('upd.openInBrowser')}
                    </Text>
                  </Focusable>
                )}
              </VStack>
            )}
          </Pressable>
        </Box>
      </Pressable>
    </Modal>
  );
};

/** Current → new version comparison + release notes, shared across states. */
const VersionSummary = ({
  info,
  showDownloadSize = false,
}: {
  info: UpdateInfo;
  showDownloadSize?: boolean;
}) => (
  <>
    <VStack className="rounded-lg bg-background/40 p-4">
      <HStack className="items-center justify-between">
        <Text size="sm" className="text-muted-foreground">
          {t('upd.current')}
        </Text>
        <Text className="font-semibold text-foreground">
          {info.currentVersion}
        </Text>
      </HStack>
      <HStack className="mt-2 items-center justify-between">
        <Text size="sm" className="text-muted-foreground">
          {t('upd.new')}
        </Text>
        <Text className="font-semibold text-primary">
          {info.latestVersion}
        </Text>
      </HStack>
    </VStack>

    {!!info.releaseDate && (
      <Text size="xs" className="text-muted-foreground">
        {t('upd.released', {
          date: updateService.formatDate(info.releaseDate),
        })}
      </Text>
    )}
    {showDownloadSize && !!info.assetSize && (
      <Text size="xs" className="text-muted-foreground">
        {t('upd.downloadSize', {
          size: updateService.formatFileSize(info.assetSize),
        })}
      </Text>
    )}

    <ChangelogSection notes={info.releaseNotes} />
  </>
);

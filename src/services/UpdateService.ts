import { Linking, NativeModules, Platform } from 'react-native';
import * as Device from 'expo-device';
import {
  File,
  Paths,
  type DownloadProgress,
  type DownloadTask,
} from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import { UPDATE_CONFIG } from '@/src/config/env';
import {
  compareVersions,
  releaseTagUrl,
  resolveLatestFromRaw,
  synthApkUrl,
} from '@/src/services/updateFallback';
import {
  getAppVersion,
  getInstalledAppVersion,
} from '@/src/utils/appVersion';

// v4.5.3 — the semver comparator moved to the RN-free updateFallback
// module (testable under plain Node); re-exported here so every existing
// importer of the service keeps working untouched.
export { compareVersions } from '@/src/services/updateFallback';

/**
 * Lightweight in-app updater that polls a GitHub repository for its latest
 * release and, when a newer semver tag is available, surfaces a modal
 * prompting the user to update.
 *
 * Original design inspired by an upstream Flickv4 implementation
 * (GPL-3.0), with the following changes for this codebase:
 * - Uses global `fetch` instead of `axios` (no extra dependency).
 * - Downloads the APK in-app (via `expo-file-system`'s `File.createDownloadTask`,
 *   with progress) and hands it to the system installer directly (via
 *   `expo-intent-launcher`'s `INSTALL_PACKAGE` intent, using the file's
 *   built-in Android `contentUri`) instead of routing through the system
 *   browser — see `downloadApk`/`installApk` below.
 * - UI "current version" comes from `APP_VERSION` (`.env` → `app.config.js`).
 * - Update detection compares against the installed native binary version.
 */

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
  content_type: string;
}

export interface GitHubRelease {
  tag_name: string;
  name: string;
  body: string;
  published_at: string;
  html_url: string;
  assets: ReleaseAsset[];
  prerelease: boolean;
  draft: boolean;
}

export interface UpdateInfo {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseNotes: string;
  releaseName: string;
  releaseDate: string;
  /** Direct APK URL (Android only). `null` when unavailable. */
  downloadUrl: string | null;
  /** GitHub release web page. */
  releaseUrl: string;
  assetSize: number | null;
  /**
   * v4.5.3 — true when BOTH update lanes failed (GitHub API and the
   * raw CDN fallback). A failed check is NOT "up to date": the UI must
   * say so and offer a retry instead of parroting the installed version
   * as the latest (the v4.5.2 field report: a rate-limited unauthenticated
   * API call rendered "You're up to date / 4.5.1" while v4.5.2 sat
   * published with three APKs).
   */
  checkFailed: boolean;
}

const TAG = '[UpdateService]';
// eslint-disable-next-line no-console
const log = (...args: unknown[]) => console.log(TAG, ...args);

// parseVersion/compareVersions moved to updateFallback (v4.5.3) —
// imported at the top and re-exported from there for compatibility.

const EMPTY_INFO = (): UpdateInfo => {
  const currentVersion = getAppVersion();
  return {
    hasUpdate: false,
    currentVersion,
    latestVersion: currentVersion,
    releaseNotes: '',
    releaseName: '',
    releaseDate: '',
    downloadUrl: null,
    releaseUrl: '',
    assetSize: null,
    checkFailed: false,
  };
};

/**
 * v4.5.3 — every update-lane fetch goes through a 15s abort budget: a
 * wedged TCP connection to api.github.com used to hang the splash
 * screen's boot gate forever (its boot promise awaited the check with
 * no timeout on the fetch).
 */
const FETCH_TIMEOUT_MS = 15_000;

const fetchWithTimeout = async (
  url: string,
  init?: RequestInit,
): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

/** `-` and `.` are safe unescaped in these names; escape anyway so the
 *  matcher can never be broken by a future ABI string with regex metas. */
const escapeRegExp = (raw: string): string =>
  raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The device's supported ABIs, best-effort, most-preferred first.
 *
 * The OLD single source (`Platform.constants.supportedAbis`) silently
 * came back undefined on this RN version — the ABI loop matched nothing
 * and EVERY in-app update fell through to the double-size universal APK
 * (download counts confirmed it: universal 3×, arm64 1×). Sources are
 * tried in order, first non-empty wins:
 *  1. `expo-device`'s `supportedCpuArchitectures` — a real native module
 *     in this app, reports e.g. ['arm64-v8a', 'armeabi-v7a', 'armeabi'];
 *  2. RN's PlatformConstants under BOTH known key spellings
 *     (`supportedAbisList` — what some RN versions export — and
 *     `supportedAbis` — the spelling the old code assumed; neither is in
 *     the RN 0.86 spec, which is exactly why the old code broke);
 *  3. a `globalThis.__FlickSupportedAbis` escape hatch.
 */
const getDeviceAbis = (): string[] => {
  if (Platform.OS !== 'android') return [];
  const sources: unknown[] = [
    Device.supportedCpuArchitectures,
    (NativeModules.PlatformConstants as
      | { supportedAbisList?: unknown; supportedAbis?: unknown }
      | undefined)?.supportedAbisList,
    (NativeModules.PlatformConstants as
      | { supportedAbisList?: unknown; supportedAbis?: unknown }
      | undefined)?.supportedAbis,
    (globalThis as { __FlickSupportedAbis?: unknown }).__FlickSupportedAbis,
  ];
  for (const source of sources) {
    if (Array.isArray(source) && source.length > 0) {
      const abis = source.map((v) => String(v).trim().toLowerCase());
      if (abis.every((a) => a.length > 0)) return abis;
    }
  }
  return [];
};

/**
 * Find the "best" APK asset in a release for THIS device: an ABI-matching
 * per-ABI APK when one exists (half the download), else the universal APK
 * (both ABIs inside), else any `.apk`. CI asset names:
 * `Flick-x.y.z-arm64-v8a.apk`, `...-armeabi-v7a.apk`, `...-universal.apk`.
 *
 * Matching is an exact token test (`-arm64-v8a.`), NOT substring: the
 * device ABI list also reports generic families ("armabi", "armeabi",
 * "arm", "x86"…) whose names are CONTAINED in the asset names — e.g.
 * "armeabi" is a substring of "...armeabi-v7a.apk", so a 64-bit device
 * whose family list mentions "armeabi" would have matched the v7 APK.
 */
const findApkAsset = (assets: ReleaseAsset[]): ReleaseAsset | null => {
  const apks = assets.filter((a) => a.name.endsWith('.apk'));
  const abis = getDeviceAbis();
  for (const abi of abis) {
    const match = apks.find((a) =>
      new RegExp(`-${escapeRegExp(abi)}\\.apk$`, 'i').test(a.name),
    );
    if (match) return match;
  }
  const universal = apks.find((a) =>
    a.name.toLowerCase().includes('universal'),
  );
  if (universal) return universal;
  return apks.find((a) => !a.name.includes('debug')) ?? apks[0] ?? null;
};

// Fixed filename in the cache directory so a stale copy from a previous
// attempt/check can be found and cleared before starting a new download.
const APK_FILENAME = 'flick-update.apk';

// `Intent.FLAG_GRANT_READ_URI_PERMISSION` — required so the Package
// Installer (a different app/process) can read our content:// URI.
const FLAG_GRANT_READ_URI_PERMISSION = 1;

class UpdateService {
  /** The in-flight APK download task, if any — lets `cancelDownload` stop it. */
  private activeDownload: DownloadTask | null = null;

  getCurrentVersion(): string {
    return getAppVersion();
  }

  compareVersions(a: string, b: string): number {
    return compareVersions(a, b);
  }

  /**
   * Fetch the latest non-draft, non-prerelease release from GitHub.
   * Returns `null` on any network/HTTP error so callers can fall back.
   *
   * v4.5.3 note: this call is UNAUTHENTICATED, so GitHub budgets it at
   * 60 requests/hour PER IP — a budget carrier CGNAT shares across
   * whole neighborhoods. A 403 here is expected in the field, not an
   * anomaly; the caller must treat it as "lane failed", never as
   * "no updates".
   */
  async getLatestRelease(): Promise<GitHubRelease | null> {
    const url = `${UPDATE_CONFIG.API_BASE_URL}/repos/${UPDATE_CONFIG.OWNER}/${UPDATE_CONFIG.REPO}/releases/latest`;
    try {
      const res = await fetchWithTimeout(url, {
        headers: {
          Accept: 'application/vnd.github.v3+json',
          'User-Agent': 'Flick-App',
        },
      });
      if (!res.ok) {
        if (res.status === 404) log('no releases published (404)');
        else log('fetch failed with status', res.status);
        return null;
      }
      const data = (await res.json()) as GitHubRelease;
      return data;
    } catch (error) {
      log('network error, falling back:', error);
      return null;
    }
  }

  /**
   * Compare the current app version against the latest release and
   * return a normalized `UpdateInfo`.
   *
   * Two lanes, strict order (v4.5.3):
   *  1. GitHub API — full release metadata + real asset URLs.
   *  2. raw.githubusercontent.com — the tracked version.txt (+ CHANGELOG
   *     notes), a separate CDN-backed service with its own rate budget,
   *     immune to the API's unauthenticated 60/hour/IP quota. APK URLs
   *     are synthesized from the CI's deterministic naming.
   * Only when BOTH lanes fail does the result carry `checkFailed: true` —
   * a failed check must never render as "up to date" again (the v4.5.2
   * field report: rate-limited API → EMPTY_INFO → "You're up to date /
   * Version 4.5.1 is the latest / No release notes available" while
   * v4.5.2 sat published with three APKs).
   */
  async checkForUpdates(): Promise<UpdateInfo> {
    // Shown in the UI (env-backed). Compared against the installed binary
    // so an `.env` bump alone cannot mask a real APK update.
    const currentVersion = getAppVersion();
    const installedVersion = getInstalledAppVersion();

    const latestRelease = await this.getLatestRelease();
    if (!latestRelease) {
      // Lane 1 failed — typically the shared-IP API quota. Try the CDN
      // lane before admitting defeat.
      const raw = await resolveLatestFromRaw(
        UPDATE_CONFIG.OWNER,
        UPDATE_CONFIG.REPO,
      );
      if (raw) {
        const latestVersion = raw.version;
        const hasUpdate =
          compareVersions(latestVersion, installedVersion) > 0;
        const downloadUrl =
          Platform.OS === 'android'
            ? synthApkUrl(
                UPDATE_CONFIG.OWNER,
                UPDATE_CONFIG.REPO,
                latestVersion,
                getDeviceAbis(),
              )
            : null;
        log('API lane failed; raw CDN lane resolved', latestVersion);
        return {
          hasUpdate,
          currentVersion,
          latestVersion,
          // '' is fine — the modal owns the "no notes" fallback.
          releaseNotes: raw.notes,
          releaseName: `Version ${latestVersion}`,
          // Unknown on this lane; the modal guards on empty dates.
          releaseDate: '',
          downloadUrl,
          releaseUrl: releaseTagUrl(
            UPDATE_CONFIG.OWNER,
            UPDATE_CONFIG.REPO,
            latestVersion,
          ),
          assetSize: null,
          checkFailed: false,
        };
      }
      // Both lanes failed — an honest failure, not a fake "up to date".
      log('both update lanes failed');
      return { ...EMPTY_INFO(), checkFailed: true };
    }

    const latestVersion = latestRelease.tag_name.replace(/^v/, '');
    const hasUpdate = compareVersions(latestVersion, installedVersion) > 0;

    let downloadUrl: string | null = null;
    let assetSize: number | null = null;
    if (Platform.OS === 'android') {
      const apk = findApkAsset(latestRelease.assets);
      if (apk) {
        downloadUrl = apk.browser_download_url;
        assetSize = apk.size;
      }
    }

    return {
      hasUpdate,
      currentVersion,
      latestVersion,
      releaseNotes: latestRelease.body || 'No release notes available.',
      releaseName: latestRelease.name || `Version ${latestVersion}`,
      releaseDate: latestRelease.published_at,
      downloadUrl,
      releaseUrl: latestRelease.html_url,
      assetSize,
      checkFailed: false,
    };
  }

  formatFileSize(bytes: number): string {
    if (!bytes) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
  }

  formatDate(dateString: string): string {
    if (!dateString) return '';
    const date = new Date(dateString);
    return date.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  }

  /**
   * Open the direct APK download URL (Android) or the GitHub release page in
   * the system browser. On Android the browser will download the APK and the
   * OS will prompt to install it via the standard "install from unknown
   * sources" flow.
   */
  async openDownloadOrRelease(info: UpdateInfo): Promise<void> {
    const target = info.downloadUrl ?? info.releaseUrl;
    if (!target) return;
    const canOpen = await Linking.canOpenURL(target);
    if (canOpen) await Linking.openURL(target);
  }

  async openReleasePage(url: string): Promise<void> {
    if (!url) return;
    const canOpen = await Linking.canOpenURL(url);
    if (canOpen) await Linking.openURL(url);
  }

  /**
   * Downloads an APK into the app's cache directory, reporting progress via
   * `onProgress`. Clears out any stale copy from a previous attempt first so
   * the download always starts clean. Only one download is tracked at a
   * time — starting a new one before finishing/cancelling the last just
   * replaces the tracked task (used by `cancelDownload`).
   */
  async downloadApk(
    url: string,
    onProgress?: (progress: DownloadProgress) => void,
  ): Promise<File> {
    const destination = new File(Paths.cache, APK_FILENAME);
    if (destination.exists) {
      try {
        destination.delete();
      } catch {
        /* best-effort — a locked/missing file here isn't fatal */
      }
    }

    const task = File.createDownloadTask(url, destination, { onProgress });
    this.activeDownload = task;
    try {
      const file = await task.downloadAsync();
      if (!file) {
        // `downloadAsync` resolves `null` only when paused — we never pause,
        // so this would only happen if something externally interfered.
        throw new Error('Download did not complete.');
      }
      return file;
    } finally {
      if (this.activeDownload === task) this.activeDownload = null;
    }
  }

  /** Cancels the in-flight `downloadApk` call, if any. No-op otherwise. */
  cancelDownload(): void {
    this.activeDownload?.cancel();
    this.activeDownload = null;
  }

  /**
   * Hands a downloaded APK off to the Android system installer via the
   * `INSTALL_PACKAGE` intent, using the file's built-in Android `contentUri`
   * (no manual `FileProvider` plumbing needed with the new `expo-file-system`
   * API). Resolves once the user returns to the app — check `resultCode` on
   * the returned result to tell a completed install from a cancelled one.
   *
   * Android-only. Even with `REQUEST_INSTALL_PACKAGES` declared in the
   * manifest, Android still shows a one-time "Allow installs from this app"
   * toggle the first time — that's an OS security gate no app-side code can
   * skip.
   */
  async installApk(
    file: File,
  ): Promise<IntentLauncher.IntentLauncherResult> {
    if (Platform.OS !== 'android') {
      throw new Error('In-app install is only supported on Android.');
    }
    return IntentLauncher.startActivityAsync(
      'android.intent.action.INSTALL_PACKAGE',
      {
        data: file.contentUri,
        flags: FLAG_GRANT_READ_URI_PERMISSION,
        type: 'application/vnd.android.package-archive',
      },
    );
  }
}

export const updateService = new UpdateService();

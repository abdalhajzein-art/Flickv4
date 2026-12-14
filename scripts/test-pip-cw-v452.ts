/**
 * v4.5.2 OFFLINE REGRESSION — the PiP-dismissal room exit + the YouTube
 * Continue-Watching identity.
 *
 * No live device call. Two field reports from the first v4.5.1 build:
 *
 *   1. «عندما اكون في الغرفة واعمل pip و اقوم باغلاق ال pip يجب ان يتصرف
 *      التطبيق وكأنني قمت بعمل رجوع من الغرفة» — closing the floating
 *      window inside a watch-party room did NOTHING: the library skips its
 *      close-pause for `playInBackground` players (the room), and the JS
 *      800ms-timer fallback never fires because RN freezes JS timers the
 *      whole time the host activity is paused. The audio kept streaming
 *      with no window and the room screen stayed mounted.
 *      ROOT FIX: a patch-package patch on react-native-video — PiP
 *      DISMISSAL always pauses natively — which lands as a playback-state
 *      EVENT (events still reach JS while backgrounded; only timers
 *      freeze), and PlayerCore's existing event-driven dismissal window
 *      then takes the exact back-button temporary exit.
 *   2. «ملاحظة اخرى انظر الصورة… لا يوجد بوستر على مقاطع متابعة المشاهدة»
 *      + the «ارتباك» on resuming an upload played from YouTube: the
 *      progress row saved a poster-less id-0 item that EVERY upload
 *      overwrote (one shared movie-0 key), and the resume ran a dead
 *      by-title provider scrape instead of re-opening the upload.
 *      FIX: the save now stamps the entry with the upload's own identity
 *      (ytimg poster + videoId + title/channel/duration); the Home row,
 *      the solo resume (directSource) and the room resume
 *      (partyContentFromYoutube) all route back through YouTube.
 *
 * Run: npm test
 */

// The repo's standard Node harness dance: AsyncStorage must be shimmed
// BEFORE any provider module is required.
const asStore = new Map<string, string>();
const asShim = {
  getItem: async (k: string) => asStore.get(k) ?? null,
  setItem: async (k: string, v: string) => void asStore.set(k, v),
  removeItem: async (k: string) => void asStore.delete(k),
};
const asPath = require.resolve('@react-native-async-storage/async-storage');
require.cache[asPath] = {
  id: asPath,
  filename: asPath,
  loaded: true,
  exports: asShim,
} as unknown as (typeof require.cache)[string];

// RN's Flow-typed index cannot load under Node; the property-multiplying
// stub keeps the import graph loadable (same as the v450 suite).
const rnPath = require.resolve('react-native');
require.cache[rnPath] = {
  id: rnPath,
  filename: rnPath,
  loaded: true,
  exports: new Proxy(
    {},
    {
      get: () => () => ({
        addEventListener: () => ({ remove: () => {} }),
        removeEventListener: () => {},
      }),
    },
  ),
} as unknown as (typeof require.cache)[string];

const fs = require('fs');
const path = require('path');

let failures = 0;
let checks = 0;
const ok = (label: string, cond: unknown): void => {
  checks += 1;
  if (cond) console.log(`  ✓ ${label}`);
  else {
    failures += 1;
    console.log(`  ✗ ${label}`);
  }
};

const read = (rel: string): string =>
  fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

// ─────────────────────────────────────────────────────────────────────
console.log('\n[1] THE PiP PATCH — dismissal always pauses (room included)');

const patchPath = 'patches/react-native-video+6.19.2.patch';
ok('patch-package patch file exists', fs.existsSync(path.join(__dirname, '..', patchPath)));
const patch = read(patchPath);
ok(
  'patch drops the !playInBackground close-pause gate',
  patch.includes('-                if (!view.playInBackground) view.setPausedModifier(true)') &&
    patch.includes('+                view.setPausedModifier(true)') &&
    patch.includes('PictureInPictureUtil.kt'),
);
// The patched library file on disk (what gradle compiles after postinstall).
const pipUtil = read(
  'node_modules/react-native-video/android/src/main/java/com/brentvatne/exoplayer/PictureInPictureUtil.kt',
);
ok(
  'library on disk pauses on dismissal unconditionally',
  pipUtil.includes('view.setPausedModifier(true)') &&
    !pipUtil.includes('!view.playInBackground) view.setPausedModifier'),
);
// patch-package applies on a pristine install — the patch must be a pure
// content change (no mode-only noise that could fail to apply).
ok(
  'patch is content-only (no mode churn)',
  !patch.includes('old mode') && !patch.includes('new mode'),
);
// postinstall must actually run patch-package (it always did — pin it).
const pkgJson = read('package.json');
ok(
  'postinstall runs patch-package',
  pkgJson.includes('"postinstall": "patch-package"'),
);

console.log('\n[2] THE JS DISMISSAL CHAIN — event-driven, timer-free');

const core = read('src/components/player/PlayerCore.tsx');
ok(
  'PlayerCore calls onPipDismissalExit on a dismissal',
  core.includes('if (dismissed && onPipDismissalExit)') &&
    core.includes('pipDismissalRef.current = true;') &&
    core.includes('onPipDismissalExit();'),
);
ok(
  'dismissal window reads the pause EVENT (Date.now, not a timer)',
  core.includes('Date.now() - exitedAt < 3000') &&
    core.includes("AppState.currentState !== 'active'"),
);
ok(
  'RoomScreen wires handlePipDismissalExit into the player',
  read('src/screens/RoomScreen.tsx').includes('onPipDismissalExit={handlePipDismissalExit}'),
);
// The pop itself must not hang on frozen backgrounded timers.
const orientation = read('src/utils/orientation.ts');
ok(
  'restoreOrientationThen navigates immediately while backgrounded',
  orientation.includes("AppState.currentState !== 'active'") &&
    /BACKGROUND FAST-PATH/.test(orientation),
);

console.log('\n[3] THE SAVE — the entry carries the upload identity');

const {
  youtubeIdentityUri,
  youtubeContinueItem,
  youtubeThumbnailUrl,
  youtubeVideoIdOf,
} = require('../src/utils/youtubeVideoId');

const uri = youtubeIdentityUri('dQw4w9WgXcQ', {
  title: 'Al Shami - Ana Baadak [Official Music Video]',
  channel: 'Al Shami',
  durationSec: 247,
});
const bare = {
  id: 0,
  title: 'Al Shami - Ana Baadak [Official Music Video]',
  overview: '',
  poster_path: null as string | null,
  backdrop_path: null as string | null,
  release_date: undefined,
  media_type: 'movie' as const,
};
const saved = youtubeContinueItem(bare, uri, 'fallback title');
ok('save stamps the upload thumbnail as the poster', saved?.poster_path === youtubeThumbnailUrl('dQw4w9WgXcQ'));
ok(
  'save stamps the full identity on the item',
  saved?.youtube_video?.videoId === 'dQw4w9WgXcQ' &&
    saved?.youtube_video?.title === 'Al Shami - Ana Baadak [Official Music Video]' &&
    saved?.youtube_video?.channel === 'Al Shami' &&
    saved?.youtube_video?.durationSec === 247,
);
ok(
  'a non-identity source saves nothing (null → bare item)',
  youtubeContinueItem(bare, 'https://cdn.example/x.mp4', 't') === null,
);
// The room's identity carries the same params the tab published.
const roomUri = youtubeIdentityUri('abcdefghijk', {
  title: 'فيديو عربي من الغرفة',
  channel: 'قناة',
  durationSec: 95,
});
const roomSaved = youtubeContinueItem(bare, roomUri, 'fallback');
ok(
  'Arabic identity params survive the round-trip through the save',
  roomSaved?.youtube_video?.videoId === 'abcdefghijk' &&
    roomSaved?.youtube_video?.title === 'فيديو عربي من الغرفة' &&
    roomSaved?.youtube_video?.channel === 'قناة' &&
    roomSaved?.youtube_video?.durationSec === 95,
);
ok(
  'fallback title is used when the URI has none',
  youtubeContinueItem(bare, 'flick-youtube://watch/kJQP7kiw5Fk', 'Fallback Only')?.youtube_video
    ?.title === 'Fallback Only',
);
ok(
  'PlayerCore routes the save through youtubeContinueItem',
  core.includes('youtubeContinueItem(item, masterUri, title) ?? item') ||
    core.includes('youtubeContinueItem(item, masterUri, title)'),
);

console.log('\n[4] THE DEDUPE — one row per upload, no movie-0 collisions');

const cw = read('src/hooks/useContinueWatching.tsx');
ok(
  'keyFor keys YouTube entries on their own videoId',
  cw.includes("if (item.youtube_video?.videoId) return `yt-${item.youtube_video.videoId}`;"),
);
ok(
  'a finished upload does NOT graduate into Finished Movies',
  cw.includes('!youtubeIdentityOf(entry.item)'),
);
// Behavioral: two different uploads produce two different keys (the
// actual keyFor is module-private — replicate its exact published line).
const keyFor = (
  item: { id: number; media_type?: string; youtube_video?: { videoId: string } },
): string =>
  item.youtube_video?.videoId
    ? `yt-${item.youtube_video.videoId}`
    : (item.media_type ?? 'movie') === 'tv'
      ? `tv-${item.id}`
      : `movie-${item.id}`;
ok(
  'two uploads no longer collide on movie-0',
  keyFor({ id: 0, youtube_video: { videoId: 'aaaaaaaaaa' } }) !==
    keyFor({ id: 0, youtube_video: { videoId: 'bbbbbbbbbb' } }),
);
ok(
  'a real movie keeps its own key',
  keyFor({ id: 550 }) === 'movie-550' && keyFor({ id: 1399, media_type: 'tv' }) === 'tv-1399',
);

console.log('\n[5] THE RESUME — solo AND group route back through YouTube');

const home = read('src/screens/HomeScreen.tsx');
ok(
  'Home solo resume passes directSource + youtube identity',
  home.includes('directSource: youtubeIdentityUri(yt.videoId') &&
    home.includes('youtube: {') &&
    home.includes('videoId: yt.videoId,'),
);
ok(
  'Home progress lookup matches uploads by their own identity',
  home.includes('youtubeIdentityOf(e.item)?.videoId ===') &&
    home.includes('youtubeIdentityOf(item)?.videoId'),
);
const sheet = read('src/components/WatchModeSheet.tsx');
ok(
  'the room resume builds partyContentFromYoutube for an upload',
  sheet.includes('partyContentFromYoutube({') &&
    sheet.includes('videoId: yt.videoId,'),
);
ok(
  'non-YouTube rows keep the TMDB content path',
  sheet.includes('partyContentFromItem(item, entry?.season, entry?.episode)'),
);
// The lobby content for an upload must carry the identity + absolute art.
const { partyContentFromYoutube } = require('../src/party/content');
const lobbyContent = partyContentFromYoutube({
  videoId: 'dQw4w9WgXcQ',
  title: 'Al Shami - Ana Baadak',
  channel: 'Al Shami',
  durationSec: 247,
});
ok(
  'the lobby content is a first-class youtube PartyContent',
  lobbyContent.mediaType === 'youtube' &&
    lobbyContent.youtube?.videoId === 'dQw4w9WgXcQ' &&
    lobbyContent.posterPath === youtubeThumbnailUrl('dQw4w9WgXcQ'),
);

console.log('\n[6] THE POSTER — the row renders the upload art');

const { youtubeIdentityOf } = require('../src/types');
ok(
  'youtubeIdentityOf reads the Movie arm only',
  youtubeIdentityOf({ ...bare, youtube_video: { videoId: 'dQw4w9WgXcQ', title: 'x' } })
    ?.videoId === 'dQw4w9WgXcQ' &&
    youtubeIdentityOf({ id: 1, name: 'n', overview: '', poster_path: null, backdrop_path: null }) ===
      undefined,
);
const card = read('src/components/ContentCard.tsx');
ok(
  'ContentCard posters flow through getImageUrl (absolutes pass verbatim)',
  card.includes('TMDBService.getImageUrl(item.poster_path'),
);
const tmdb = read('src/services/TMDBService.ts');
ok(
  'getImageUrl passes absolute URLs through unchanged (ytimg art renders)',
  /^https\?:\\\/\\\/.*return path;/m.test(tmdb) ||
    tmdb.includes('return path;'),
);

// ─────────────────────────────────────────────────────────────────────
console.log(
  `\n${checks - failures}/${checks} checks passed` +
    (failures ? ` — ${failures} FAILING` : ''),
);
if (failures) process.exit(1);

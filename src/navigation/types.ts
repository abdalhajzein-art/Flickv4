import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { CategoryQuery } from '@/src/services/categories';
import type { MediaItem } from '@/src/types';

export type RootStackParamList = {
  Splash: undefined;
  /**
   * `undefined` opens the app's default tab; `{ screen: 'Rooms' }` opens a
   * specific tab directly (used when a solo player becomes a room — the
   * stack is rebuilt with the Rooms tab focused under the Room screen, so
   * leaving the room lands on the Rooms tab).
   */
  Main: { screen?: string } | undefined;
  Detail: { item: MediaItem };
  ViewMore: { title: string; query: CategoryQuery };
  SubtitleSettings: undefined;
  ServerSettings: undefined;
  VideoQualitySettings: undefined;
  VideoAspectSettings: undefined;
  RegionSettings: undefined;
  PlaybackPerformance: undefined;
  Disclaimer: undefined;
  Credits: undefined;
  FinishedMovies: undefined;
  /**
   * The vertical watch-party room (player on top, chat below). Pushed with
   * `{ roomName }` to join an existing room, or without params when a room
   * was just created via `useWatchParty().createRoom`.
   */
  Room: { roomName?: string; roomPassword?: string } | undefined;
  Player: {
    item: MediaItem;
    title: string;
    /** Optional fallback source used if server scraping fails. */
    videoUrl?: string;
    subtitle?: string;
    season?: number;
    episode?: number;
    resumeFrom?: number;
    /** When set, PlayerScreen plays a downloaded local source and skips the
     * WebViewScraper entirely (see DownloadService.getLocalSource). */
    localSourceId?: string;
    /**
     * v4.5.0 (the YouTube tab) — a PRE-RESOLVED playback URI, normally the
     * tiny `flick-youtube://watch/<videoId>` identity. The provider engine
     * is skipped entirely; PlayerCore's own NewPipe battery resolves the
     * identity into a real native stream. No WebView anywhere.
     */
    directSource?: string;
    /** v4.5.0 — the YouTube video behind `directSource`, so a room created
     *  FROM this player carries the video's identity as its content (not a
     *  tmdbId-0 lobby payload). */
    youtube?: {
      videoId: string;
      title: string;
      channel?: string | null;
      durationSec?: number;
    };
    /** v4.6.0 — the live channel behind `directSource`, so a room created
     *  FROM this player carries the channel's identity as its content. */
    live?: {
      channelId: string;
      title: string;
      country: string;
      logo?: string | null;
    };
  };
};

export type RootStackScreenProps<T extends keyof RootStackParamList> =
  NativeStackScreenProps<RootStackParamList, T>;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace ReactNavigation {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    interface RootParamList extends RootStackParamList {}
  }
}

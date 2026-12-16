import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { I18nManager, NativeModules } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

/** The app's two languages. Arabic is the original voice of the app;
 *  English is a full second voice — every user-visible string has both. */
export type Language = 'ar' | 'en';
/** The persisted preference: follow the device, or a fixed language. */
export type LanguagePref = 'system' | Language;

const STORAGE_KEY = 'flick.language';

/** The device's language (Android reports e.g. "ar-EG" / "en-US").
 *  RN 0.86's I18nManager only exposes `localeIdentifier` through
 *  `getConstants()` — the legacy direct-property reads (the JS export and
 *  the TurboModule proxy) return undefined, which silently pinned every
 *  device to English: the app never followed the phone's language (the
 *  reported "doesn't take the phone language by default"). Modern API
 *  first, legacy paths kept as fallbacks. */
export const deviceLanguage = (): Language => {
  try {
    const mgr = I18nManager as unknown as {
      getConstants?: () => { localeIdentifier?: string };
      localeIdentifier?: string;
    };
    const raw =
      mgr.getConstants?.().localeIdentifier ??
      mgr.localeIdentifier ??
      (NativeModules.I18nManager as { localeIdentifier?: string } | undefined)
        ?.localeIdentifier ??
      '';
    return String(raw).toLowerCase().startsWith('ar') ? 'ar' : 'en';
  } catch {
    return 'en';
  }
};

/**
 * The live dictionary. `t(key)` reads `currentLanguage` directly so plain
 * modules (protocol validation, the party client) can translate without a
 * React context; the provider keeps it in sync and re-renders the tree on
 * change. Arabic entries are the app's ORIGINAL wording, kept verbatim.
 */
const STRINGS = {
  // --------------------------------------------------- app-level (v4.7.0)
  // The render-crash firewall's recovery card (AppErrorBoundary).
  'app.crashTitle': {
    ar: 'حدث خطأ غير متوقع',
    en: 'An unexpected error occurred',
  },
  'app.crashBody': {
    ar: 'نعتذر — سُجِّل الخطأ على جهازك ولن تفقد غرفتك أو تنزيلاتك. لنكمل من حيث كنت.',
    en: "Sorry — the error was logged on your device. Your room and downloads survived. Let's get you back.",
  },
  'app.crashHome': {
    ar: 'العودة إلى التطبيق',
    en: 'Back to the app',
  },
  // ---------------------------------------------------------------- tabs
  'tabs.home': { ar: 'الرئيسية', en: 'Home' },
  'tabs.search': { ar: 'بحث', en: 'Search' },
  'tabs.youtube': { ar: 'يوتيوب', en: 'YouTube' },
  'tabs.tv': { ar: 'تلفزيون', en: 'TV' },
  'tabs.rooms': { ar: 'الغرف', en: 'Rooms' },
  'tabs.downloads': { ar: 'التنزيلات', en: 'Downloads' },
  'tabs.settings': { ar: 'الإعدادات', en: 'Settings' },

  // ------------------------------------------------------------ youtube tab
  'yt.heading': { ar: 'يوتيوب', en: 'YouTube' },
  'yt.searchPlaceholder': {
    ar: 'ابحث عن فيديو أو أغنية…',
    en: 'Search a video or song…',
  },
  'yt.trending': { ar: 'مقترحات لك', en: 'Suggestions for you' },
  'yt.trendingEmpty': {
    ar: 'تعذر جلب المقترحات. جرّب البحث.',
    en: 'Couldn\u2019t load suggestions. Try searching.',
  },
  'yt.error': { ar: 'تعذر جلب الفيديوهات.', en: 'Couldn\u2019t load videos.' },
  'yt.retry': { ar: 'إعادة المحاولة', en: 'Retry' },
  'yt.noResults': { ar: 'لا توجد نتائج', en: 'No results' },
  'yt.watchNow': { ar: 'شاهد الآن', en: 'Watch now' },
  'yt.watchTogether': { ar: 'غرفة مشاهدة', en: 'Watch-party room' },
  'yt.videoLabel': { ar: 'فيديو يوتيوب', en: 'YouTube video' },
  'yt.views': { ar: '{n} مشاهدة', en: '{n} views' },
  'yt.roomIntro': {
    ar: 'شاهد الفيديو مع أصدقائك على ساعة واحدة متزامنة',
    en: 'Watch this video with friends on one synced clock',
  },

  // ------------------------------------------------------------- live TV tab
  'tv.heading': { ar: 'تلفزيون مباشر', en: 'Live TV' },
  'tv.searchPlaceholder': {
    ar: 'ابحث عن قناة…',
    en: 'Search a channel…',
  },
  'tv.favorites': { ar: 'المفضلة', en: 'Favorites' },
  'tv.loadingChannels': {
    ar: 'جاري جلب القنوات…',
    en: 'Loading channels…',
  },
  'tv.error': {
    ar: 'تعذّر جلب القنوات، تأكد من الاتصال وأعد المحاولة.',
    en: 'Couldn\u2019t load the channels. Check your connection and retry.',
  },
  'tv.noResults': { ar: 'لا توجد قنوات مطابقة', en: 'No matching channels' },
  'tv.rowEmpty': {
    ar: 'لا توجد قنوات متاحة لهذه الدولة حالياً',
    en: 'No channels available for this country right now',
  },
  'tv.resultsIn': { ar: 'النتائج في «{row}»', en: 'Results in “{row}”' },
  // v4.6.1 — the global-index row + its search affordances.
  'tv.all': { ar: 'الكل', en: 'All' },
  'tv.allCountries': { ar: 'كل الدول', en: 'All countries' },
  'tv.searchAll': {
    ar: 'ابحث في كل الدول',
    en: 'Search all countries',
  },
  'tv.international': { ar: 'عالمي', en: 'International' },
  'tv.favEmpty': {
    ar: 'اضغط النجمة على أي قناة لتظهر هنا',
    en: 'Star any channel and it lands here',
  },
  'tv.roomIntro': {
    ar: 'شاهدوها سوا بنفس اللحظة، وغيّرو القناة من داخل الغرفة',
    en: 'Watch together in sync and switch channels right from the room',
  },
  'tv.channel': { ar: 'قناة مباشرة', en: 'Live channel' },

  // ------------------------------------------------------------- settings
  'settings.heading': { ar: 'الإعدادات', en: 'Settings' },
  'settings.watchPartyRooms': { ar: 'غرف المشاهدة', en: 'Watch party rooms' },
  'settings.createOrJoin': {
    ar: 'أنشئ غرفة أو انضم لواحدة',
    en: 'Create or join a room',
  },
  'settings.partyName': { ar: 'اسمك في الغرف', en: 'Watch party name' },
  'settings.partyNameHint': {
    ar: 'يظهر في الدردشة والتفاعلات',
    en: 'Shown in chat and reactions',
  },
  'settings.language': { ar: 'اللغة', en: 'Language' },
  'settings.languageSystem': { ar: 'لغة النظام', en: 'System language' },
  'settings.languageArabic': { ar: 'العربية', en: 'Arabic' },
  'settings.languageEnglish': { ar: 'الإنكليزية', en: 'English' },
  'settings.playbackServer': { ar: 'خادم التشغيل', en: 'Playback server' },
  'settings.catalogRegion': { ar: 'منطقة الكتالوج', en: 'Catalog region' },
  'settings.videoQuality': { ar: 'جودة الفيديو', en: 'Video quality' },
  'settings.preferred': { ar: 'المفضلة: {v}', en: 'Preferred: {v}' },
  'settings.videoAspect': { ar: 'نسبة أبعاد الفيديو', en: 'Video aspect' },
  'settings.subtitles': { ar: 'الترجمات', en: 'Subtitles' },
  'settings.defaultWith': { ar: 'الافتراضية: {v}', en: 'Default: {v}' },
  'settings.buffering': { ar: 'التخزين المؤقت', en: 'Buffering' },
  'settings.auto': { ar: 'تلقائي', en: 'Auto' },
  'settings.ram': { ar: 'ذاكرة', en: 'RAM' },
  'settings.finishedMovies': { ar: 'الأفلام المكتملة', en: 'Finished movies' },
  'settings.completedCount': { ar: '{n} مكتمل', en: '{n} completed' },
  'settings.checkUpdates': { ar: 'التحقق من التحديثات', en: 'Check for updates' },
  'settings.currentVersion': { ar: 'الإصدار الحالي: v{v}', en: 'Current version: v{v}' },
  'settings.disclaimer': { ar: 'إخلاء المسؤولية', en: 'Disclaimer' },
  'settings.disclaimerValue': {
    ar: 'حول مصادر المحتوى والخوادم الخارجية',
    en: 'About content sources & third-party servers',
  },
  'settings.credits': { ar: 'الإحالات', en: 'Credits' },
  'settings.creditsValue': {
    ar: 'إحالات TMDB وWyzie وغيرها',
    en: 'Attributions for TMDB, Wyzie & more',
  },
  'settings.debugPlayer': { ar: 'تنقيح مشغل الفيديو', en: 'Debug video player' },
  'settings.debugHint': {
    ar: 'إظهار صفحة مكتشف البث وعدم انتهاء المهلة وتشغيل الفيديو داخلها مباشرة بدل تمريره للمشغل المدمج — قد حوي مشغلات الطرف الثالث إعلانات',
    en: 'Show the stream-finder webpage, never time out, and play video directly in it instead of handing off to the built-in player, 3rd party players may have ads',
  },
  'settings.clearData': { ar: 'مسح بيانات المشاهدة', en: 'Clear watch data' },
  'settings.clearDataValue': {
    ar: 'تابع المشاهدة، المكتملة، سجل الغرف',
    en: 'Continue watching, finished, room history',
  },
  'settings.clearDataTitle': {
    ar: 'مسح بيانات المشاهدة؟',
    en: 'Clear watch data?',
  },
  'settings.clearDataBody': {
    ar: 'سيُمسح سجل «تابع المشاهدة» وقائمة الأفلام المكتملة وسجل الغرف السابقة من هذا الجهاز. لا يمس التنزيلات ولا قائمتك ولا إعداداتك.',
    en: 'This clears Continue Watching, the Finished list, and previous rooms from this device. Downloads, My List, and settings are untouched.',
  },
  'settings.clearDataDone': {
    ar: 'تم مسح بيانات المشاهدة',
    en: 'Watch data cleared',
  },
  'settings.cancel': { ar: 'إلغاء', en: 'Cancel' },
  'settings.clearAction': { ar: 'مسح', en: 'Clear' },

  // ---------------------------------------------------------------- home
  'home.continueWatching': { ar: 'تابع المشاهدة', en: 'Continue Watching' },
  'home.removeConfirm': {
    ar: 'إزالة من "تابع المشاهدة"؟',
    en: 'Remove from Continue Watching?',
  },
  'home.tryAgain': { ar: 'حاول مجدداً', en: 'Try again' },
  'home.retrying': { ar: 'جارٍ إعادة المحاولة…', en: 'Retrying…' },
  'home.loadFailed': { ar: 'تعذر تحميل المحتوى.', en: 'Failed to load content.' },
  'home.genres': { ar: 'التصنيفات', en: 'Genres' },
  'home.moviesToggle': { ar: 'أفلام', en: 'Movies' },
  'home.tvToggle': { ar: 'مسلسلات', en: 'TV' },
  'home.viewMore': { ar: 'المزيد', en: 'View More' },

  // ------------------------------------------------------- row delete dialog
  'row.removeListTitle': { ar: 'إزالة من القائمة؟', en: 'Remove from list?' },
  'row.removeMyListTitle': { ar: 'إزالة من قائمتي؟', en: 'Remove from My List?' },
  'row.removeBody': {
    ar: 'إزالة «{title}»؟',
    en: 'Remove “{title}”?',
  },
  'row.remove': { ar: 'إزالة', en: 'Remove' },

  // --------------------------------------------------------------- detail
  'detail.play': { ar: 'تشغيل', en: 'Play' },
  'detail.watchParty': { ar: 'مشاهدة جماعية', en: 'Watch party' },
  'detail.myList': { ar: 'قائمتي', en: 'My List' },
  'detail.share': { ar: 'مشاركة', en: 'Share' },
  'detail.shareMsg': {
    ar: 'شاهد {title} على Flick',
    en: 'Watch {title} on Flick',
  },
  'detail.episodes': { ar: 'الحلقات', en: 'Episodes' },
  // v3.4.1 — synthesized episode rows (TMDB season payload incomplete).
  'episodes.fallbackName': { ar: 'الحلقة {n}', en: 'Episode {n}' },
  'detail.trailersMore': { ar: 'الإعلانات والمزيد', en: 'Trailers & More' },
  'detail.moreLikeThis': { ar: 'مشابه لهذا', en: 'More Like This' },
  'detail.starring': { ar: 'البطولة:', en: 'Starring:' },
  'detail.moreCast': { ar: '… المزيد', en: '… more' },
  'detail.director': { ar: 'إخراج:', en: 'Director:' },
  'detail.creators': { ar: 'إنشاء:', en: 'Creators:' },
  'detail.download': { ar: 'تنزيل', en: 'Download' },
  'detail.findingStream': { ar: 'جارٍ البحث عن البث…', en: 'Finding stream…' },
  'detail.preparingDownload': {
    ar: 'جارٍ تجهيز التنزيل…',
    en: 'Preparing download…',
  },
  'detail.downloadedPlay': {
    ar: 'تم التنزيل — تشغيل دون اتصال',
    en: 'Downloaded — Play offline',
  },
  'detail.downloadFailedRetry': {
    ar: 'فشل التنزيل — إعادة المحاولة',
    en: 'Download failed — Retry',
  },
  'detail.downloadingPause': {
    ar: 'جارٍ التنزيل {p}% — إيقاف مؤقت',
    en: 'Downloading {p}% — Pause',
  },
  'detail.pausedResume': {
    ar: 'متوقف مؤقتاً {p}% — متابعة',
    en: 'Paused {p}% — Resume',
  },
  'detail.removeLocalTitle': {
    ar: 'حذف النسخة المحلية؟',
    en: 'Remove the local copy?',
  },
  'detail.removeLocalBody': {
    ar: 'إزالة النسخة المحلية لـ«{title}» من جهازك؟ سيؤدي هذا إلى تحرير {size}.',
    en: 'Remove the local copy of "{title}" from your device? This frees up {size}.',
  },
  'detail.downloadedTitle': { ar: 'تم التنزيل', en: 'Downloaded' },
  'detail.episodeSavedBody': {
    ar: 'الحلقة {s}-{e} محفوظة بالفعل. حذف النسخة المحلية؟',
    en: 'S{s} E{e} is already saved. Delete the local copy?',
  },
  'detail.loadFailed': { ar: 'تعذر التحميل.', en: 'Failed to load.' },

  // -------------------------------------------------- watch party intro modal
  'watchparty.body': {
    ar: 'شاهدوا العنوان نفسه معاً. كل جهاز يشغّل بثه الخاص؛ الغرفة تزامن التشغيل والإيقاف والتقديم فقط. يمكن لأصدقائك الانضمام برمز الغرفة.',
    en: 'Watch the same title together. Each device plays its own stream; the room only syncs play, pause, and seek. Friends can join with your room code.',
  },
  'watchparty.continue': { ar: 'متابعة', en: 'Continue' },

  // ---------------------------------------------------- accessibility (v3.4.0)
  // Screen-reader strings for the shared building blocks (cards, sheets,
  // the player chrome). Kept together so a new control can never ship
  // without a spoken label — TalkBack is a first-class surface here.
  'a11y.openDetails': {
    ar: 'يفتح صفحة التفاصيل',
    en: 'Opens the details page',
  },
  'a11y.removeFromRow': {
    ar: 'إزالة من القائمة',
    en: 'Remove from list',
  },
  'a11y.play': { ar: 'تشغيل', en: 'Play' },
  'a11y.pause': { ar: 'إيقاف مؤقت', en: 'Pause' },
  'a11y.back': { ar: 'رجوع', en: 'Go back' },
  'a11y.close': { ar: 'إغلاق', en: 'Close' },
  'a11y.retry': { ar: 'إعادة المحاولة', en: 'Retry' },

  // ------------------------------------------------------- media type labels
  'media.tvSeries': { ar: 'مسلسل', en: 'TV Series' },
  'media.limitedSeries': { ar: 'مسلسل محدود', en: 'Limited Series' },

  // --------------------------------------------------------------- search
  'search.placeholder': {
    ar: 'ابحث عن أفلام ومسلسلات',
    en: 'Search movies & TV shows',
  },
  'search.trending': { ar: 'الأكثر رواجاً', en: 'Trending now' },
  'search.hint': {
    ar: 'ابحث بالاسم العربي أو الإنجليزي — النتائج تظهر أثناء الكتابة.',
    en: 'Search by Arabic or English title — results appear as you type.',
  },
  'search.noResults': {
    ar: 'لا توجد نتائج لـ «{query}».',
    en: 'No results for “{query}”.',
  },
  'search.noResultsHint': {
    ar: 'جرّب الاسم الأصلي، أو اكتب جزءاً من الاسم فقط.',
    en: 'Try the original title, or just part of the name.',
  },
  'search.error': {
    ar: 'تعذّر الوصول إلى قاعدة العناوين. تحقّق من اتصالك ثم أعد المحاولة.',
    en: "Couldn't reach the title catalog. Check your connection and try again.",
  },
  'search.retry': { ar: 'إعادة المحاولة', en: 'Try again' },
  'search.clear': { ar: 'مسح البحث', en: 'Clear search' },
  'search.fieldLabel': { ar: 'حقل البحث', en: 'Search field' },

  // -------------------------------------------------------------- updater
  // v3.4.0 — the update dialog used to be hard-coded English in an
  // Arabic-first app: it is the FIRST screen a user sees after every
  // release, so it must speak their language.
  'upd.title': { ar: 'تحديث التطبيق', en: 'App Update' },
  'upd.checking': { ar: 'جارٍ التحقق من التحديثات…', en: 'Checking for updates…' },
  'upd.currentVersionLine': {
    ar: 'النسخة الحالية: {version}',
    en: 'Current version: {version}',
  },
  'upd.upToDate': { ar: 'أنت على أحدث نسخة', en: "You're up to date" },
  'upd.upToDateBody': {
    ar: 'النسخة {version} هي الأحدث.',
    en: 'Version {version} is the latest.',
  },
  'upd.released': { ar: 'تاريخ الإصدار: {date}', en: 'Released: {date}' },
  'upd.changelog': { ar: 'ما الجديد', en: "What's new" },
  'upd.noNotes': {
    ar: 'لا توجد ملاحظات إصدار لهذه النسخة.',
    en: 'No release notes available.',
  },
  'upd.openingInstaller': { ar: 'جارٍ فتح المثبّت…', en: 'Opening installer…' },
  'upd.installerHint': {
    ar: 'أكّد رسالة التثبيت لإكمال التحديث.',
    en: 'Confirm the install prompt to finish updating.',
  },
  'upd.downloadedBody': {
    ar: 'تم التنزيل — أُلغي التثبيت أو أُغلق. يمكنك المحاولة مجدداً دون إعادة التنزيل.',
    en: 'Downloaded — install was cancelled or dismissed. You can try again without re-downloading.',
  },
  'upd.errorTitle': { ar: 'حدث خطأ ما', en: 'Something went wrong' },
  'upd.errorBody': {
    ar: 'حاول مجدداً بعد لحظات.',
    en: 'Please try again in a moment.',
  },
  // v4.5.3 — a FAILED check used to render as a fake "up to date"
  // (EMPTY_INFO parroted the installed version as "latest"); it now
  // lands in the error state with this dedicated copy instead.
  'upd.checkFailed': {
    ar: 'تعذّر التحقّق من التحديث',
    en: "Couldn't check for updates",
  },
  'upd.checkFailedBody': {
    ar: 'تعذّر الوصول إلى GitHub للتحقق من التحديثات. تحقّق من اتصالك ثم أعد المحاولة.',
    en: "Couldn't reach GitHub to check for updates. Check your connection and try again.",
  },
  'upd.checkAgain': { ar: 'تحقّق مجدداً', en: 'Check again' },
  'upd.downloadInstall': { ar: 'تنزيل وتثبيت', en: 'Download & install' },
  'upd.releasePage': { ar: 'صفحة الإصدار', en: 'Release page' },
  'upd.viewOnGithub': { ar: 'العرض على GitHub', en: 'View on GitHub' },
  'upd.skipVersion': { ar: 'تجاوز هذه النسخة', en: 'Skip this version' },
  'upd.downloading': { ar: 'جارٍ التنزيل…', en: 'Downloading…' },
  'upd.cancel': { ar: 'إلغاء', en: 'Cancel' },
  'upd.install': { ar: 'تثبيت', en: 'Install' },
  'upd.openInBrowser': { ar: 'فتح في المتصفح بدلاً من ذلك', en: 'Open in browser instead' },
  'upd.tryAgain': { ar: 'إعادة المحاولة', en: 'Try again' },
  'upd.current': { ar: 'الحالية', en: 'Current' },
  'upd.new': { ar: 'الجديدة', en: 'New' },
  'upd.downloadSize': { ar: 'حجم التنزيل: {size}', en: 'Download size: {size}' },

  // ---------------------------------------------------------- party (v3.4.0)
  // The create-room sheet and the chat drawer shipped English labels.
  'party.yourName': { ar: 'اسمك', en: 'Your name' },
  'party.namePlaceholder': {
    ar: 'يظهر للآخرين في الغرفة',
    en: 'Shown to others in the room',
  },
  'party.roomName': { ar: 'اسم الغرفة', en: 'Room name' },
  'party.roomNamePlaceholder': {
    ar: 'مثال: ليلة فيلم الجمعة',
    en: 'e.g. Friday Movie Night',
  },
  'party.roomNameHint': {
    ar: 'ينضم أصدقاؤك بهذا الاسم (مع كلمة المرور إن وُجدت).',
    en: 'Friends join with this name (plus the password, if any).',
  },
  'party.passwordRequired': { ar: 'كلمة المرور (مطلوبة)', en: 'Password (required)' },
  'party.passwordPlaceholder': {
    ar: 'يستخدمها الضيوف للدخول',
    en: 'Guests use it to enter',
  },
  'party.chatPlaceholder': { ar: 'اكتب رسالة…', en: 'Say something' },
  'party.title': { ar: 'المشاهدة الجماعية', en: 'Watch party' },
  'party.disabled': {
    ar: 'المشاهدة الجماعية غير مُفعّلة في هذا الإصدار (لا يوجد عنوان قاعدة بيانات).',
    en: 'Watch party is disabled in this build (no database URL configured).',
  },
  'party.createWithTitle': {
    ar: 'أنشئ غرفة لـ «{title}». يمكن لأصدقائك الانضمام من فليك أو من المتصفح.',
    en: 'Create a room for “{title}”. Friends can join from Flick or the web.',
  },
  'party.createNoTitle': {
    ar: 'أنشئ غرفة. يمكن لأصدقائك الانضمام من فليك أو من المتصفح.',
    en: 'Create a room. Friends can join from Flick or the web.',
  },
  'party.creating': { ar: 'جارٍ الإنشاء…', en: 'Creating…' },
  'party.createRoom': { ar: 'إنشاء غرفة', en: 'Create room' },
  'party.err.passwordRequired': {
    ar: 'كلمة المرور مطلوبة — بها يدخل الضيوف.',
    en: 'A password is required — guests use it to enter.',
  },
  'party.err.createFailed': {
    ar: 'تعذّر إنشاء الغرفة. تحقّق من اتصالك وحاول مجدداً.',
    en: 'Could not create the room. Check your connection and try again.',
  },

  // --------------------------------------------- source diagnostics (v3.4.1)
  // One muted line under the "no qualities" title: WHICH lanes ran and
  // what each one answered. Turns "it doesn't work" into a data point.
  'src.diag.title': { ar: 'ما جرى في هذه المحاولة', en: 'What this attempt did' },
  'src.diag.providers': { ar: 'المزوّدون', en: 'Providers' },
  'src.diag.youtubeless': {
    ar: 'يوتيوب لم يُشغَّل في هذه الجولة.',
    en: 'YouTube did not run in this pass.',
  },
  'src.diag.youtube': {
    ar: 'يوتيوب: {results} نتيجة، {matched} مطابقة، {ok}/{tried} استخراج ناجح.',
    en: 'YouTube: {results} results, {matched} matched, {ok}/{tried} extracted.',
  },
  'src.diag.embedStats': {
    ar: 'يوتيوب: {results} نتيجة، {matched} مطابقة، {embeds} هوية تُحل إلى بث أصلي.',
    en: 'YouTube: {results} results, {matched} matched, {embeds} identities resolved to native streams.',
  },
  'src.diag.embedMode': {
    ar: 'استراتيجية يوتيوب: بحث → مطابقة → حلّ هوية إلى رابط HLS/MP4 للمشغّل الأصلي؛ لا ويب فيو داخل المشغّل.',
    en: 'YouTube strategy: search → match → resolve an identity to an HLS/MP4 URL for the native player; no in-player WebView.',
  },
  'src.diag.names': { ar: 'الأسماء المستخدمة: {names}', en: 'Names used: {names}' },
  'src.diag.watch': {
    ar: 'الجلب التقليدي (صفحة المشاهدة): {diag}',
    en: 'Traditional watch-page fetch: {diag}',
  },
  'src.diag.inpage': {
    ar: 'بحث داخل الصفحة: {searches} محاولة، {results} نتيجة.',
    en: 'In-page search: {searches} tries, {results} results.',
  },
  'src.diag.empty': {
    ar: 'يوتيوب: لا نتائج بحث إطلاقاً — غالباً حجب شبكي أو اسم غير مطابق.',
    en: 'YouTube: zero search results — usually a network block or an unmatched name.',
  },
  'src.diag.zeroExtract': {
    ar: 'يوتيوب: وُجدت مطابقات لكن الاستخراج رُفض — انظر سطر الجلب التقليدي أدناه.',
    en: 'YouTube: uploads matched but extraction was refused — see the watch-page line below.',
  },
  'src.diag.mint': {
    ar: 'سَّك PO-token: {diag}',
    en: 'PO-token mint: {diag}',
  },
  'src.diag.tokenless': {
    ar: 'المحاولة بلا توكن: {diag}',
    en: 'Tokenless attempt: {diag}',
  },
  'src.diag.cooldownLast': {
    ar: 'يوتيوب متوقف مؤقتاً بعد فشل السَّك ({diag}) — لن يُهدر وقتاً في هذه الجولة.',
    en: 'YouTube is paused after a mint failure ({diag}) — not wasting a pass on it.',
  },
  'src.diag.cooldown': {
    ar: 'يوتيوب في فترة تهدئة بعد فشلين متتاليين — تُخطّي هذه الجولة.',
    en: 'YouTube is cooling down after two straight mint failures — skipped this pass.',
  },
  'src.diag.loginRequired': {
    ar: 'يوتيوب يطلب تسجيل دخول لهذه الحلقة (فحص بوت من شبكة هذا الجهاز). جرّب عبر شبكة أخرى أو شبكة الجوال، أو شغّل الحلقة نفسها من ديلي موشن/عرب سيد.',
    en: 'YouTube demands a sign-in for this episode (a bot check on this device\u2019s network). Try another network / mobile data, or the same episode on Dailymotion/عرب سيد.',
  },
  'src.diag.mirror': {
    ar: 'مسار المرايا (Piped/Invidious): {diag}',
    en: 'Mirror lane (Piped/Invidious): {diag}',
  },
  'src.diag.nsig': {
    ar: 'حل تحدي السرعة n على روابط يوتيوب: {diag}',
    en: 'YouTube n-challenge solve: {diag}',
  },
  'src.diag.copy': { ar: 'نسخ التقرير', en: 'Copy report' },
  'src.diag.copied': { ar: 'نُسخ التقرير', en: 'Report copied' },
  'src.diag.statusError': { ar: 'خطأ', en: 'error' },

  // ------------------------------------------------- host hand-off (v3.4.0)
  'player.hostPicking': {
    ar: 'المضيف يختار محتوى آخر…',
    en: 'Host is picking something else…',
  },
  'player.hostPickingBody': {
    ar: 'ابقَ في الغرفة — يبدأ العرض عندما يختار المضيف عنواناً.',
    en: 'Stay in the room. Playback starts when they choose a title.',
  },

  // ------------------------------------------------------------ downloads
  'downloads.heading': { ar: 'التنزيلات', en: 'Downloads' },
  'downloads.empty': {
    ar: 'لا توجد تنزيلات بعد. اضغط زر التنزيل على فيلم أو حلقة لحفظه هنا والمشاهدة دون اتصال.',
    en: 'No downloads yet. Tap Download on a movie or an episode to save it here for offline playback.',
  },
  'downloads.status.queued': { ar: 'في قائمة الانتظار', en: 'Queued' },
  'downloads.status.resolving': { ar: 'جارٍ البحث عن البث…', en: 'Finding stream…' },
  'downloads.status.downloading': { ar: 'جارٍ التنزيل', en: 'Downloading' },
  'downloads.status.downloadingSegments': {
    ar: 'جارٍ التنزيل {done}/{total} مقاطع',
    en: 'Downloading {done}/{total} segments',
  },
  'downloads.status.paused': { ar: 'متوقف مؤقتاً', en: 'Paused' },
  'downloads.status.completed': { ar: 'جاهز للتشغيل', en: 'Ready to play' },
  'downloads.status.failed': { ar: 'فشل: {err}', en: 'Failed: {err}' },
  'downloads.status.unknownError': { ar: 'خطأ غير معروف', en: 'unknown error' },
  'downloads.nDownloading': { ar: '{n} قيد التنزيل', en: '{n} downloading' },
  'downloads.nReady': { ar: '{n} جاهز', en: '{n} ready' },
  'downloads.nPaused': { ar: '{n} متوقف', en: '{n} paused' },
  'downloads.nFailed': { ar: '{n} فاشل', en: '{n} failed' },
  'downloads.nQueued': { ar: '{n} بالانتظار', en: '{n} queued' },
  'downloads.oneEpisode': { ar: 'حلقة واحدة', en: '1 episode' },
  'downloads.nEpisodes': { ar: '{n} حلقات', en: '{n} episodes' },
  'downloads.deleteTitle': { ar: 'حذف التنزيل؟', en: 'Delete download?' },
  'downloads.deleteBody': {
    ar: 'إزالة «{title}» من جهازك؟ سيؤدي هذا إلى تحرير {size}.',
    en: 'Remove “{title}” from your device? This frees up {size}.',
  },

  // ------------------------------------------------------ watch mode sheet
  'watchmode.howTo': { ar: 'كيف تريد المشاهدة؟', en: 'How do you want to watch?' },
  'watchmode.stoppedAt': { ar: 'وقفت عند {at}', en: 'You stopped at {at}' },
  'watchmode.seasonEpisodeAt': {
    ar: ' — الموسم {s} الحلقة {e}',
    en: ' — Season {s} Episode {e}',
  },
  'watchmode.resumeGroup': { ar: 'متابعة المشاهدة', en: 'Resume watching' },
  'watchmode.resumeSolo': { ar: 'متابعة — مشاهدة فردية (من {at})', en: 'Resume — solo (from {at})' },
  'watchmode.resumeRoom': { ar: 'متابعة — بغرفة مع أصدقاء (من {at})', en: 'Resume — watch party (from {at})' },
  'watchmode.overGroup': { ar: 'من البداية', en: 'Start over' },
  'watchmode.overSolo': { ar: 'من البداية — مشاهدة فردية', en: 'From the beginning — solo' },
  'watchmode.overRoom': { ar: 'من البداية — بغرفة مع أصدقاء', en: 'From the beginning — watch party' },

  // ------------------------------------------------------------- rooms tab
  'rooms.heading': { ar: 'الغرف', en: 'Rooms' },
  'rooms.disabled': {
    ar: 'الغرف غير مفعّلة — أضف EXPO_PUBLIC_WATCH_PARTY_URL في ملف .env.',
    en: 'Rooms are disabled — add EXPO_PUBLIC_WATCH_PARTY_URL to your .env file.',
  },
  'rooms.activeRoom': { ar: 'الغرفة «{name}» نشطة', en: 'Room “{name}” is live' },
  'rooms.chatRoom': {
    ar: 'غرفة دردشة — لم يُختر فيلم بعد',
    en: 'Chat room — no title picked yet',
  },
  'rooms.back': { ar: 'عودة', en: 'Back' },
  'rooms.create': { ar: 'إنشاء غرفة', en: 'New room' },
  'rooms.join': { ar: 'انضمام', en: 'Join' },
  'rooms.activeBanner': {
    ar: 'غرفتك «{name}» ما زالت نشطة',
    en: 'Your room “{name}” is still live',
  },
  'rooms.tapBack': { ar: 'اضغط للعودة إليها فوراً', en: 'Tap to jump back in' },
  'rooms.featured': { ar: 'الغرف السابقة', en: 'Previous rooms' },
  'rooms.clear': { ar: 'مسح', en: 'Clear' },
  'rooms.empty': {
    ar: 'لا توجد غرف سابقة بعد — أنشئ غرفة أو انضم بالاسم.',
    en: 'No previous rooms yet — create one or join by password.',
  },
  'rooms.chatOnly': { ar: 'غرفة دردشة', en: 'Chat room' },
  'rooms.host': { ar: 'مضيف', en: 'Host' },
  'rooms.guest': { ar: 'ضيف', en: 'Guest' },
  'rooms.enter': { ar: 'دخول', en: 'Enter' },
  'rooms.createTitle': { ar: 'إنشاء غرفة', en: 'Create a room' },
  'rooms.yourName': { ar: 'اسمك', en: 'Your name' },
  'rooms.nameHint': { ar: 'يظهر لبقية الأعضاء', en: 'Shown to other members' },
  'rooms.roomName': { ar: 'اسم الغرفة', en: 'Room name' },
  'rooms.nameExample': { ar: 'مثال: سينما الجمعة', en: 'e.g. Friday Cinema' },
  'rooms.nameHelp': {
    ar: 'أصدقاؤك ينضمون بهذا الاسم — اختر شيئاً سهل التذكر.',
    en: 'Your friends join with this name — pick something easy to remember.',
  },
  'rooms.passwordReq': { ar: 'كلمة السر (إلزامية)', en: 'Password (required)' },
  'rooms.passHint': {
    ar: 'سيستخدمها أصدقاؤك للدخول',
    en: 'Your friends will use it to get in',
  },
  'rooms.passHelp': {
    ar: 'كل غرفة محمية بكلمة سر — شاركها مع من تريد دخولهم. الغرفة تبدأ بدون فيلم، واختر المحتوى من داخلها لاحقاً.',
    en: 'Every room is protected by a password — share it with whoever you want in. The room starts without a title; pick the content from inside it later.',
  },
  'rooms.cancel': { ar: 'إلغاء', en: 'Cancel' },
  'rooms.creating': { ar: 'جاري الإنشاء…', en: 'Creating…' },
  'rooms.createAction': { ar: 'إنشاء', en: 'Create' },
  'rooms.joinTitle': { ar: 'الانضمام إلى غرفة', en: 'Join a room' },
  'rooms.roomPassword': { ar: 'كلمة سر الغرفة', en: 'Room password' },
  'rooms.passHint2': {
    ar: 'الكلمة التي أنشأها المضيف — هي معرّف الغرفة',
    en: 'The password the host created — it IS the room',
  },
  'rooms.passHelp2': {
    ar: 'الغرفة تُعرف بكلمة سرها — لا تحتاج كتابة اسم الغرفة.',
    en: 'A room is identified by its password — no room name needed.',
  },
  'rooms.joining': { ar: 'جاري الدخول…', en: 'Entering…' },
  'rooms.err.create': { ar: 'تعذر إنشاء الغرفة.', en: 'Could not create the room.' },

  // ---------------------------------------------------------- inside a room
  'room.online1': { ar: 'متصل واحد', en: '1 online' },
  'room.online2': { ar: 'متصلان', en: '2 online' },
  'room.onlineN': { ar: '{n} متصلين', en: '{n} online' },
  'room.err.nameFirst': { ar: 'اكتب اسمك أولاً.', en: 'Type your name first.' },
  'room.err.enterPass': {
    ar: 'أدخل كلمة السر التي عيّنها المضيف.',
    en: 'Enter the password the host set.',
  },
  'room.err.joinRoom': {
    ar: 'تعذر الانضمام إلى الغرفة.',
    en: 'Could not join the room.',
  },
  'room.shareMsg': {
    ar: 'انضم إلى غرفة «{name}» في Flick\nكلمة السر: {password}\n{link}',
    en: 'Join room “{name}” on Flick\nPassword: {password}\n{link}',
  },
  'rooms.disabledShort': { ar: 'الغرف غير مفعّلة', en: 'Rooms are disabled' },
  'rooms.disabledHint': {
    ar: 'أضف EXPO_PUBLIC_WATCH_PARTY_URL في ملف .env لتشغيل الغرف.',
    en: 'Add EXPO_PUBLIC_WATCH_PARTY_URL to your .env file to enable rooms.',
  },
  'room.back': { ar: 'رجوع', en: 'Back' },
  'room.roomQuote': { ar: 'الغرفة «{name}»', en: 'Room “{name}”' },
  'room.enterCreds': {
    ar: 'أدخل اسمك وكلمة السر التي عيّنها المضيف.',
    en: 'Enter your name and the password the host set.',
  },
  'room.passwordLabel': { ar: 'كلمة السر', en: 'Password' },
  'rooms.passHostHint': {
    ar: 'كلمة السر التي أنشأها المضيف',
    en: 'The password the host created',
  },
  'room.ended': { ar: 'انتهت الغرفة', en: 'The room has ended' },
  'room.err.checkName': {
    ar: 'تحقق من اسم الغرفة وحاول مرة أخرى.',
    en: 'Check the room name and try again.',
  },
  'room.err.hostClosed': {
    ar: 'المضيف أغلق الغرفة أو انقطع الاتصال.',
    en: 'The host closed the room or the connection dropped.',
  },
  'room.leave': { ar: 'خروج', en: 'Leave' },
  'room.leaveDialogTitle': { ar: 'مغادرة الغرفة', en: 'Leaving the room' },
  'room.leaveHostHint': {
    ar: 'أنت مضيف الغرفة — اختر كيف تريد الخروج:',
    en: 'You are the host — choose how to leave:',
  },
  'room.endForEveryone': { ar: 'إنهاء الغرفة للجميع', en: 'End the room for everyone' },
  'room.endDetail': {
    ar: 'تنتهي الجلسة ويخرج الجميع وتُحذف الغرفة نهائياً',
    en: 'The session ends, everyone leaves, and the room is deleted for good',
  },
  'room.leaveTransfer': { ar: 'مغادرة ونقل الاستضافة', en: 'Leave and hand off hosting' },
  'room.transferDetail': {
    ar: 'يصبح «{name}» المضيف وتبقى الجلسة مستمرة',
    en: '{name} becomes the host and the session continues',
  },
  // A SOLO host's leave dialog: destructive confirmation only. The
  // temporary exit (keep the room) is the back button's job — the hint
  // says so, instead of duplicating it as a dialog option.
  'room.leaveSoloHint': {
    ar: 'أنت آخر عضو في الغرفة، ومغادرتك ستنهيها نهائياً للجميع. للخروج مؤقتاً مع إبقاء الغرفة، استخدم زر الرجوع.',
    en: 'You are the last member — leaving ends the room for good. To step out temporarily and keep the room, use the back button.',
  },
  'room.youHost': { ar: 'أنت المضيف', en: 'You are the host' },
  'room.youGuest': { ar: 'أنت ضيف', en: 'You are a guest' },
  'room.browsing': { ar: 'المضيف يختار محتوى…', en: 'The host is picking…' },
  'room.waitingHost': {
    ar: 'بانتظار اختيار المضيف',
    en: 'Waiting for the host to pick',
  },
  'room.autoStart': {
    ar: 'سيبدأ العرض تلقائياً عند اختيار الفيلم أو المسلسل.',
    en: 'Playback starts automatically once a title is picked.',
  },
  'room.noStream': { ar: 'لا يوجد رابط بث متاح', en: 'No stream link available' },
  'room.retry': { ar: 'إعادة المحاولة', en: 'Retry' },
  'room.pickOther': { ar: 'اختيار محتوى آخر', en: 'Pick another title' },
  'room.noVideo': { ar: 'لا يوجد فيديو حالياً', en: 'No video yet' },
  'room.hostPickHint': {
    ar: 'اختر فيلماً أو مسلسلاً لمشاهدته مع أصدقائك',
    en: 'Pick a movie or show to watch with your friends',
  },
  'room.guestPickHint': {
    ar: 'بانتظار أن يختار المضيف فيلماً أو مسلسلاً',
    en: 'Waiting for the host to pick a title',
  },
  'room.tryingVia': { ar: 'جاري التجربة عبر {server}…', en: 'Trying via {server}…' },
  'room.findingStream': {
    ar: 'جاري إيجاد رابط البث…',
    en: 'Finding a stream link…',
  },
  'room.via': { ar: 'عبر {server}', en: 'via {server}' },
  'room.newChatRoom': {
    ar: 'غرفة جديدة — جاهزة للدردشة',
    en: 'New room — ready to chat',
  },
  'room.seasonEpisode': { ar: 'موسم {s} · حلقة {e}', en: 'Season {s} · Episode {e}' },
  'media.tv': { ar: 'مسلسل', en: 'TV' },
  'media.movie': { ar: 'فيلم', en: 'Movie' },
  'room.pick': { ar: 'اختيار', en: 'Pick' },
  'room.change': { ar: 'تغيير', en: 'Change' },
  'room.noMessages': {
    ar: 'لا رسائل في هذه الجلسة بعد',
    en: 'No messages in this session yet',
  },
  'room.beFirst': { ar: 'كن أول من يشارك رسالة', en: 'Be the first to send one' },
  'room.chatPlaceholder': { ar: 'اكتب رسالة…', en: 'Type a message…' },
  'room.hostNotice.host': {
    ar: 'أصبحت مضيف الغرفة — لك كامل التحكم',
    en: 'You are now the host — full control is yours',
  },
  'room.hostNotice.notHost': {
    ar: 'لم تعد مضيف الغرفة',
    en: 'You are no longer the host',
  },
  'room.hostNotice.granted': {
    ar: 'منحك المضيف التحكم بالفيديو',
    en: 'The host granted you playback control',
  },
  'room.hostNotice.revoked': {
    ar: 'سحب المضيف منك التحكم',
    en: 'The host revoked your playback control',
  },
  'room.sendReaction': { ar: 'إرسال تفاعل', en: 'Send a reaction' },
  'room.membersWith': { ar: 'الأعضاء ({n})', en: 'Members ({n})' },
  'room.youSuffix': { ar: ' (أنت)', en: ' (you)' },
  'room.canControl': { ar: 'يستطيع التحكم', en: 'Can control playback' },
  'room.followsOnly': { ar: 'متابع فقط', en: 'Follows only' },
  'room.grantControl': { ar: 'منح التحكم', en: 'Grant control' },
  'room.revokeControl': { ar: 'سحب التحكم', en: 'Revoke control' },

  // ------------------------------------------------------- content picker
  'picker.err.search': { ar: 'تعذر البحث. حاول مجدداً.', en: 'Search failed. Try again.' },
  'picker.err.noEpisode': {
    ar: 'لم يتم عرض أي حلقة من هذا المسلسل بعد.',
    en: 'No episode of this show has aired yet.',
  },
  'picker.err.prepare': {
    ar: 'تعذر تجهيز المحتوى. حاول مجدداً.',
    en: 'Could not prepare the content. Try again.',
  },
  'picker.title': { ar: 'اختيار فيلم أو مسلسل', en: 'Pick a movie or show' },
  'picker.tabMovies': { ar: 'أفلام ومسلسلات', en: 'Movies & shows' },
  'picker.tabYoutube': { ar: 'يوتيوب', en: 'YouTube' },
  'picker.tabLive': { ar: 'تلفزيون', en: 'TV' },
  'picker.livePlaceholder': { ar: 'ابحث عن قناة…', en: 'Search a channel…' },
  'picker.liveHint': {
    ar: 'اختر دولة ثم قناة، وسيشاهدها الجميع مباشرة',
    en: 'Pick a country, then a channel — everyone watches it live',
  },
  'picker.liveEmpty': {
    ar: 'لا توجد قنوات لهذه الدولة',
    en: 'No channels for this country',
  },
  'picker.youtubePlaceholder': { ar: 'ابحث في يوتيوب…', en: 'Search YouTube…' },
  'picker.youtubeHint': {
    ar: 'ابحث عن أي فيديو أو أغنية لتشاهدها مع الغرفة',
    en: 'Search any video or song to watch with the room',
  },
  'picker.placeholder': { ar: 'ابحث بالاسم…', en: 'Search by name…' },
  'picker.preparing': { ar: 'جاري تجهيز المحتوى…', en: 'Preparing content…' },
  'picker.typeHint': {
    ar: 'اكتب اسم فيلم أو مسلسل للبحث',
    en: 'Type a movie or show name to search',
  },
  'picker.noResults': { ar: 'لا توجد نتائج', en: 'No results' },

  // ------------------------------------------------------- player controls
  'pc.hostClock': { ar: ' · تابع للمضيف', en: ' · host clock' },
  'pc.lockedHint': {
    ar: 'تابع للمضيف — اطلب من المضيف منحك التحكم',
    en: 'Follows the host — ask the host for control',
  },
  'pc.fullscreenHint': {
    ar: 'شاشة كاملة أفقية',
    en: 'Landscape fullscreen',
  },
  'pc.portraitHint': {
    ar: 'العودة للوضع العمودي',
    en: 'Back to portrait',
  },
  'pc.findingStream': { ar: 'جارٍ إيجاد رابط البث…', en: 'Finding stream…' },
  'pc.findingStreamDebug': {
    ar: 'جارٍ إيجاد رابط البث… (تنقيح، بدون مهلة)',
    en: 'Finding stream… (debug, no timeout)',
  },
  'pc.playingDownloaded': {
    ar: 'تشغيل النسخة المنزّلة',
    en: 'Playing downloaded copy',
  },
  'pc.errLocalDecode': {
    ar: 'لا يمكن فك ترميز هذا التنزيل على جهازك — احذفه وأعد تنزيله.',
    en: "This download can't be decoded on this device — delete it and re-download.",
  },
  'pc.errLoadSource': {
    ar: 'تعذر تحميل المصدر.',
    en: 'The source could not be loaded.',
  },
  // v2.6.28: ExoPlayer used to dump its RAW exception into the error card
  // ("ExoPlaybackException: ERROR_CODE_IO_BAD_HTTP_STATUS…"). Map the
  // codes users actually hit to human sentences instead.
  'pc.errUnable': {
    ar: 'تعذّر تشغيل هذا الفيديو',
    en: 'Unable to play this video',
  },
  'pc.errLinkGone': {
    ar: 'انتهت صلاحية رابط البث أو رفض المزوّد الوصول — جارٍ تجربة مصدر آخر…',
    en: 'The stream link expired or was rejected — trying another source…',
  },
  'pc.errNetwork': {
    ar: 'مشكلة شبكة أثناء البث — تحقّق من اتصالك.',
    en: 'Network problem during playback — check your connection.',
  },
  'pc.errFormat': {
    ar: 'تعذّر فك ترميز هذا الملف على جهازك.',
    en: "This file can't be decoded on your device.",
  },
  // v4.3.0 — native YouTube stream resolver errors, in plain language.
  'pc.errYoutubeBlocked': {
    ar: 'تعذّر الحصول على بث أصلي لهذا الفيديو — جارٍ تجربة رفع آخر…',
    en: 'Could not obtain a native stream for this upload — trying another upload…',
  },
  'pc.errYoutubeGone': {
    ar: 'هذا الرفع غير متاح الآن — جارٍ تجربة رفع آخر…',
    en: 'This upload is unavailable — trying another upload…',
  },
  'pc.errYoutubeNetwork': {
    ar: 'تعذّر جلب رابط البث الأصلي من يوتيوب — تحقّق من الشبكة ثم أعد المحاولة.',
    en: 'Could not resolve a native YouTube stream — check your connection and retry.',
  },
  'pc.errLiveNetwork': {
    ar: 'تعذّر تشغيل هذه القناة — قد يكون البث متوقفاً مؤقتاً، جرّب قناة أخرى.',
    en: 'This channel won\u2019t play — the stream may be down. Try another channel.',
  },
  'pc.errYoutubeGeneric': {
    ar: 'فشل تشغيل البث الأصلي ({reason}) — جارٍ تجربة مصدر آخر…',
    en: 'Native stream failed ({reason}) — trying another source…',
  },
  // v4.7.0 — the honest slow-source chip: a server that persistently
  // fills the cushion slower than playback consumes it says so, and
  // offers the next server in one tap (the «لا يتم التحميل للأمام»
  // report — a throttled CDN is the source's truth, not the network's).
  'pc.slowSource': {
    ar: 'هذا المصدر يستلم ببطء عن سرعة تشغيلك',
    en: 'This source is trickling slower than your playback',
  },
  'pc.slowSourceSwitch': {
    ar: 'تبديل المصدر',
    en: 'Switch source',
  },

  // ------------------------------------------------------ party validation
  'party.err.nameShort': {
    ar: 'الاسم قصير جداً — حرفان على الأقل.',
    en: 'Name is too short — at least 2 characters.',
  },
  'party.err.nameLong': {
    ar: 'الاسم طويل — الحد {max} حرفاً.',
    en: 'Name is too long — {max} characters max.',
  },
  'party.err.passShort': {
    ar: 'كلمة السر قصيرة — {min} محارف على الأقل.',
    en: 'Password is too short — at least {min} characters.',
  },
  'party.err.passLong': {
    ar: 'كلمة السر طويلة — الحد {max} محرفاً.',
    en: 'Password is too long — {max} characters max.',
  },
  'party.err.roomNotFound': {
    ar: 'لا توجد غرفة بهذه الكلمة السر — تأكد منها وحاول مجدداً.',
    en: 'No room with that password — check it and try again.',
  },
  'party.err.expired': {
    ar: 'انتهت صلاحية الغرفة — غاب المضيف.',
    en: 'The room expired — the host is gone.',
  },
  'party.err.passTaken': {
    ar: 'كلمة السر مستخدمة بغرفة أخرى نشطة — اختر كلمة أخرى.',
    en: 'That password is used by another live room — pick a different one.',
  },
  'party.err.passWrong': { ar: 'كلمة السر غير صحيحة.', en: 'Wrong password.' },
  'party.err.full': { ar: 'الغرفة ممتلئة.', en: 'The room is full.' },
  'party.err.joinFailed': { ar: 'تعذر الانضمام.', en: 'Could not join.' },
  // v4.7.1 — Arabic-first connection failures (airplane mode / dead Wi-Fi
  // used to surface the raw English "Network request failed" in the
  // create/join modals).
  'party.err.network': {
    ar: 'تعذّر الوصول إلى خدمة الغرف — تحقّق من اتصالك بالإنترنت وحاول مجدداً.',
    en: 'Could not reach the room service — check your internet connection and try again.',
  },
  'party.err.database': {
    ar: 'خطأ في قاعدة بيانات الغرف (HTTP {status}).',
    en: 'Room database error (HTTP {status}).',
  },
  'party.err.hiccup': {
    ar: 'تعثّر مؤقت في اتصال الغرفة — سيعود تلقائياً.',
    en: 'Watch party connection hiccup — it will recover on its own.',
  },

  // ---------------------------------------------- download quality sheet
  'dl.title': { ar: 'تنزيل', en: 'Download' },
  'dl.server': { ar: 'الخادم', en: 'Server' },
  'dl.source': { ar: 'المصدر', en: 'Source' },
  'dl.quality': { ar: 'الجودة', en: 'Quality' },
  'dl.findingSources': { ar: 'جارٍ البحث عن المصادر…', en: 'Finding sources…' },
  'dl.findingQualities': { ar: 'جارٍ جلب الجودات…', en: 'Fetching qualities…' },
  'dl.waitingForSource': {
    ar: 'ستظهر الجودات بعد اختيار المصدر',
    en: 'Qualities appear after picking a source',
  },
  'dl.chooseSource': { ar: 'اختر مصدراً', en: 'Choose a source' },
  'dl.bestAvailable': {
    ar: 'الجودة الأصلية (أفضل المتاح)',
    en: 'Source (best available)',
  },
  'dl.recommended': { ar: 'موصى به', en: 'Recommended' },
  'dl.retry': { ar: 'إعادة المحاولة', en: 'Try again' },
  'dl.unableToResolve': {
    ar: 'تعذر حل المصدر {name}',
    en: 'Unable to resolve {name}',
  },

  // ---------------------------------------------------- unified quality picker
  'src.downloadTitle': {
    ar: 'اختر جودة التنزيل',
    en: 'Choose a download quality',
  },
  'src.playQualityTitle': {
    ar: 'اختر جودة المشاهدة',
    en: 'Choose a playback quality',
  },
  'src.qualitiesReady': {
    ar: 'وُجدت {n} جودة',
    en: '{n} qualities found',
  },
  'src.noSources': {
    ar: 'لا توجد جودات متاحة حالياً — جرّب إعادة المحاولة',
    en: 'No qualities available right now — try again',
  },
  'src.autoBadge': { ar: 'تلقائي', en: 'Auto' },
  'src.sourcesButton': { ar: 'الجودات', en: 'Qualities' },
  'src.autoHls': {
    ar: 'تلقائي — كل الجودات',
    en: 'Auto — all qualities',
  },
  'src.youtubeEmbed': {
    ar: 'يوتيوب — بث في المشغّل الأصلي',
    en: 'YouTube — native player stream',
  },
  'src.liveTv': {
    ar: 'تلفزيون — بث مباشر',
    en: 'TV — live broadcast',
  },
  'src.via': { ar: 'عبر {name}', en: 'via {name}' },
  'src.searchingCount': {
    ar: 'جارٍ البحث… {done}/{total}',
    en: 'Searching… {done}/{total}',
  },
  'src.gatheringSources': {
    ar: 'جارٍ جمع الجودات…',
    en: 'Gathering qualities…',
  },
  'src.noSourcesBody': {
    ar: 'لم نعثر على أي نسخة قابلة للتشغيل بعد. جرّب إعادة المحاولة أو افتح الجودات لاختيار يدوي.',
    en: "We couldn't find a playable copy yet. Try again or open Qualities to pick one manually.",
  },

  // ------------------------------------------------- player settings drawer
  'pv.settings': { ar: 'الإعدادات', en: 'Settings' },
  'pv.video': { ar: 'الفيديو', en: 'Video' },
  'pv.quality': { ar: 'الجودة', en: 'Quality' },
  'pv.qualityFull': { ar: 'جودة الفيديو', en: 'Video quality' },
  // v2.7.0 — the server chips row (quality submenu + source sheet).
  'pv.servers': { ar: 'السيرفرات', en: 'Servers' },
  'pv.serversHint': {
    ar: 'اضغط سيرفرًا للتبديل الفوري مع الحفاظ على موضع المشاهدة',
    en: 'Tap a server to switch instantly — your position is kept',
  },
  'pv.qualityRoomNote': {
    ar: 'الجودة اختيار محلي على جهازك — كل عضو في الغرفة يختار الجودة المناسبة له دون التأثير على الآخرين.',
    en: 'Quality is local to your device — every room member picks their own without affecting others.',
  },
  'pv.aspect': { ar: 'نسبة الأبعاد', en: 'Aspect ratio' },
  'pv.audioSubtitles': { ar: 'الصوت والترجمات', en: 'Audio & subtitles' },
  'pv.audio': { ar: 'الصوت', en: 'Audio' },
  'pv.subtitles': { ar: 'الترجمات', en: 'Subtitles' },
  'pv.playback': { ar: 'التشغيل', en: 'Playback' },
  'pv.speed': { ar: 'السرعة', en: 'Speed' },
  'pv.speedFull': { ar: 'سرعة التشغيل', en: 'Playback speed' },
  'pv.auto': { ar: 'تلقائي', en: 'Auto' },
  'pv.adaptive': { ar: 'متكيف', en: 'Adaptive' },
  'pv.singleQualityHint': {
    ar: 'هذه هي الجودة الوحيدة المتاحة لهذا البث — افتح الجودات للحصول على خيارات أخرى.',
    en: 'This is the only quality this stream offers — open Qualities for more options.',
  },
  // v4.6.4 — the live ladder-less source: the broadcaster decides.
  'pv.sourceDecides': {
    ar: 'جودة البث يحددها مزوّد القناة لا التطبيق — هذا المصدر لا يوفّر سلّم جودات، والمشغّل يعرض ما يبثّه تلقائيًا.',
    en: 'The broadcaster, not the app, decides the quality — this source offers no quality ladder; the player adapts to whatever it streams.',
  },
  'dl.noSources': { ar: 'لا توجد مصادر', en: 'No sources found' },
  'dl.unableToList': { ar: 'تعذر عرض المصادر', en: 'Unable to list sources' },
  'dl.unableToFindStream': { ar: 'تعذر إيجاد البث', en: 'Unable to find stream' },
  'pv.off': { ar: 'إيقاف', en: 'Off' },
  'pv.on': { ar: 'مفعّلة', en: 'On' },
  'pv.defaultTrack': { ar: 'الافتراضي', en: 'Default' },
  'pv.unknown': { ar: 'غير معروف', en: 'Unknown' },
  'pv.normal': { ar: 'عادي', en: 'Normal' },
  'pv.inSync': { ar: 'متزامنة', en: 'In sync' },
  'pv.subtitleSync': { ar: 'مزامنة الترجمة', en: 'Subtitle sync' },
  'pv.reset': { ar: 'تصفير', en: 'Reset' },
  'pv.syncUnavailable': {
    ar: 'المزامنة غير متاحة لهذا البث.',
    en: 'Sync is unavailable for this stream.',
  },
  'pv.loadingTracks': {
    ar: 'جارٍ تحميل مزيد من المسارات…',
    en: 'Loading more tracks…',
  },
  'pv.noSubtitles': {
    ar: 'لا توجد ترجمات لهذا العنوان.',
    en: 'No subtitles found for this title.',
  },
  'pv.aspectContain': { ar: 'احتواء', en: 'Contain' },
  'pv.aspectContainHint': {
    ar: 'ملاءمة داخل الشاشة مع حفظ النسبة',
    en: 'Fit inside, keep aspect ratio',
  },
  'pv.aspectCover': { ar: 'تغطية', en: 'Cover' },
  'pv.aspectCoverHint': {
    ar: 'ملء الشاشة مع قص الأطراف',
    en: 'Fill screen, crop edges',
  },
  'pv.aspectFill': { ar: 'تمديد', en: 'Fill' },
  'pv.aspectFillHint': {
    ar: 'تمديد لملء الشاشة، قد يشوّه الصورة',
    en: 'Stretch to fill, may distort',
  },

  // ------------------------------------------------ video quality settings
  'vq.active': { ar: 'مفعّلة', en: 'Active' },
  'vq.auto': { ar: 'تلقائي', en: 'Auto' },
  'vq.explain': {
    ar: 'الجودة الافتراضية لكل بث جديد: «تلقائي» يترك المشغل يتكيّف مع اتصالك، والجودات الثابتة تُطبَّق كأقرب جودة متاحة في البث. يمكنك تغيير الجودة في أي لحظة من إعدادات المشغل أثناء المشاهدة — ينتقل البث فوراً ودون انقطاع، ويبقى اختيارك سارياً لهذه الجلسة فقط.',
    en: 'Default quality for every new stream: Auto lets the player adapt to your connection; fixed tiers map to the closest available variant. Change quality any time from the player settings while watching — the stream switches instantly without interruption, and the choice lasts for the current session only.',
  },

  // -------------------------------------------------------- home row titles
  'home.topMoviesIn': { ar: 'أفضل 10 أفلام في {r}', en: 'Top 10 Movies in {r}' },
  'home.topTvIn': { ar: 'أفضل 10 مسلسلات في {r}', en: 'Top 10 TV in {r}' },
  'home.topMoviesWorldwide': {
    ar: 'أفضل 10 أفلام عالمياً',
    en: 'Top 10 Movies Worldwide',
  },
  'home.topTvWorldwide': {
    ar: 'أفضل 10 مسلسلات عالمياً',
    en: 'Top 10 TV Worldwide',
  },
  'home.popularOn': { ar: 'الأكثر رواجاً على {p}', en: 'Popular on {p}' },
  'home.genreTv': { ar: 'مسلسلات {g}', en: '{g} TV' },

  // ------------------------------------------------------------ browse chips
  'browse.topMovies': { ar: 'أفضل 10 أفلام', en: 'Top 10 Movies' },
  'browse.topTv': { ar: 'أفضل 10 مسلسلات', en: 'Top 10 TV' },
  'browse.worldwide': { ar: 'عالمياً', en: 'Worldwide' },

  // -------------------------------------------------------- video aspect page
  'va.explain': {
    ar: 'كيف يتمدد الفيديو داخل المشغل. يمكنك أيضاً تغييرها لكل فيديو من أدوات المشغل نفسه.',
    en: 'How the video is scaled inside the player. You can also change this per-video from the player controls.',
  },

  // --------------------------------------------------------- catalog region
  'region.explain': {
    ar: 'قوائم «أفضل 10» في بلدك وأرفف البث والتصنيفات تتبع هذه المنطقة. تبقى قوائم أفضل 10 عالمياً عالمية.',
    en: 'Top 10 in your country, streaming shelves, and genres follow this region. Worldwide Top 10 rows stay global.',
  },
  'region.search': { ar: 'ابحث عن دولة', en: 'Search countries' },
  'region.noMatch': {
    ar: 'لا توجد دول مطابقة لهذا البحث.',
    en: 'No countries match that search.',
  },

  // ------------------------------------------------------------------ cast
  'cast.heading': { ar: 'طاقم العمل', en: 'Cast' },

  // ------------------------------------------------ season/episode picker
  'sep.selectSeason': { ar: 'اختيار الموسم', en: 'Select season' },
  'sep.season': { ar: 'الموسم {n}', en: 'Season {n}' },
  'sep.episodesCount': { ar: '{n} حلقات', en: '{n} episodes' },
  'sep.minutes': { ar: '{m} د', en: '{m}m' },

  // -------------------------------------------------------- up next overlay
  'un.nextIn': {
    ar: 'الحلقة التالية خلال {n} ث',
    en: 'Next episode in {n}s',
  },
  'un.seasonEpisode': { ar: 'م{s} ح{e}', en: 'S{s} E{e}' },
  'un.playNow': { ar: 'تشغيل الآن', en: 'Play Now' },
  'un.allCaughtUp': { ar: 'أكملت كل الحلقات', en: 'You’re all caught up' },
  'un.noMore': {
    ar: 'لا مزيد من الحلقات للتشغيل.',
    en: 'No more episodes to play.',
  },
  'un.watchNext': { ar: 'شاهد التالي', en: 'Watch next' },
  'un.close': { ar: 'إغلاق', en: 'Close' },

  // --------------------------------------------------------- episode drawer
  'ed.noEpisodes': {
    ar: 'لا توجد حلقات في هذا الموسم.',
    en: 'No episodes for this season.',
  },

  // ------------------------------------------------------------- disclaimer
  'disc.noHostedTitle': { ar: 'لا محتوى مستضاف', en: 'No hosted content' },
  'disc.noHostedBody': {
    ar: 'لا يستضيف Flick أي محتوى فيديو معروض في التطبيق ولا يرفعه ولا يوزّعه. التطبيق مجرد عميل يفهرس البيانات العامة الوصفية ويوجّه إلى خوادم بث خارجية يضبطها المستخدم من «الإعدادات» ثم «خادم التشغيل».',
    en: 'Flick does not host, upload, or distribute any of the video content shown in the app. The app is a client that indexes public metadata and points at external streaming servers configured by the user under Settings → Playback server.',
  },
  'disc.thirdPartyTitle': {
    ar: 'خوادم الطرف الثالث',
    en: 'Third-party servers',
  },
  'disc.thirdPartyBody': {
    ar: 'أي بث يُشغَّل عبر Flick يأتي من خوادم طرف ثالث لا نملكها ولا نديرها ولا نؤيدها. توافر هذه البثوث وقانونيتها وجودتها مسؤولية مشغّلي تلك الخوادم وحدهم.',
    en: 'Any streams played through Flick come from third-party servers that are not owned, operated, or endorsed by us. The availability, legality, and quality of those streams is the sole responsibility of the operators of those servers.',
  },
  'disc.copyrightTitle': { ar: 'حقوق النشر', en: 'Copyright' },
  'disc.copyrightBody': {
    ar: 'إذا كنت مالك حقوق وتعتقد أن محتواك يُبث بغير حق عبر أحد خوادم الطرف الثالث، فراجع مشغّل ذلك الخادم مباشرة. لا يملك Flick القدرة على إزالة المحتوى من الخوادم الخارجية.',
    en: 'If you are a rights holder and believe your content is being streamed unlawfully through a third-party server, please contact that server’s operator directly. Flick does not have the ability to remove content from external servers.',
  },
  'disc.personalTitle': { ar: 'استخدام شخصي', en: 'Personal use' },
  'disc.personalBody': {
    ar: 'هذا التطبيق مخصص للاستخدام الشخصي غير التجاري فقط. أنت مسؤول عن التأكد من أن استخدامك للتطبيق والمحتوى الذي تبثه يتوافق مع قوانين بلدك.',
    en: 'This app is intended for personal, non-commercial use only. You are responsible for ensuring that your use of the app and the content you stream complies with the laws of your jurisdiction.',
  },
  'disc.noWarrantyTitle': { ar: 'لا ضمان', en: 'No warranty' },
  'disc.noWarrantyBody': {
    ar: 'يُقدَّم التطبيق «كما هو» دون أي ضمان من أي نوع. لا يتحمل المطوّرون أي مسؤولية عن أضرار تنشأ عن استخدام التطبيق.',
    en: 'The app is provided “as is”, without warranty of any kind. The authors are not liable for any damages arising from the use of this app.',
  },

  // ---------------------------------------------------------------- credits
  'credits.intro': {
    ar: '‏Flick v{v} مبني على عمل هذه المشاريع والخدمات.',
    en: 'Flick v{v} is built on the work of these projects and services.',
  },
  'credits.tmdb': {
    ar: 'جميع بيانات الأفلام والمسلسلات الوصفية والملصقات والصور الخلفية مقدَّمة من TMDB. يستخدم هذا المنتج واجهة TMDB API لكنه غير معتمَد أو مصدَّق من TMDB.',
    en: 'All movie & TV metadata, posters, and backdrops are provided by TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.',
  },
  'credits.wyzie': {
    ar: 'تُجلب الترجمات من واجهة Wyzie Subs العامة. يختلف توافر المسارات وتغطية اللغات باختلاف العنوان.',
    en: 'Subtitles are sourced from the Wyzie Subs public API. Track availability and language coverage vary per title.',
  },
  'credits.expo': {
    ar: 'مبني بـ Expo SDK 57 فوق React Native. يُبقي expo-navigation-bar المشغل غامراً، ويحتفظ expo-keep-awake بمنع سكون الجهاز أثناء التشغيل.',
    en: 'Built with Expo SDK 57 on top of React Native. expo-navigation-bar keeps the player immersive, expo-keep-awake holds the wake lock during playback.',
  },
  'credits.rnvideo': {
    ar: 'يتولى كل تشغيل الفيديو، بما في ذلك تبديل الجودة وصورة داخل صورة ومسارات الترجمة الأصلية. تتم صيانته من TheWidlarzGroup ومجتمع react-native-video.',
    en: 'Powers all video playback, including quality switching, Picture-in-Picture, and native subtitle tracks. Maintained by TheWidlarzGroup and the react-native-video community.',
  },
  'credits.gluestack': {
    ar: 'أساسيات الواجهة والرموز الدلالية وقاعدة نظام التصميم. يقود التنسيق NativeWind v5 / Tailwind CSS v4.',
    en: 'UI primitives, semantic tokens, and design system baseline. Styling is driven by NativeWind v5 / Tailwind CSS v4.',
  },
  'credits.lucide': {
    ar: 'مجموعة الأيقونات المستخدمة في أنحاء التطبيق.',
    en: 'Icon set used throughout the app.',
  },
  'credits.developer': {
    ar: 'المشرف على هذه النسخة — abdalhajzein-art. النسخة الأصلية من سلف المشروع (GPL-3.0).',
    en: 'This fork is maintained by abdalhajzein-art. Original by the upstream project (GPL-3.0).',
  },

  // ---------------------------------------------------------------- view more
  'vm.nothing': { ar: 'لا شيء لعرضه.', en: 'Nothing to show.' },

  // ------------------------------------------------------------ finished movies
  'fm.empty': {
    ar: 'لا توجد أفلام مكتملة بعد. الأفلام التي تشاهدها حتى النهاية ستظهر هنا.',
    en: 'No finished movies yet. Movies you watch all the way through will show up here.',
  },
  'fm.finishedAt': { ar: 'اكتمل في {d}', en: 'Finished {d}' },

  // ------------------------------------------------------ playback performance
  'perf.ramLine': {
    ar: 'يملك هذا الجهاز {v} من الذاكرة.',
    en: 'This device has {v} of RAM.',
  },
  'perf.recommended': {
    ar: 'التخزين المؤقت الأمامي الموصى به: {v}',
    en: 'Recommended forward buffer: {v}',
  },
  'perf.forwardBuffer': {
    ar: 'التخزين المؤقت الأمامي',
    en: 'Forward buffer',
  },
  'perf.explain': {
    ar: 'كم الفيديو القادم يقرأه المشغل مسبقاً قبل نقطة التشغيل. النافذة الأكبر تعني توقفات أقل على الاتصالات المتقطعة، لكنها تستهلك ذاكرة أكبر — التوصية أعلاه مضبوطة وفق ذاكرة هذا الجهاز فلا ينبغي تغييرها على معظم الأجهزة.',
    en: 'How much upcoming video the player reads ahead of the playhead. A larger window means fewer stalls on spotty connections, but uses more memory — the recommendation above is tuned for this device’s RAM so it shouldn’t need changing on most devices.',
  },
  'perf.autoRecommended': {
    ar: 'تلقائي (موصى به)',
    en: 'Auto (recommended)',
  },
  'perf.custom': { ar: 'مخصص', en: 'Custom' },
  'perf.seconds': { ar: '{n} ث', en: '{n}s' },
  'perf.minutes': { ar: '{n} د', en: '{n}m' },
  'perf.less': { ar: '-{n} ث', en: '-{n}s' },
  'perf.more': { ar: '+{n} ث', en: '+{n}s' },
  'perf.resetRecommended': {
    ar: 'إعادة الضبط إلى الموصى به',
    en: 'Reset to recommended',
  },

  // ---------------------------------------------------------- server settings
  'srv.explainIntro': {
    ar: 'تُحل روابط البث من الخادم المحدد باستخدام',
    en: 'Streams are resolved from the selected server using',
  },
  'srv.forMovies': { ar: 'للأفلام و', en: 'for movies and' },
  'srv.forTv': {
    ar: 'للمسلسلات افتراضياً. يمكن للخوادم المخصصة أدناه تجاوز أي من النمطين، وتغيير ما تسميه «movie»/«tv» في الرابط.',
    en: 'for TV shows by default. Custom servers below can override either pattern, and what “movie”/“tv” are called in the URL.',
  },
  'srv.addCustom': { ar: 'إضافة خادم مخصص', en: 'Add custom server' },
  'srv.noTimeout': { ar: 'بدون مهلة', en: 'No timeout' },
  'srv.timeout': { ar: 'مهلة {n} ث', en: '{n}s timeout' },
  'srv.works': { ar: '{name} يعمل', en: '{name} works' },
  'srv.testFailed': { ar: 'فشل اختبار {name}', en: '{name} test failed' },
  'srv.testOk': {
    ar: 'تم حل رابط بث تجريبي بنجاح.',
    en: 'Resolved a test stream successfully.',
  },
  'srv.noStream': { ar: 'لم يُعثر على رابط بث', en: 'No stream found' },
  'srv.failed': { ar: 'فشل الاختبار', en: 'Test failed' },
  'srv.testing': { ar: 'جارٍ اختبار {name}…', en: 'Testing {name}…' },
  'srv.deleteTitle': { ar: 'حذف الخادم؟', en: 'Delete server?' },
  'srv.deleteBody': {
    ar: 'إزالة «{name}»؟ لا يمكن التراجع عن هذا الإجراء.',
    en: 'Remove “{name}”? This can’t be undone.',
  },
  'srv.delete': { ar: 'حذف', en: 'Delete' },

  // ------------------------------------------------------- subtitle settings
  'sub.sample': { ar: 'نموذج معاينة الترجمة', en: 'Sample subtitle preview' },
  'sub.rendering': { ar: 'عرض الترجمات', en: 'Subtitle rendering' },
  'sub.modeApp': { ar: 'ترجمات التطبيق', en: 'App captions' },
  'sub.modeAppHint': {
    ar: 'تُجلب بشكل منفصل ويتم تنسيقها أدناه. تعمل بنفس الطريقة على كل الخوادم.',
    en: 'Fetched separately and styled below. Works the same on every server.',
  },
  'sub.modeNative': { ar: 'أصلية (الجهاز)', en: 'Native (device)' },
  'sub.modeNativeHint': {
    ar: 'تستخدم عارض الترجمات الخاص بجهازك بدلاً من عارض Flick. تعمل مع أي بث على أندرويد؛ أما على iOS فتعمل فقط مع فيديو غير HLS، لذا تتحول بثوث HLS هناك (وهي معظمها) تلقائياً إلى ترجمات التطبيق.',
    en: 'Uses your device’s own caption renderer instead of Flick’s. Works for any stream on Android; on iOS it only works for non-HLS video, so HLS streams there (almost all of them) automatically use App captions instead.',
  },
  'sub.defaultLanguage': { ar: 'اللغة الافتراضية', en: 'Default language' },
  'sub.fontSize': { ar: 'حجم الخط', en: 'Font size' },
  'sub.textColor': { ar: 'لون النص', en: 'Text color' },
  'sub.background': { ar: 'الخلفية', en: 'Background' },
  'sub.backgroundOpacity': { ar: 'عتامة الخلفية', en: 'Background opacity' },
  'sub.opacity': { ar: 'العتامة', en: 'Opacity' },
  'sub.bold': { ar: 'عريض', en: 'Bold' },
  'sub.on': { ar: 'مفعّل', en: 'On' },
  'sub.off': { ar: 'معطّل', en: 'Off' },
  'sub.textShadow': { ar: 'ظل النص', en: 'Text shadow' },
  'sub.nativeNote': {
    ar: 'يعمل حجم الخط والعتامة داخل التطبيق على أندرويد. أما اللون والخلفية ونمط الحواف فتأتي من إعدادات الترجمة في جهازك.',
    en: 'Font size and opacity apply in-app on Android. Color, background, and edge style still come from your device caption settings.',
  },
  'sub.deviceStyle': { ar: 'نمط ترجمات الجهاز', en: 'Device caption style' },
  'sub.openCaptionSettings': {
    ar: 'فتح إعدادات الترجمة',
    en: 'Open caption settings',
  },
  'sub.openDeviceSettings': {
    ar: 'فتح إعدادات الجهاز',
    en: 'Open device settings',
  },
  'sub.errTitle': { ar: 'تعذر فتح الإعدادات', en: 'Unable to open settings' },
  'sub.errBody': {
    ar: 'افتح إعدادات جهازك وابحث عن الترجمة / إمكانية الوصول لتغيير نمط الترجمة الأصلية.',
    en: 'Open your device Settings and look for Captions / Accessibility to change native subtitle style.',
  },
  'sub.reset': {
    ar: 'استعادة الإعدادات الافتراضية',
    en: 'Reset to defaults',
  },

  // --------------------------------------------------------- server form modal
  'sfm.editTitle': { ar: 'تعديل الخادم', en: 'Edit server' },
  'sfm.explainIntro': {
    ar: 'تُحل روابط البث باستخدام',
    en: 'Streams are resolved using',
  },
  'sfm.forTv': {
    ar: 'للمسلسلات افتراضياً. يمكنك أدناه تجاوز أي من النمطين وتغيير ما تسميه «movie»/«tv» في الرابط.',
    en: 'for TV shows by default. You can override either pattern, and what “movie”/“tv” are called in the URL, below.',
  },
  'sfm.namePh': { ar: 'الاسم (مثال: VidSrc)', en: 'Name (e.g. VidSrc)' },
  'sfm.urlPh': {
    ar: 'الرابط الأساسي (مثال: https://vidsrc.to)',
    en: 'Base URL (e.g. https://vidsrc.to)',
  },
  'sfm.moviePatternPh': {
    ar: 'نمط رابط الأفلام (اختياري، مثال: {url}/{type}?tmdb={tmdbId})',
    en: 'Movie URL pattern (optional, e.g. {url}/{type}?tmdb={tmdbId})',
  },
  'sfm.tvPatternPh': {
    ar: 'نمط رابط المسلسلات (اختياري، مثال: {url}/{type}/{tmdbId}/{season}/{episode})',
    en: 'TV URL pattern (optional, e.g. {url}/{type}/{tmdbId}/{season}/{episode})',
  },
  'sfm.patternHintLead': {
    ar: 'اترك أيّاً منهما فارغاً لاستخدام نمط المسار الافتراضي. المتغيرات:',
    en: 'Leave either blank to use its default path pattern. Placeholders:',
  },
  'sfm.patternHintSlug': {
    ar: 'هو العنوان محوّلاً إلى صيغة آمنة للروابط، مثل',
    en: 'is the title turned into a URL-safe slug, e.g.',
  },
  'sfm.patternHintUnlike': {
    ar: '؛ بخلاف نمط الأفلام، يضم النمط الافتراضي للمسلسلات',
    en: '; unlike the movie pattern, the TV default already includes',
  },
  'sfm.patternHintMustInclude': {
    ar: ' — وعلى أي نمط مخصص للمسلسلات أن يضمّنهما صراحةً إن احتاجهما)',
    en: ' — a custom TV pattern must include them explicitly if it needs them)',
  },
  'sfm.movieTypePh': {
    ar: 'اسم نوع الأفلام (مثال: «movies»)',
    en: 'Movie type name (e.g. "movies")',
  },
  'sfm.tvTypePh': {
    ar: 'اسم نوع المسلسلات (مثال: «series»)',
    en: 'TV type name (e.g. "series")',
  },
  'sfm.typeHintLead': {
    ar: 'تسمي بعض الخوادم الأفلام والمسلسلات بغير',
    en: 'Some servers call movies/TV shows something other than',
  },
  'sfm.typeHintTail': {
    ar: 'في الرابط — حدّد ما ينبغي أن تكون عليه هنا. اتركه فارغاً للاحتفاظ بالافتراضيات.',
    en: 'in the URL — set what they should be here. Leave blank to keep the defaults.',
  },
  'sfm.scraperTimeout': { ar: 'مهلة استخراج البث', en: 'Scraper timeout' },
  'sfm.seconds': { ar: '{n} ث', en: '{n}s' },
  'sfm.timeoutHint': {
    ar: 'مدة الانتظار لظهور رابط البث بعد تحميل الصفحة قبل الاستسلام. مستقلة عن «تنقيح مشغل الفيديو» في الإعدادات — اختر «بدون مهلة» لخادم يكثر فيه تحدي الكابتشا ليتسنى لك حلّه يدوياً (فعّل تنقيح مشغل الفيديو لرؤيته والتفاعل معه فعلياً).',
    en: 'How long to wait for a stream after the page loads before giving up. Independent of Settings > Debug video player — pick “No timeout” on a server with a frequent captcha challenge so you have time to solve it by hand (turn on Debug video player to actually see/interact with it).',
  },
  'sfm.movieResolves': {
    ar: 'يُحل رابط الفيلم إلى {v}',
    en: 'Movie resolves to {v}',
  },
  'sfm.tvResolves': {
    ar: 'يُحل رابط المسلسل إلى {v}',
    en: 'TV resolves to {v}',
  },
  'sfm.save': { ar: 'حفظ التغييرات', en: 'Save changes' },
  'sfm.addServer': { ar: 'إضافة خادم', en: 'Add server' },
  'sfm.test': { ar: 'اختبار', en: 'Test' },
  'sfm.newServer': { ar: 'خادم جديد', en: 'New server' },

  // ----------------------------------------------------------- detail extras
  'detail.similarNone': {
    ar: 'لا توجد نتائج مشابهة.',
    en: 'Nothing similar found.',
  },

  // ----------------------------------------------------------- coming soon
  'coming.soon': { ar: 'قريباً', en: 'Coming Soon' },
  'coming.on': { ar: 'قريباً — {d}', en: 'Coming {d}' },
  'coming.inYear': { ar: 'قريباً في {y}', en: 'Coming in {y}' },
} as const;

export type StringKey = keyof typeof STRINGS;

/** The language every plain (non-hook) `t()` call reads. */
let currentLanguage: Language = 'ar';
/** The provider syncs this + re-renders on change. */
export const getLanguage = (): Language => currentLanguage;

// STARTUP RACE GUARD: the stored language preference is read at MODULE LOAD
// (not when the provider mounts) and `whenLanguageReady` resolves once the
// startup language is known. Plain-module consumers that fire requests the
// instant the app starts (TMDBService — the first home catalog fetch) await
// it, so their FIRST request already carries the stored language instead of
// the module default. Resolves with the device language when nothing is
// stored — either way it settles within milliseconds of launch.
const storedPrefPromise: Promise<string | null> =
  AsyncStorage.getItem(STORAGE_KEY).catch(() => null);
let resolveLanguageReady: () => void = () => {};
export const whenLanguageReady: Promise<void> = new Promise((resolve) => {
  resolveLanguageReady = resolve;
});
void storedPrefPromise.then((raw) => {
  const stored = raw === 'ar' || raw === 'en' ? raw : 'system';
  currentLanguage = resolvePref(stored);
  resolveLanguageReady();
});

/** Translate a key in the CURRENT language. Usable anywhere — plain
 *  modules included. `{name}` placeholders fill from `vars`. */
export const t = (
  key: StringKey,
  vars?: Record<string, string | number>,
): string => {
  let text: string = STRINGS[key][currentLanguage];
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.split(`{${k}}`).join(String(v));
    }
  }
  return text;
};

const resolvePref = (pref: LanguagePref): Language =>
  pref === 'system' ? deviceLanguage() : pref;

interface LanguageContextValue {
  /** The resolved, active language. */
  language: Language;
  /** The stored preference (system/ar/en). */
  pref: LanguagePref;
  setPref: (next: LanguagePref) => void;
  /** Hook-bound translator — re-renders on language change. */
  tt: typeof t;
}

const LanguageContext = createContext<LanguageContextValue>({
  language: 'ar',
  pref: 'system',
  setPref: () => {},
  tt: t,
});

export const useLanguage = () => useContext(LanguageContext);

export const LanguageProvider = ({ children }: { children: ReactNode }) => {
  const [pref, setPrefState] = useState<LanguagePref>('system');
  const [language, setLanguage] = useState<Language>(() =>
    resolvePref('system'),
  );

  // Render-time module sync: data providers ABOVE this component's children
  // (HomeDataProvider) build t()-resolved structures during THEIR render —
  // the module-level language must already hold the settled value at that
  // moment, not one effect-tick later (the cold-start race that built home
  // row titles in the wrong language for a beat and never rebuilt them).
  useMemo(() => {
    currentLanguage = language;
  }, [language]);

  // Load the stored preference once (the module-scope preload above already
  // settled `currentLanguage`; this mirrors it into React state), then keep
  // the module-level language in sync so plain-module `t()` calls follow the
  // provider.
  useEffect(() => {
    let cancelled = false;
    storedPrefPromise
      .then((raw) => {
        if (cancelled) return;
        const stored =
          raw === 'ar' || raw === 'en' ? (raw as Language) : 'system';
        setPrefState(stored);
        const resolved = resolvePref(stored);
        currentLanguage = resolved;
        setLanguage(resolved);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const setPref = (next: LanguagePref) => {
    setPrefState(next);
    const resolved = resolvePref(next);
    currentLanguage = resolved;
    setLanguage(resolved);
    AsyncStorage.setItem(STORAGE_KEY, next).catch(() => {});
  };

  const value = useMemo<LanguageContextValue>(
    () => ({ language, pref, setPref, tt: t }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [language, pref],
  );

  return (
    <LanguageContext.Provider value={value}>
      {children}
    </LanguageContext.Provider>
  );
};

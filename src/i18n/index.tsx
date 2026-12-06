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

/** The device's language (Android reports e.g. "ar-EG" / "en-US"). Typed
 *  loosely: RN's public types dropped `localeIdentifier`, but Android
 *  still reports it on the JS export and on the native module. */
export const deviceLanguage = (): Language => {
  try {
    const raw =
      (I18nManager as unknown as { localeIdentifier?: string })
        .localeIdentifier ??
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
  // ---------------------------------------------------------------- tabs
  'tabs.home': { ar: 'الرئيسية', en: 'Home' },
  'tabs.search': { ar: 'بحث', en: 'Search' },
  'tabs.rooms': { ar: 'الغرف', en: 'Rooms' },
  'tabs.downloads': { ar: 'التنزيلات', en: 'Downloads' },
  'tabs.settings': { ar: 'الإعدادات', en: 'Settings' },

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
    ar: 'إظهار صفحة مكتشف البث وعدم انتهاء المهلة وتشغيل الفيديو داخلها مباشرة بدل تمريره للمشغل المدمج — قد تحوي مشغلات الطرف الثالث إعلانات',
    en: 'Show the stream-finder webpage, never time out, and play video directly in it instead of handing off to the built-in player, 3rd party players may have ads',
  },

  // ---------------------------------------------------------------- home
  'home.continueWatching': { ar: 'تابع المشاهدة', en: 'Continue Watching' },
  'home.removeConfirm': {
    ar: 'إزالة من "تابع المشاهدة"؟',
    en: 'Remove from Continue Watching?',
  },
  'home.tryAgain': { ar: 'حاول مجدداً', en: 'Try again' },
  'home.retrying': { ar: 'جارٍ إعادة المحاولة…', en: 'Retrying…' },

  // --------------------------------------------------------------- detail
  'detail.play': { ar: 'تشغيل', en: 'Play' },
  'detail.watchParty': { ar: 'مشاهدة جماعية', en: 'Watch party' },
  'detail.myList': { ar: 'قائمتي', en: 'My List' },
  'detail.share': { ar: 'مشاركة', en: 'Share' },
  'detail.episodes': { ar: 'الحلقات', en: 'Episodes' },
  'detail.trailersMore': { ar: 'الإعلانات والمزيد', en: 'Trailers & More' },
  'detail.moreLikeThis': { ar: 'مشابه لهذا', en: 'More Like This' },

  // --------------------------------------------------------------- search
  'search.placeholder': {
    ar: 'ابحث عن أفلام ومسلسلات',
    en: 'Search movies & TV shows',
  },
  'search.trending': { ar: 'الأكثر رواجاً', en: 'Trending now' },

  // ------------------------------------------------------------ downloads
  'downloads.heading': { ar: 'التنزيلات', en: 'Downloads' },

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
} as const;

export type StringKey = keyof typeof STRINGS;

/** The language every plain (non-hook) `t()` call reads. */
let currentLanguage: Language = 'ar';
/** The provider syncs this + re-renders on change. */
export const getLanguage = (): Language => currentLanguage;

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

  // Load the stored preference once, then keep the module-level language
  // in sync so plain-module `t()` calls follow the provider.
  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(STORAGE_KEY)
      .then((raw) => {
        if (cancelled) return;
        const stored = raw === 'ar' || raw === 'en' ? (raw as Language) : 'system';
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

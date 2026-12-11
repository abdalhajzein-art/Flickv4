<div align="center">
  <img src="assets/images/logo-full.png" alt="Flickv4 Logo" width="150" />
  <p><strong>مشاهدة جماعية للأعمال العربية والأجنبية</strong></p>
  <p>Android. غرف المشاهدة على Firebase، تنزيلات بلا اتصال، وبناء APK عبر GitHub Actions أو مباشرة على الهاتف عبر Termux.</p>

  <p>
    <img src="https://img.shields.io/github/v/release/abdalhajzein-art/Flickv4?style=flat-square&color=E50914&label=version" alt="Latest release" />
    <img src="https://img.shields.io/badge/Expo-57-000020?style=flat-square&logo=expo" alt="Expo" />
    <img src="https://img.shields.io/badge/React%20Native-0.86-61DAFB?style=flat-square&logo=react" alt="React Native" />
    <img src="https://img.shields.io/badge/TypeScript-6-3178C6?style=flat-square&logo=typescript" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Platform-Android-lightgrey?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/License-GPL--3.0-blue?style=flat-square" alt="License" />
  </p>
</div>

---

## البنية الهندسية

الخط الهندسي الكامل — طبقات التطبيق، محرّك المزوّدين، نموذج الموجات،
قوانين المطابقة والفحص الصحي وقوانين الغرف — موثّق في
**[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

خلاصة سريعة:

- **TMDB-first**: التصفح والاستدلال يبدأ دائماً من هوية TMDB
  (المعرّف + السنة + اللغة الأصلية + اسم الموسم) لا من عنوان العرض.
- **Link-first**: كل مزوّد يُطلق كل روابطه في قائمة واحدة مرتّبة
  بالجودة؛ لا "سيرفر واحد = جودة واحدة" في أي مكان.
- **موجتان**: الموجة 1 كل المصادر بلا جدار بالتوازي (المحتوى العربي
  الأصلي يتجاوز حارة السيرفرات الخارجية كلياً)؛ الموجة 2 يوتيوب
  ملاذ أخير خلف بوابة "صفر روابط سليمة".
- **بوابة صحة قبل التشغيل**: طلب نطاقي ~2KB يفحص كل رابط قبل
  تسليمه للمشغّل — في المشغّل الفردي وفي غرف المشاهدة على حد سواء؛
  المهلات لا تُخزَّن أبداً، والجثث المؤكدة 60 ثانية فقط.
- **كل جهاز يحلّ روابطه**: الغرف تزامن الساعة فقط؛ التوكنات المرتبطة
  بالـIP (Dailymotion `sec` / googlevideo `pot`) تُسكّ لكل جهاز
  على حدة فتبقى الغرف متزامنة.

## الميزات

- **متابعة المشاهدة** — استئناف الأفلام والحلقات من حيث توقفت.
- **غرف (مشاهدة معاً)** — إنشاء غرفة أو انضمام برمز؛ دردشة وتفاعلات
  على الشاشة ومزامنة تشغيل/إيقاف/تمرير بقيادة المضيف؛ حتى 8 أعضاء؛
  رابط عميق `flick://party/CODE`.
- **تنزيلات بلا اتصال** — طابور وإيقاف واستئناف؛ تجميع حلقات
  المسلسلات؛ إشعارات تقدّم عبر Notifee.
- **ترجمات متعددة** — مسارات متعددة اللغات مع ضبط الحجم واللون
  والموضع.
- **بحث وتصفح** — صفوف TMDB المنزلية، صفحات تفاصيل، طاقم، مقاطع
  دعائية، توصيات.
- **تحديث داخل التطبيق** — يفحص GitHub Releases ويحمّل APK الجديد
  مباشرة (بوابة تثبيت نظام أندرويد).

## التثبيت

حمّل أحدث **APK** من
[GitHub Releases](https://github.com/abdalhajzein-art/Flickv4/releases).
الملفات بصيغة `Flick-<version>-<abi>.apk` (arm64 / v7 / universal).
التثبيت فوق نسخة سابقة يعمل مباشرة (نفس مفتاح التوقيع).

## البناء

| الطريقة | الوثيقة |
|---|---|
| GitHub Actions (كل push إلى main) | `.github/workflows/build.yml` |
| على الهاتف عبر Termux (بلا حاسب) | **[docs/TERMUX.md](docs/TERMUX.md)** |

```bash
git clone https://github.com/abdalhajzein-art/Flickv4
cd Flickv4
npm install
cp .env.example .env    # ثم املأ مفاتيح TMDB / Wyzie / Firebase
npx expo start          # أو ./gradlew assembleRelease داخل android/
```

الإصدار الحالي في [`version.txt`](version.txt) — المصدر المتتبَّع
الوحيد الذي تقرأه الـCI. سجل التغييرات: [`CHANGELOG.md`](CHANGELOG.md).

## الاختبارات

```bash
npx tsc --noEmit                        # فحص الأنواع
npx tsx scripts/test-strategy-v280.ts   # انحدار المحرك (57 فحصاً، بلا شبكة)
npx tsx scripts/test-matching-v272.ts   # انحدار مطابقة العناوين العربية
```

## الغرف (مشاهدة معاً)

الغرف **تجريبية**. كل عضو يشغّل **نفس العمل على جهازه**؛ الغرفة
تشارك **التشغيل والإيقاف والتمرير** فقط — مضيفها يقود والبقية
تتبع (ويمكنهم طلب التمرير). مدعومة بـ Firebase Realtime Database:
اضبط `EXPO_PUBLIC_WATCH_PARTY_URL` في `.env` على قاعدة قواعدها
تسمح بالقراءة/الكتابة العامة.

1. افتح تبويب **الغرف** واضغط **إنشاء غرفة** (كلمة سر اختيارية).
2. الغرفة تفتح عمودية — مشغّل أعلى ودردشة أسفل؛ اضغط المشغّل
   (أو **اختيار**) لاختيار فيلم أو مسلسل.
3. شارك **الرمز** (أو ورقة المشاركة) ليدخل الأصدقاء.

## الخصوصية والاستخدام

تطبيق شخصي للاستخدام الخاص ولا يوزَّع علناً. البيانات المحلية
(المتابعة، القوائم، التنزيلات) على جهازك فقط. أي مسائل قانونية تخص
المحتوى تُرفع على مستضيفي الملفات أنفسهم؛ التطبيق لا يستضيف ولا
يرفع أي محتوى — يجمع روابط متاحة علناً للاستخدام الشخصي، والمستخدم
مسؤول عن الامتثال لقوانينه المحلية.

## شكر وتقدير

- **TMDB** لقاعدة بيانات الأفلام والمسلسلات.
- مجتمعات **React Native / Expo** والرقّاعف مفتوحة المصدر التي تقوم
  عليها المشغّل والتنزيلات والواجهة (انظر
  `src/screens/CreditsScreen.tsx`).
- سلف هذا المشروع (GPL-3.0) الذي بُنيت عليه هذه النسخة المعاد
  هندستها.

## الترخيص

GPL-3.0 — انظر [`LICENSE`](LICENSE).

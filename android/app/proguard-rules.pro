# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# react-native-reanimated
-keep class com.swmansion.reanimated.** { *; }
-keep class com.facebook.react.turbomodule.** { *; }

# Add any project specific keep options here:

# v4.4.0 — NewPipeExtractor (GPL-3.0): keep its API surface intact through
# release minification; it is exercised reflectively in places (services,
# link handlers, timeago parsers). Its transitive deps (nanojson, jsoup)
# only need dontwarn for their optional paths.
-keep class org.schabi.newpipe.extractor.** { *; }
-keep class org.schabi.newpipe.** { *; }
-keep class com.grack.nanojson.** { *; }
-dontwarn org.schabi.newpipe.**
-dontwarn com.grack.nanojson.**
-dontwarn org.jsoup.**

# Rhino (NewPipeExtractor's JS engine) references desktop-JVM-only classes
# (java.beans.*, javax.script.*) on code paths the extractor never touches
# on Android — the same -dontwarn NewPipe's own app ships.
-dontwarn java.beans.**
-dontwarn javax.script.**

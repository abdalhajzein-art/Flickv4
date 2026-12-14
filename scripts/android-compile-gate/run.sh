#!/usr/bin/env bash
# Offline Kotlin compile gate for the NewPipeExtractor bridge.
#
# WHAT: compiles android/app/src/main/java/com/flickv4/newpipe/*.kt against
#   (a) the REAL NewPipeExtractor jar (version read from android/app/build.gradle),
#   (b) okhttp 4.12.x (what react-native ships),
#   (c) the minimal RN bridge stubs in ./stubs.
#
# WHY: :app:compileReleaseKotlin is the step the CI APK build dies on when a
#   NewPipeExtractor API reference drifts (exactly what broke the v4.5.0
#   build: thumbnailUrl / RelatedStreamInfo are gone in 0.27.1). This gate
#   reproduces that compiler pass in ~1 minute locally instead of ~8 minutes
#   of CI — run it before pushing anything that touches the Kotlin sources.
#
# USAGE: scripts/android-compile-gate/run.sh
#   Cache dir (kotlinc + jars) defaults to /tmp/flick-android-gate; override
#   with GATE_CACHE=... Downloads are cached, so repeat runs are fast.
set -euo pipefail
cd "$(dirname "$0")"

ROOT="$(cd ../.. && pwd)"
KOTLINC_VERSION="2.0.21"
OKHTTP_VERSION="4.12.0"
OKIO_VERSION="3.6.0"

# Must match android/app/build.gradle — read it, never re-pin it here.
NPE_VERSION="$(grep -oE 'NewPipeExtractor:[A-Za-z0-9.]+' "$ROOT/android/app/build.gradle" | head -n1 | cut -d: -f2)"
if [ -z "$NPE_VERSION" ]; then
  echo "gate: cannot find NewPipeExtractor version in android/app/build.gradle" >&2
  exit 2
fi
echo "gate: NewPipeExtractor ${NPE_VERSION} (from android/app/build.gradle)"

GATE_CACHE="${GATE_CACHE:-/tmp/flick-android-gate}"
mkdir -p "$GATE_CACHE/jars"

fetch() { # fetch <url> <dest-file>
  local url="$1" dest="$2"
  if [ -s "$dest" ] && [ "$(head -c 4 "$dest" | od -An -tx1 | tr -d ' \n')" = "504b0304" ]; then
    return 0 # cached and really a ZIP
  fi
  echo "gate: downloading $(basename "$dest") ..."
  curl -sL --retry 3 --max-time 300 -o "$dest" "$url"
  # v4.5.2 — rate-limited IPs (sandbox/CI-shared egress) get a 96-byte
  # 429 text page that still counts as "-s non-empty". Retry once through
  # Google's Central mirror before giving up.
  if [ "$(head -c 4 "$dest" | od -An -tx1 | tr -d ' \n')" != "504b0304" ]; then
    local mirror="https://maven-central.storage-download.googleapis.com/maven2/${url#https://repo1.maven.org/maven2/}"
    echo "gate: primary gave no ZIP — retrying via Central mirror ..."
    curl -sL --retry 3 --max-time 300 -o "$dest" "$mirror"
  fi
  if [ "$(head -c 4 "$dest" | od -An -tx1 | tr -d ' \n')" != "504b0304" ]; then
    echo "gate: $dest is not a ZIP (bad download?)" >&2
    exit 3
  fi
}

fetch "https://jitpack.io/com/github/TeamNewPipe/NewPipeExtractor/${NPE_VERSION}/NewPipeExtractor-${NPE_VERSION}.jar" \
      "$GATE_CACHE/jars/NewPipeExtractor-${NPE_VERSION}.jar"
fetch "https://repo1.maven.org/maven2/com/squareup/okhttp3/okhttp/${OKHTTP_VERSION}/okhttp-${OKHTTP_VERSION}.jar" \
      "$GATE_CACHE/jars/okhttp-${OKHTTP_VERSION}.jar"
fetch "https://repo1.maven.org/maven2/com/squareup/okio/okio-jvm/${OKIO_VERSION}/okio-jvm-${OKIO_VERSION}.jar" \
      "$GATE_CACHE/jars/okio-jvm-${OKIO_VERSION}.jar"
fetch "https://repo1.maven.org/maven2/com/google/code/findbugs/jsr305/3.0.2/jsr305-3.0.2.jar" \
      "$GATE_CACHE/jars/jsr305-3.0.2.jar"

# kotlinc: prefer a system one, else cache the standalone compiler.
KOTLINC="$(command -v kotlinc || true)"
if [ -z "$KOTLINC" ]; then
  if [ ! -x "$GATE_CACHE/kotlinc/bin/kotlinc" ]; then
    echo "gate: downloading kotlinc ${KOTLINC_VERSION} ..."
    curl -sL --retry 3 --max-time 300 -o "$GATE_CACHE/kotlinc.zip" \
      "https://github.com/JetBrains/kotlin/releases/download/v${KOTLINC_VERSION}/kotlin-compiler-${KOTLINC_VERSION}.zip"
    (cd "$GATE_CACHE" && unzip -qo kotlinc.zip)
  fi
  KOTLINC="$GATE_CACHE/kotlinc/bin/kotlinc"
fi

CP="$GATE_CACHE/jars/NewPipeExtractor-${NPE_VERSION}.jar"
CP="$CP:$GATE_CACHE/jars/okhttp-${OKHTTP_VERSION}.jar"
CP="$CP:$GATE_CACHE/jars/okio-jvm-${OKIO_VERSION}.jar"
CP="$CP:$GATE_CACHE/jars/jsr305-3.0.2.jar"

OUT="$GATE_CACHE/out"
rm -rf "$OUT"
mkdir -p "$OUT"

echo "gate: compiling NewPipe Kotlin sources against the real ${NPE_VERSION} jar ..."
"$KOTLINC" -cp "$CP" -d "$OUT" \
  stubs/com/facebook/react/bridge/BridgeStubs.kt \
  stubs/com/facebook/react/ReactStubs.kt \
  stubs/com/facebook/react/uimanager/UiStubs.kt \
  stubs/android/util/LogStub.kt \
  "$ROOT/android/app/src/main/java/com/flickv4/newpipe/NewPipeDownloader.kt" \
  "$ROOT/android/app/src/main/java/com/flickv4/newpipe/NewPipeStreamModule.kt" \
  "$ROOT/android/app/src/main/java/com/flickv4/newpipe/NewPipeStreamPackage.kt"

echo "gate: OK — Kotlin sources compile against NewPipeExtractor ${NPE_VERSION}"

#!/usr/bin/env bash
# =============================================================================
# Flick — Termux one-shot build setup
# =============================================================================
# Prepares an Android phone (Termux, aarch64) to build the release APK of
# this repo natively. Run it once after cloning, from the repo root:
#
#   pkg install -y git && git clone https://github.com/abdalhajzein-art/Flickv4
#   cd Flickv4 && bash scripts/termux-setup.sh
#
# What it does:
#   1. Installs Termux packages (JDK 17, Node, qemu, aapt2, cmake, ninja...).
#   2. Installs the Android SDK (platform + build-tools) under ~/android-sdk.
#   3. Installs an aarch64 NDK (termux-ndk r29) — the official NDK only
#      ships x86_64 binaries.
#   4. Wires cmake/ninja/aapt2 Termux builds into the SDK layout.
#   5. Patches android/gradle.properties for phone-friendly builds
#      (single ABI, memory limits, aapt2 + NDK overrides).
#   6. Runs npm install.
#
# The script is idempotent — safe to re-run.
set -euo pipefail

REPO_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$REPO_ROOT"

# ---------------------------------------------------------------- helpers

step() { echo; echo -e "\033[1;32m==>\033[0m $*"; }
info() { echo "     $*"; }

set_prop() { # set_prop <file> <key> <value>
  local file=$1 key=$2 value=$3
  if [ -f "$file" ] && grep -q "^${key}=" "$file"; then
    sed -i "s|^${key}=.*|${key}=${value}|" "$file"
  else
    echo "${key}=${value}" >> "$file"
  fi
}

# ---------------------------------------------------------------- 0. checks

if [ -z "${TERMUX_VERSION:-}" ] && [ ! -d "/data/data/com.termux" ]; then
  echo "This script is meant to run inside Termux." >&2
  exit 1
fi

# Shared Android storage (/storage/emulated/0, /sdcard, /mnt/...) cannot host
# a build: it blocks executing binaries, creating symlinks, and file locking
# (npm, gradle, the NDK all need them). The project must live under the
# Termux home filesystem.
case "$REPO_ROOT" in
  /storage/*|/sdcard/*|/mnt/*|/mnt/runtime/*)
    cat >&2 <<EOF
ERROR: this project is in Android shared storage:
  $REPO_ROOT

Shared storage cannot run the build (no executable permissions, no
symlinks, no file locks). Move the project into the Termux home folder:

  cd \$HOME
  git clone https://github.com/abdalhajzein-art/Flickv4
  cd Flickv4
  bash scripts/termux-setup.sh
EOF
    exit 1
    ;;
esac

TOTAL_MEM_KB=$(grep MemTotal /proc/meminfo | awk '{print $2}')
if [ "$TOTAL_MEM_KB" -lt 3000000 ]; then
  info "WARNING: device reports less than 3 GB RAM — the build may OOM."
fi

FREE_MB=$(df -m /data 2>/dev/null | awk 'NR==2 {print $4}')
if [ "${FREE_MB:-0}" -lt 8000 ]; then
  info "WARNING: less than 8 GB free storage — the toolchain needs ~8 GB."
fi

# ---------------------------------------------------------------- 1. packages

step "Installing Termux packages"
pkg install -y -q git unzip wget jq openjdk-17 nodejs-lts \
  qemu-user-x86-64 aapt2 apksigner cmake ninja || {
    echo "pkg install failed — check your network and sources." >&2
    exit 1
  }

# ---------------------------------------------------------------- 2. Android SDK

export ANDROID_HOME="${ANDROID_HOME:-$HOME/android-sdk}"
mkdir -p "$ANDROID_HOME"

if [ ! -d "$ANDROID_HOME/cmdline-tools/latest" ]; then
  step "Installing Android cmdline-tools"
  wget -q https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip \
    -O "$ANDROID_HOME/cmdtools.zip"
  unzip -q "$ANDROID_HOME/cmdtools.zip" -d "$ANDROID_HOME/cmdtools-tmp"
  mkdir -p "$ANDROID_HOME/cmdline-tools"
  mv "$ANDROID_HOME/cmdtools-tmp/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
  rm -rf "$ANDROID_HOME/cmdtools-tmp" "$ANDROID_HOME/cmdtools.zip"
fi

export JAVA_HOME=$PREFIX/opt/openjdk-17
SDKM="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"

step "Installing Android platform + build-tools (SDK license prompts auto-accepted)"
yes 2>/dev/null | "$SDKM" --licenses >/dev/null || true
"$SDKM" "platforms;android-36" "build-tools;36.0.0" >/dev/null

info "SDK at $ANDROID_HOME"

# ------------------------------------------------ 3. cmake/ninja for aarch64

# AGP expects cmake/ninja inside the SDK; the SDK downloads are x86_64
# binaries, so link Termux's builds into the SDK layout instead.
CMAKE_VERSION=$(cmake --version | head -1 | awk '{print $NF}')
step "Linking Termux cmake $CMAKE_VERSION + ninja into the SDK"
for v in 3.22.1 "$CMAKE_VERSION"; do
  mkdir -p "$ANDROID_HOME/cmake/$v/bin"
  ln -sf "$(command -v cmake)" "$ANDROID_HOME/cmake/$v/bin/cmake"
  ln -sf "$(command -v ninja)"  "$ANDROID_HOME/cmake/$v/bin/ninja"
  [ -f "$ANDROID_HOME/cmake/$v/source.properties" ] || \
    printf 'Pkg.Revision=%s\n' "$v" > "$ANDROID_HOME/cmake/$v/source.properties"
done

# ---------------------------------------------------------------- 4. NDK

step "Installing an aarch64 NDK (termux-ndk)"
NDK_DIR="$HOME/android-ndk-r29"
if [ ! -d "$NDK_DIR" ]; then
  # Find the latest android-ndk asset from the termux-ndk releases.
  NDH_URL=$(curl -sL https://api.github.com/repos/Lzhiyong/termux-ndk/releases \
    | jq -r '[.[] | .assets[] | select(.name | test("android-ndk.*aarch64.*"))][0].browser_download_url')
  if [ -z "$NDH_URL" ] || [ "$NDH_URL" = "null" ]; then
    echo "Could not find the termux-ndk release asset automatically." >&2
    echo "Download it manually from https://github.com/Lzhiyong/termux-ndk/releases" >&2
    echo "extract it to $NDK_DIR, then re-run this script." >&2
    exit 1
  fi
  info "Downloading $(basename "$NDH_URL") (about 500 MB)..."
  wget -q "$NDH_URL" -O /data/data/com.termux/files/home/ndk-r29-download.bin
  mkdir -p "$NDK_DIR"
  case "$(basename "$NDH_URL")" in
    *.zip) unzip -q /data/data/com.termux/files/home/ndk-r29-download.bin -d "$NDK_DIR-tmp"
            mv "$NDK_DIR-tmp"/*/* "$NDK_DIR"/ 2>/dev/null || mv "$NDK_DIR-tmp"/* "$NDK_DIR"/ ;;
    *)      tar xJf /data/data/com.termux/files/home/ndk-r29-download.bin -C "$NDK_DIR" --strip-components=1 ;;
  esac
  rm -rf "$NDK_DIR-tmp" /data/data/com.termux/files/home/ndk-r29-download.bin
fi

NDK_REV=$(sed -n 's/^Pkg.Revision[ ]*=[ ]*//p' "$NDK_DIR/source.properties" | tr -d ' \r')
if [ -z "$NDK_REV" ]; then
  echo "Could not read the NDK revision from $NDK_DIR/source.properties" >&2
  exit 1
fi
step "Linking NDK $NDK_REV into the SDK"
mkdir -p "$ANDROID_HOME/ndk"
[ -e "$ANDROID_HOME/ndk/$NDK_REV" ] || ln -s "$NDK_DIR" "$ANDROID_HOME/ndk/$NDK_REV"

# ------------------------------------------------- 5. gradle.properties

step "Tuning android/gradle.properties for this phone"
GRADLE_PROPS="$REPO_ROOT/android/gradle.properties"

# Memory: aim for a Gradle heap that fits comfortably under half the RAM.
if   [ "$TOTAL_MEM_KB" -ge 7500000 ]; then HEAP=1536m
elif [ "$TOTAL_MEM_KB" -ge 5000000 ]; then HEAP=1024m
else                                     HEAP=512m
fi
set_prop "$GRADLE_PROPS" org.gradle.jvmargs \
  "-Xmx${HEAP} -XX:MaxMetaspaceSize=384m -XX:+UseSerialGC -Dfile.encoding=UTF-8"
set_prop "$GRADLE_PROPS" org.gradle.parallel false
set_prop "$GRADLE_PROPS" org.gradle.caching true
set_prop "$GRADLE_PROPS" org.gradle.daemon true
set_prop "$GRADLE_PROPS" reactNativeArchitectures arm64-v8a
set_prop "$GRADLE_PROPS" android.aapt2FromMavenOverride "$PREFIX/bin/aapt2"
set_prop "$GRADLE_PROPS" flick.ndkVersion "$NDK_REV"

# local.properties: SDK location
{
  echo "sdk.dir=$ANDROID_HOME"
} > "$REPO_ROOT/android/local.properties"

chmod +x "$REPO_ROOT/scripts/hermesc-termux.sh" || true
chmod +x "$REPO_ROOT/android/gradlew"

# ---------------------------------------------------------------- 6. node

step "Installing npm dependencies (this takes a few minutes)"
npm install --no-audit --no-fund

# ---------------------------------------------------------------- done

cat <<'EOF'

Setup complete. Build the release APK with:

  cd android
  export JAVA_HOME=$PREFIX/opt/openjdk-17
  ./gradlew assembleRelease

The first build takes 1-3 hours on a phone (C++ + Kotlin compile).
The APK lands at android/app/build/outputs/apk/release/app-release.apk.

Re-builds after that are much faster. See docs/TERMUX.md for details,
including the debug-build shortcut and troubleshooting.
EOF

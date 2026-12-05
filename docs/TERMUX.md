# Building Flick on Termux (Android phone)

> **Shortcut:** you usually don't need any of this — every push to `main`
> builds the APK in the cloud via GitHub Actions (see **Build with GitHub
> Actions** in the README). Termux below is the fully-offline local route.

This fork builds **on your phone**, inside [Termux](https://termux.dev). No
PC, no Android Studio. First build takes 1–3 hours; rebuilds are minutes.

## One-shot setup

```bash
pkg install -y git
git clone https://github.com/abdalhajzein-art/Flickv4
cd Flickv4
bash scripts/termux-setup.sh
```

The script is idempotent (safe to re-run). It installs:

- **Termux packages**: `openjdk-17` (required — the React Native plugin
  enforces a Java 17 toolchain), `nodejs-lts`, `qemu-user-x86-64` (see
  hermesc below), `aapt2`, `cmake`, `ninja`, `apksigner`
- **Android SDK** (`~/android-sdk`): platform 36 + build-tools 36.0.0
- **termux-ndk r29** (`~/android-ndk-r29`, linked into the SDK) — the
  official NDK only ships x86_64 binaries and cannot run on a phone
- **gradle.properties tuning**: `arm64-v8a` only, memory-sized Gradle heap,
  `aapt2` override, NDK version override
- **npm dependencies**

## Build the APK

```bash
cd android
export JAVA_HOME=$PREFIX/opt/openjdk-17
./gradlew assembleRelease
```

Output: `android/app/build/outputs/apk/release/app-release.apk`
(unknown debug signature; install it normally — enable "install unknown
apps" for Termux or your file manager).

Use `--stacktrace` when reporting errors. If the first build dies on
memory (OOM killer), re-run it — Gradle resumes where it stopped.

### Quick functional check (debug variant, no JS bundling needed)

`assembleRelease` also bundles the JS via Metro and compiles it with
hermesc. If you only want to verify the native toolchain:

```bash
./gradlew :app:assembleDebug -PreactNativeArchitectures=arm64-v8a
```

## How Termux quirks are handled

| Problem | Solution (already wired into this repo) |
|---|---|
| SDK tools (aapt2/cmake/ninja/NDK) are x86_64 binaries | Termux builds of `aapt2`, `cmake`, `ninja` are linked into the SDK layout; NDK comes from [termux-ndk](https://github.com/Lzhiyong/termux-ndk) and is selected via `flick.ndkVersion` in `android/gradle.properties` |
| `hermesc` (Hermes JS compiler) ships x86_64 only, but it is statically linked | `scripts/hermesc-termux.sh` runs it under `qemu-x86_64` (or `box64` if installed); `android/app/build.gradle` picks it automatically when `TERMUX_VERSION` is set |
| `lightningcss` (used while compiling the Tailwind CSS during JS bundling) has no Android build | `scripts/lightningcss-wasm-shim.cjs` preloaded via `react.nodeExecutableAndArgs` swaps in `lightningcss-wasm` when the native binary can't load |
| Gradle 9.8 in Termux | Don't use it — always build through `./gradlew` (the wrapper pins the compatible Gradle 9.3.1) |
| Kotlin toolchain 17 | `pkg install openjdk-17` and export `JAVA_HOME=$PREFIX/opt/openjdk-17` |

## Storage & memory budget

- ~8 GB free space: node_modules (~1.5 GB) + SDK (~1 GB) + NDK (~2 GB) +
  Gradle caches (~2 GB)
- Phones with ≥ 6 GB RAM: heap defaults to 1–1.5 GB (the setup script
  sizes it); fewer than 4 GB RAM → expect OOM kills, use the debug build

## Watch-party backend

Watch party runs on a Firebase Realtime Database (no server needed).
Point `EXPO_PUBLIC_WATCH_PARTY_URL` in `.env` at your database URL. The
database rules must allow **public read/write** (the stock test-mode
rules work). For better hygiene later, you can restrict writes to
`/parties/*` only.

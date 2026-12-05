<div align="center">
  <img src="https://github.com/sheeshcake/Flickv4/blob/v2.x.x/assets/images/logo-full.png" alt="Flickv4 Logo" width="150" />
  <p><strong>Your Personal Streaming Sanctuary</strong></p>
  <p>Version <strong>2.2</strong> — Android phone edition. iOS, Mac, and Android TV support were removed; watch party now runs on Firebase; and the APK builds natively on your phone with Termux.</p>
  
  <p>
    <img src="https://img.shields.io/badge/version-2.2-E50914?style=flat-square" alt="Version 2.2" />
    <img src="https://img.shields.io/badge/Expo-57-000020?style=flat-square&logo=expo" alt="Expo" />
    <img src="https://img.shields.io/badge/React%20Native-0.86-61DAFB?style=flat-square&logo=react" alt="React Native" />
    <img src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Platform-Android%20%7C%20Termux%20builds-lightgrey?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/License-GPL--3.0-blue?style=flat-square" alt="License" />
  </p>
</div>

---

## What's New in 2.0

Flickv4 2.0 was a ground-up revamp on **Expo SDK 57**, **React Native 0.86**, and a modern UI stack. This fork (2.2) trims it back to Android phones and adds Termux builds and Firebase watch party.

### Overhaul highlights

| Area | What changed |
|------|----------------|
| **UI system** | New dark-first interface on **gluestack-ui v5** + **NativeWind v5** / Tailwind CSS v4—shared components, consistent spacing, and responsive layouts |
| **Player** | Custom player on **expo-video** with quality & aspect controls, subtitle tracks/overlay, episode drawer, and PiP |
| **Downloads** | Background downloads (direct + HLS), pause/resume, progress notifications via Notifee, and a redesigned Downloads screen |
| **Builds on your phone** | One-command Termux setup (JDK 17 + aarch64 NDK + qemu hermesc) builds the APK on the device itself |
| **Architecture** | Cleaner `src/` layout—hooks, services, navigators, and providers instead of a monolithic App |
| **Extras** | In-app update checks, Coming Soon handling, server settings, smarter continue-watching, and **watch party** (synced playback, chat, optional camera) |

### Still the same idea

No ads. No subscriptions. Movies and TV via TMDB metadata, offline watching when you need it, and a Netflix-inspired dark UI—just rebuilt to last.

---

## Features

- **Continue Watching** — Resume movies and episodes where you left off
- **Watch party** — Watch the same title together; sync play/pause/seek, chat, reactions, and an optional in-room camera
- **Offline downloads** — Queue, pause, resume; grouped TV episodes; live progress
- **Subtitles** — Multi-language tracks with size, color, and position controls
- **Search & browse** — TMDB-backed home rows, detail pages, cast, trailers, recommendations
- **Adaptive layouts** — Phone and tablet layouts from one codebase
- **Picture-in-Picture** — Background-friendly playback where the platform supports it
- **Build on your phone** — Full APK builds inside Termux, no PC needed (see [docs/TERMUX.md](docs/TERMUX.md))

---

## Watch party

Watch party is **beta**. Everyone plays the **same title on their own device**. The room only shares **play, pause, and seek** — the host’s controls lead, guests follow. Up to **8** people can be in a room.

Rooms are powered by a **Firebase Realtime Database** — no server to host. Point `EXPO_PUBLIC_WATCH_PARTY_URL` in `.env` at a database whose rules allow public read/write.

### Host a room

1. Open a movie or episode and tap **Watch party**.
2. Pick the name others will see. Optionally set a password for a private room.
3. Tap **Create room**, then share the **code** or the **Share** sheet.
4. Tap **Play together** when you’re ready.

### Join a room

- **In Flick:** Settings → **Join watch party**. Pick a live public room or enter the host’s code (and password if they set one).
- **Deep link:** Opening `flick://party/CODE` jumps straight to join.

Set **Watch party name** in Settings — that’s what shows in chat, reactions, and the member list.

### In the player

Once you’re in a room you can:

- Follow the host’s playhead (guests can’t independently scrub the group)
- Send **chat** and on-screen **reactions**
- **Join camera** for an optional video-call grid (mute / cam off / hide tiles)

Playback waits when someone is buffering. If the host leaves the player to pick another title, guests stay in the room until they leave or the host comes back.

---

## Stack

| Layer | Choice |
|-------|--------|
| Runtime | Expo ~57 · React Native 0.86 · React 19 |
| Language | TypeScript |
| UI | gluestack-ui v5 · NativeWind v5 · Tailwind CSS v4 |
| Playback | expo-video |
| Downloads | `@kesha-antonov/react-native-background-downloader` · Notifee |
| Navigation | React Navigation 7 |
| Data | TMDB · Wyzie (subtitles) |
| Watch party | Firebase Realtime Database (REST) · WebRTC camera |

---

## Installation

Grab the latest **APK** from [GitHub Releases](https://github.com/abdalhajzein-art/Flickv4/releases). Files are named `Flick-<version>.apk`.

### Android

1. Download `Flick-<version>.apk` from the latest release.
2. Open the file on your device and allow installs from that source if Android asks.
3. Open Flick and grant storage / notification permissions when prompted.

### Build with GitHub Actions (recommended)

Every push to `main` — and manual runs from the **Actions** tab (**Build Android** → **Run workflow**) — builds a fresh APK in the cloud. Nothing to install locally:

1. Push a change or trigger the run, then wait ~15 minutes (faster once the Gradle cache warms up).
2. Grab `Flick-<version>.apk` from the run page or from [Releases](https://github.com/abdalhajzein-art/Flickv4/releases).

Each build bumps the patch version automatically and publishes a Release, which the in-app updater also checks. No secrets needed: signing uses the committed debug keystore, so the signature stays the same across builds.

### Build on your phone (Termux)

This fork is set up to build **entirely on an Android phone** — no PC needed:

```bash
pkg install -y git
git clone https://github.com/abdalhajzein-art/Flickv4
cd Flickv4
bash scripts/termux-setup.sh
cd android && export JAVA_HOME=$PREFIX/opt/openjdk-17 && ./gradlew assembleRelease
```

The first build takes 1–3 hours; rebuilds are minutes. Full guide (including
how the hermesc / lightningcss / NDK Termux quirks are handled):
**[docs/TERMUX.md](docs/TERMUX.md)**.

## Important Notice: Web Scraper

> **The web scraping engine lives in a private repository.**

Public scrapers get patched fast and abused just as fast. Keeping the resolver private helps the app stay usable longer. **The rest of Flickv4—UI, player, downloads—remains open source under GPL-3.0.**

---

## 💬 Community & Discussions

Have a suggestion, found a bug, want to share your server configuration, or just want to discuss Flickv4?

Join the **GitHub Discussions** page:

👉 **https://github.com/sheeshcake/Flickv4/discussions**

You can use Discussions for:

- 💡 Feature requests and ideas
- ❓ Questions and community support
- 🌐 Server sharing and recommendations
- 🛠 Troubleshooting and setup help
- 📢 Announcements and general discussions

Before opening a new discussion, please search to see if your topic has already been covered.

---

## Contributing

If Flickv4 has been useful, you can support continued development:

<a href="https://www.paypal.com/paypalme/wfrdee" target="_blank">
  <img src="https://www.buymeacoffee.com/assets/img/custom_images/purple_img.png" alt="Buy Me A Coffee" height="41" width="174">
</a>

---

## Author

**Wendale Franz Dy**
- GitHub: [@sheeshcake](https://github.com/sheeshcake)
- Facebook: [@wfrdee](https://facebook.com/wfrdee)

---

## License

This project is licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see the [LICENSE](LICENSE) file for details.

| You can | You must | You cannot |
|---------|----------|------------|
| Use, modify, and distribute | Credit the author · disclose source · keep GPL-3.0 | Hold the author liable · strip attribution |

---

## Legal Disclaimer

Any legal issues regarding content should be taken up with the actual file hosts and providers. Flick(v4) does not host, upload, or manage videos—it aggregates publicly accessible links for educational and personal use, similar to a search engine. Users are responsible for complying with local law. Use at your own risk.

---

## Acknowledgments

- **TMDB** for the movie/TV database API
- **React Native & Expo** communities for the tooling this rebuild stands on
- Open source contributors whose libraries power playback, downloads, and UI

---

<div align="center">
  
**Built with care on Expo & React Native — Flickv4 2.0**

⭐ Star this repo if you find it useful!

</div>

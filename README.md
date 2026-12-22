<div align="center">

<img src="assets/logo.svg" alt="wavr" width="420" />

# wavr for Windows

**Feel every frequency.**

- Spotify is the catalogue — Home, Search and Library, just like the wavr Android app
- Spotify login only, no YouTube login
- Plays count on Spotify with the hidden background player
- Lossless, including Monochrome
- Animated artwork — Apple Music first, Spotify Canvas if that is not available
- Synced lyrics that open when a song plays
- Glass cards over an opaque window (the wallpaper never shows through), tinted by the album art
- Automix and Karaoke models download on first use (Settings → Playback), not bundled in the installer
- Discord Rich Presence card
- Mini player — movable, hideable, music keeps playing
- Stats and Replay
- Updates inside the app, installs over the old version — no uninstall

[![Discord](https://img.shields.io/badge/Discord-join-5865F2?style=for-the-badge)](https://discord.gg/s6CJGhwfEP)
[![Android app](https://img.shields.io/badge/Android-wavr-1DB954?style=for-the-badge)](https://github.com/flamex111/wavr/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/flamex111/wavr-desktop/total?style=for-the-badge&logo=github&label=Downloads&color=1DB954)](https://github.com/flamex111/wavr-desktop/releases)

</div>

## Download

- Get the latest Windows installer (`.exe` or `.msi`) from [Releases](https://github.com/flamex111/wavr-desktop/releases/latest)
- The installer is unsigned, so Windows SmartScreen may warn on first run — **More info → Run anyway**
- New versions show up inside the app and install over the old one
- macOS and Linux builds are not in a release yet. A release workflow
  (`.github/workflows/desktop-release.yml`) is prepared to build Windows,
  macOS (`.dmg`) and Linux (`.AppImage`/`.deb`) installers with a combined
  `SHA256SUMS` file and GitHub build-provenance attestation; until a
  release actually contains those files, only Windows is supported.

## wavr by

- [flamex111](https://github.com/flamex111) — developer
- [ftgamer2](https://github.com/ftgamer2) — contributor

## Build it yourself

- Needs Node 22+ and pnpm
- `pnpm install`
- `pnpm --dir desktop typecheck`
- Windows installers are built by the **Build wavr for Windows** GitHub Actions workflow; release installers for all three platforms come from **Desktop release installers** once it has run on a published release

## Licence

- GPL-3.0 — see [LICENSE](LICENSE)
- Open-source credits are in [NOTICE.md](NOTICE.md) and in the app's licences screen

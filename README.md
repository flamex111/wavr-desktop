<div align="center">

<img src="assets/logo.svg" alt="wavr" width="148" />

# wavr

**Feel every frequency.**

<br />

<p align="center">
  <a href="https://ibb.co/1fQkhKx9">
    <img src="https://i.ibb.co/Y7QxY8Gt/file-000000008b8c92108cf0b168a5c70eeb.png"
         alt="WAVR Logo"
         width="220">
  </a>
</p>

</div>

<br />

## Features

✦ **Spotify catalogue** &nbsp;Home, Search, and Library synced directly from your Spotify account. No YouTube login required.

✦ **Play count sync** &nbsp;Listens count on Spotify through the quiet background player.

✦ **Lossless audio** &nbsp;High fidelity playback with addon support, including Monochrome.

✦ **Animated covers** &nbsp;Apple Music animated artwork first, with Spotify Canvas fallback.

✦ **Synced lyrics** &nbsp;Classic, Cinema, Code, Aurora, Chat, Dispatch, and Celestial star trail modes.

✦ **AutoMix and Karaoke** &nbsp;Beat matched DJ transitions and vocal models downloaded on first use inside Settings → Playback.

✦ **Glass desktop UI** &nbsp;Opaque frosted surfaces tinted by the active album cover, with a subtle Winter northern lights theme.

✦ **Mini player** &nbsp;Floating, movable, and hideable while music keeps playing.

✦ **Discord presence** &nbsp;Live listening card with album artwork.

✦ **Stats and Replay** &nbsp;Track your listening history inside the app.

✦ **In app updates** &nbsp;New builds download and install directly over the current version.

<br />

## Download

Grab the latest Windows installer (`.exe` or `.msi`) from [Releases](https://github.com/Evvn007/wavvy-desktop/releases/latest).

✦ Unsigned build, so Windows SmartScreen may show a prompt on first launch. Click **More info → Run anyway**.

✦ Updates arrive inside the app with no uninstall needed.

✦ macOS (`.dmg`) and Linux (`.AppImage` / `.deb`) release workflows are prepared in `.github/workflows/desktop-release.yml`. Official builds are currently Windows only until those assets are published.

<br />

## Build from source

Requires **Node 22+** and **pnpm**.

```bash
pnpm install
pnpm --dir app typecheck
pnpm --dir desktop typecheck
```

Windows installers are built through the **Build wavr for Windows** GitHub Actions workflow. Cross platform bundles run through **Desktop release installers** on published releases.

<br />

## Credits

✦ [Evvn007](https://github.com/Evvn007) · Creator & Developer

<br />

## Licence

Released under **GPL 3.0**. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md) for open source credits.

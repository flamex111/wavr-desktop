# Notices

## Spotishit (Spotify play-count mirror)

The Spotify play-count mirror — `desktop/src/spotifyPlayMirror.ts`,
`desktop/src/spotifyPlayMirrorPage.ts`, and the start command it drives —
is adapted from the Android app's mirror (`SpotifyPlayMirror.kt` and
`app/src/main/assets/playcount/page.js`, branch `wavr-1.11.69`), whose
mechanism is adapted from **Spotishit**
(https://github.com/obeliskbots/spotishit), Copyright (C) 2026 Spotishit
contributors, licensed under the GNU Affero General Public License v3
(AGPL-3.0).

Ported with the author's permission, given to the wavr author in
December 2026. The behaviour is Spotishit's — a hidden, muted Spotify Web
Player plays the same track so Spotify's own player registers the
listen, with its landing-lag, drift-alignment, ad and went-on-by-itself
rules — rewritten for wavr's desktop app; no Spotishit interface or
visual design is used.

wavr is not affiliated with Spotify.

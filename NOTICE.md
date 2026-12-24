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

## Spotishit (Spotify Catchup)

Spotify Catchup — `desktop/src/spotifyCatchup.ts` — is adapted from
**Spotishit** (https://github.com/obeliskbots/spotishit), Copyright (C)
2026 Spotishit contributors, licensed under the GNU Affero General
Public License v3 (AGPL-3.0): missed plays are queued with the duration
actually listened, sent once for that duration, and never sent twice.
Rewritten for wavr's desktop app; no Spotishit interface or visual
design is used.

## Metrolist (Discord presence reference)

The Discord presence approach was checked against **Metrolist**
(https://github.com/metrolistgroup/metrolist), licensed under the GNU
General Public License v3 (GPL-3.0). wavr uses its own Discord
application and its own implementation; no Metrolist credentials,
application id, interface or visual design is used.

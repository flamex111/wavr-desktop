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

Discord OAuth presence — `desktop/src/discordOAuth.ts` — is adapted
from **Metrolist** (https://github.com/metrolistgroup/metrolist),
licensed under the GNU General Public License v3 (GPL-3.0): OAuth2 with
PKCE (`openid sdk.social_layer_presence`), a custom-scheme redirect, and
gateway presence with the Bearer token, so no local Discord app is
needed. Rewritten for wavr's desktop app; wavr uses its own Discord
application (the authorise screen says wavr) and no Metrolist
credentials, application id, interface or visual design is used.

## Glassify (liquid-glass effect reference)

The desktop glass material's frost strength, saturation and layered
specular edge reflections are adapted from **Glassify**
(https://github.com/noa-panfil/Glassify), licensed under the MIT License.
Only the visual effect values were adapted to wavr's own glass tokens;
no Glassify code, interface or assets are used, and wavr keeps its page
opaque so the desktop wallpaper does not show through.

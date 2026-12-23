import { BrowserWindow, ipcMain, session } from 'electron';
import { playOnDevice } from '../../extension/lib/spotify';
import { configGet, configSet } from './configStore';
import { PLAY_COUNT_CONSOLE_PREFIX, spotifyPlayMirrorPageScript } from './spotifyPlayMirrorPage';

/**
 * Spotify play-count mirroring on desktop: while wavr plays a track that
 * carries a Spotify id, a hidden Spotify Web Player window plays the same
 * track muted, so Spotify's own player registers the listen on the
 * account. The desktop port of the Android mirror
 * (`SpotifyPlayMirror.kt`, branch wavr-1.11.69), whose mechanism is
 * adapted from Spotishit (obeliskbots/spotishit, AGPL-3.0, used with the
 * author's permission via Krishna; credit in NOTICE.md).
 *
 * How it works here:
 *  - The renderer reports the current track's Spotify URI, play/pause and
 *    seeks over IPC (preload.ts `wavrDesktop.spotifyMirror`, hooked in
 *    app/src/desktopPlaybackSync.ts). A track with no known Spotify URI
 *    stops the mirror rather than leaving the previous song counting.
 *  - A hidden BrowserWindow on open.spotify.com/preferences shares the
 *    app's session, so the Spotify sign-in the user already did in the
 *    app is the session it plays under. It is never shown, and its
 *    webContents is audio-muted outright; the injected page script
 *    (spotifyPlayMirrorPage.ts) additionally caps page media at inaudible
 *    volume, reports the page's Connect device id and player state, and
 *    runs pause/resume/seek on the page player.
 *  - Starting a track on that device is phone parity
 *    (extension/lib/spotify.ts `playOnDevice`): an spclient Connect command
 *    over a dealer WebSocket first, from a persistent observer device to
 *    the page device, exactly as Android's playOnMirrorDevice; only a
 *    spclient refusal falls back to the hardened Web API play command:
 *    wait for Spotify to list the page device, retry the transient
 *    refusals (404 device not known yet, 429, 5xx) with backoff, and log
 *    the classified reason. When the Web API still refuses (or never
 *    lands) the fallback is the Android one: open the track page in the
 *    hidden window and press its play button. Pause/resume/seek after
 *    that go through the page player.
 *  - The sign-in check reads both session cookies the phone sends
 *    (`sp_dc` + `sp_key`). They live in the shared session, so Chromium
 *    injects them into the hidden window itself; a missing `sp_key`
 *    (login window closed the moment `sp_dc` landed) is logged, the
 *    shell load is given a chance to set it, and the start is delayed
 *    rather than sent with a half session.
 *  - Alignment follows the Android rules: the page lands a few seconds
 *    behind wavr and that constant offset is left alone (steady play is
 *    what counts); only divergence beyond it, past 3 s, is seeked, at
 *    most once per 10 s and four times per track. A seek that visibly
 *    restarts the page track disables seeking for the rest of the track.
 *
 * Widevine is the hard prerequisite: Spotify's web player only plays
 * protected content, and stock Electron ships no Widevine CDM (that is
 * the castlabs Electron-for-Content-Security fork, plus VMP signing),
 * so on a stock-Electron build the page can sign in, register and even
 * accept a play command yet never actually play — status sat at
 * "loading", landed never true. The page script therefore probes EME
 * (`requestMediaKeySystemAccess('com.widevine.alpha')`) on every load
 * and the host fails fast with that reason in the snapshot/Copy log
 * instead of retrying starts and the track-page fallback for a minute.
 * A failed probe is not a life sentence, though: it can be transient
 * (CDM still registering, a wedged renderer), and one failure used to
 * disable the mirror until the app restarted. The verdict is therefore
 * per window: on failure the hidden window is destroyed, the state is
 * reset, and the next track (or a deliberate resume) recreates the
 * window and probes again. A build with genuinely no CDM fails each
 * track fast with the same reason instead of loading forever.
 * The Electron binary is therefore the castlabs fork
 * (desktop/package.json), and main.ts awaits its
 * `components.whenReady()` before creating windows; no page/host code
 * change can substitute for the CDM. Note the fork's builds are
 * VMP-signed for development: if Spotify's licence server rejects a
 * development signature, production builds additionally need castlabs
 * EVS signing of the packaged app.
 *
 * Honest limits: this is mirroring, not a guarantee. wavr cannot prove
 * Spotify counted any given play (the web player may refuse, throttle,
 * serve an ad first, or require interaction), and Spotify's terms may
 * treat automated playback as misuse. While it holds, the hidden page is
 * the account's active Spotify device, so Spotify elsewhere pauses.
 * There is no settings UI for it yet: it defaults on (as on Android),
 * only runs signed in to Spotify and only for tracks with a Spotify id,
 * and `setEnabled` over IPC is the switch a settings row will drive.
 */

/** Name the page device registers under, as on Android. */
const PAGE_DEVICE_NAME = 'Web Player (Chrome)';
const SHELL_URL = 'https://open.spotify.com/preferences';
const CONFIG_KEY = 'spotifyPlayCountMirror';

/** Spotishit/Android rules (PlayCountRules in SpotifyPlayMirror.kt). */
export const MIRROR_RULES = {
  driftMs: 3_000,
  alignIntervalMs: 10_000,
  maxStarts: 3,
  echoMs: 2_500,
  playEchoMs: 6_000,
  startDelayMs: 400,
  landSettleMs: 4_000,
  maxAligns: 4,
  landMs: 9_000,
  refusedRetryMs: 2_500,
  adWaitMs: 120_000,
  adResumeGapMs: 2_000,
  /** Grace after an ad ends for Spotify to start the queued track itself before wavr re-sends the start. */
  adEndGraceMs: 1_200,
  /** A shell that has loaded but never reported a DRM verdict is re-probed, then rebuilt. */
  drmProbeWaitMs: 6_000,
  shellStaleMs: 20_000,
  idleUnloadMs: 180_000,
  landDeadlineMs: 60_000,
  /** A failed DRM probe may be retried (fresh window) after this long, and always on the next track. */
  drmRetryCooldownMs: 30_000,
  /** Start delay when sp_key is missing: gives the shell load a chance to set it first. */
  spKeyWaitMs: 2_500,
} as const;

export type SpotifyMirrorStatus =
  | 'off'
  | 'needs-login'
  | 'idle'
  | 'loading'
  | 'counting'
  | 'paused'
  | 'error';

export interface SpotifyMirrorSnapshot {
  enabled: boolean;
  status: SpotifyMirrorStatus;
  /** The track being mirrored, or null. */
  uri: string | null;
  /** The page reports the right track playing on its device. */
  landed: boolean;
  ad: boolean;
  lastError: string | null;
  /** Why it has not landed (null once counting): the Copy-log diagnostic. */
  reason: string | null;
  /** Page EME probe: false = no Widevine CDM in that window (retried with a fresh window next track). */
  drmSupported: boolean | null;
  /** Both session cookies present: sp_dc signed in, sp_key the phone also sends. Null = not checked yet. */
  spDcPresent: boolean | null;
  spKeyPresent: boolean | null;
  /** Page script found the player services. */
  pageReady: boolean;
  /** The page's Connect device id is known (never the id itself). */
  deviceRegistered: boolean;
  /** Start commands sent for this track. */
  starts: number;
  /** What the page last reported playing, and how. */
  pageUri: string | null;
  pagePaused: boolean | null;
  pageActive: boolean | null;
}

/**
 * No Widevine in the probed window. On a stock-Electron build no retry
 * fixes it; a transient probe failure is retried with a fresh window on
 * the next track, so this is a per-track verdict, not a permanent one.
 */
export const NO_WIDEVINE_REASON =
  'Spotify web player cannot play protected content in this build: no Widevine DRM (stock Electron ships no CDM; needs the castlabs Electron fork); will re-probe with a fresh window on the next track';

/** Whether a failed DRM probe may be retried now (next track always may; same track waits out the cooldown). */
export function drmRetryDue(failedAtMs: number, nowMs: number, nextTrack: boolean): boolean {
  if (failedAtMs <= 0) return true;
  return nextTrack || nowMs - failedAtMs >= MIRROR_RULES.drmRetryCooldownMs;
}

/**
 * How long a 429 parks the mirror: Spotify's Retry-After when it gave one,
 * else a doubling backoff (5 s, 10 s, 20 s, capped 60 s). Retrying sooner,
 * or reloading into the track-page fallback, only extends the limit.
 */
/** A 429 is the Web API refusing, not the page: pressing play in the page (mobile PLAY_SCRIPT) bypasses it, so fall back at once instead of parking the song for the whole Retry-After. Only once per track; a second 429 after the fallback waits the limit out. */
export function rateLimitFallsBack(fallbackUsed: boolean): boolean {
  return !fallbackUsed;
}

export function rateLimitWaitMs(retryAfterMs: number | undefined, strikes: number): number {
  const backoff = Math.min(5_000 * 2 ** Math.max(0, strikes - 1), 60_000);
  return Math.max(retryAfterMs ?? 0, backoff);
}

/** What a refused Web API start most likely means, for the log/Copy log. */
export function startRefusalReason(status: number): string {
  switch (status) {
    case 401:
      return 'Spotify session rejected (HTTP 401): sign in to Spotify again';
    case 403:
      return 'Spotify refused remote playback control for this account (HTTP 403, usually a free account or a restricted device); pressing play in the page instead';
    case 404:
      return 'Spotify does not know the page device yet (HTTP 404); waiting for it to register, then retrying';
    case 429:
      return 'Spotify rate-limited the play command (HTTP 429); backing off before retrying';
    default:
      return status >= 500
        ? `Spotify server error on the play command (HTTP ${status}); retrying`
        : `Spotify refused the play command (HTTP ${status})`;
  }
}

/**
 * The message text of a webContents `console-message` event, across
 * Electron versions: current Electron carries it on the event object
 * (`event.message`, positional args deprecated in 35, removed in 47),
 * older Electron passed it positionally. Reading only the positional
 * string silently drops every page report on new Electron — ready,
 * device and state never arrive and the mirror loads forever.
 */
export function consoleMessageText(args: readonly unknown[]): string | null {
  const [event, , positional] = args;
  if (event && typeof event === 'object') {
    const message = (event as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return typeof positional === 'string' ? positional : null;
}

export interface NotLandedState {
  enabled: boolean;
  status: SpotifyMirrorStatus;
  landed: boolean;
  wantUri: string | null;
  drmSupported: boolean | null;
  pageError: string | null;
  hasWindow: boolean;
  shellLoading: boolean;
  pageReady: boolean;
  deviceRegistered: boolean;
  pageHasDevices: boolean | null;
  ad: boolean;
  adPaused?: boolean;
  pageUri: string | null;
  pagePaused: boolean | null;
  pageActive: boolean | null;
  lastStartStatus: number | null;
  starts: number;
  /** sp_key missing: the half session the phone never sends; named once the start path itself is otherwise ready. */
  spKeyPresent?: boolean | null;
}

/** Why the mirror has not landed, in the order the start path can fail. */
export function notLandedReason(state: NotLandedState): string | null {
  if (!state.enabled) return 'mirror is disabled';
  if (state.status === 'needs-login') return 'not signed in to Spotify';
  if (state.landed) return null;
  if (!state.wantUri) return 'no track to mirror';
  if (state.drmSupported === false) return NO_WIDEVINE_REASON;
  if (state.pageError) return state.pageError;
  if (!state.hasWindow) return 'hidden Spotify window not created yet';
  if (state.shellLoading) return 'Spotify shell page still loading';
  if (!state.pageReady) return 'page player services not found yet (shell not booted or registry scan missed)';
  if (!state.deviceRegistered)
    return state.pageHasDevices === false
      ? 'page device not registered and ConnectDevicesAPI was not found in the page'
      : 'page device not registered yet';
  if (state.ad) return state.adPaused ? 'an ad is paused on the page; resuming/skipping it so the song can follow' : 'an ad is playing on the page first';
  if (state.pageUri === state.wantUri && state.pagePaused)
    return 'page has the track but stays paused (autoplay/protected-content refusal)';
  if (state.pageUri === state.wantUri && state.pageActive === false)
    return 'page reports the track playing but its device is not the active one';
  if (state.lastStartStatus !== null && state.lastStartStatus >= 400)
    return startRefusalReason(state.lastStartStatus);
  if (state.spKeyPresent === false)
    return 'sp_dc is present but sp_key is missing (half a Spotify session); waiting for the shell to set it, sign in again if it stays missing';
  if (state.starts > 0)
    return `start sent (${state.starts} ${state.starts === 1 ? 'try' : 'tries'}), page last reported ${state.pageUri ?? 'nothing'}${state.pagePaused ? ' paused' : ''}`;
  return 'waiting to send the start command';
}

export interface SpotifyMirrorTrack {
  uri: string | null;
  playing: boolean;
  positionMs: number;
}

const TRACK_ID = /^[A-Za-z0-9]{22}$/;

/**
 * A Spotify track URI from whatever the renderer knows: a full
 * `spotify:track:<id>`, an open.spotify.com track link, or the pending
 * Spotify row's `spotify:<id>` videoId (app/src/data/spotify/api.ts).
 * Anything else is not a track the mirror can play.
 */
export function parseSpotifyTrackUri(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const value = input.trim();
  const uri = /^spotify:track:([A-Za-z0-9]{22})$/.exec(value);
  if (uri) return `spotify:track:${uri[1]}`;
  const pending = /^spotify:([A-Za-z0-9]{22})$/.exec(value);
  if (pending) return `spotify:track:${pending[1]}`;
  try {
    const url = new URL(value);
    if (url.hostname !== 'open.spotify.com') return null;
    const id = /^\/track\/([A-Za-z0-9]{22})\/?$/.exec(url.pathname)?.[1];
    return id ? `spotify:track:${id}` : null;
  } catch {
    return null;
  }
}

export const trackIdOfUri = (uri: string): string | null => {
  const id = uri.slice('spotify:track:'.length);
  return TRACK_ID.test(id) ? id : null;
};

/** Where the page stands now: its anchored position extrapolated while it plays. */
export function pagePositionAt(
  page: { positionMs: number; timestampMs: number; paused: boolean; buffering: boolean; durationMs: number },
  now: number,
): number {
  if (page.positionMs < 0) return -1;
  const extrapolated =
    page.paused || page.buffering || page.timestampMs <= 0
      ? page.positionMs
      : page.positionMs + Math.max(0, now - page.timestampMs);
  return page.durationMs > 0 ? Math.min(extrapolated, page.durationMs) : extrapolated;
}

/**
 * Whether the page should be moved to the player's position now.
 * Divergence is measured against the expected page position
 * (local - landingLagMs): the offset the page landed with is not drift.
 */
export function shouldAlign(
  pageMs: number,
  localMs: number,
  landingLagMs: number,
  sinceLastAlignMs: number,
): boolean {
  return (
    Math.abs(localMs - pageMs - landingLagMs) > MIRROR_RULES.driftMs &&
    sinceLastAlignMs >= MIRROR_RULES.alignIntervalMs
  );
}

/** The page plays a track nobody asked for: pause it rather than follow it. */
export function wentOnByItself(
  pageUri: string | null,
  wantUri: string,
  ad: boolean,
  paused: boolean,
): boolean {
  return !ad && !paused && pageUri !== null && pageUri.startsWith('spotify:track:') && pageUri !== wantUri;
}

/** A start that never lands (shell/login/services) gives up instead of loading forever; an ad extends the wait. */
export function landWaitExpired(waitingSinceMs: number, nowMs: number, ad: boolean): boolean {
  return !ad && waitingSinceMs > 0 && nowMs - waitingSinceMs > MIRROR_RULES.landDeadlineMs;
}

/** Right track, playing, and the page device is not the inactive one. */
export function isLanded(
  pageUri: string | null,
  wantUri: string,
  paused: boolean,
  active: boolean | null,
): boolean {
  return pageUri === wantUri && !paused && active !== false;
}

// ---- The host -------------------------------------------------------------------

type FromPage = (event: { sender: Electron.WebContents; senderFrame?: Electron.WebFrameMain | null }) => boolean;

interface PageState {
  uri: string | null;
  ad: boolean;
  paused: boolean;
  buffering: boolean;
  positionMs: number;
  timestampMs: number;
  durationMs: number;
  active: boolean | null;
}

let enabled = true;
let status: SpotifyMirrorStatus = 'idle';
let lastError: string | null = null;

let win: BrowserWindow | null = null;
let pageReady = false;
let pageDeviceId: string | null = null;
let shellLoading = false;
let shellLoadStartedAtMs = 0;
let shellLoadedAtMs = 0;

let wantUri: string | null = null;
let wantPlaying = false;
let localPositionMs = 0;
let localPositionAtMs = 0;

let page: PageState | null = null;
let landed = false;
let landedAtMs = 0;
let startsForTrack = 0;
let fallbackUsed = false;
let echoUntilMs = 0;
let adSinceMs = 0;
let lastAdResumeAtMs = 0;
let adUri: string | null = null;
let adSkipTriedFor: string | null = null;
/** Spotify 429 cooldown: no start, retry or fallback reload before this. */
let rateLimitedUntilMs = 0;
let rateLimitStrikes = 0;
let drmProbeTries = 0;

let landingLagMs = 0;
let landingLagKnown = false;
let lagSampleAfterMs = 0;
let alignsForTrack = 0;
let lastAlignAtMs = 0;
let alignCandidateCount = 0;
let lastSeekTargetMs = -1;
let lastSeekAtMs = 0;
let seekRestartsTrack = false;

let drmSupported: boolean | null = null;
/** When the probe last failed; the next track (or the cooldown) earns a fresh window and a re-probe. */
let drmFailedAtMs = 0;
let spDcPresent: boolean | null = null;
let spKeyPresent: boolean | null = null;
/** The track the missing-sp_key warning was last logged for, so the 5 s tick does not repeat it. */
let spKeyWarnedFor: string | null = null;
let pageHasDevices: boolean | null = null;
let pageError: string | null = null;
let lastStartStatus: number | null = null;
let fallbackInFlight = false;

let pendingStart: ReturnType<typeof setTimeout> | null = null;
let startInFlightFor: string | null = null;
let waitingSinceMs = 0;
/** Bumped by every track/stop report so a slow sign-in check cannot resurrect a superseded track. */
let reportSeq = 0;
let landCheck: ReturnType<typeof setTimeout> | null = null;
let idleUnload: ReturnType<typeof setTimeout> | null = null;

const now = () => Date.now();
const log = (message: string) => console.log(`wavr: spotify mirror ${message}`);

function snapshot(): SpotifyMirrorSnapshot {
  const shownStatus = !enabled ? 'off' : status;
  return {
    enabled,
    status: shownStatus,
    uri: wantUri,
    landed,
    ad: page?.ad ?? false,
    lastError,
    reason: notLandedReason({
      enabled,
      status: shownStatus,
      landed,
      wantUri,
      drmSupported,
      pageError,
      hasWindow: !!win && !win.isDestroyed(),
      shellLoading,
      pageReady,
      deviceRegistered: !!pageDeviceId,
      pageHasDevices,
      ad: page?.ad ?? false,
      adPaused: page?.ad ? page.paused : false,
      pageUri: page?.uri ?? null,
      pagePaused: page ? page.paused : null,
      pageActive: page ? page.active : null,
      lastStartStatus,
      starts: startsForTrack,
      spKeyPresent,
    }),
    drmSupported,
    spDcPresent,
    spKeyPresent,
    pageReady,
    deviceRegistered: !!pageDeviceId,
    starts: startsForTrack,
    pageUri: page?.uri ?? null,
    pagePaused: page ? page.paused : null,
    pageActive: page ? page.active : null,
  };
}

function refreshStatus(): void {
  if (!enabled) return;
  if (status === 'needs-login' || status === 'error') return;
  status = wantUri === null ? 'idle' : landed && wantPlaying ? 'counting' : wantPlaying ? 'loading' : 'paused';
}

/** wavr's position extrapolated from the last renderer tick, if it is fresh. */
function localPositionNow(at: number): number | null {
  if (localPositionAtMs <= 0) return null;
  const ageMs = at - localPositionAtMs;
  if (ageMs < 0 || ageMs > 2_500) return null;
  return wantPlaying ? localPositionMs + ageMs : localPositionMs;
}

function runPageCommand(cmd: 'pause' | 'resume' | 'seek' | 'lowQuality' | 'skipAd' | 'probeDrm', positionMs?: number): void {
  if (!win || win.isDestroyed() || !pageReady) return;
  const arg = positionMs === undefined ? { cmd } : { cmd, positionMs: Math.round(positionMs) };
  void win.webContents
    .executeJavaScript(`window.__wavrPlayCount && window.__wavrPlayCount.run(${JSON.stringify(arg)})`)
    .catch(() => {});
}

/** Android's PAUSE_SCRIPT: mute every media element and press pause. */
const PAUSE_SCRIPT = `(function () {
  document.querySelectorAll('audio,video').forEach(function (m) {
    m.muted = true; m.volume = 0; try { m.pause(); } catch (e) {}
  });
  var btn = document.querySelector(
    'button[data-testid="play-button"][aria-label="Pause"], button[aria-label="Pause"]'
  );
  if (btn) btn.click();
})();`;

/**
 * Android's PLAY_SCRIPT: mute every media element and press play, retried.
 * The track page's own play button, not the now-playing bar's (that one
 * resumes whatever was queued before, and pressing it while the right
 * track already plays would pause it).
 */
const PLAY_BUTTON_SCRIPT = `(function () {
  var tries = 0;
  var attempt = function () {
    tries++;
    document.querySelectorAll('audio,video').forEach(function (m) {
      m.muted = true; m.volume = 0;
    });
    var buttons = Array.prototype.slice.call(
      document.querySelectorAll('button[data-testid="play-button"], button[aria-label="Play"], button[aria-label^="Play "]')
    );
    var btn = buttons.find(function (b) {
      return !b.closest('[data-testid="now-playing-bar"]') &&
        !/^Pause\\b/.test(b.getAttribute('aria-label') || '');
    }) || buttons.find(function (b) { return !/^Pause\\b/.test(b.getAttribute('aria-label') || ''); });
    if (btn) {
      console.info('__WAVR_PLAY_COUNT__' + JSON.stringify({ t: 'log', m: 'fallback play button pressed: ' + (btn.getAttribute('aria-label') || btn.getAttribute('data-testid') || '?') }));
      btn.click();
      return;
    }
    if (tries < 12) setTimeout(attempt, 1000);
    else console.info('__WAVR_PLAY_COUNT__' + JSON.stringify({ t: 'log', m: 'fallback found no play button on the track page' }));
  };
  attempt();
})();`;

/** Presses the now-playing bar's Play: the DOM half of resuming a paused ad when the player API refuses. */
const RESUME_SCRIPT = `(function () {
  document.querySelectorAll('audio,video').forEach(function (m) { m.muted = true; m.volume = 0; });
  var btn = document.querySelector(
    '[data-testid="now-playing-bar"] button[data-testid="play-button"][aria-label="Play"], [data-testid="now-playing-bar"] button[aria-label="Play"]'
  ) || document.querySelector('button[data-testid="play-button"][aria-label="Play"]');
  if (btn) btn.click();
})();`;

function resumePage(): void {
  runPageCommand('resume');
  if (win && !win.isDestroyed()) void win.webContents.executeJavaScript(RESUME_SCRIPT).catch(() => {});
}

function pausePage(): void {
  runPageCommand('pause');
  if (win && !win.isDestroyed()) void win.webContents.executeJavaScript(PAUSE_SCRIPT).catch(() => {});
}

function injectPageScript(): void {
  if (!win || win.isDestroyed()) return;
  if (!win.webContents.getURL().startsWith('https://open.spotify.com/')) return;
  win.webContents.setAudioMuted(true);
  void win.webContents
    .executeJavaScript(spotifyPlayMirrorPageScript(PAGE_DEVICE_NAME, true))
    .catch((error: unknown) => log(`page script inject failed (will retry on load): ${String(error)}`));
}

/**
 * Throws the hidden window and everything learned from it away. The next
 * shell load recreates it (ensureWindow), which is the recovery path for
 * a failed DRM probe or a wedged renderer: neither may disable the
 * mirror until the app restarts.
 */
function destroyMirrorWindow(why: string): void {
  const doomed = win;
  win = null;
  pageReady = false;
  pageDeviceId = null;
  pageHasDevices = null;
  page = null;
  shellLoading = false;
  shellLoadStartedAtMs = 0;
  shellLoadedAtMs = 0;
  fallbackInFlight = false;
  startInFlightFor = null;
  if (doomed && !doomed.isDestroyed()) {
    log(`destroying hidden Spotify window (${why}); a fresh one will be created on the next attempt`);
    doomed.destroy();
  }
}

/**
 * Clears a failed DRM verdict so the shell may load and probe again in a
 * fresh window. Returns false while the same track is still inside the
 * cooldown (a genuinely CDM-less build must not churn windows).
 */
function resetDrmForRetry(nextTrack: boolean): boolean {
  if (drmSupported !== false) return true;
  if (!drmRetryDue(drmFailedAtMs, now(), nextTrack)) return false;
  log(`re-probing Widevine DRM in a fresh window (${nextTrack ? 'next track' : 'cooldown over'})`);
  drmSupported = null;
  pageError = null;
  destroyMirrorWindow('DRM re-probe');
  return true;
}

function ensureWindow(): BrowserWindow {
  if (win && !win.isDestroyed()) return win;
  win = new BrowserWindow({
    width: 1024,
    height: 720,
    show: false,
    skipTaskbar: true,
    title: 'wavr',
    autoHideMenuBar: true,
    webPreferences: {
      // The app's own session: the Spotify sign-in done in the app's
      // browser windows (windows.ts) is the session this page plays under.
      session: session.defaultSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // A hidden window must not be throttled like a background tab, and
      // its media must start without a tap; it is muted instead.
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
      // Widevine CDM (castlabs Electron fork; main.ts awaits its
      // components.whenReady() before creating windows).
      plugins: true,
    },
  });
  // Inaudible first, before any page media can start: the whole
  // webContents is muted, not just the elements the page script caps.
  win.webContents.setAudioMuted(true);
  // Belt and braces with webPreferences + main.ts's switches: a never-shown
  // window is exactly what Chromium background-throttles (timers, media).
  win.webContents.setBackgroundThrottling(false);
  win.webContents.on('media-started-playing', () => win?.webContents.setAudioMuted(true));
  // Nothing in the hidden page opens windows or leaves Spotify.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    let host = '';
    try {
      host = new URL(url).hostname;
    } catch {
      event.preventDefault();
      return;
    }
    if (host !== 'open.spotify.com' && host !== 'accounts.spotify.com') event.preventDefault();
  });
  // No document-start injection in Electron: inject as the navigation
  // commits and again at dom-ready; the script is idempotent.
  win.webContents.on('did-navigate', (_event, url) => {
    if (url.startsWith('https://open.spotify.com/')) {
      shellLoading = false;
      shellLoadedAtMs = now();
      injectPageScript();
    } else if (url.startsWith('https://accounts.spotify.com/')) {
      status = 'needs-login';
      log('page went to Spotify sign-in; not signed in');
    }
  });
  win.webContents.on('dom-ready', injectPageScript);
  win.webContents.on('did-finish-load', injectPageScript);
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
    // -3 is ERR_ABORTED: a redirect/navigation superseding this load.
    if (!isMainFrame || errorCode === -3) return;
    shellLoading = false;
    pageError = `Spotify shell failed to load (${errorCode} ${errorDescription})`;
    lastError = pageError;
    log(pageError);
  });
  win.webContents.on('console-message', (...args: unknown[]) => {
    const message = consoleMessageText(args);
    if (message?.startsWith(PLAY_COUNT_CONSOLE_PREFIX)) {
      onPageMessage(message.slice(PLAY_COUNT_CONSOLE_PREFIX.length));
    }
  });
  const self = win;
  win.on('closed', () => {
    // A destroyed window's late 'closed' must not clear the fresh window
    // that replaced it (DRM re-probe destroys and recreates).
    if (win !== self) return;
    win = null;
    pageReady = false;
    pageDeviceId = null;
    shellLoading = false;
  });
  return win;
}

/**
 * Loads the Spotify shell unless a load is in flight or a just-loaded
 * shell is still registering (Android's loadShellIfNeeded). The shell is
 * /preferences, not /track/<id>: the page script reports the device id,
 * then the start command plays the track on it.
 */
function loadShellIfNeeded(reason: string): void {
  if (drmSupported === false) return; // this window cannot play; resetDrmForRetry clears it for a fresh one
  const at = now();
  const loadAgeMs = shellLoadStartedAtMs > 0 ? at - shellLoadStartedAtMs : Number.MAX_VALUE;
  const loadedAgeMs = shellLoadedAtMs > 0 ? at - shellLoadedAtMs : Number.MAX_VALUE;
  if ((shellLoading && loadAgeMs < MIRROR_RULES.shellStaleMs) || (!shellLoading && loadedAgeMs < MIRROR_RULES.shellStaleMs)) {
    if (reason === 'track') log('shell already loading/registering; waiting, not reloading');
    return;
  }
  pageReady = false;
  pageDeviceId = null;
  pageError = null;
  shellLoading = true;
  shellLoadStartedAtMs = at;
  shellLoadedAtMs = 0;
  log(`shell load requested (${reason})`);
  void ensureWindow().loadURL(SHELL_URL).catch((error: unknown) => {
    shellLoading = false;
    lastError = String(error);
    log(`shell load failed: ${lastError}`);
  });
}

/**
 * Both session cookies, presence only: values are never read into a log
 * or sent anywhere; the shared session injects them into the hidden
 * window and the token mint (extension/lib/spotify.ts) reads them there.
 * The phone sends sp_dc + sp_key together; checking sp_dc alone let a
 * half session (login window closed before sp_key landed) through to a
 * start that then failed unexplained.
 */
async function sessionCookies(): Promise<{ spDc: boolean; spKey: boolean }> {
  const [dc, key] = await Promise.all([
    session.defaultSession.cookies.get({ url: 'https://open.spotify.com/', name: 'sp_dc' }).catch(() => []),
    session.defaultSession.cookies.get({ url: 'https://open.spotify.com/', name: 'sp_key' }).catch(() => []),
  ]);
  spDcPresent = dc.length > 0;
  spKeyPresent = key.length > 0;
  return { spDc: spDcPresent, spKey: spKeyPresent };
}

function clearTimer(timer: ReturnType<typeof setTimeout> | null): null {
  if (timer) clearTimeout(timer);
  return null;
}

function queueStart(delayMs: number): void {
  pendingStart = clearTimer(pendingStart);
  if (delayMs <= 0) {
    void sendStart();
    return;
  }
  pendingStart = setTimeout(() => {
    pendingStart = null;
    if (wantUri && wantPlaying && !landed) void sendStart();
  }, delayMs);
}

function scheduleLandCheck(delayMs: number): void {
  landCheck = clearTimer(landCheck);
  landCheck = setTimeout(checkLanded, delayMs);
}

async function sendStart(): Promise<void> {
  const uri = wantUri;
  const device = pageDeviceId;
  if (!uri || !device || !wantPlaying || !pageReady) return;
  if (drmSupported === false || fallbackInFlight) return;
  const rateWaitMs = rateLimitedUntilMs - now();
  if (rateWaitMs > 0) {
    // Parked by a 429: this attempt must not count as a start, and the
    // track-page fallback must not reload into the same limit.
    log(`start held ${Math.ceil(rateWaitMs / 1000)}s by Spotify rate limit`);
    queueStart(rateWaitMs);
    scheduleLandCheck(rateWaitMs + MIRROR_RULES.landMs);
    return;
  }
  // ready + device reports (and the queued start) can all ask at once;
  // each duplicate burned one of the track's few starts.
  if (startsForTrack >= MIRROR_RULES.maxStarts && fallbackUsed) {
    giveUp(uri);
    return;
  }
  if (startInFlightFor === uri) return;
  startInFlightFor = uri;
  startsForTrack++;
  landed = false;
  landedAtMs = 0;
  landingLagKnown = false;
  lagSampleAfterMs = 0;
  alignCandidateCount = 0;
  echoUntilMs = now() + MIRROR_RULES.playEchoMs;
  runPageCommand('lowQuality');
  const positionMs = localPositionNow(now()) ?? localPositionMs;
  log(`starting ${uri} at ${Math.round(positionMs)}ms (try ${startsForTrack})`);
  scheduleLandCheck(MIRROR_RULES.landMs);
  try {
    const result = await playOnDevice(device, uri, positionMs);
    lastStartStatus = result.status;
    log(
      `start on page device: ${
        result.ok
          ? `accepted via ${result.via ?? 'web-api'} (HTTP ${result.status}, ${result.attempts} ${result.attempts === 1 ? 'attempt' : 'attempts'}, device ${result.deviceSeen ? 'listed by Spotify' : 'not listed yet'})`
          : `refused: ${startRefusalReason(result.status)} (${result.attempts} attempts, device ${result.deviceSeen ? 'listed by Spotify' : 'never listed'})`
      }`,
    );
    if (result.ok) rateLimitStrikes = 0;
    if (!result.ok && result.status === 429 && wantUri === uri && wantPlaying && !landed) {
      rateLimitStrikes++;
      const waitMs = rateLimitWaitMs(result.retryAfterMs, rateLimitStrikes);
      rateLimitedUntilMs = now() + waitMs;
      // Keep the start counted: decrementing it read as starts=0 in the
      // log and made the fallback gate unreachable in a 429 loop.
      if (rateLimitFallsBack(fallbackUsed)) {
        // The limit is on the Web API play command; the page's own play
        // button is a different route (Android's fallback) and does not
        // wait it out. Parking here left the mirror paused/not landed
        // for a full minute of the song (2026-12-23 log).
        lastError = `${startRefusalReason(429)}; pressing play in the page instead`;
        log(`rate limited; falling back to the track page play button now (strike ${rateLimitStrikes})`);
        fallbackStart(uri);
      } else {
        lastError = `${startRefusalReason(429)}; retrying in ${Math.ceil(waitMs / 1000)}s`;
        log(`rate limited; next start in ${Math.ceil(waitMs / 1000)}s (strike ${rateLimitStrikes})`);
        queueStart(waitMs);
        scheduleLandCheck(waitMs + MIRROR_RULES.landMs);
      }
    } else if (!result.ok && wantUri === uri && wantPlaying && !landed) {
      lastError = startRefusalReason(result.status);
      // A refused start is retried soon; the land check's later retries
      // and the track-page fallback cover a device Spotify does not know
      // yet (404) and an account it will not remote-control (403).
      scheduleLandCheck(MIRROR_RULES.refusedRetryMs);
    }
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
    log(`start failed: ${lastError}`);
    if (wantUri === uri && wantPlaying && !landed) scheduleLandCheck(MIRROR_RULES.refusedRetryMs);
  } finally {
    if (startInFlightFor === uri) startInFlightFor = null;
  }
}

function giveUp(uri: string): void {
  const reason = snapshot().reason ?? 'The Spotify page would not start this track';
  log(`gave up on ${uri} after ${startsForTrack} starts: ${reason}; plays in wavr only`);
  lastError = reason;
  status = 'error';
  fallbackInFlight = false;
  pausePage();
}

/**
 * The fallback start: open the track page in the hidden window and press
 * its play button (Android's PLAY_SCRIPT). Costs a shell reload and a new
 * device registration, so it runs once per track, only after the play
 * command has not landed.
 */
function fallbackStart(uri: string): void {
  const trackId = trackIdOfUri(uri);
  if (!trackId || !win || win.isDestroyed() || drmSupported === false) return;
  fallbackUsed = true;
  // Until the play button is pressed, the ready/device reports this load
  // produces must not fire a Web API start over the fallback.
  fallbackInFlight = true;
  pageReady = false;
  pageDeviceId = null;
  shellLoading = true;
  shellLoadStartedAtMs = now();
  shellLoadedAtMs = 0;
  echoUntilMs = now() + MIRROR_RULES.playEchoMs;
  log(`falling back to the track page for ${uri}`);
  void win
    .loadURL(`https://open.spotify.com/track/${trackId}`)
    .then(() => {
      if (wantUri !== uri || !wantPlaying || !win || win.isDestroyed()) return;
      injectPageScript();
      return win.webContents.executeJavaScript(PLAY_BUTTON_SCRIPT);
    })
    .catch((error: unknown) => log(`track page fallback failed: ${String(error)}`))
    .finally(() => {
      fallbackInFlight = false;
    });
  scheduleLandCheck(MIRROR_RULES.landMs);
}

function checkLanded(): void {
  landCheck = null;
  const uri = wantUri;
  if (!uri || landed || !wantPlaying) return;
  if (drmSupported === false) {
    giveUp(uri);
    return;
  }
  if (landWaitExpired(waitingSinceMs, now(), page?.ad ?? false)) {
    // The deadline outranks a rate-limit park: re-parking past it left
    // the wrong track paused in the page for the whole song.
    if (rateLimitFallsBack(fallbackUsed) && rateLimitStrikes >= 1) {
      fallbackStart(uri);
      return;
    }
    giveUp(uri);
    return;
  }
  const rateWaitMs = rateLimitedUntilMs - now();
  if (rateWaitMs > 0) {
    if (rateLimitFallsBack(fallbackUsed) && (startsForTrack >= 1 || rateLimitStrikes >= 1)) {
      log('rate-limit cooldown would park the mirror; falling back to the track page instead');
      fallbackStart(uri);
      return;
    }
    scheduleLandCheck(rateWaitMs + 250);
    return;
  }
  if (page?.ad && adSinceMs > 0) {
    if (now() - adSinceMs < MIRROR_RULES.adWaitMs) {
      // Poll tighter than the land deadline while an ad runs: its end is
      // what the next start waits on, and a paused ad needs its resume.
      if (page.paused) resumePage();
      scheduleLandCheck(3_000);
      return;
    }
    // An ad outliving the wait is stuck (paused, or a long pod): try to
    // skip it once more and keep waiting rather than reloading into a
    // fresh ad through the fallback.
    log(`ad still on the page after ${Math.round(MIRROR_RULES.adWaitMs / 1000)}s; trying to skip it and waiting on`);
    runPageCommand('skipAd');
    resumePage();
    adSinceMs = now();
    scheduleLandCheck(3_000);
    return;
  }
  if (drmSupported === null && (!pageReady || !pageDeviceId) && shellLoadedAtMs > 0 && now() - shellLoadedAtMs > MIRROR_RULES.drmProbeWaitMs) {
    // Page loaded, DRM verdict never arrived (injection missed, or the
    // EME promise hung): re-inject and re-probe instead of sitting at
    // "drm unknown" until the land deadline. Two silent probes rebuild
    // the window once; after that the ordinary land path decides.
    drmProbeTries++;
    log(`no DRM verdict ${Math.round((now() - shellLoadedAtMs) / 1000)}s after shell load; re-probing (try ${drmProbeTries})`);
    if (drmProbeTries >= 3) {
      drmProbeTries = 0;
      destroyMirrorWindow('no DRM verdict');
      loadShellIfNeeded('drm re-probe');
    } else {
      injectPageScript();
      runPageCommand('probeDrm');
      if (win && !win.isDestroyed()) {
        void win.webContents
          .executeJavaScript('window.__wavrPlayCount && window.__wavrPlayCount.run({cmd:"probeDrm"})')
          .catch(() => {});
      }
    }
    scheduleLandCheck(MIRROR_RULES.drmProbeWaitMs);
    return;
  }
  if (landWaitExpired(waitingSinceMs, now(), page?.ad ?? false)) {
    // Shell never registered, login page, services never found: say so
    // (status error) instead of "loading" for the rest of the song.
    giveUp(uri);
    return;
  }
  if (!fallbackUsed && startsForTrack >= 1 && (startsForTrack >= 2 || lastStartStatus === 401 || lastStartStatus === 403)) {
    // The play command was refused outright (401/403: retrying the Web
    // API cannot help) or retried once and still never landed: press
    // play in the page itself before giving the track up. A merely slow
    // or transiently refused first start gets one more Web API try
    // below instead of costing a shell reload straight away.
    log(`falling back after ${startsForTrack} Web API starts (last status ${lastStartStatus ?? 'none'})`);
    fallbackStart(uri);
    return;
  }
  if (startsForTrack < MIRROR_RULES.maxStarts && pageReady && pageDeviceId) {
    log(`${uri} did not land; retrying`);
    void sendStart();
    // sendStart reschedules this itself when it really starts; if it
    // no-ops (a start already in flight) the deadline still needs a check.
    scheduleLandCheck(MIRROR_RULES.landMs);
    return;
  }
  if (!pageReady || !pageDeviceId) {
    // Still registering (or the fallback page is): wait on the page's
    // ready/device report, which starts the track, and check again.
    scheduleLandCheck(MIRROR_RULES.landMs);
    return;
  }
  giveUp(uri);
}

function onPageReady(hasDevices: boolean | null): void {
  pageReady = true;
  if (hasDevices !== null) pageHasDevices = hasDevices;
  runPageCommand('lowQuality');
  if (wantUri && wantPlaying && !landed && !fallbackInFlight) void sendStart();
}

function onPageDrm(supported: boolean, detail: string): void {
  const changed = drmSupported !== supported;
  drmSupported = supported;
  drmProbeTries = 0;
  if (supported) {
    drmFailedAtMs = 0;
    if (changed) log('page reports Widevine DRM available');
    return;
  }
  drmFailedAtMs = now();
  log(
    `page reports no Widevine DRM${detail ? ` (${detail})` : ''}: protected playback impossible in this window; ` +
      'destroying it and re-probing with a fresh window on the next track',
  );
  lastError = NO_WIDEVINE_REASON;
  pendingStart = clearTimer(pendingStart);
  landCheck = clearTimer(landCheck);
  if (wantUri && wantPlaying && !landed) status = 'error';
  // Destroy, do not just remember: a wedged renderer/CDM registration is
  // exactly what a fresh window clears, and keeping this one meant every
  // later track failed fast on a stale verdict until the app restarted.
  destroyMirrorWindow('no Widevine DRM');
}

function onPageDevice(id: string): void {
  if (!id || id === pageDeviceId) return;
  pageDeviceId = id;
  log(`page device ${id.slice(0, 8)}`);
  if (wantUri && wantPlaying && !landed && pageReady && !fallbackInFlight) void sendStart();
}

function sampleLandingLag(at: number): void {
  if (!page) return;
  const pageMs = pagePositionAt(page, at);
  const localMs = localPositionNow(at);
  if (pageMs < 0 || localMs === null) return;
  landingLagMs = Math.max(-15_000, Math.min(45_000, localMs - pageMs));
  landingLagKnown = true;
  log(`landing lag ${Math.round(landingLagMs)}ms; leaving page to play through`);
}

function onPageState(state: PageState): void {
  const wasAd = page?.ad ?? false;
  page = state;
  const uri = wantUri;
  if (!uri) return;
  const at = now();
  if (isLanded(state.uri, uri, state.paused, state.active)) {
    if (!landed) {
      landedAtMs = at;
      log(`landed on ${uri}`);
    }
    landed = true;
    fallbackInFlight = false;
    waitingSinceMs = 0;
    rateLimitStrikes = 0;
    landCheck = clearTimer(landCheck);
    status = wantPlaying ? 'counting' : 'paused';
    // The start landed after wavr paused: do not count a paused listen.
    if (!wantPlaying) pausePage();
    lastError = null;
    if (!landingLagKnown && !state.buffering && at >= lagSampleAfterMs) sampleLandingLag(at);
  }
  // Page rules (Android's applyPageRules), never alignment: that is
  // decided on the renderer's tick, not on anchored page reports.
  if (state.ad) {
    if (adSinceMs === 0 || adUri !== state.uri) {
      if (adSinceMs === 0) log(`ad on the page before ${uri} (${state.paused ? 'paused' : 'playing'}); skipping/waiting it out`);
      adSinceMs = adSinceMs === 0 ? at : adSinceMs;
      adUri = state.uri;
      landed = false;
      landedAtMs = 0;
      // The land check is what notices a stuck ad; an ad arriving after a
      // landed track had cleared it, so re-arm it here.
      scheduleLandCheck(3_000);
      // One skip attempt per ad, shortly after it appears: a skippable ad
      // goes straight to the queued track; an unskippable one refuses and
      // plays out muted at the page script's ad rate. A paused ad is
      // resumed first, or the skip has nothing to skip from.
      if (wantPlaying && adSkipTriedFor !== state.uri) {
        adSkipTriedFor = state.uri;
        if (state.paused) resumePage();
        setTimeout(() => {
          if (wantUri === uri && wantPlaying && page?.ad && page.uri === state.uri) {
            log('trying to skip the ad on the page');
            runPageCommand('skipAd');
          }
        }, 1_500);
      }
    }
    // No echo gate here: the echo window exists to ignore the previous
    // track's state, and a paused ad inside it used to sit paused for the
    // whole window (then some) with the song never following.
    if (state.paused && wantPlaying && at - lastAdResumeAtMs >= MIRROR_RULES.adResumeGapMs) {
      lastAdResumeAtMs = at;
      log('resuming a paused ad on the page so the song can follow');
      resumePage();
    }
    return;
  }
  if (wasAd || adSinceMs !== 0) {
    // The ad is over. Spotify may start the queued track itself; give it
    // a short grace, then send the start if it has not landed (it often
    // lands paused, or on nothing). The ad consumed the earlier start, so
    // the track gets a fresh set rather than giving up on the ad's count.
    log(`ad over on the page; ${landed ? 'track is playing' : 'playing the track now'}`);
    adSinceMs = 0;
    adUri = null;
    adSkipTriedFor = null;
    if (wantPlaying && !landed) {
      startsForTrack = 0;
      waitingSinceMs = at;
      if (state.uri === uri && state.paused) resumePage();
      queueStart(MIRROR_RULES.adEndGraceMs);
      scheduleLandCheck(MIRROR_RULES.adEndGraceMs + MIRROR_RULES.landMs);
    }
  }
  if (at < echoUntilMs) return;
  if (wentOnByItself(state.uri, uri, state.ad, state.paused)) {
    log(`page went on by itself to ${state.uri}; pausing it`);
    landed = false;
    landedAtMs = 0;
    pausePage();
  }
}

function onPageMessage(text: string): void {
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return;
  }
  switch (message.t) {
    case 'ready':
      onPageReady(typeof message.devices === 'boolean' ? message.devices : null);
      break;
    case 'drm':
      if (typeof message.ok === 'boolean') {
        onPageDrm(message.ok, typeof message.error === 'string' ? message.error.slice(0, 160) : '');
      }
      break;
    case 'device':
      if (typeof message.id === 'string') onPageDevice(message.id);
      break;
    case 'state':
      onPageState({
        uri: typeof message.uri === 'string' ? message.uri : null,
        ad: message.ad === true,
        paused: message.paused !== false,
        buffering: message.buffering === true,
        positionMs: typeof message.positionMs === 'number' ? message.positionMs : -1,
        timestampMs: typeof message.timestamp === 'number' ? message.timestamp : now(),
        durationMs: typeof message.durationMs === 'number' ? message.durationMs : 0,
        active: typeof message.active === 'boolean' ? message.active : null,
      });
      break;
    case 'log':
      log(`page: ${String(message.m ?? '').slice(0, 300)}`);
      break;
    case 'error':
      pageError = `Spotify page: ${String(message.m ?? 'unknown error').slice(0, 300)}`;
      log(`page: ${pageError}`);
      break;
    default:
      break;
  }
}

function seekPage(positionMs: number): void {
  lastSeekTargetMs = positionMs;
  lastSeekAtMs = now();
  echoUntilMs = lastSeekAtMs + MIRROR_RULES.echoMs;
  landingLagKnown = false;
  lagSampleAfterMs = echoUntilMs;
  runPageCommand('seek', positionMs);
}

/** Alignment on the renderer's tick (Android's maybeAlign, simplified). */
function maybeAlign(): void {
  if (!wantUri || !landed || !wantPlaying || !page) return;
  if (page.paused || page.buffering || page.ad || page.active === false) return;
  if (page.uri !== wantUri) return;
  const at = now();
  if (at < echoUntilMs) return;
  if (landedAtMs > 0 && at - landedAtMs < MIRROR_RULES.landSettleMs) return;
  const pageMs = pagePositionAt(page, at);
  if (pageMs < 0) return;
  if (lastSeekTargetMs > 5_000 && pageMs < 3_000 && localPositionMs > lastSeekTargetMs && at - lastSeekAtMs > MIRROR_RULES.echoMs) {
    if (!seekRestartsTrack) {
      seekRestartsTrack = true;
      log('seek restarted the page track; leaving it to play through so the listen counts');
    }
    return;
  }
  if (seekRestartsTrack || alignsForTrack >= MIRROR_RULES.maxAligns || !landingLagKnown) return;
  const localMs = localPositionNow(at);
  if (localMs === null) return;
  const sinceAlign = lastAlignAtMs === 0 ? Number.MAX_VALUE : at - lastAlignAtMs;
  if (!shouldAlign(pageMs, localMs, landingLagMs, sinceAlign)) {
    alignCandidateCount = 0;
    return;
  }
  // A second consecutive diverged tick before seeking: one stale anchor
  // must not restart a page that is counting.
  alignCandidateCount++;
  if (alignCandidateCount < 2) return;
  alignCandidateCount = 0;
  alignsForTrack++;
  lastAlignAtMs = at;
  log(`realigning ${wantUri}: page=${Math.round(pageMs)}ms local=${Math.round(localMs)}ms`);
  seekPage(localMs);
}

function applyPlayState(): void {
  if (!enabled) {
    stopMirror();
    return;
  }
  echoUntilMs = now() + MIRROR_RULES.echoMs;
  alignCandidateCount = 0;
  if (wantPlaying) {
    if (drmSupported === false && !landed && !resetDrmForRetry(false)) {
      // Still inside the re-probe cooldown: this track stays given up,
      // the next one gets a fresh window (mirrorTrack resets there).
      status = 'error';
      lastError = NO_WIDEVINE_REASON;
    } else if (!landed) {
      if (waitingSinceMs === 0) waitingSinceMs = now();
      // A deliberate resume after a give-up gets a fresh set of starts.
      if (startsForTrack >= MIRROR_RULES.maxStarts || status === 'error') {
        startsForTrack = 0;
        fallbackUsed = false;
        waitingSinceMs = now();
        if (status === 'error') status = 'loading';
      }
      if (pageReady && pageDeviceId) void sendStart();
      else if (wantUri) {
        loadShellIfNeeded('resume');
        scheduleLandCheck(MIRROR_RULES.landMs);
      }
    } else {
      const target = localPositionNow(now());
      if (page?.active !== false && target !== null) seekPage(target);
      runPageCommand('resume');
    }
  } else {
    runPageCommand('pause');
  }
  refreshStatus();
}

/** The track now current in wavr, from the renderer. Null stops the mirror. */
export async function mirrorTrack(track: SpotifyMirrorTrack): Promise<SpotifyMirrorSnapshot> {
  const seq = ++reportSeq;
  const uri = parseSpotifyTrackUri(track.uri);
  if (!enabled || !uri) {
    if (wantUri) stopMirror();
    else if (!enabled) status = 'off';
    return snapshot();
  }
  const cookies = await sessionCookies();
  if (seq !== reportSeq) return snapshot();
  if (!cookies.spDc) {
    if (status !== 'needs-login') log('skipped: not signed in to Spotify (no sp_dc cookie)');
    status = 'needs-login';
    if (wantUri) stopMirror();
    status = 'needs-login';
    return snapshot();
  }
  if (!cookies.spKey && spKeyWarnedFor !== uri) {
    spKeyWarnedFor = uri;
    log(
      'sp_dc present but sp_key missing: half a Spotify session (the phone sends both). ' +
        'The shell load may set sp_key; if it stays missing, sign in to Spotify again.',
    );
  }
  if (cookies.spKey) spKeyWarnedFor = null;
  // needs-login/error clear on a new track below, not on every tick:
  // clearing here turned a give-up back into "loading" and reloaded the
  // shell every 5s for the rest of the song.
  idleUnload = clearTimer(idleUnload);
  const wasPlaying = wantPlaying;
  localPositionMs = Math.max(0, track.positionMs || 0);
  localPositionAtMs = now();
  wantPlaying = track.playing;

  // A given-up track (status error, window destroyed by the DRM path) is
  // still the same track: its ticks must not fall into the new-track
  // reset below, which would re-probe DRM every 5 s.
  if (uri === wantUri && ((win && !win.isDestroyed()) || status === 'error')) {
    // The renderer's tick: position stays fresh for alignment, a page
    // that became ready after the song started starts now, and
    // pause/resume only on a real transition.
    if (track.playing !== wasPlaying) {
      applyPlayState();
    } else if (track.playing && !landed && startsForTrack === 0 && status !== 'error' && pageReady && pageDeviceId) {
      void sendStart();
    } else if (track.playing && !landed && startsForTrack === 0 && status !== 'error') {
      loadShellIfNeeded('tick');
    } else if (track.playing) {
      maybeAlign();
    }
    refreshStatus();
    return snapshot();
  }

  // A new track: reset the per-track guards, and ignore the page's
  // answers about the previous one while the start is on its way.
  startsForTrack = 0;
  alignsForTrack = 0;
  fallbackUsed = false;
  fallbackInFlight = false;
  lastStartStatus = null;
  seekRestartsTrack = false;
  lastSeekTargetMs = -1;
  landed = false;
  landedAtMs = 0;
  landingLagKnown = false;
  lagSampleAfterMs = 0;
  alignCandidateCount = 0;
  adSinceMs = 0;
  adUri = null;
  adSkipTriedFor = null;
  drmProbeTries = 0;
  echoUntilMs = now() + MIRROR_RULES.playEchoMs;
  pendingStart = clearTimer(pendingStart);
  landCheck = clearTimer(landCheck);
  wantUri = uri;
  waitingSinceMs = wantPlaying ? now() : 0;
  lastError = null;
  status = wantPlaying ? 'loading' : 'paused';
  log(`track synced: ${uri} at ${Math.round(localPositionMs)}ms (muted web player)`);
  // A new track always earns a DRM re-probe in a fresh window: one failed
  // probe must not disable the mirror until the app restarts.
  resetDrmForRetry(true);
  if (!wantPlaying) {
    pausePage();
    return snapshot();
  }
  if (pageDeviceId && pageReady) {
    // With sp_key missing, give the shell a moment to set it before the
    // token mint reads the cookies (playOnDevice reads them fresh).
    queueStart(spKeyPresent === false ? MIRROR_RULES.spKeyWaitMs : MIRROR_RULES.startDelayMs);
    if (spKeyPresent === false) loadShellIfNeeded('sp_key missing');
  }
  else {
    loadShellIfNeeded('track');
    // If the shell never registers, this is what eventually gives up.
    scheduleLandCheck(MIRROR_RULES.landMs);
  }
  return snapshot();
}

export function mirrorPlayState(playing: boolean, positionMs: number): SpotifyMirrorSnapshot {
  localPositionMs = Math.max(0, positionMs || 0);
  localPositionAtMs = now();
  if (playing === wantPlaying) {
    if (playing) maybeAlign();
    return snapshot();
  }
  wantPlaying = playing;
  if (wantUri) applyPlayState();
  return snapshot();
}

export function mirrorSeek(positionMs: number): SpotifyMirrorSnapshot {
  localPositionMs = Math.max(0, positionMs || 0);
  localPositionAtMs = now();
  // Only a landed page is seeked; before that the position is what the
  // start command asks for. A user seek is deliberate, so it is not
  // subject to the alignment caps, but the restart guard still learns
  // from it through seekPage's bookkeeping.
  if (wantUri && landed) seekPage(localPositionMs);
  return snapshot();
}

export function stopMirror(): SpotifyMirrorSnapshot {
  reportSeq++;
  waitingSinceMs = 0;
  wantUri = null;
  wantPlaying = false;
  landed = false;
  landedAtMs = 0;
  startsForTrack = 0;
  fallbackUsed = false;
  fallbackInFlight = false;
  alignsForTrack = 0;
  seekRestartsTrack = false;
  pendingStart = clearTimer(pendingStart);
  landCheck = clearTimer(landCheck);
  status = enabled ? 'idle' : 'off';
  // Pause, keep the page and its device: blanking here would force a
  // full shell reload and registration race on the next track. The page
  // is only unloaded after a long idle.
  pausePage();
  idleUnload = clearTimer(idleUnload);
  idleUnload = setTimeout(() => {
    idleUnload = null;
    if (wantUri === null && win && !win.isDestroyed()) {
      pageReady = false;
      pageDeviceId = null;
      shellLoading = false;
      shellLoadStartedAtMs = 0;
      shellLoadedAtMs = 0;
      void win.loadURL('about:blank').catch(() => {});
    }
  }, MIRROR_RULES.idleUnloadMs);
  return snapshot();
}

export function setMirrorEnabled(on: boolean): SpotifyMirrorSnapshot {
  enabled = on;
  configSet({ [CONFIG_KEY]: on });
  if (!on) stopMirror();
  else {
    if (status === 'off') status = 'idle';
    if (wantUri && wantPlaying && !landed) applyPlayState();
  }
  return snapshot();
}

export function disposeSpotifyPlayMirror(): void {
  pendingStart = clearTimer(pendingStart);
  landCheck = clearTimer(landCheck);
  idleUnload = clearTimer(idleUnload);
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
}

const numberOr = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** Registers the renderer's door to the mirror (preload.ts). Call once, after app ready. */
export function serveSpotifyPlayMirror(fromPage: FromPage): void {
  enabled = configGet()[CONFIG_KEY] !== false;
  status = enabled ? 'idle' : 'off';
  ipcMain.on('wavr-spotify-mirror:track', (event, track: unknown) => {
    if (!fromPage(event)) return;
    if (!track || typeof track !== 'object') {
      stopMirror();
      return;
    }
    const t = track as Record<string, unknown>;
    void mirrorTrack({
      uri: typeof t.uri === 'string' ? t.uri : null,
      playing: t.playing === true,
      positionMs: numberOr(t.positionMs),
    });
  });
  ipcMain.on('wavr-spotify-mirror:play-state', (event, state: unknown) => {
    if (!fromPage(event) || !state || typeof state !== 'object') return;
    const s = state as Record<string, unknown>;
    mirrorPlayState(s.playing === true, numberOr(s.positionMs));
  });
  ipcMain.on('wavr-spotify-mirror:seek', (event, state: unknown) => {
    if (!fromPage(event) || !state || typeof state !== 'object') return;
    mirrorSeek(numberOr((state as Record<string, unknown>).positionMs));
  });
  ipcMain.on('wavr-spotify-mirror:stop', (event) => {
    if (fromPage(event)) stopMirror();
  });
  ipcMain.handle('wavr-spotify-mirror:state', (event) => (fromPage(event) ? snapshot() : null));
  ipcMain.handle('wavr-spotify-mirror:set-enabled', (event, on: unknown) =>
    fromPage(event) && typeof on === 'boolean' ? setMirrorEnabled(on) : null,
  );
}

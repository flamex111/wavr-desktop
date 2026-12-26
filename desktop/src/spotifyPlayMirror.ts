import { BrowserWindow, ipcMain, session } from 'electron';
import { playOnDevice } from '../../extension/lib/spotify';
import { configGet, configSet } from './configStore';
import {
  catchupOnGiveUp,
  catchupOnIdle,
  catchupOnLocal,
  catchupOnPageState,
  catchupOnStop,
  catchupRemove,
  catchupRemoveAll,
  catchupSetMetered,
  catchupSnapshot,
  catchUpNow,
  initCatchup,
  leaveOutAds,
  setCatchupEnabled,
  setCatchupMobileData,
  setLeaveOutAds,
} from './spotifyCatchup';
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
 *    spclient refusal falls back to the Web API play command. A refused
 *    start is tried again soon (Spotishit's PlayCountMirror.sendStart /
 *    checkLanded: refused retry 2 s, a 429's Retry-After clamped to
 *    1-8 s, land check 9 s, at most 3 starts, then the track plays in
 *    wavr only and Catchup keeps it). There is deliberately no
 *    rate-limit park and no track-page play-button fallback gate: both
 *    were desktop inventions that could leave starts=0 with the page
 *    ready and its device registered (2026-12-24 tester log), a state
 *    Spotishit's queueStart/startQueued path cannot sit in. Pause,
 *    resume and seek after landing go through the page player.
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
 * It defaults on (as on Android; an unset switch is migrated to on, an
 * explicit off is kept), only runs signed in to Spotify and only for
 * tracks with a Spotify id. The Discord card choice is NOT a counting
 * switch: choosing the wavr card never stands this page down, so the
 * real Spotify card may show beside it while counting plays. Only the
 * explicit Spotify Background Player switch stops counting (and takes
 * the Web Player device out of Connect). While enabled and signed in
 * the shell is loaded before the first track and kept registered, so
 * the device appears in Spotify Connect as Web Player (Chrome); while
 * wavr plays, a competing device taking the active slot is reclaimed
 * by starting the track on this page again (10 s apart, no yield for
 * good), because that play command is the transfer back.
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
  refusedRetryMs: 2_000,
  adWaitMs: 120_000,
  adResumeGapMs: 2_000,
  /** Grace after an ad ends for Spotify to start the queued track itself before wavr re-sends the start. */
  adEndGraceMs: 600,
  /** A shell that has loaded but never reported a DRM verdict is re-probed, then rebuilt. */
  drmProbeWaitMs: 6_000,
  shellStaleMs: 20_000,
  landDeadlineMs: 60_000,
  /** A failed DRM probe may be retried (fresh window) after this long, and always on the next track. */
  drmRetryCooldownMs: 30_000,
  /** Start delay when sp_key is missing: gives the shell load a chance to set it first. */
  /** Spotishit IDLE_PAGE_MS: a landed page that is no longer the active device is started again. */
  idlePageMs: 5_000,
  /** Spotishit STOPPED_MS / STOPPED_GAP_MS: a landed page that paused by itself is resumed. */
  stoppedMs: 2_500,
  stoppedGapMs: 15_000,
  /** Spotishit STALL_MS: a landed page buffering this long is started again. */
  stallMs: 12_000,
  /** Takeover reclaims are at least this far apart, but never capped per track: while wavr plays the Web Player stays the active device. */
  reassertGapMs: 10_000,
  /** Page forced heartbeat is ~10 s; no state for this long = the page (or its bridge) is not reporting. */
  pageStaleMs: 25_000,
  /** Stale this long while wanted playing: rebuild the hidden window instead of trusting last-known state. */
  pageStaleRebuildMs: 35_000,
  /** Main-process watchdog cadence, independent of the renderer tick and page reports. */
  watchdogMs: 5_000,
  /** Cap for escalating 429 waits (8/16/32/60 s), however long Spotify asks for. */
  rateLimitMaxWaitMs: 60_000,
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
 * Spotishit's refused-start retry: 2 s, or a 429's Retry-After clamped to
 * 1-8 s (PlayCountMirror: `retryAfterMs.coerceIn(1_000, 8_000)` else
 * REFUSED_RETRY_MS). The start is never parked for a full rate-limit
 * window and never diverted into a page reload; the land check simply
 * sends it again, up to MIRROR_RULES.maxStarts.
 */
export function refusedRetryMs(retryAfterMs: number | undefined): number {
  if (retryAfterMs !== undefined && retryAfterMs > 0) {
    return Math.min(8_000, Math.max(1_000, retryAfterMs));
  }
  return MIRROR_RULES.refusedRetryMs;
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
  title?: string;
  artist?: string;
  durationMs?: number;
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

/**
 * Spotishit PlayCountRules.mayControl: the page player's controls act on
 * the account's active device, so pause/resume/seek may only be sent
 * while the page is not known to be inactive. Desktop has no
 * playsElsewhere signal (no Connect device of its own), so the page's
 * own active reading is the guard; the page script re-reads it fresh
 * before running the command.
 */
export function mayControl(pageActive: boolean | null): boolean {
  return pageActive !== false;
}

/**
 * Takeover reclaim pacing: a competing device must not keep the active
 * slot while wavr plays, so reclaims are never capped per track (the
 * old 3-per-track budget yielded the slot for up to a minute, and the
 * Spotify card/counting went with it). The gap only stops a thrash
 * loop against a device that keeps stealing; the account-global 429
 * gate in queueStart still holds every start inside a rate-limit
 * window. Returns the new count, or null when this attempt must wait
 * for the gap (the tick/watchdog retries then).
 */
export function reassertBudget(
  count: number,
  lastAtMs: number,
  nowMs: number,
): number | null {
  if (lastAtMs > 0 && nowMs - lastAtMs < MIRROR_RULES.reassertGapMs) return null;
  return count + 1;
}

/** Default-on migration rule: unset means on; only an explicit false is off. */
export function mirrorEnabledFromConfig(value: unknown): boolean {
  return value !== false;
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

/**
 * The page has stopped reporting: last state receipt is older than
 * pageStaleMs (two missed forced heartbeats + margin). No state ever
 * (lastAtMs 0) is not stale — shell-load handling owns that case, and
 * landed can only be true after a state arrived.
 */
export function pageStateStale(lastAtMs: number, nowMs: number): boolean {
  return lastAtMs > 0 && nowMs - lastAtMs > MIRROR_RULES.pageStaleMs;
}

/**
 * 429 wait with escalation on top of Spotishit's refusedRetryMs clamp
 * (which stays unchanged): consecutive 429s double the clamped base —
 * 8/16/32 s for a long Retry-After — capped at rateLimitMaxWaitMs, so a
 * 60 s limit is waited out instead of eating a fresh 429 every 8 s
 * until the track gives up.
 */
export function rateLimitRetryMs(retryAfterMs: number | undefined, consecutive429: number): number {
  const base = refusedRetryMs(retryAfterMs);
  const doublings = Math.max(0, consecutive429 - 1);
  return Math.min(MIRROR_RULES.rateLimitMaxWaitMs, base * 2 ** doublings);
}

/**
 * A yielded slot is due a retry whenever the page is not landed on the
 * wanted track — went-on (stray song active), stall (buffering) and
 * paused included, not only known-inactive. The re-assert gap still
 * decides when the retry may actually fire.
 */
export function yieldedRetryDue(
  page: { uri: string | null; paused: boolean; active: boolean | null },
  wantUri: string,
): boolean {
  return !isLanded(page.uri, wantUri, page.paused, page.active);
}

/**
 * Discord's own "Listening to Spotify" card is up: the page is really
 * playing wavr's track as the active device. This is a fact about the
 * active device, not a card preference: choosing the wavr card does
 * not take it down (counting keeps playing), so main.ts only uses this
 * to suppress the wavr card when the Spotify card is the chosen one.
 * Buffering keeps it true — Discord keeps the card through a stall —
 * but a stale page report does not: last-known playing is not a card.
 */
export function isSpotifyCardActive(state: {
  enabled: boolean;
  landed: boolean;
  wantPlaying: boolean;
  wantUri: string | null;
  pageUri: string | null;
  pagePaused: boolean | null;
  pageAd: boolean;
  pageActive: boolean | null;
  pageStale: boolean;
}): boolean {
  return (
    state.enabled &&
    state.landed &&
    state.wantPlaying &&
    state.wantUri !== null &&
    state.pageUri === state.wantUri &&
    state.pagePaused === false &&
    !state.pageAd &&
    state.pageActive !== false &&
    !state.pageStale
  );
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
/** 429 refusals seen (diagnostic count only; never gates a retry, never reset per track). */
let refused429ForTrack = 0;
/** Consecutive 429s, account-global: escalates the wait, cleared only by a landed/successful start. */
let consecutive429 = 0;
/** No play command before this time (account-global 429 gate, across tracks/resume/ad-end). */
let rateLimitUntilMs = 0;
/** When the host last received a page state report (receipt time, not the player's anchor). */
let lastPageStateAtMs = 0;
/** lastPageStateAtMs value a stale 'state' request was already sent for, so it is asked once per stale episode. */
let staleStateRequestedForMs = 0;
/** Last stale-page window rebuild, so rebuilds happen at most once a minute. */
let lastStaleRebuildAtMs = 0;
/** Spotishit's startQueued: a start is already on its way, ticks must not queue another. */
let startQueued = false;
let echoUntilMs = 0;
let adSinceMs = 0;
let lastAdResumeAtMs = 0;
let adUri: string | null = null;
let adSkipTriedFor: string | null = null;
/** Skip attempts for the current ad: the skip control often only arms seconds in. */
let adSkipTries = 0;
let drmProbeTries = 0;

let landingLagMs = 0;
let landingLagKnown = false;
let lagSampleAfterMs = 0;
let alignsForTrack = 0;
let lastAlignAtMs = 0;
let alignCandidateCount = 0;
let lastSeekTargetMs = -1;
let lastReassertAtMs = 0;
let reassertsForTrack = 0;
/** Since when the landed page has not been the active device, or 0 (Spotishit idleSince). */
let idleSinceMs = 0;
/** Since when the page has been buffering its song, or 0 (Spotishit pageLoadingSince). */
let pageLoadingSinceMs = 0;
let lastStoppedResumeAtMs = 0;
/** Waiting out the re-assert gap after a takeover (maybeRecover retries then). */
let yieldedForTrack = false;
let stoppedTimer: ReturnType<typeof setTimeout> | null = null;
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

let pendingStart: ReturnType<typeof setTimeout> | null = null;
let startInFlightFor: string | null = null;
let waitingSinceMs = 0;
/** Bumped by every track/stop report so a slow sign-in check cannot resurrect a superseded track. */
let reportSeq = 0;
let landCheck: ReturnType<typeof setTimeout> | null = null;
let watchdog: ReturnType<typeof setInterval> | null = null;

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
  // Counting only while the page is actually the active player playing:
  // landed alone stayed "counting" after a takeover/paused page, so the
  // snapshot claimed a card Spotify was not showing.
  const pagePlaying =
    landed && page !== null && !page.paused && !page.ad && page.active !== false &&
    !pageStateStale(lastPageStateAtMs, now());
  status = wantUri === null ? 'idle' : pagePlaying && wantPlaying ? 'counting' : wantPlaying ? 'loading' : 'paused';
}

/** wavr's position extrapolated from the last renderer tick, if it is fresh. */
function localPositionNow(at: number): number | null {
  if (localPositionAtMs <= 0) return null;
  const ageMs = at - localPositionAtMs;
  if (ageMs < 0 || ageMs > 2_500) return null;
  return wantPlaying ? localPositionMs + ageMs : localPositionMs;
}

function runPageCommand(
  cmd: 'pause' | 'resume' | 'seek' | 'lowQuality' | 'skipAd' | 'probeDrm' | 'adMode' | 'state',
  positionMs?: number,
  on?: boolean,
): void {
  if (!win || win.isDestroyed() || !pageReady) return;
  const arg =
    cmd === 'adMode' ? { cmd, on: on === true } : positionMs === undefined ? { cmd } : { cmd, positionMs: Math.round(positionMs) };
  void win.webContents
    .executeJavaScript(`window.__wavrPlayCount && window.__wavrPlayCount.run(${JSON.stringify(arg)})`)
    .catch(() => {});
}

/** Press pause only. Never muted/volume here: the page guard stores asked-muted/asked-volume for read-back, so touching them makes Spotify see a muted page (Spotishit's host never touches the element; the guard + host webContents mute keep it inaudible). */
export const PAUSE_SCRIPT = `(function () {
  document.querySelectorAll('audio,video').forEach(function (m) {
    try { m.pause(); } catch (e) {}
  });
  var btn = document.querySelector(
    'button[data-testid="play-button"][aria-label="Pause"], button[aria-label="Pause"]'
  );
  if (btn) btn.click();
})();`;

/** Presses the now-playing bar's Play: the DOM half of resuming a paused ad when the player API refuses. */
export const RESUME_SCRIPT = `(function () {
  document.querySelectorAll('audio,video').forEach(function (m) { m.muted = false; });
  var btn = document.querySelector(
    '[data-testid="now-playing-bar"] button[data-testid="play-button"][aria-label="Play"], [data-testid="now-playing-bar"] button[aria-label="Play"]'
  ) || document.querySelector('button[data-testid="play-button"][aria-label="Play"]');
  if (btn) btn.click();
})();`;

function resumePage(): void {
  // mayControl: while another device is active these controls (and the
  // DOM Play button) would resume that device, not this page.
  if (!mayControl(page?.active ?? null)) {
    log('resume not sent to the page: another device is active');
    return;
  }
  runPageCommand('resume');
  if (win && !win.isDestroyed()) void win.webContents.executeJavaScript(RESUME_SCRIPT).catch(() => {});
}

function pausePage(): void {
  if (!mayControl(page?.active ?? null)) {
    log('pause not sent to the page: another device is active');
    return;
  }
  runPageCommand('pause');
  if (win && !win.isDestroyed()) void win.webContents.executeJavaScript(PAUSE_SCRIPT).catch(() => {});
}

function injectPageScript(): void {
  if (!win || win.isDestroyed()) return;
  if (!win.webContents.getURL().startsWith('https://open.spotify.com/')) return;
  win.webContents.setAudioMuted(true);
  void win.webContents
    .executeJavaScript(spotifyPlayMirrorPageScript(PAGE_DEVICE_NAME, leaveOutAds()))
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
  // A crashed renderer never reports again: without this the mirror sat
  // "counting" on last-known state forever. Destroy and rebuild at once
  // (the stale watchdog is the backstop for a freeze that never crashes).
  win.webContents.on('render-process-gone', (_event, details) => {
    if (win !== self) return;
    log(`hidden Spotify renderer gone (${details.reason}); rebuilding the window`);
    destroyMirrorWindow(`render process gone (${details.reason})`);
    if (wantUri && wantPlaying) {
      landed = false;
      landedAtMs = 0;
      startsForTrack = 0;
      loadShellIfNeeded('render-process-gone');
      queueStart(0);
      scheduleLandCheck(MIRROR_RULES.landMs);
    }
  });
  // Log only: a hung-but-alive renderer is the stale watchdog's job.
  win.webContents.on('unresponsive', () => {
    if (win === self) log('hidden Spotify renderer unresponsive; stale watchdog will rebuild it if reports stop');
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
  if (!enabled) return; // explicit counting off: nothing may resurrect the Web Player device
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
  cancelStart();
  startQueued = true;
  // The account-global 429 gate applies to every queued start (new
  // track, resume, ad-end, tick): never fire into a known limit window.
  const rateLimitWaitMs = rateLimitUntilMs - now();
  const effectiveDelayMs = Math.max(0, delayMs, rateLimitWaitMs > 0 ? rateLimitWaitMs + 250 : 0);
  pendingStart = setTimeout(() => {
    pendingStart = null;
    startQueued = false;
    if (wantUri && wantPlaying && !landed) void sendStart();
  }, effectiveDelayMs);
}

function cancelStart(): void {
  pendingStart = clearTimer(pendingStart);
  startQueued = false;
}

function scheduleLandCheck(delayMs: number): void {
  landCheck = clearTimer(landCheck);
  landCheck = setTimeout(checkLanded, delayMs);
}

async function sendStart(): Promise<void> {
  const uri = wantUri;
  const device = pageDeviceId;
  // Spotishit's guards, in its order: a start that cannot go yet is not
  // counted and not parked - onPageReady/onPageDevice and the renderer
  // tick queue it again the moment the page can take it.
  if (!uri || !device || !wantPlaying || !pageReady) return;
  if (page && isLanded(page.uri, uri, page.paused, page.active)) { landed = true; return; }
  if (now() < rateLimitUntilMs) {
    // Inside a known 429 window: wait it out without burning a start.
    // The land check re-asks once the window opens (song still playing).
    scheduleLandCheck(rateLimitUntilMs - now() + 250);
    return;
  }
  if (page?.ad) {
    // A start sent into an ad is consumed by the ad and never lands; the
    // track's few starts burned down to a give-up while the ad was still
    // playing. Wait the ad out (the ad-end report re-sends at once) and
    // keep every start for the song itself.
    if (adSinceMs === 0) adSinceMs = now();
    if (page.paused) resumePage();
    scheduleLandCheck(3_000);
    return;
  }
  if (drmSupported === false) return;
  if (startsForTrack >= MIRROR_RULES.maxStarts) return;
  // ready + device reports (and the queued start) can all ask at once;
  // each duplicate burned one of the track's few starts.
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
          : `refused: ${startRefusalReason(result.status)} (${result.attempts} attempts, spclient ${result.spclientStatus ?? 'n/a'}, device ${result.deviceSeen ? 'listed by Spotify' : 'never listed'})`
      }`,
    );
    if (result.ok) {
      consecutive429 = 0;
      rateLimitUntilMs = 0;
    } else if (result.status === 429) {
      // A rate limit is not a refused start and never a reason to give
      // up: the start is always refunded, the wait escalates on
      // consecutive 429s (8/16/32/60 s cap) instead of re-earning a 429
      // at the 8 s clamp until the track's starts ran out, and the
      // account-global gate holds every other start path meanwhile.
      // Retries continue while the song plays; pause/track-change stops
      // them via the usual wantPlaying/wantUri guards.
      consecutive429++;
      refused429ForTrack++;
      const waitMs = rateLimitRetryMs(result.retryAfterMs, consecutive429);
      rateLimitUntilMs = now() + waitMs;
      if (wantUri === uri) startsForTrack = Math.max(0, startsForTrack - 1);
      if (wantUri === uri && wantPlaying && !landed) {
        lastError = startRefusalReason(result.status);
        log(
          `start rate-limited (429 #${consecutive429} in a row, ${refused429ForTrack} seen); ` +
            `start refunded, trying again in ${Math.round(waitMs / 100) / 10}s`,
        );
        scheduleLandCheck(waitMs + 250);
      }
    } else if (wantUri === uri && wantPlaying && !landed) {
      lastError = startRefusalReason(result.status);
      // Spotishit: a refused start is tried again soon (2 s) instead of
      // after the full landing wait - and never parked or diverted into
      // a page reload.
      const waitMs = refusedRetryMs(result.retryAfterMs);
      log(`start refused; trying again in ${Math.round(waitMs / 100) / 10}s`);
      scheduleLandCheck(waitMs);
    }
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
    log(`start failed: ${lastError}`);
    if (wantUri === uri && wantPlaying && !landed) scheduleLandCheck(MIRROR_RULES.refusedRetryMs);
  } finally {
    if (startInFlightFor === uri) startInFlightFor = null;
  }
}

function giveUp(uri: string, pause = true): void {
  const reason = snapshot().reason ?? 'The Spotify page would not start this track';
  log(`gave up on ${uri} after ${startsForTrack} starts: ${reason}; plays in wavr only (Catchup keeps it)`);
  lastError = reason;
  status = 'error';
  // An ad that outwaited the wait is left playing, not paused: pausing it
  // froze the page so neither the song nor Catchup could ever follow.
  // Never pause the page over a 429: the limit, not the page, refused.
  if (pause && lastStartStatus !== 429) pausePage();
  catchupOnGiveUp(uri);
}

function checkLanded(): void {
  landCheck = null;
  const uri = wantUri;
  if (!uri || landed || !wantPlaying) return;
  if (now() < rateLimitUntilMs) {
    // Waiting out a 429 window is not a failed landing: no give-up, no
    // land-deadline expiry, just re-ask when the window opens.
    scheduleLandCheck(rateLimitUntilMs - now() + 250);
    return;
  }
  if (drmSupported === false) {
    giveUp(uri);
    return;
  }
  // Spotishit's checkLanded: wait out an ad, else start again, else give
  // up. The desktop additions are only diagnostics for a page that never
  // becomes ready (DRM probe, land deadline) - they never gate a start
  // the page is ready to take.
  if (page?.ad) {
    if (adSinceMs === 0) adSinceMs = now();
    if (now() - adSinceMs < MIRROR_RULES.adWaitMs) {
      if (page.paused) resumePage();
      scheduleLandCheck(3_000);
      return;
    }
    // The ad blocked the whole wait: this listen is a miss Catchup keeps,
    // not starts burned into the ad. If the ad then ends, the ad-end
    // report still re-sends the start for the rest of the song.
    log(`ad blocked ${uri} for ${Math.round(MIRROR_RULES.adWaitMs / 1000)}s; Catchup keeps this listen`);
    giveUp(uri, false);
    return;
  }
  if (drmSupported === null && (!pageReady || !pageDeviceId) && shellLoadedAtMs > 0 && now() - shellLoadedAtMs > MIRROR_RULES.drmProbeWaitMs) {
    drmProbeTries++;
    log(`no DRM verdict ${Math.round((now() - shellLoadedAtMs) / 1000)}s after shell load; re-probing (try ${drmProbeTries})`);
    if (drmProbeTries >= 3) {
      drmProbeTries = 0;
      destroyMirrorWindow('no DRM verdict');
      loadShellIfNeeded('drm re-probe');
    } else {
      injectPageScript();
      if (win && !win.isDestroyed()) {
        void win.webContents
          .executeJavaScript('window.__wavrPlayCount && window.__wavrPlayCount.run({cmd:"probeDrm"})')
          .catch(() => {});
      }
    }
    scheduleLandCheck(MIRROR_RULES.drmProbeWaitMs);
    return;
  }
  if (startsForTrack < MIRROR_RULES.maxStarts) {
    if (pageReady && pageDeviceId) {
      log(`${uri} did not land; trying again`);
      void sendStart();
      scheduleLandCheck(MIRROR_RULES.landMs);
    } else if (landWaitExpired(waitingSinceMs, now(), page?.ad ?? false)) {
      giveUp(uri);
    } else {
      // Still registering: the ready/device report queues the start.
      scheduleLandCheck(MIRROR_RULES.landMs);
    }
    return;
  }
  giveUp(uri);
}

/**
 * Spotishit startAgain, without the phone's per-track yield cap: the page lost the
 * song wavr plays (active slot moved, buffering stall, went on by
 * itself), so it is started there again at wavr's position with a fresh
 * set of starts. This is the transfer back: the spclient/Web API play
 * command to the page device is what makes it the active device again.
 * Desktop had none of it: landed stayed true forever, the land check
 * was already cleared, and nothing ever re-started the page — the
 * hidden page sat inactive/paused and no Spotify card showed.
 */
function startAgain(reason: string, delayMs = 0): boolean {
  const uri = wantUri;
  if (!uri || !wantPlaying) return false;
  const at = now();
  const budget = reassertBudget(reassertsForTrack, lastReassertAtMs, at);
  if (budget === null) {
    // Only the anti-thrash gap: the tick/watchdog retries as soon as it
    // passes, so a competing device never keeps the slot for good
    // while wavr is playing.
    if (landed) log(`page lost ${uri} (${reason}); reclaiming the active slot after the re-assert gap`);
    yieldedForTrack = true;
    landed = false;
    landedAtMs = 0;
    refreshStatus();
    return false;
  }
  reassertsForTrack = budget;
  yieldedForTrack = false;
  lastReassertAtMs = at;
  log(`page lost ${uri} (${reason}); starting it again on the page (try ${budget})`);
  landed = false;
  landedAtMs = 0;
  startsForTrack = 0;
  idleSinceMs = 0;
  pageLoadingSinceMs = 0;
  waitingSinceMs = at;
  status = 'loading';
  queueStart(delayMs);
  scheduleLandCheck(delayMs + MIRROR_RULES.landMs);
  return true;
}

/** Spotishit resumeStopped: a landed page paused by itself plays on at wavr's position. */
function resumeStopped(): void {
  stoppedTimer = null;
  const uri = wantUri;
  if (!uri || !landed || !wantPlaying || !page) return;
  if (pageStateStale(lastPageStateAtMs, now())) return;
  if (page.uri !== uri || !page.paused || page.ad || !mayControl(page.active)) return;
  const at = now();
  if (lastStoppedResumeAtMs > 0 && at - lastStoppedResumeAtMs < MIRROR_RULES.stoppedGapMs) return;
  lastStoppedResumeAtMs = at;
  echoUntilMs = at + MIRROR_RULES.echoMs;
  const target = localPositionNow(at) ?? localPositionMs;
  log(`page stopped by itself on ${uri}; resuming at ${Math.round(target)}ms`);
  seekPage(target);
  runPageCommand('resume');
}

/**
 * Recovery checks Spotishit runs on its local tick and page reports:
 * inactive landed page, buffering stall, page went on by itself, page
 * paused by itself. Called from onPageState and the renderer tick, so a
 * quiet page (no new reports) is still recovered and a gap-waiting
 * reclaim is retried.
 */
function maybeRecover(): void {
  const uri = wantUri;
  if (!uri || !wantPlaying || !page || page.ad) return;
  const at = now();
  if (at < echoUntilMs) return;
  // Stale last-known state may only drive the inactive / went-on
  // recoveries below; stall and self-pause need a fresh report (the
  // watchdog rebuilds a page that stays silent).
  const stale = pageStateStale(lastPageStateAtMs, at);
  if ((landed || yieldedForTrack) && wentOnByItself(page.uri, uri, page.ad, page.paused)) {
    // No pause first (bb28a03): starting the wanted track replaces the
    // stray one in one step, without a published Spotify pause.
    startAgain(`went on by itself to ${page.uri}`, 600);
    return;
  }
  if (!landed) {
    // Gap-waiting reclaim, and a track whose starts gave up while a
    // competing device held the slot: retry once the gap passes if the
    // page still is not the active player on the wanted track. A DRM
    // verdict is not a takeover (its own re-probe path owns it), and a
    // 429 already has its land-check retry inside the rate-limit gate.
    const givenUp =
      status === 'error' && drmSupported !== false && lastStartStatus !== 429 && page.active === false;
    if (
      (yieldedForTrack || givenUp) &&
      yieldedRetryDue(page, uri) &&
      (!stale || page.active === false) &&
      reassertBudget(reassertsForTrack, lastReassertAtMs, at) !== null
    ) {
      startAgain('still not the active player on the wanted track');
    }
    return;
  }
  if (page.active === false && idleSinceMs > 0 && at - idleSinceMs >= MIRROR_RULES.idlePageMs) {
    startAgain('no longer the active device');
    return;
  }
  if (!stale && page.buffering && !page.paused && pageLoadingSinceMs > 0 && at - pageLoadingSinceMs >= MIRROR_RULES.stallMs) {
    startAgain(`buffering for ${Math.round((at - pageLoadingSinceMs) / 1000)}s`);
    return;
  }
  // active null (device list not answering) still resumes: mayControl
  // inside resumeStopped and the page's own here() guard are the check.
  if (!stale && page.uri === uri && page.paused && page.active !== false && !stoppedTimer) {
    stoppedTimer = setTimeout(resumeStopped, MIRROR_RULES.stoppedMs);
  }
}

function onPageReady(hasDevices: boolean | null): void {
  pageReady = true;
  if (status === 'needs-login' && !wantUri) status = 'idle';
  if (hasDevices !== null) pageHasDevices = hasDevices;
  runPageCommand('lowQuality');
  if (wantUri && wantPlaying && !landed && startsForTrack === 0 && !startQueued) queueStart(0);
  // A ready page is what a waiting Catchup queue needs: drain it now if
  // wavr is idle (the blocker still holds it while listening).
  catchupOnIdle();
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
  cancelStart();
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
  log(`page device registered in Connect as ${PAGE_DEVICE_NAME} (${id.slice(0, 8)})`);
  if (wantUri && wantPlaying && !landed && pageReady && startsForTrack === 0 && !startQueued) queueStart(0);
  catchupOnIdle();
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
  const prevUri = page?.uri ?? null;
  page = state;
  const at = now();
  lastPageStateAtMs = at;
  staleStateRequestedForMs = 0;
  catchupOnPageState(state);
  const uri = wantUri;
  if (!uri) return;
  // Spotishit idleSince / pageLoadingSince, for maybeRecover.
  if (state.active !== false) idleSinceMs = 0;
  else if (idleSinceMs === 0) idleSinceMs = at;
  if (!state.buffering || state.paused || state.ad) pageLoadingSinceMs = 0;
  else if (prevUri !== state.uri || pageLoadingSinceMs === 0) pageLoadingSinceMs = at;
  if (isLanded(state.uri, uri, state.paused, state.active)) {
    if (!landed) {
      landedAtMs = at;
      log(`landed on ${uri}`);
    }
    landed = true;
    consecutive429 = 0;
    rateLimitUntilMs = 0;
    waitingSinceMs = 0;
    landCheck = clearTimer(landCheck);
    stoppedTimer = clearTimer(stoppedTimer);
    yieldedForTrack = false;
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
      // Skip attempts per ad, repeated: a skippable ad often only arms its
      // skip seconds in, so the single attempt at 1.5 s refused and the ad
      // played out in full. An unskippable one keeps refusing and plays
      // out muted at the page script's ad rate. A paused ad is resumed
      // first, or the skip has nothing to skip from.
      if (wantPlaying && adSkipTriedFor !== state.uri) {
        adSkipTriedFor = state.uri;
        adSkipTries = 0;
        if (state.paused) resumePage();
        const trySkip = () => {
          if (wantUri !== uri || !wantPlaying || !page?.ad || page.uri !== state.uri) return;
          adSkipTries++;
          log(`trying to skip the ad on the page (try ${adSkipTries})`);
          runPageCommand('skipAd');
          if (adSkipTries < 8) setTimeout(trySkip, 5_000);
        };
        setTimeout(trySkip, 1_500);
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
    adSkipTries = 0;
    if (wantPlaying && !landed) {
      startsForTrack = 0;
      waitingSinceMs = at;
      if (state.uri === uri && state.paused) resumePage();
      queueStart(MIRROR_RULES.adEndGraceMs);
      scheduleLandCheck(MIRROR_RULES.adEndGraceMs + MIRROR_RULES.landMs);
    }
  }
  // Recovery (inactive / stalled / went on / paused by itself): the
  // echo gate lives inside maybeRecover, as Spotishit's does.
  maybeRecover();
  refreshStatus();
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
  if (!mayControl(page?.active ?? null)) {
    log('seek not sent to the page: another device is active');
    return;
  }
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
  // Never seek from a stale anchor extrapolated past a silent page.
  if (pageStateStale(lastPageStateAtMs, now())) return;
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
  // Never align-seek near the end: a seek past the page track's end is a
  // skip to whatever Spotify queues next.
  if (page.durationMs > 0 && page.durationMs - localMs < 15_000) return;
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

/**
 * Main-process watchdog, independent of the renderer tick and page
 * reports: a frozen/crashed page or dead console bridge used to leave
 * landed/"counting" true forever on last-known state, with recovery
 * only ever driven by the reports that had stopped. Every watchdogMs:
 * re-assert host mute + no background throttling, run recovery, ask a
 * stale page for state once, rebuild a page silent past
 * pageStaleRebuildMs (at most once a minute — a dead page is not a
 * takeover fight), and reload a shell whose load failed and was left
 * sitting. Idle/paused it keeps the shell registered in Connect (the
 * device must not vanish between songs), without loading a login page
 * for a signed-out account.
 */
let lastIdleShellCheckMs = 0;
function watchdogTick(): void {
  if (!enabled) return;
  if (win && !win.isDestroyed()) {
    win.webContents.setAudioMuted(true);
    win.webContents.setBackgroundThrottling(false);
  }
  const at = now();
  if (!wantUri || !wantPlaying) {
    if (pageReady && pageDeviceId) return; // registered in Connect, heartbeat keeps it there
    if (shellLoading || status === 'error' || drmSupported === false) return;
    if (at - lastIdleShellCheckMs < 30_000) return;
    lastIdleShellCheckMs = at;
    void sessionCookies().then((cookies) => {
      if (enabled && cookies.spDc && !pageReady) loadShellIfNeeded('connect-keepalive');
    });
    return;
  }
  const staleForMs = lastPageStateAtMs > 0 ? at - lastPageStateAtMs : 0;
  if (
    pageReady &&
    staleForMs > MIRROR_RULES.pageStaleRebuildMs &&
    at - lastStaleRebuildAtMs >= 60_000
  ) {
    lastStaleRebuildAtMs = at;
    log(`page state stale for ${Math.round(staleForMs / 1000)}s; rebuilding the hidden window`);
    landed = false;
    landedAtMs = 0;
    startsForTrack = 0;
    destroyMirrorWindow('page state stale');
    loadShellIfNeeded('watchdog');
    queueStart(0);
    scheduleLandCheck(MIRROR_RULES.landMs);
    refreshStatus();
    return;
  }
  maybeRecover();
  if (pageReady && pageStateStale(lastPageStateAtMs, at) && staleStateRequestedForMs !== lastPageStateAtMs) {
    staleStateRequestedForMs = lastPageStateAtMs;
    log(`page state stale for ${Math.round(staleForMs / 1000)}s; asking the page for state`);
    runPageCommand('state');
  }
  const lastShellAttemptMs = Math.max(shellLoadStartedAtMs, shellLoadedAtMs);
  if (
    !pageReady &&
    !shellLoading &&
    status !== 'error' &&
    (lastShellAttemptMs === 0 || at - lastShellAttemptMs > MIRROR_RULES.shellStaleMs)
  ) {
    loadShellIfNeeded('watchdog');
  }
  refreshStatus();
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
        waitingSinceMs = now();
        if (status === 'error') status = 'loading';
      }
      cancelStart();
      queueStart(0);
      if (!(pageReady && pageDeviceId) && wantUri) {
        loadShellIfNeeded('resume');
        scheduleLandCheck(MIRROR_RULES.landMs);
      }
    } else if (mayControl(page?.active ?? null)) {
      const target = localPositionNow(now());
      if (target !== null) seekPage(target);
      runPageCommand('resume');
    } else {
      // Spotishit onLocal resume: landed but another device is active,
      // so a page resume would resume that device. Start the track on
      // the page again instead — that command transfers it back.
      landed = false;
      landedAtMs = 0;
      startsForTrack = 0;
      waitingSinceMs = now();
      queueStart(0);
      scheduleLandCheck(MIRROR_RULES.landMs);
    }
  } else {
    pausePage();
  }
  refreshStatus();
}

/** The track now current in wavr, from the renderer. Null stops the mirror. */
export async function mirrorTrack(track: SpotifyMirrorTrack): Promise<SpotifyMirrorSnapshot> {
  const seq = ++reportSeq;
  const uri = parseSpotifyTrackUri(track.uri);
  if (uri) {
    catchupOnLocal({
      uri,
      title: track.title,
      artist: track.artist,
      durationMs: track.durationMs,
      playing: track.playing,
      positionMs: Math.max(0, track.positionMs || 0),
      pageCounting:
        landed && page !== null && page.uri === uri && !page.paused && !page.ad && page.active !== false,
      pageStarting: track.playing && !landed && status !== 'error',
      // Only the explicit counting switch (or no sign-in) excludes a
      // listen. The Discord card choice never does.
      excluded: !enabled || status === 'needs-login',
    });
  } else {
    catchupOnStop();
  }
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
      if (!track.playing) catchupOnIdle();
    } else if (track.playing && !landed && startsForTrack === 0 && status !== 'error' && !startQueued) {
      // Spotishit's onLocal tick: the page became ready (or got its
      // device id) after the song started - it starts now.
      queueStart(0);
      if (!(pageReady && pageDeviceId)) loadShellIfNeeded('tick');
    } else if (track.playing && !landed && startsForTrack === 0 && status !== 'error') {
      loadShellIfNeeded('tick');
    } else if (track.playing) {
      maybeRecover();
      maybeAlign();
    }
    refreshStatus();
    return snapshot();
  }

  // A new track: reset the per-track guards, and ignore the page's
  // answers about the previous one while the start is on its way.
  startsForTrack = 0;
  reassertsForTrack = 0;
  yieldedForTrack = false;
  idleSinceMs = 0;
  pageLoadingSinceMs = 0;
  stoppedTimer = clearTimer(stoppedTimer);
  alignsForTrack = 0;
  lastStartStatus = null;
  seekRestartsTrack = false;
  lastSeekTargetMs = -1;
  landed = false;
  landedAtMs = 0;
  landingLagKnown = false;
  lagSampleAfterMs = 0;
  alignCandidateCount = 0;
  if (page?.ad) {
    // The page is mid-ad from the previous track: keep its clock and skip
    // state. Resetting them made the land check miss the ad entirely and
    // burn this track's starts into it until the give-up paused the ad.
    if (adSinceMs === 0) adSinceMs = now();
    adUri = page.uri;
    log(`ad still playing on the page; ${uri} starts when it ends (no starts burned)`);
    scheduleLandCheck(3_000);
  } else {
    adSinceMs = 0;
    adUri = null;
    adSkipTriedFor = null;
    adSkipTries = 0;
  }
  drmProbeTries = 0;
  echoUntilMs = now() + MIRROR_RULES.playEchoMs;
  cancelStart();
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
    catchupOnIdle();
    return snapshot();
  }
  // Spotishit queues the start unconditionally (400 ms, so fast skips
  // coalesce); sendStart's guards hold it until the page is ready and
  // its device registered, and those reports re-queue it at once.
  queueStart(MIRROR_RULES.startDelayMs);
  if (!(pageDeviceId && pageReady)) {
    loadShellIfNeeded('track');
    scheduleLandCheck(MIRROR_RULES.landMs);
  }
  return snapshot();
}

export function mirrorPlayState(playing: boolean, positionMs: number): SpotifyMirrorSnapshot {
  localPositionMs = Math.max(0, positionMs || 0);
  localPositionAtMs = now();
  if (playing === wantPlaying) {
    if (playing) {
      maybeRecover();
      maybeAlign();
    }
    return snapshot();
  }
  wantPlaying = playing;
  if (wantUri) applyPlayState();
  if (!playing) catchupOnIdle();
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
  if (wantUri) catchupOnStop();
  reportSeq++;
  waitingSinceMs = 0;
  wantUri = null;
  wantPlaying = false;
  landed = false;
  landedAtMs = 0;
  startsForTrack = 0;
  alignsForTrack = 0;
  seekRestartsTrack = false;
  cancelStart();
  landCheck = clearTimer(landCheck);
  stoppedTimer = clearTimer(stoppedTimer);
  idleSinceMs = 0;
  pageLoadingSinceMs = 0;
  status = enabled ? 'idle' : 'off';
  // Pause, keep the page and its device registered in Connect:
  // blanking here made the Web Player vanish from the Connect list
  // between songs and forced a shell reload + registration race on
  // the next track. Only the explicit counting switch (or quit)
  // takes the device away.
  pausePage();
  return snapshot();
}

export function setMirrorEnabled(on: boolean): SpotifyMirrorSnapshot {
  enabled = on;
  configSet({ [CONFIG_KEY]: on });
  if (!on) {
    // The one explicit counting off: stop, and take the Web Player
    // device out of Connect with the window. A waiting Catchup queue
    // is kept, held by its blocker, not deleted.
    stopMirror();
    destroyMirrorWindow('Spotify counting turned off');
    status = 'off';
  } else {
    if (status === 'off') status = 'idle';
    if (wantUri && wantPlaying && !landed) applyPlayState();
    else void sessionCookies().then((cookies) => {
      if (enabled && cookies.spDc) loadShellIfNeeded('enabled');
    });
    catchupOnIdle();
  }
  return snapshot();
}

/** True while Discord's real Spotify card is up (see isSpotifyCardActive). */
export function spotifyMirrorCardActive(): boolean {
  return isSpotifyCardActive({
    enabled,
    landed,
    wantPlaying,
    wantUri,
    pageUri: page?.uri ?? null,
    pagePaused: page ? page.paused : null,
    pageAd: page?.ad ?? false,
    pageActive: page ? page.active : null,
    pageStale: pageStateStale(lastPageStateAtMs, now()),
  });
}

export function disposeSpotifyPlayMirror(): void {
  if (watchdog) clearInterval(watchdog);
  watchdog = null;
  cancelStart();
  landCheck = clearTimer(landCheck);
  stoppedTimer = clearTimer(stoppedTimer);
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
}

const numberOr = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** Registers the renderer's door to the mirror (preload.ts). Call once, after app ready. */
export function serveSpotifyPlayMirror(fromPage: FromPage): void {
  // Default-on migration: an unset switch becomes on (persisted, so
  // settings and the host agree); an explicit off is kept as off.
  const stored = configGet()[CONFIG_KEY];
  if (stored === undefined) configSet({ [CONFIG_KEY]: true });
  enabled = mirrorEnabledFromConfig(stored);
  if (watchdog) clearInterval(watchdog);
  watchdog = setInterval(watchdogTick, MIRROR_RULES.watchdogMs);
  status = enabled ? 'idle' : 'off';
  initCatchup({
    ensurePage: () => loadShellIfNeeded('catchup'),
    pageReady: () => pageReady,
    deviceId: () => pageDeviceId,
    runPage: (cmd, positionMs) => runPageCommand(cmd, positionMs),
    pausePage,
    signedIn: async () => (await sessionCookies()).spDc,
    listening: () => wantUri !== null && wantPlaying,
    // Catchup's blocker is the explicit counting switch only. The
    // Discord card choice is not consulted here, so a waiting queue
    // drains when wavr goes idle whichever card was chosen.
    mirrorEnabled: () => enabled,
    onLeaveOutAdsChanged: (on) => runPageCommand('adMode', undefined, on),
  });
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
      title: typeof t.title === 'string' ? t.title.slice(0, 200) : undefined,
      artist: typeof t.artist === 'string' ? t.artist.slice(0, 200) : undefined,
      durationMs: numberOr(t.durationMs) || undefined,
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
  // Spotify Catchup (spotifyCatchup.ts): queue, toggles and actions.
  ipcMain.handle('wavr-spotify-catchup:state', (event) => (fromPage(event) ? catchupSnapshot() : null));
  ipcMain.handle('wavr-spotify-catchup:set-enabled', (event, on: unknown) =>
    fromPage(event) && typeof on === 'boolean' ? setCatchupEnabled(on) : null,
  );
  ipcMain.handle('wavr-spotify-catchup:set-mobile-data', (event, on: unknown) =>
    fromPage(event) && typeof on === 'boolean' ? setCatchupMobileData(on) : null,
  );
  ipcMain.handle('wavr-spotify-catchup:set-leave-out-ads', (event, on: unknown) =>
    fromPage(event) && typeof on === 'boolean' ? setLeaveOutAds(on) : null,
  );
  ipcMain.handle('wavr-spotify-catchup:now', (event) => (fromPage(event) ? catchUpNow() : null));
  ipcMain.handle('wavr-spotify-catchup:remove', (event, id: unknown) =>
    fromPage(event) && typeof id === 'string' ? catchupRemove(id) : null,
  );
  ipcMain.handle('wavr-spotify-catchup:remove-all', (event) => (fromPage(event) ? catchupRemoveAll() : null));
  ipcMain.on('wavr-spotify-catchup:metered', (event, on: unknown) => {
    if (fromPage(event) && typeof on === 'boolean') catchupSetMetered(on);
  });
  // Register in Spotify Connect as Web Player (Chrome) before the
  // first track, so the device is already in the list (and a waiting
  // Catchup queue has a ready page) instead of racing registration
  // against the first song. Signed-out accounts load nothing.
  if (enabled) {
    void sessionCookies().then((cookies) => {
      if (enabled && cookies.spDc) loadShellIfNeeded('startup');
    });
  }
}

import { playOnDevice } from '../../extension/lib/spotify';
import { configGet, configSet } from './configStore';

/**
 * Spotify Catchup on desktop, adapted from Spotishit
 * (obeliskbots/spotishit, AGPL-3.0, used with the author's permission via
 * Krishna; credit in NOTICE.md): `playcount/SpotifyCatchup.kt`,
 * `CatchupRules.kt` and `CatchupStore.kt`.
 *
 * Plays the hidden mirror page misses are kept and sent later on the same
 * muted page, for exactly as long as they were listened to, never twice:
 * a listen the page already played for 20 s (Spotify records at 30 s) is
 * treated as counted and is never queued or resent; every queued listen
 * carries a key that stays in the done set after sending. When it is not
 * certain whether Spotify received a play, it counts as received.
 *
 * Desktop differences from Android: no metered/battery/data-saver signals
 * exist in Electron, so the "Use mobile data" toggle is kept (default
 * off, as in Spotishit) and only gates a replay when the renderer reports
 * a metered connection; there is no foreground service, the replay runs
 * while wavr is open and not listening. The store lives in settings.json
 * through configStore instead of a separate state file.
 */

export const CATCHUP_RULES = {
  spotifyCountMs: 30_000,
  safeCountedMs: 20_000,
  landingSlackMs: 8_000,
  minListenMs: 10_000,
  seekSlackMs: 2_500,
  maxSegments: 24,
  maxPending: 2_000,
  maxAttempts: 3,
  maxAgeMs: 60 * 24 * 60 * 60_000,
  startAllowanceMs: 20_000,
  pageSampleCapMs: 6_000,
  idleWaitMs: 45_000,
  pageTimeoutMs: 40_000,
  landMs: 12_000,
  tickMs: 500,
  gapMs: 1_500,
  stallMs: 25_000,
  recheckMs: 60_000,
} as const;

export interface CatchupSegment {
  startMs: number;
  endMs: number;
}

export interface CatchupEntry {
  id: string;
  key: string;
  track: string;
  title: string;
  artist: string;
  startedAt: number;
  durationMs: number;
  segments: CatchupSegment[];
  reason: string;
  attempts: number;
  replayedMs: number;
  landed: boolean;
}

export interface CatchupDone {
  id: string;
  track: string;
  title: string;
  artist: string;
  listenedMs: number;
  sentMs: number;
  doneAt: number;
  outcome: 'sent' | 'partial' | 'unavailable';
}

export interface CatchupSnapshot {
  enabled: boolean;
  mobileData: boolean;
  leaveOutAds: boolean;
  pending: CatchupEntry[];
  recent: CatchupDone[];
  sentCount: number;
  running: { title: string; artist: string; heardMs: number; targetMs: number; number: number; total: number } | null;
  blocker: string | null;
}

/** CatchupRules.advance: ordinary progress extends the last part; a seek starts a new part. */
export function advanceSegments(
  segments: CatchupSegment[],
  fromMs: number,
  toMs: number,
  elapsedMs: number,
): CatchupSegment[] {
  const expected = Math.max(0, elapsedMs);
  const step = toMs - fromMs;
  const playing = step >= -500 && step <= expected + CATCHUP_RULES.seekSlackMs;
  if (segments.length === 0) {
    const start = playing ? fromMs : toMs;
    return [{ startMs: start, endMs: Math.max(toMs, start) }];
  }
  const last = segments[segments.length - 1]!;
  if (playing && fromMs >= last.startMs && fromMs <= last.endMs + CATCHUP_RULES.seekSlackMs) {
    return [...segments.slice(0, -1), { startMs: last.startMs, endMs: Math.max(last.endMs, toMs) }];
  }
  if (segments.length >= CATCHUP_RULES.maxSegments) {
    const heard = playing ? Math.max(0, step) : 0;
    return [...segments.slice(0, -1), { startMs: last.startMs, endMs: last.endMs + heard }];
  }
  return [...segments, { startMs: toMs, endMs: toMs }];
}

export const listenedMs = (segments: CatchupSegment[]): number =>
  segments.reduce((sum, s) => sum + Math.max(0, s.endMs - s.startMs), 0);

/** CatchupRules.decide, order matters: uncertain means counted, never resent. */
export function decideCatchup(
  listened: number,
  pageMs: number,
  excluded: boolean,
  startingMs = 0,
): 'queue' | 'counted' | 'too-short' | 'excluded' {
  if (excluded) return 'excluded';
  if (pageMs >= CATCHUP_RULES.safeCountedMs) return 'counted';
  if (listened < CATCHUP_RULES.minListenMs) return 'too-short';
  if (pageMs > 0 && listened < CATCHUP_RULES.spotifyCountMs) return 'counted';
  if (pageMs > 0 && pageMs + startingMs >= listened - CATCHUP_RULES.landingSlackMs) return 'counted';
  return 'queue';
}

/** CatchupRules.afterStop: a replay Spotify may have recorded is finished, never sent again. */
export function afterStop(
  targetMs: number,
  replayedMs: number,
  landed: boolean,
  attempts: number,
): 'sent' | 'retry' | 'give-up' {
  if (replayedMs >= CATCHUP_RULES.safeCountedMs) return 'sent';
  if (replayedMs > 0 && replayedMs >= targetMs - 1_500) return 'sent';
  if (landed && replayedMs > 0 && targetMs < CATCHUP_RULES.spotifyCountMs) return 'sent';
  if (attempts >= CATCHUP_RULES.maxAttempts) return 'give-up';
  return 'retry';
}

/** CatchupRules.plan: parts inside the track, tiny parts dropped, neighbours joined. */
export function planSegments(segments: CatchupSegment[], durationMs: number): CatchupSegment[] {
  const inside: CatchupSegment[] = [];
  for (const part of segments) {
    const end = durationMs > 0 ? Math.min(part.endMs, durationMs) : part.endMs;
    const start = Math.max(0, part.startMs);
    if (end - start >= 1_000) inside.push({ startMs: start, endMs: end });
  }
  const joined: CatchupSegment[] = [];
  for (const part of inside) {
    const last = joined[joined.length - 1];
    if (last && part.startMs >= last.startMs && part.startMs <= last.endMs + 1_000) {
      joined[joined.length - 1] = { startMs: last.startMs, endMs: Math.max(last.endMs, part.endMs) };
    } else {
      joined.push(part);
    }
  }
  return joined;
}

export const catchupKey = (trackId: string, startedAtMs: number): string =>
  `wavr-desktop:${trackId}:${Math.floor(startedAtMs / 1_000)}`;

// ---- store -------------------------------------------------------------------

interface CatchupState {
  pending: CatchupEntry[];
  recent: CatchupDone[];
  keys: string[];
  sentCount: number;
  sentMs: number;
}

const STATE_KEY = 'spotifyCatchupState';
const ENABLED_KEY = 'spotifyCatchupEnabled';
const MOBILE_KEY = 'spotifyCatchupMobileData';
export const LEAVE_OUT_ADS_KEY = 'spotifyLeaveOutAds';

let state: CatchupState | null = null;

function loadState(): CatchupState {
  if (state) return state;
  const raw = configGet()[STATE_KEY] as Partial<CatchupState> | undefined;
  const cutoff = Date.now() - CATCHUP_RULES.maxAgeMs;
  state = {
    pending: Array.isArray(raw?.pending) ? raw.pending.filter((e) => e && e.startedAt > cutoff) : [],
    recent: Array.isArray(raw?.recent) ? raw.recent.slice(-60) : [],
    keys: Array.isArray(raw?.keys) ? raw.keys.slice(-3_000) : [],
    sentCount: typeof raw?.sentCount === 'number' ? raw.sentCount : 0,
    sentMs: typeof raw?.sentMs === 'number' ? raw.sentMs : 0,
  };
  return state;
}

function saveState(): void {
  if (state) configSet({ [STATE_KEY]: state });
}

/** Default-on migration rule: unset means on; only an explicit false is off. */
export const catchupEnabledFromConfig = (value: unknown): boolean => value !== false;
export const catchupEnabled = (): boolean => catchupEnabledFromConfig(configGet()[ENABLED_KEY]);
export const catchupMobileData = (): boolean => configGet()[MOBILE_KEY] === true;
export const leaveOutAds = (): boolean => configGet()[LEAVE_OUT_ADS_KEY] !== false;

// ---- host wiring ---------------------------------------------------------------

export interface CatchupHost {
  /** Load the hidden Spotify shell if needed (mirror's loadShellIfNeeded). */
  ensurePage(): void;
  pageReady(): boolean;
  deviceId(): string | null;
  runPage(cmd: 'pause' | 'resume' | 'seek' | 'lowQuality', positionMs?: number): void;
  pausePage(): void;
  signedIn(): Promise<boolean>;
  /** The user is listening now (mirror holds a playing track). */
  listening(): boolean;
  mirrorEnabled(): boolean;
  onLeaveOutAdsChanged(on: boolean): void;
}

let host: CatchupHost | null = null;
const log = (message: string) => console.log(`wavr: spotify catchup ${message}`);

export function initCatchup(h: CatchupHost): void {
  host = h;
  // Default-on migration, same rule as the mirror switch.
  if (configGet()[ENABLED_KEY] === undefined) configSet({ [ENABLED_KEY]: true });
  loadState();
  // A queue left from the last session sends itself as soon as wavr is
  // idle and the page can register — not a minute later, and never
  // waiting on the Discord card choice (mirrorEnabled is the explicit
  // counting switch only).
  scheduleEvaluate(1_000);
}

// ---- recorder ------------------------------------------------------------------

interface Listen {
  uri: string;
  trackId: string;
  title: string;
  artist: string;
  durationMs: number;
  startedAt: number;
  segments: CatchupSegment[];
  pageMs: number;
  startingMs: number;
  excluded: boolean;
  lastPositionMs: number;
  lastTickAt: number;
  wasCounting: boolean;
}

let listen: Listen | null = null;
let lastListeningAt = 0;

export interface CatchupLocalReport {
  uri: string;
  title?: string;
  artist?: string;
  durationMs?: number;
  playing: boolean;
  positionMs: number;
  /** The hidden page is playing this track now (landed). */
  pageCounting: boolean;
  /** The page is still loading/starting this track. */
  pageStarting: boolean;
  /** Counting is off by choice (mirror off / not signed in): never queued. */
  excluded: boolean;
}

export function catchupOnLocal(report: CatchupLocalReport): void {
  if (!catchupEnabled()) {
    listen = null;
    return;
  }
  const at = Date.now();
  if (report.playing) lastListeningAt = at;
  const trackId = report.uri.replace('spotify:track:', '');
  if (!listen || listen.uri !== report.uri) {
    finishListen();
    listen = {
      uri: report.uri,
      trackId,
      title: report.title ?? '',
      artist: report.artist ?? '',
      durationMs: report.durationMs ?? 0,
      startedAt: at,
      segments: [{ startMs: report.positionMs, endMs: report.positionMs }],
      pageMs: 0,
      startingMs: 0,
      excluded: report.excluded,
      lastPositionMs: report.positionMs,
      lastTickAt: at,
      wasCounting: report.pageCounting,
    };
    return;
  }
  const elapsed = at - listen.lastTickAt;
  if (report.playing && elapsed > 0) {
    listen.segments = advanceSegments(listen.segments, listen.lastPositionMs, report.positionMs, elapsed);
    const credit = listen.wasCounting ? elapsed : Math.min(elapsed, CATCHUP_RULES.pageSampleCapMs);
    if (report.pageCounting) listen.pageMs += credit;
    else if (report.pageStarting) {
      listen.startingMs = Math.min(
        CATCHUP_RULES.startAllowanceMs,
        listen.startingMs + Math.min(elapsed, CATCHUP_RULES.pageSampleCapMs),
      );
    }
  }
  if (report.excluded) listen.excluded = true;
  if (report.title) listen.title = report.title;
  if (report.artist) listen.artist = report.artist;
  if (report.durationMs) listen.durationMs = report.durationMs;
  listen.lastPositionMs = report.positionMs;
  listen.lastTickAt = at;
  listen.wasCounting = report.pageCounting;
}

/** The mirror gave up on this track: the listen is kept, not excluded. */
export function catchupOnGiveUp(uri: string): void {
  if (listen && listen.uri === uri) log(`mirror gave up on ${uri}; keeping the listen for Catchup`);
}

export function catchupOnStop(): void {
  finishListen();
  scheduleEvaluate(CATCHUP_RULES.idleWaitMs + 1_000);
}

/**
 * Wavr went idle/paused, the page became ready/registered, or counting
 * was switched back on: a waiting queue should drain by itself. The
 * blocker still holds it while listening / inside the idle wait, and
 * evaluate() re-asks exactly when that wait ends.
 */
export function catchupOnIdle(): void {
  scheduleEvaluate(1_000);
}

function finishListen(): void {
  const done = listen;
  listen = null;
  if (!done || !catchupEnabled()) return;
  const heard = listenedMs(done.segments);
  const decision = decideCatchup(heard, done.pageMs, done.excluded, done.startingMs);
  if (decision !== 'queue') {
    log(`listen ${done.uri} heard ${Math.round(heard / 1000)}s page ${Math.round(done.pageMs / 1000)}s: ${decision}`);
    return;
  }
  const s = loadState();
  const key = catchupKey(done.trackId, done.startedAt);
  if (s.keys.includes(key) || s.pending.some((e) => e.key === key)) return; // never twice
  s.pending.push({
    id: `${key}:${s.pending.length}`,
    key,
    track: done.trackId,
    title: done.title,
    artist: done.artist,
    startedAt: done.startedAt,
    durationMs: done.durationMs,
    segments: done.segments.filter((seg) => seg.endMs > seg.startMs),
    reason: 'Weak connection',
    attempts: 0,
    replayedMs: 0,
    landed: false,
  });
  while (s.pending.length > CATCHUP_RULES.maxPending) s.pending.shift();
  saveState();
  log(`queued ${done.uri} (${Math.round(heard / 1000)}s heard, page played ${Math.round(done.pageMs / 1000)}s)`);
  scheduleEvaluate(CATCHUP_RULES.idleWaitMs + 1_000);
}

// ---- runner --------------------------------------------------------------------

interface Replay {
  entry: CatchupEntry;
  plan: CatchupSegment[];
  targetMs: number;
  heardMs: number;
  segmentIndex: number;
  landed: boolean;
  startedAt: number;
  lastHeardAt: number;
  lastTickAt: number;
  seekUntil: number;
  lastReclaimAt: number;
  number: number;
  total: number;
}

let replay: Replay | null = null;
let evaluateTimer: ReturnType<typeof setTimeout> | null = null;
let replayTimer: ReturnType<typeof setInterval> | null = null;
let manualUntil = 0;
let backoffUntil = 0;
let metered = false;
const triedThisSession = new Set<string>();
let pageState: {
  uri: string | null;
  paused: boolean;
  ad: boolean;
  buffering: boolean;
  positionMs: number;
  active?: boolean | null;
} | null = null;

export function catchupOnPageState(stateIn: {
  uri: string | null;
  paused: boolean;
  ad: boolean;
  buffering: boolean;
  positionMs: number;
  active?: boolean | null;
}): void {
  pageState = stateIn;
}

export function catchupSetMetered(value: boolean): void {
  metered = value;
}

function blocker(manual: boolean): string | null {
  if (!catchupEnabled()) return 'Spotify Catchup is off';
  if (host && !host.mirrorEnabled()) return 'Count plays on Spotify is off';
  if (host?.listening()) return 'Waiting while you listen';
  if (!manual && Date.now() - lastListeningAt < CATCHUP_RULES.idleWaitMs && lastListeningAt > 0) {
    return 'Waiting while you listen';
  }
  if (metered && !catchupMobileData() && !manual) return 'Waiting for Wi-Fi';
  if (Date.now() < backoffUntil && !manual) return 'Taking a short break';
  return null;
}

/** How long until a blocked queue is worth re-asking: the idle wait's own end, not a flat minute. */
function blockedRetryMs(manual: boolean): number {
  if (!manual && lastListeningAt > 0 && !host?.listening()) {
    const remaining = CATCHUP_RULES.idleWaitMs - (Date.now() - lastListeningAt);
    if (remaining > 0) return remaining + 250;
  }
  return CATCHUP_RULES.recheckMs;
}

function scheduleEvaluate(delayMs: number): void {
  if (evaluateTimer) clearTimeout(evaluateTimer);
  evaluateTimer = setTimeout(() => {
    evaluateTimer = null;
    void evaluate();
  }, delayMs);
}

async function evaluate(): Promise<void> {
  if (!host || replay) return;
  const s = loadState();
  if (s.pending.length === 0) return;
  const manual = Date.now() < manualUntil;
  const blocked = blocker(manual);
  if (blocked) {
    scheduleEvaluate(blockedRetryMs(manual));
    return;
  }
  if (!(await host.signedIn())) {
    scheduleEvaluate(CATCHUP_RULES.recheckMs);
    return;
  }
  const entry = s.pending.find((e) => !triedThisSession.has(e.id));
  if (!entry) return;
  void startReplay(entry, s.pending.length);
}

async function startReplay(entry: CatchupEntry, total: number): Promise<void> {
  if (!host) return;
  const plan = planSegments(entry.segments, entry.durationMs);
  const targetMs = listenedMs(plan);
  if (plan.length === 0 || targetMs <= 0) {
    settle(entry, 'give-up', 0);
    scheduleEvaluate(CATCHUP_RULES.gapMs);
    return;
  }
  triedThisSession.add(entry.id);
  entry.attempts++;
  entry.replayedMs = 0;
  entry.landed = false;
  saveState(); // progress is persisted before starting: a crash never resends blindly
  replay = {
    entry,
    plan,
    targetMs,
    heardMs: 0,
    segmentIndex: 0,
    landed: false,
    startedAt: Date.now(),
    lastHeardAt: Date.now(),
    lastTickAt: Date.now(),
    seekUntil: 0,
    lastReclaimAt: 0,
    number: total - loadState().pending.filter((e) => !triedThisSession.has(e.id)).length,
    total,
  };
  log(`sending ${entry.track} for ${Math.round(targetMs / 1000)}s (attempt ${entry.attempts})`);
  host.ensurePage();
  const deadline = Date.now() + CATCHUP_RULES.pageTimeoutMs;
  while (replay?.entry === entry && !(host.pageReady() && host.deviceId())) {
    if (Date.now() > deadline) {
      stopReplay('page did not become ready', 60_000);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    host.ensurePage();
  }
  if (!replay || replay.entry !== entry || !host) return;
  host.runPage('lowQuality');
  const device = host.deviceId();
  if (!device) {
    stopReplay('no page device', 60_000);
    return;
  }
  const result = await playOnDevice(device, `spotify:track:${entry.track}`, plan[0]!.startMs).catch(() => null);
  if (!replay || replay.entry !== entry) return;
  if (!result?.ok) {
    log(`catchup start refused (HTTP ${result?.status ?? 0})`);
    stopReplay('start refused', 60_000);
    return;
  }
  replayTimer = setInterval(replayTick, CATCHUP_RULES.tickMs);
}

function replayTick(): void {
  const r = replay;
  if (!r || !host) return;
  const at = Date.now();
  const dt = Math.min(at - r.lastTickAt, 1_500);
  r.lastTickAt = at;
  if (!host.mirrorEnabled()) {
    stopReplay('Count plays on Spotify is off', 0);
    return;
  }
  if (host.listening()) {
    stopReplay('you started listening', 0);
    return;
  }
  const page = pageState;
  // A competing device stole the active slot mid-replay: take it back
  // by starting this entry on the page device again (that command is
  // the transfer), at most every 10 s, instead of stalling out and
  // settling the play as missed. Heard time already banked is kept.
  if (page?.active === false && at - r.lastReclaimAt >= 10_000) {
    const device = host.deviceId();
    if (device) {
      r.lastReclaimAt = at;
      const priorMs = listenedMs(r.plan.slice(0, r.segmentIndex));
      const segment = r.plan[r.segmentIndex];
      const inSegment = Math.max(0, r.heardMs - priorMs);
      const positionMs = segment
        ? Math.min(segment.startMs + inSegment, Math.max(segment.startMs, segment.endMs - 1_000))
        : 0;
      log(`another device took the active slot during catchup; reclaiming ${r.entry.track}`);
      void playOnDevice(device, `spotify:track:${r.entry.track}`, positionMs).catch(() => null);
    }
  }
  const onTrack = page !== null && page.uri === `spotify:track:${r.entry.track}` && !page.paused && !page.ad && !page.buffering;
  if (onTrack) {
    if (!r.landed) {
      r.landed = true;
      r.entry.landed = true;
      saveState();
      log(`catchup landed on ${r.entry.track}`);
    }
    r.heardMs += dt;
    r.lastHeardAt = at;
    r.entry.replayedMs = r.heardMs;
    const segment = r.plan[r.segmentIndex];
    if (segment && page.positionMs >= segment.endMs - 250 && at >= r.seekUntil) {
      if (r.segmentIndex + 1 < r.plan.length) {
        r.segmentIndex++;
        r.seekUntil = at + 3_000;
        host.runPage('seek', r.plan[r.segmentIndex]!.startMs);
      }
    }
    if (r.heardMs >= r.targetMs + 2_000) {
      completeReplay();
      return;
    }
  }
  if (!r.landed && at - r.startedAt > CATCHUP_RULES.landMs + CATCHUP_RULES.pageTimeoutMs) {
    stopReplay('did not land', 60_000);
    return;
  }
  if (r.landed && at - r.lastHeardAt > CATCHUP_RULES.stallMs) {
    stopReplay('stalled', 5 * 60_000);
  }
}

function completeReplay(): void {
  const r = replay;
  if (!r) return;
  host?.pausePage();
  settle(r.entry, 'sent', r.heardMs);
  replay = null;
  if (replayTimer) clearInterval(replayTimer);
  replayTimer = null;
  scheduleEvaluate(CATCHUP_RULES.gapMs);
}

function stopReplay(reason: string, backoffMs: number): void {
  const r = replay;
  if (!r) return;
  log(`catchup stopped (${reason}) after ${Math.round(r.heardMs / 1000)}s of ${Math.round(r.targetMs / 1000)}s`);
  host?.pausePage();
  const outcome = afterStop(r.targetMs, r.heardMs, r.landed, r.entry.attempts);
  if (outcome === 'retry') {
    r.entry.replayedMs = r.heardMs;
    r.entry.landed = r.landed;
    saveState();
  } else {
    settle(r.entry, outcome, r.heardMs);
  }
  replay = null;
  if (replayTimer) clearInterval(replayTimer);
  replayTimer = null;
  if (backoffMs > 0) backoffUntil = Date.now() + backoffMs;
  scheduleEvaluate(Math.max(CATCHUP_RULES.gapMs, backoffMs));
}

function settle(entry: CatchupEntry, outcome: 'sent' | 'give-up', heardMs: number): void {
  const s = loadState();
  s.pending = s.pending.filter((e) => e.id !== entry.id);
  if (!s.keys.includes(entry.key)) s.keys = [...s.keys, entry.key].slice(-3_000);
  const listened = listenedMs(entry.segments);
  s.recent = [
    ...s.recent,
    {
      id: entry.id,
      track: entry.track,
      title: entry.title,
      artist: entry.artist,
      listenedMs: listened,
      sentMs: heardMs,
      doneAt: Date.now(),
      outcome: (outcome === 'give-up' ? 'unavailable' : heardMs >= listened - 1_500 ? 'sent' : 'partial') as CatchupDone['outcome'],
    },
  ].slice(-60);
  if (outcome === 'sent') {
    s.sentCount++;
    s.sentMs += heardMs;
  }
  saveState();
}

// ---- settings / actions ----------------------------------------------------------

export function catchupSnapshot(): CatchupSnapshot {
  const s = loadState();
  return {
    enabled: catchupEnabled(),
    mobileData: catchupMobileData(),
    leaveOutAds: leaveOutAds(),
    pending: s.pending,
    recent: [...s.recent].reverse(),
    sentCount: s.sentCount,
    running: replay
      ? {
          title: replay.entry.title,
          artist: replay.entry.artist,
          heardMs: replay.heardMs,
          targetMs: replay.targetMs,
          number: replay.number,
          total: replay.total,
        }
      : null,
    blocker: s.pending.length > 0 && !replay ? blocker(Date.now() < manualUntil) : null,
  };
}

export function setCatchupEnabled(on: boolean): CatchupSnapshot {
  configSet({ [ENABLED_KEY]: on });
  if (!on) {
    listen = null;
    if (replay) stopReplay('Spotify Catchup is off', 0);
  } else {
    scheduleEvaluate(1_000);
  }
  return catchupSnapshot();
}

export function setCatchupMobileData(on: boolean): CatchupSnapshot {
  configSet({ [MOBILE_KEY]: on });
  scheduleEvaluate(1_000);
  return catchupSnapshot();
}

export function setLeaveOutAds(on: boolean): CatchupSnapshot {
  configSet({ [LEAVE_OUT_ADS_KEY]: on });
  host?.onLeaveOutAdsChanged(on);
  return catchupSnapshot();
}

export function catchUpNow(): CatchupSnapshot {
  manualUntil = Date.now() + 4 * 60 * 60_000;
  backoffUntil = 0;
  triedThisSession.clear();
  scheduleEvaluate(0);
  return catchupSnapshot();
}

export function catchupRemove(id: string): CatchupSnapshot {
  const s = loadState();
  s.pending = s.pending.filter((e) => e.id !== id);
  saveState();
  return catchupSnapshot();
}

export function catchupRemoveAll(): CatchupSnapshot {
  const s = loadState();
  s.pending = [];
  saveState();
  return catchupSnapshot();
}

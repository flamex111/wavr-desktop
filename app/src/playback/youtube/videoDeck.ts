import shaka from 'shaka-player/dist/shaka-player.compiled';
import { collectGarbage } from '@/lib/gc';
import { getVideoElement, qualityLabel, setVideoQuality, useVideo, type VideoQuality } from '@/state/video';
import { trackLog } from '../trackLog';
import type { YouTubeEngine } from './engine';

/**
 * A music video's picture, as Apple Music plays one: a second Shaka player,
 * video only and muted, on the shared <video> element (state/video.ts),
 * held to the audio element of the deck in front. The audio stays the clock;
 * the picture follows it, nudging its rate for small drift and seeking for
 * large. It streams only while a surface shows it, and drops to 144p in miniplayer.
 */

/** Past this the picture jumps to the audio; under it, its rate is nudged. */
const SEEK_DRIFT_SEC = 0.35;
const IGNORE_DRIFT_SEC = 0.08;
const SYNC_EVERY_MS = 500;

/** Rate nudge for small drift: capped at 5% — a 10% nudge re-set every 250ms read as judder (video atak raha tha), and sub-80ms drift is invisible. */
export function driftNudge(driftSec: number): number {
  if (Math.abs(driftSec) <= IGNORE_DRIFT_SEC) return 0;
  return Math.max(-0.05, Math.min(0.05, -driftSec / 2));
}

/** Miniplayer cap: lowest-memory 144p stream with minimal MSE buffer when only the 60×34 pill is visible. */
export const MINI_VIDEO_MAX_HEIGHT = 144;
const MINI_START_BPS = 150_000;
const MINI_BUFFER_GOAL_SEC = 8;
const MINI_BUFFER_BEHIND_SEC = 4;

/** Fullscreen Auto parameters: capped to 1080p H.264 with trimmed MSE buffers to contain memory. */
const AUTO_START_BPS = 1_800_000;
const AUTO_MAX_HEIGHT = 1080;
/** Full-screen Auto never drops to the 144p mini rendition: 360p is the floor it settles at. */
const AUTO_MIN_HEIGHT = 360;
/**
 * How long the full surface must stay gone before the picture drops to the
 * 144p mini tier. Surface counts flicker (theater <-> column, a transient
 * load failure unmounting the theater surface, close/reopen), and reacting
 * instantly reloaded the manifest each time — the label flipping
 * 144p <-> FullHD. Upgrades to full stay immediate; only the downgrade waits.
 */
const TIER_DOWNGRADE_DELAY_MS = 4_000;
const FULL_BUFFER_GOAL_SEC = 30;
const FULL_BUFFER_BEHIND_SEC = 10;

let player: shaka.Player | null = null;
let source: { engine: YouTubeEngine; audio: HTMLAudioElement } | null = null;
/** The video whose manifest is loaded (or loading) in the picture player, and at which quality/tier. */
let loaded: string | null = null;
let loadedQuality: VideoQuality | null = null;
let loadedMini: boolean | null = null;
let generation = 0;
/** Refreshes run one at a time, in order (see refresh). */
let refreshChain: Promise<void> = Promise.resolve();
let timer: ReturnType<typeof setInterval> | null = null;
let listening: HTMLAudioElement | null = null;
/** When sync last seeked the picture; seeks are rate-limited (see sync). */
let lastSeekAt = 0;
/** The audio deck said 'waiting' and has not said 'playing' since: its clock is frozen buffering. */
let audioWaiting = false;
/** Pending mini-tier downgrade (see TIER_DOWNGRADE_DELAY_MS). */
let tierTimer: ReturnType<typeof setTimeout> | null = null;
/** Consecutive transient "no stream" answers kept the last picture through. */
let nullStreamKeeps = 0;
/** Load failures per video/tier/quality, so a failing tier retries once, not in a loop. */
const loadFailures = new Map<string, number>();

async function ensurePlayer(): Promise<shaka.Player> {
  if (player) return player;
  const created = new shaka.Player();
  created.configure({
    manifest: { disableAudio: true, disableText: true, disableThumbnails: true },
    // H.264 first: every browser decodes it in hardware. A picked height above
    // the H.264 ladder arrives as a manifest with only that height in it
    // (engine.videoStream), so this falls through to VP9 or AV1 there.
    preferredVideoCodecs: ['avc1', 'vp9', 'av01'],
    preferredDecodingAttributes: ['smooth', 'powerEfficient'],
    streaming: {
      bufferingGoal: FULL_BUFFER_GOAL_SEC,
      // Resume as soon as a frame is in hand, like the audio deck (0.5s):
      // 1.5s made every seek sit frozen well after its segment had landed.
      rebufferingGoal: 0.5,
      bufferBehind: FULL_BUFFER_BEHIND_SEC,
      // A segment that has not landed in 10s is not coming at this rendition;
      // fail it so ABR can step down instead of sitting on a 30s timeout.
      retryParameters: { maxAttempts: 2, baseDelay: 400, backoffFactor: 2, fuzzFactor: 0.5, timeout: 8_000 },
    },
  });
  await created.attach(getVideoElement());
  created.addEventListener('error', (event) => {
    const error = (event as unknown as { detail: shaka.util.Error }).detail;
    trackLog.d(`video: Shaka error ${error.code} (severity ${error.severity})`, loaded);
  });
  // Auto moves between renditions as it measures the connection; the switcher shows where it landed.
  for (const event of ['adaptation', 'variantchanged'] as const) {
    created.addEventListener(event, () => reportActive(created));
  }
  player = created;
  return created;
}

/** Holds the picture at [quality] or caps cleanly to 144p when only the miniplayer surface is showing. */
function configureQuality(target: shaka.Player, quality: VideoQuality, miniOnly: boolean, heights: number[] = []) {
  target.configure({
    streaming: {
      bufferingGoal: miniOnly ? MINI_BUFFER_GOAL_SEC : FULL_BUFFER_GOAL_SEC,
      bufferBehind: miniOnly ? MINI_BUFFER_BEHIND_SEC : FULL_BUFFER_BEHIND_SEC,
    },
    abr: {
      enabled: !miniOnly && quality === 'auto',
      // Start near 720p and ramp: a 6 Mbps opening estimate put Auto straight
      // on 1080p, competing with the audio stream and stalling the picture.
      defaultBandwidthEstimate: miniOnly ? MINI_START_BPS : AUTO_START_BPS,
      // Measure over a long window and step down sooner than up, so a slow
      // connection settles at a rendition it can hold. A 4s interval let the
      // estimate (competing with the audio stream) bounce the picture
      // between the bottom and top renditions.
      switchInterval: 8,
      bandwidthDowngradeTarget: 0.85,
      bandwidthUpgradeTarget: 0.8,
      restrictions: {
        maxHeight: miniOnly ? MINI_VIDEO_MAX_HEIGHT : quality === 'auto' ? AUTO_MAX_HEIGHT : Infinity,
        // Auto in full screen holds at least 360p (or the best a smaller
        // video offers): 144p is the miniplayer's tier, never Auto's floor.
        minHeight:
          !miniOnly && quality === 'auto' && heights.length
            ? Math.min(AUTO_MIN_HEIGHT, Math.max(...heights))
            : 0,
      },
    },
  });
}

function reportActive(target: shaka.Player) {
  const active = target.getVariantTracks().find((t) => t.active);
  useVideo.setState({ activeHeight: active?.height ?? null });
}

/** The deck in front changed track, or recovered it: show its picture, if it has one. */
export function followVideo(engine: YouTubeEngine, audio: HTMLAudioElement): void {
  source = { engine, audio };
  nullStreamKeeps = 0;
  listen(audio);
  void refresh();
}

/** Nothing is playing: drop the picture. */
export function stopVideo(): void {
  source = null;
  nullStreamKeeps = 0;
  if (tierTimer) clearTimeout(tierTimer);
  tierTimer = null;
  void refresh();
}

useVideo.subscribe((state, previous) => {
  const hadSurface = previous.surfaces > 0;
  const hasSurface = state.surfaces > 0;
  const wasMiniOnly = hadSurface && previous.fullSurfaces === 0;
  const isMiniOnly = hasSurface && state.fullSurfaces === 0;
  if (!wasMiniOnly && isMiniOnly && loadedMini === false) {
    // Full surface just went away: wait out the flicker before dropping to
    // 144p. If it comes back inside the delay, nothing reloads at all.
    if (tierTimer) clearTimeout(tierTimer);
    tierTimer = setTimeout(() => {
      tierTimer = null;
      void refresh();
    }, TIER_DOWNGRADE_DELAY_MS);
    return;
  }
  if (hasSurface !== hadSurface || isMiniOnly !== wasMiniOnly || state.quality !== previous.quality) {
    if (tierTimer) clearTimeout(tierTimer);
    tierTimer = null;
    void refresh();
  }
});

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    const video = getVideoElement();
    if (document.hidden) {
      if (!video.paused) video.pause();
    } else {
      sync();
    }
  });
}

/** Serialised: overlapping refreshes (mini -> full -> mini in quick
 * succession, or a quality pick mid-load) used to interleave their
 * unload/load awaits, so a stale mini (144p) load could finish last and
 * stick in the full-screen player. Chaining makes the last request win. */
function refresh(): Promise<void> {
  refreshChain = refreshChain.then(refreshOnce, refreshOnce);
  return refreshChain;
}

async function refreshOnce(): Promise<void> {
  const run = ++generation;
  const { surfaces, fullSurfaces, quality } = useVideo.getState();
  const miniOnly = surfaces > 0 && fullSurfaces === 0;
  const wanted = source && surfaces > 0 ? source : null;
  const stream = wanted
    ? await wanted.engine
        // Always the full ladder, even mini-only: a mini-capped manifest held
        // only 144p, so every mini<->full surface change had to unload and
        // reload the manifest (the 144p <-> 1080p flip in the log). The
        // mini cap is applied by ABR restrictions + variant choice below;
        // Shaka only downloads the selected rendition's segments.
        .videoStream(miniOnly && quality !== 'auto' ? null : quality === 'auto' ? null : quality, miniOnly && quality !== 'auto' ? MINI_VIDEO_MAX_HEIGHT : null)
        .catch(() => null)
    : null;
  if (run !== generation) return;
  if (!stream) {
    // A transient "no stream" (the audio deck mid-swap between YouTube and
    // an addon copy clears its direct session) must not tear the picture
    // down: unloading cleared videoId, which unmounted the theater surface,
    // which dropped the tier to 144p mini, whose load set videoId again and
    // bounced back to full — the 144/1080 flip-flop. Keep the last picture
    // and ask again shortly; only a settled absence unloads.
    if (wanted && loaded && useVideo.getState().videoId === loaded && nullStreamKeeps < 3) {
      nullStreamKeeps++;
      setTimeout(() => void refresh(), 1500);
      return;
    }
    await unload();
    return;
  }
  nullStreamKeeps = 0;
  if (stream.videoId === loaded && quality === loadedQuality && miniOnly === loadedMini) return;
  // Same picture, only the surface tier changed (mini <-> full) on Auto:
  // retune ABR and pick the tier's variant in place. Unloading/reloading
  // the manifest here was the 144p <-> 1080p flip (judder + rebuffer each
  // time the theater opened or closed).
  if (stream.videoId === loaded && quality === 'auto' && loadedQuality === 'auto' && player) {
    loadedMini = miniOnly;
    configureQuality(player, quality, miniOnly, stream.heights);
    const variants = player.getVariantTracks().filter((t) => t.height);
    const pick = miniOnly
      ? variants.reduce((a, b) => ((b.height ?? Infinity) < (a.height ?? Infinity) ? b : a), variants[0]!)
      : variants.filter((t) => (t.height ?? 0) <= AUTO_MAX_HEIGHT).reduce((a, b) => ((b.height ?? 0) > (a.height ?? 0) ? b : a), variants[0]!);
    if (pick && !pick.active) player.selectVariantTrack(pick, true);
    reportActive(player);
    trackLog.i(`video: tier ${miniOnly ? 'mini' : 'full'} in place, no reload`, stream.videoId);
    sync();
    return;
  }
  // Publish the rendition list now, before the load: the quality button
  // reads heights, and waiting for the first frame made it appear late.
  useVideo.setState({ heights: stream.heights, aspect: stream.aspect });
  // A quality or mini/full tier change reloads the same picture, picking up where it was.
  // Its surface stays on screen through the swap so we avoid flashing back to static art.
  const resumeAt = wanted!.audio.currentTime;
  await unload(stream.videoId === loaded);
  loaded = stream.videoId;
  loadedQuality = quality;
  loadedMini = miniOnly;
  const video = getVideoElement();
  try {
    const shakaPlayer = await ensurePlayer();
    configureQuality(shakaPlayer, quality, miniOnly, stream.heights);
    await shakaPlayer.load(`data:application/dash+xml;base64,${btoa(stream.manifest)}`, resumeAt, 'application/dash+xml');
    if (run !== generation) return;
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      await new Promise<void>((resolve) => video.addEventListener('loadeddata', () => resolve(), { once: true }));
    }
    if (run !== generation) return;
    if (miniOnly && quality === 'auto') {
      // Full-ladder manifest (see above): pin the mini tier explicitly,
      // ABR is off in mini and the default variant could start at the top.
      const variants = shakaPlayer.getVariantTracks().filter((t) => t.height);
      const lowest = variants.reduce((a, b) => ((b.height ?? Infinity) < (a.height ?? Infinity) ? b : a), variants[0]!);
      if (lowest && !lowest.active) shakaPlayer.selectVariantTrack(lowest, true);
    }
    const active = shakaPlayer.getVariantTracks().find((t) => t.active);
    const label = miniOnly ? `mini ${active?.height ?? '?'}p` : quality === 'auto' ? 'auto' : qualityLabel(quality);
    trackLog.i(`video: ${active?.height ?? '?'}p ${active?.videoCodec ?? ''} (${label})`, stream.videoId);
    loadFailures.delete(`${stream.videoId}|${miniOnly}|${quality}`);
    useVideo.setState({ videoId: stream.videoId, aspect: stream.aspect, heights: stream.heights, activeHeight: active?.height ?? null });
    sync();
    timer ??= setInterval(sync, SYNC_EVERY_MS);
  } catch (error) {
    if (run !== generation) return;
    trackLog.w(`video: couldn't load the picture: ${error instanceof Error ? error.message : String(error)}`, stream.videoId);
    const wasShowing = useVideo.getState().videoId === stream.videoId;
    loaded = null;
    loadedQuality = null;
    loadedMini = null;
    // Keep videoId when this picture was on screen: clearing it unmounts
    // the theater surface, drops the tier to 144p mini, and its successful
    // load remounts full screen to fail again — flip-flopping forever.
    // The last frame holds while one bounded retry runs.
    if (!wasShowing) useVideo.setState({ videoId: null });
    // If a picked height won't decode/play, step down to the closest available
    // lower rendition before falling all the way back to Auto.
    if (!miniOnly && quality !== 'auto') {
      const nextLower = stream.heights.find((h) => h < quality);
      if (nextLower !== undefined) {
        trackLog.w(`video: ${qualityLabel(quality)} wouldn't play; trying ${qualityLabel(nextLower)}`, stream.videoId);
        setVideoQuality(nextLower);
        return;
      }
      trackLog.w(`video: ${qualityLabel(quality)} wouldn't play; back to Auto`, stream.videoId);
      setVideoQuality('auto');
      return;
    }
    const key = `${stream.videoId}|${miniOnly}|${quality}`;
    const failures = (loadFailures.get(key) ?? 0) + 1;
    loadFailures.set(key, failures);
    if (failures < 2) setTimeout(() => void refresh(), 1200);
  }
}

/** Stops the picture player; [keepPicture] keeps Shaka attached for a seamless same-video reload. */
async function unload(keepPicture = false): Promise<void> {
  if (timer) clearInterval(timer);
  timer = null;
  loaded = null;
  loadedQuality = null;
  loadedMini = null;
  if (!keepPicture) {
    useVideo.setState({ videoId: null, heights: [], activeHeight: null });
    if (player) {
      await player.destroy().catch(() => {});
      player = null;
    }
    const video = getVideoElement();
    if (video.getAttribute('src') || video.src) {
      video.removeAttribute('src');
      video.load();
    }
    collectGarbage();
    return;
  }
  await player?.unload().catch(() => {});
}

const onAudioSeek = () => sync(true);
const onAudioWaiting = () => {
  audioWaiting = true;
  sync();
};
const onAudioPlaying = () => {
  audioWaiting = false;
  sync();
};
const onAudioTick = () => sync();

function listen(audio: HTMLAudioElement) {
  if (listening === audio) return;
  // 'seeking', not only 'seeked': the audio clock jumps to the target at once
  // and then buffers there, sometimes for seconds. Waiting for 'seeked' left
  // the picture playing (and buffering) the old spot meanwhile, then yanked
  // it over — the freeze-and-jump on every aage-peeche.
  const wiring: [string, () => void][] = [
    ['seeking', onAudioSeek],
    ['seeked', onAudioSeek],
    ['waiting', onAudioWaiting],
    ['playing', onAudioPlaying],
    ['canplay', onAudioPlaying],
    ['play', onAudioTick],
    ['pause', onAudioTick],
    ['ratechange', onAudioTick],
  ];
  for (const [type, handler] of wiring) {
    listening?.removeEventListener(type, handler);
    audio.addEventListener(type, handler);
  }
  audioWaiting = false;
  listening = audio;
}

/**
 * Holds the picture to the audio: same play state, same rate, the same moment.
 * [explicitSeek] is the listener aage-peeche-ing: the picture jumps to the
 * target at once, past the rate limit and buffering guards below — those
 * exist for drift, not for a seek the listener just asked for. Rapid seeks
 * coalesce naturally: each new target simply replaces the last, and a target
 * the picture is already at (or already seeking to) is skipped.
 */
function sync(explicitSeek = false) {
  const audio = source?.audio;
  const video = getVideoElement();
  if (!audio || !loaded || useVideo.getState().videoId !== loaded || video.readyState < HTMLMediaElement.HAVE_METADATA) return;
  if (typeof document !== 'undefined' && document.hidden) {
    if (!video.paused) video.pause();
    return;
  }
  const drift = video.currentTime - audio.currentTime;
  if (explicitSeek && Math.abs(drift) > SEEK_DRIFT_SEC) {
    lastSeekAt = Date.now();
    video.currentTime = audio.currentTime;
    video.playbackRate = audio.playbackRate;
  }
  // The audio clock is frozen buffering at the seek target (or mid-song).
  // Hold the picture paused on that frame instead of letting it play on from
  // the old spot: it ran ahead of the frozen audio, drift tripped the seek
  // below, and the picture was yanked back every second — seek pe atakta tha.
  // The 250ms timer (and 'playing') resumes it the moment the audio flows.
  if (!audio.paused && (audio.seeking || audioWaiting)) {
    // Hold on the target frame once it is actually in hand. While the
    // picture is still seeking/buffering toward it, pausing starved the
    // segment load and the frame sat frozen; let it run (muted) until it
    // reaches the audio, then hold. Drift past the seek threshold jumps.
    const frameReady = !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
    if (frameReady && Math.abs(drift) <= SEEK_DRIFT_SEC) {
      if (!video.paused) video.pause();
    } else if (Math.abs(drift) > SEEK_DRIFT_SEC && !video.seeking) {
      lastSeekAt = Date.now();
      video.currentTime = audio.currentTime;
      if (video.paused) void video.play().catch(() => {});
    } else if (video.paused && !frameReady) {
      void video.play().catch(() => {});
    }
    return;
  }
  // While the picture is buffering its clock stands still, so drift grows on
  // its own. Seeking then (every 250ms tick, as before) aborted the segment
  // loads that would have ended the stall — the video buffered forever.
  // Only jump when the target is already buffered, the drift is large, or
  // the audio itself paused/seeked; and at most once a second.
  const targetBuffered = (() => {
    for (let i = 0; i < video.buffered.length; i++) {
      if (audio.currentTime >= video.buffered.start(i) && audio.currentTime <= video.buffered.end(i)) return true;
    }
    return false;
  })();
  const buffering = video.seeking || video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA;
  const maySeek =
    Math.abs(drift) > SEEK_DRIFT_SEC &&
    Date.now() - lastSeekAt > 1000 &&
    (targetBuffered || Math.abs(drift) > 2.5 || audio.paused || !buffering);
  if (maySeek) {
    lastSeekAt = Date.now();
    video.currentTime = audio.currentTime;
    video.playbackRate = audio.playbackRate;
  } else if (Math.abs(drift) <= SEEK_DRIFT_SEC && !audio.paused) {
    // Catch up (or wait) over about a second, rather than jumping.
    const nudge = driftNudge(drift);
    video.playbackRate = audio.playbackRate * (1 + nudge);
  } else {
    video.playbackRate = audio.playbackRate;
  }
  if (audio.paused && !video.paused) video.pause();
  else if (!audio.paused && video.paused) void video.play().catch(() => {});
}

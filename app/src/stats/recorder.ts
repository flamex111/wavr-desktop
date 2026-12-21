import { getPlayhead, usePlayer, type NowPlaying } from '@/state/player';
import { playThresholdSec, upsertPlayEvent, type PlayEvent } from './listeningStats';

/**
 * Feeds listening stats from the player store, the desktop counterpart of the
 * phone's ListeningRecorder: sample every few seconds while audio is actually
 * playing and credit the wall-clock time since the last sample. Position is
 * never used to measure listening (seeking can't inflate it, pausing adds
 * nothing); it is only read to spot a repeat-one wrap into a new session.
 *
 * Deliberately a subscriber + timer outside state/player.ts, so playback code
 * is untouched. Started once from AppShell, like startHistoryReporting.
 */

/** Sample cadence; a shade under the phone's, so short listens still register. */
const SAMPLE_MS = 5_000;
/**
 * Most one sample may contribute (phone: MAX_STEP_MS 8s). A late tick still
 * counts in full; the unbounded gap across a pause/sleep does not.
 */
const MAX_STEP_SEC = 8;

interface Session {
  event: PlayEvent;
  /** Last sample that credited time; null while paused/buffering. */
  lastSampleAt: number | null;
  /** Playhead at the last sample, for repeat-one wrap detection. */
  lastPlayheadSec: number | null;
}

let session: Session | null = null;

function startSession(track: NowPlaying, now: number): Session {
  return {
    event: {
      id: `${now}-${track.videoId}`,
      videoId: track.videoId,
      title: track.title,
      artist: track.artist,
      artworkUrl: track.artworkUrl,
      seconds: 0,
      plays: 0,
      timestamp: now,
      durationSec: track.durationSec,
    },
    lastSampleAt: null,
    lastPlayheadSec: null,
  };
}

/** One sample. Exported for tests; the timer/subscription below drive it live. */
export function sampleListening(now = Date.now()): void {
  const { nowPlaying, status } = usePlayer.getState();

  if (!nowPlaying || status !== 'playing') {
    // Paused/buffering/loading/error/idle: stop the clock, keep the session so
    // a resume continues the same listen (and can't count the play twice).
    // A different track arriving while paused replaces it on the next sample.
    if (session) session.lastSampleAt = null;
    if (!nowPlaying) session = null;
    return;
  }

  const playheadSec = getPlayhead()?.sec ?? null;
  const wrapped =
    session !== null &&
    session.event.videoId === nowPlaying.videoId &&
    session.lastPlayheadSec !== null &&
    playheadSec !== null &&
    session.event.durationSec > 0 &&
    session.lastPlayheadSec >= session.event.durationSec - 10 &&
    playheadSec < 10;

  if (!session || session.event.videoId !== nowPlaying.videoId || wrapped) {
    // New track (or repeat-one restart): anchor the clock, credit nothing yet.
    // The few seconds before the first sample are the accepted undercount.
    session = startSession(nowPlaying, now);
    session.lastSampleAt = now;
    session.lastPlayheadSec = playheadSec;
    return;
  }

  // Keep display metadata fresh (title/artwork often land after the hint).
  session.event.title = nowPlaying.title || session.event.title;
  session.event.artist = nowPlaying.artist || session.event.artist;
  session.event.artworkUrl = nowPlaying.artworkUrl ?? session.event.artworkUrl;
  if (nowPlaying.durationSec > 0) session.event.durationSec = nowPlaying.durationSec;
  session.lastPlayheadSec = playheadSec;

  if (session.lastSampleAt === null) {
    session.lastSampleAt = now; // resumed: anchor, don't credit the pause
    return;
  }
  const step = Math.min(MAX_STEP_SEC, Math.max(0, (now - session.lastSampleAt) / 1000));
  session.lastSampleAt = now;
  if (step <= 0) return;

  session.event.seconds += step;
  if (session.event.plays === 0 && session.event.seconds >= playThresholdSec(session.event.durationSec)) {
    session.event.plays = 1;
  }
  upsertPlayEvent({ ...session.event });
}

/** Starts recording; returns a stop function. Safe to call once from AppShell. */
export function startListeningRecorder(): () => void {
  const timer = window.setInterval(() => sampleListening(), SAMPLE_MS);
  // React promptly to track/status changes instead of waiting out the timer:
  // anchors a new track (or stops the clock on pause) within the same tick.
  const unsubscribe = usePlayer.subscribe((state, prev) => {
    if (state.nowPlaying?.videoId !== prev.nowPlaying?.videoId || state.status !== prev.status) {
      sampleListening();
    }
  });
  const flush = () => sampleListening();
  window.addEventListener('beforeunload', flush);
  return () => {
    window.clearInterval(timer);
    unsubscribe();
    window.removeEventListener('beforeunload', flush);
    session = null;
  };
}

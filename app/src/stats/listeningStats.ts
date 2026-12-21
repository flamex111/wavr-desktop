import { useSyncExternalStore } from 'react';

/**
 * Local listening stats + Replay basics, mirroring the phone app's concepts
 * (app/.../data/stats/ListeningRecorder.kt + ListeningStats.kt):
 *
 *  - Minutes accumulate continuously from wall-clock samples taken only while
 *    audio is playing (see recorder.ts); seeking/pausing cannot inflate them.
 *  - A *play* is counted once per track session, when enough of the track has
 *    gone by: half the track or four minutes, whichever is less, with a
 *    thirty-second floor — the same rule the phone/scrobbler uses.
 *  - Replay periods are This week (from Monday) / This month / This year /
 *    All time.
 *
 * The phone aggregates into month buckets; desktop keeps it simpler — one
 * event per track session in localStorage (track, artist, seconds listened,
 * timestamp) and aggregates on read. Nothing leaves the device.
 */

export interface PlayEvent {
  /** Session id: `${startedAt}-${videoId}`. */
  id: string;
  videoId: string;
  title: string;
  artist: string;
  artworkUrl: string | null;
  /** Seconds actually listened in this session (wall clock while playing). */
  seconds: number;
  /** 1 once the session cleared the play threshold, else 0. */
  plays: 0 | 1;
  /** Session start, epoch ms. The event is attributed to this moment. */
  timestamp: number;
  durationSec: number;
}

export type ReplayPeriod = 'week' | 'month' | 'year' | 'all';

export const REPLAY_PERIODS: { id: ReplayPeriod; label: string }[] = [
  { id: 'week', label: 'This week' },
  { id: 'month', label: 'This month' },
  { id: 'year', label: 'This year' },
  { id: 'all', label: 'All time' },
];

const STORAGE_KEY = 'wavr:listening-stats:v1';
/** ~10k sessions is years of listening and well under the localStorage quota. */
const MAX_EVENTS = 10_000;

/** Under half a minute is not a listen, however it ended (phone: PLAY_FLOOR_MS). */
export const PLAY_FLOOR_SEC = 30;
/** Past four minutes, half a track is more listening than anyone disputes. */
export const PLAY_CEILING_SEC = 4 * 60;

/** Seconds of a track that must be heard before the session counts as a play. */
export function playThresholdSec(durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return PLAY_FLOOR_SEC;
  return Math.max(PLAY_FLOOR_SEC, Math.min(durationSec / 2, PLAY_CEILING_SEC));
}

// ---- Storage -----------------------------------------------------------------

let cache: PlayEvent[] | null = null;
const listeners = new Set<() => void>();

function sanitize(raw: unknown): PlayEvent[] {
  if (!Array.isArray(raw)) return [];
  const events: PlayEvent[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Partial<PlayEvent>;
    if (typeof e.videoId !== 'string' || !e.videoId) continue;
    if (typeof e.timestamp !== 'number' || !Number.isFinite(e.timestamp)) continue;
    const seconds = typeof e.seconds === 'number' && Number.isFinite(e.seconds) ? Math.max(0, e.seconds) : 0;
    if (seconds <= 0) continue;
    events.push({
      id: typeof e.id === 'string' && e.id ? e.id : `${e.timestamp}-${e.videoId}`,
      videoId: e.videoId,
      title: typeof e.title === 'string' && e.title ? e.title : 'Unknown track',
      artist: typeof e.artist === 'string' && e.artist ? e.artist : 'Unknown artist',
      artworkUrl: typeof e.artworkUrl === 'string' ? e.artworkUrl : null,
      seconds,
      plays: e.plays === 1 ? 1 : 0,
      timestamp: e.timestamp,
      durationSec: typeof e.durationSec === 'number' && Number.isFinite(e.durationSec) ? e.durationSec : 0,
    });
  }
  return events.sort((a, b) => a.timestamp - b.timestamp).slice(-MAX_EVENTS);
}

export function loadPlayEvents(): PlayEvent[] {
  if (cache) return cache;
  try {
    cache = sanitize(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as unknown);
  } catch {
    cache = [];
  }
  return cache;
}

function persist(events: PlayEvent[]): void {
  cache = events.slice(-MAX_EVENTS);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Quota/private mode: keep the in-memory copy; stats just won't survive a restart.
  }
  for (const listener of listeners) listener();
}

/** Inserts or replaces one session event (the recorder upserts as seconds grow). */
export function upsertPlayEvent(event: PlayEvent): void {
  if (event.seconds <= 0) return;
  const events = loadPlayEvents();
  const at = events.findIndex((e) => e.id === event.id);
  persist(at >= 0 ? events.map((e, i) => (i === at ? event : e)) : [...events, event]);
}

export function clearPlayEvents(): void {
  persist([]);
}

/** Live view of the stored events; re-renders as the recorder writes. */
export function usePlayEvents(): PlayEvent[] {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => loadPlayEvents(),
    () => loadPlayEvents(),
  );
}

// ---- Aggregation ---------------------------------------------------------------

export interface RankedTrack {
  videoId: string;
  title: string;
  artist: string;
  artworkUrl: string | null;
  plays: number;
  seconds: number;
}

export interface RankedArtist {
  artist: string;
  plays: number;
  seconds: number;
  tracks: number;
}

export interface ListeningSummary {
  totalPlays: number;
  totalSeconds: number;
  minutes: number;
  distinctTracks: number;
  distinctArtists: number;
  topTracks: RankedTrack[];
  topArtists: RankedArtist[];
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Inclusive [from, to) epoch-ms range for a period, in local time. */
export function periodRange(period: ReplayPeriod, now = new Date()): { from: number; to: number } {
  const today = startOfDay(now);
  switch (period) {
    case 'week': {
      // Monday-start week, as on the phone (ReplayPeriod.THIS_WEEK).
      const dow = (now.getDay() + 6) % 7; // Mon=0 … Sun=6
      return {
        from: new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow).getTime(),
        to: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime(),
      };
    }
    case 'month':
      return {
        from: new Date(now.getFullYear(), now.getMonth(), 1).getTime(),
        to: new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime(),
      };
    case 'year':
      return {
        from: new Date(now.getFullYear(), 0, 1).getTime(),
        to: new Date(now.getFullYear() + 1, 0, 1).getTime(),
      };
    case 'all':
      return { from: 0, to: Number.POSITIVE_INFINITY };
  }
}

export function summarize(events: PlayEvent[], period: ReplayPeriod, now = new Date(), limit = 10): ListeningSummary {
  const { from, to } = periodRange(period, now);
  const inPeriod = events.filter((e) => e.timestamp >= from && e.timestamp < to);

  const tracks = new Map<string, RankedTrack>();
  const artists = new Map<string, RankedArtist & { trackIds: Set<string> }>();
  let totalPlays = 0;
  let totalSeconds = 0;

  for (const e of inPeriod) {
    totalPlays += e.plays;
    totalSeconds += e.seconds;

    const track = tracks.get(e.videoId) ?? {
      videoId: e.videoId,
      title: e.title,
      artist: e.artist,
      artworkUrl: e.artworkUrl,
      plays: 0,
      seconds: 0,
    };
    track.plays += e.plays;
    track.seconds += e.seconds;
    track.title = e.title || track.title;
    track.artist = e.artist || track.artist;
    track.artworkUrl = e.artworkUrl ?? track.artworkUrl;
    tracks.set(e.videoId, track);

    const key = e.artist.trim().toLowerCase();
    const artist = artists.get(key) ?? { artist: e.artist, plays: 0, seconds: 0, tracks: 0, trackIds: new Set<string>() };
    artist.plays += e.plays;
    artist.seconds += e.seconds;
    artist.trackIds.add(e.videoId);
    artists.set(key, artist);
  }

  const byListening = <T extends { plays: number; seconds: number }>(a: T, b: T) =>
    b.plays - a.plays || b.seconds - a.seconds;

  return {
    totalPlays,
    totalSeconds,
    minutes: Math.floor(totalSeconds / 60),
    distinctTracks: tracks.size,
    distinctArtists: artists.size,
    topTracks: [...tracks.values()].sort(byListening).slice(0, limit),
    topArtists: [...artists.values()]
      .map(({ trackIds, ...rest }) => ({ ...rest, tracks: trackIds.size }))
      .sort(byListening)
      .slice(0, limit),
  };
}

/** Plays/seconds for one local calendar day offset from today (0 = today). */
export function dayTotals(events: PlayEvent[], dayOffset = 0, now = new Date()): { plays: number; seconds: number } {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset).getTime();
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset + 1).getTime();
  let plays = 0;
  let seconds = 0;
  for (const e of events) {
    if (e.timestamp >= from && e.timestamp < to) {
      plays += e.plays;
      seconds += e.seconds;
    }
  }
  return { plays, seconds };
}

/** "3 hr 12 min" / "45 min" / "30 sec" for a listening duration. */
export function formatListening(seconds: number): string {
  const sec = Math.max(0, Math.round(seconds));
  if (sec < 60) return `${sec} sec`;
  const totalMin = Math.round(sec / 60);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (!hours) return `${totalMin} min`;
  return mins > 0 ? `${hours} hr ${mins} min` : `${hours} hr`;
}

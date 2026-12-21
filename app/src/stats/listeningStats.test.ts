// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

const player = create<{
  nowPlaying: { videoId: string; title: string; artist: string; artworkUrl: string | null; durationSec: number } | null;
  status: string;
}>()(() => ({ nowPlaying: null, status: 'idle' }));
let playheadSec: number | null = null;

vi.mock('@/state/player', () => ({
  usePlayer: player,
  getPlayhead: () => (playheadSec === null ? null : { sec: playheadSec, paused: false }),
}));

import {
  clearPlayEvents,
  dayTotals,
  loadPlayEvents,
  periodRange,
  playThresholdSec,
  summarize,
  upsertPlayEvent,
  type PlayEvent,
} from './listeningStats';
import { sampleListening } from './recorder';

function event(partial: Partial<PlayEvent>): PlayEvent {
  return {
    id: `${partial.timestamp ?? 0}-${partial.videoId ?? 'v1'}`,
    videoId: 'v1',
    title: 'Song One',
    artist: 'Artist A',
    artworkUrl: null,
    seconds: 60,
    plays: 1,
    timestamp: new Date(2026, 11, 21, 12).getTime(), // Mon 21 Dec 2026
    durationSec: 200,
    ...partial,
  };
}

beforeEach(() => {
  localStorage.clear();
  clearPlayEvents();
  player.setState({ nowPlaying: null, status: 'idle' });
  playheadSec = null;
  sampleListening(0); // reset any recorder session
});

describe('playThresholdSec (phone rule: half or 4 min, 30s floor)', () => {
  it('floors short tracks at 30s', () => {
    expect(playThresholdSec(40)).toBe(30);
    expect(playThresholdSec(0)).toBe(30);
  });
  it('uses half the track in between', () => {
    expect(playThresholdSec(200)).toBe(100);
  });
  it('caps long tracks at four minutes', () => {
    expect(playThresholdSec(3600)).toBe(240);
  });
});

describe('summarize / periods', () => {
  const now = new Date(2026, 11, 21, 18); // Monday
  const events = [
    event({ videoId: 'v1', seconds: 180, plays: 1, timestamp: new Date(2026, 11, 21, 9).getTime() }),
    event({ videoId: 'v1', seconds: 40, plays: 0, timestamp: new Date(2026, 11, 20, 9).getTime() }), // Sunday: last week
    event({ videoId: 'v2', title: 'Song Two', artist: 'Artist B', seconds: 300, plays: 1, timestamp: new Date(2026, 11, 2, 9).getTime() }),
    event({ videoId: 'v3', title: 'Old Song', artist: 'Artist A', seconds: 600, plays: 1, timestamp: new Date(2025, 5, 2, 9).getTime() }),
  ];

  it('week starts Monday', () => {
    const { from } = periodRange('week', now);
    expect(new Date(from).getDay()).toBe(1);
    expect(summarize(events, 'week', now).totalPlays).toBe(1);
    expect(summarize(events, 'week', now).totalSeconds).toBe(180);
  });

  it('month/year/all aggregate plays, minutes and rankings', () => {
    const month = summarize(events, 'month', now);
    expect(month.totalPlays).toBe(2);
    expect(month.minutes).toBe(Math.floor((180 + 40 + 300) / 60));
    expect(month.topTracks[0]?.videoId).toBe('v2'); // tied plays, more seconds
    expect(month.topArtists.map((a) => a.artist)).toEqual(['Artist B', 'Artist A']);

    expect(summarize(events, 'year', now).totalPlays).toBe(2);
    const all = summarize(events, 'all', now);
    expect(all.totalPlays).toBe(3);
    expect(all.distinctTracks).toBe(3);
    expect(all.distinctArtists).toBe(2);
    expect(all.topArtists[0]).toMatchObject({ artist: 'Artist A', plays: 2, tracks: 2 });
  });

  it('today totals only count today', () => {
    expect(dayTotals(events, 0, now)).toEqual({ plays: 1, seconds: 180 });
    expect(dayTotals(events, -1, now)).toEqual({ plays: 0, seconds: 40 });
  });
});

describe('storage', () => {
  it('upserts a session in place and survives sanitising', () => {
    upsertPlayEvent(event({ seconds: 10, plays: 0 }));
    upsertPlayEvent(event({ seconds: 45, plays: 1 }));
    expect(loadPlayEvents()).toHaveLength(1);
    expect(loadPlayEvents()[0]).toMatchObject({ seconds: 45, plays: 1 });
    expect(JSON.parse(localStorage.getItem('wavr:listening-stats:v1') ?? '[]')).toHaveLength(1);
  });
});

describe('recorder sampling', () => {
  const track = { videoId: 'v1', title: 'Song One', artist: 'Artist A', artworkUrl: null, durationSec: 60 };
  const t0 = new Date(2026, 11, 21, 12).getTime();

  it('credits wall-clock while playing, caps steps, counts the play at the threshold', () => {
    player.setState({ nowPlaying: track, status: 'playing' });
    sampleListening(t0); // anchor only
    expect(loadPlayEvents()).toHaveLength(0);

    sampleListening(t0 + 5_000);
    sampleListening(t0 + 10_000);
    expect(loadPlayEvents()[0]).toMatchObject({ seconds: 10, plays: 0 });

    // A huge gap (sleep/pause without a status change) credits at most 8s.
    sampleListening(t0 + 3_600_000);
    expect(loadPlayEvents()[0]?.seconds).toBe(18);

    // 60s track: threshold is the 30s floor.
    sampleListening(t0 + 3_605_000);
    sampleListening(t0 + 3_610_000);
    expect(loadPlayEvents()[0]).toMatchObject({ seconds: 28, plays: 0 });
    sampleListening(t0 + 3_615_000);
    expect(loadPlayEvents()[0]).toMatchObject({ seconds: 33, plays: 1 });
  });

  it('pausing adds nothing and resuming continues the same session', () => {
    player.setState({ nowPlaying: track, status: 'playing' });
    sampleListening(t0);
    sampleListening(t0 + 5_000);

    player.setState({ status: 'paused' });
    sampleListening(t0 + 600_000);
    player.setState({ status: 'playing' });
    sampleListening(t0 + 605_000); // resume anchor
    sampleListening(t0 + 610_000);

    expect(loadPlayEvents()).toHaveLength(1);
    expect(loadPlayEvents()[0]?.seconds).toBe(10);
  });

  it('a new track starts a new session', () => {
    player.setState({ nowPlaying: track, status: 'playing' });
    sampleListening(t0);
    sampleListening(t0 + 5_000);

    player.setState({ nowPlaying: { ...track, videoId: 'v2', title: 'Song Two' }, status: 'playing' });
    sampleListening(t0 + 6_000); // anchor
    sampleListening(t0 + 11_000);

    expect(loadPlayEvents().map((e) => e.videoId)).toEqual(['v1', 'v2']);
  });
});

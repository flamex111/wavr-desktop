import { describe, expect, it } from 'vitest';
import type { Track } from '@/data/music/types';
import { asEntry } from './timeline';
import { pickNextPrefetchEntry, pickUpcomingEntries, PREFETCH_AHEAD } from './prefetch';

const track = (videoId: string): Track => ({
  videoId,
  title: `Track ${videoId}`,
  artists: [{ name: 'Artist', id: null }],
  album: null,
  durationSec: 180,
  explicit: false,
  thumbnail: null,
  index: null,
  plays: null,
});

const source = { title: 'Test', type: 'playlist' as const, id: 'VL1' };

describe('pickNextPrefetchEntry', () => {
  const queue = [asEntry(track('a'), 'context', source), asEntry(track('b'), 'context', source)];

  it('picks the next upcoming track while playing normally', () => {
    const target = pickNextPrefetchEntry({
      status: 'playing',
      automix: false,
      inParty: false,
      stopAfterTrack: false,
      fadeActive: false,
      mixing: false,
      nextPlan: { kind: 'index', queue, index: 1 },
    });
    expect(target?.entry.track.videoId).toBe('b');
  });

  it('skips when paused, on repeat-one, sleeping after track, or when automix owns the back deck', () => {
    const base = {
      status: 'playing',
      automix: false,
      inParty: false,
      stopAfterTrack: false,
      fadeActive: false,
      mixing: false,
      nextPlan: { kind: 'index' as const, queue, index: 1 },
    };
    expect(pickNextPrefetchEntry({ ...base, status: 'paused' })).toBeNull();
    expect(pickNextPrefetchEntry({ ...base, nextPlan: { kind: 'repeat-one' } })).toBeNull();
    expect(pickNextPrefetchEntry({ ...base, stopAfterTrack: true })).toBeNull();
    expect(pickNextPrefetchEntry({ ...base, fadeActive: true })).toBeNull();
    expect(pickNextPrefetchEntry({ ...base, mixing: true })).toBeNull();
    expect(pickNextPrefetchEntry({ ...base, automix: true, inParty: false })).toBeNull();
    // Inside a Listen Together party, AutoMix is disabled so normal prefetch stays active.
    expect(pickNextPrefetchEntry({ ...base, automix: true, inParty: true })?.entry.track.videoId).toBe('b');
  });
});

describe('pickUpcomingEntries', () => {
  const q = ['a','b','c','d','e','f','g'].map((id) => asEntry(track(id), 'context', source));
  it('takes the next 5 queue tracks', () => {
    expect(PREFETCH_AHEAD).toBe(5);
    expect(pickUpcomingEntries(q, 0, 'off').map((e) => e.track.videoId)).toEqual(['b','c','d','e','f']);
  });
  it('stops at queue end without repeat, wraps on repeat-all, never repeats current', () => {
    expect(pickUpcomingEntries(q, 5, 'off').map((e) => e.track.videoId)).toEqual(['g']);
    expect(pickUpcomingEntries(q, 5, 'all').map((e) => e.track.videoId)).toEqual(['g','a','b','c','d']);
    expect(pickUpcomingEntries([q[0]!], 0, 'all')).toEqual([]);
  });
});

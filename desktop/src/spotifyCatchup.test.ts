import { describe, expect, it, vi } from 'vitest';

vi.mock('../../extension/lib/spotify', () => ({
  playOnDevice: async () => ({ ok: true, status: 204, attempts: 1, deviceSeen: true }),
}));
vi.mock('./configStore', () => ({
  configGet: () => ({}),
  configSet: () => {},
}));

const { advanceSegments, afterStop, catchupEnabledFromConfig, catchupKey, decideCatchup, listenedMs, planSegments } =
  await import('./spotifyCatchup');

describe('CatchupRules port (Spotishit)', () => {
  it('decide: page played 20s+ is counted, never queued again', () => {
    expect(decideCatchup(180_000, 20_000, false)).toBe('counted');
    expect(decideCatchup(180_000, 0, false)).toBe('queue');
    expect(decideCatchup(9_000, 0, false)).toBe('too-short');
    expect(decideCatchup(25_000, 5_000, false)).toBe('counted');
    expect(decideCatchup(180_000, 0, true)).toBe('excluded');
    expect(decideCatchup(60_000, 40_000, false, 15_000)).toBe('counted');
  });

  it('afterStop: uncertain replay is sent, never twice', () => {
    expect(afterStop(180_000, 20_000, true, 1)).toBe('sent');
    expect(afterStop(25_000, 5_000, true, 1)).toBe('sent');
    expect(afterStop(180_000, 0, false, 1)).toBe('retry');
    expect(afterStop(180_000, 0, false, 3)).toBe('give-up');
  });

  it('advance: progress extends, seek starts a new segment', () => {
    let segments = advanceSegments([], 0, 5_000, 5_000);
    segments = advanceSegments(segments, 5_000, 10_000, 5_000);
    expect(listenedMs(segments)).toBe(10_000);
    segments = advanceSegments(segments, 10_000, 60_000, 5_000);
    expect(segments).toHaveLength(2);
    expect(listenedMs(segments)).toBe(10_000);
  });

  it('plan: clamps to track, drops tiny parts, joins neighbours', () => {
    expect(
      planSegments(
        [
          { startMs: 0, endMs: 10_000 },
          { startMs: 10_500, endMs: 20_000 },
          { startMs: 50_000, endMs: 50_500 },
          { startMs: 90_000, endMs: 200_000 },
        ],
        120_000,
      ),
    ).toEqual([
      { startMs: 0, endMs: 20_000 },
      { startMs: 90_000, endMs: 120_000 },
    ]);
  });

  it('catchup defaults on when unset; only an explicit off is off', () => {
    expect(catchupEnabledFromConfig(undefined)).toBe(true);
    expect(catchupEnabledFromConfig(true)).toBe(true);
    expect(catchupEnabledFromConfig(false)).toBe(false);
  });

  it('key names one listen', () => {
    expect(catchupKey('abc', 1_700_000_000_500)).toBe('wavr-desktop:abc:1700000000');
  });
});

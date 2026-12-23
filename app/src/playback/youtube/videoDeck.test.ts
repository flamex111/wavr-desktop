import { describe, expect, it, vi } from 'vitest';
vi.mock('shaka-player/dist/shaka-player.compiled', () => ({ default: { Player: class {} } }));
vi.mock('@/lib/gc', () => ({ collectGarbage: () => {} }));
vi.mock('@/state/video', () => ({
  getVideoElement: () => ({ paused: true }),
  qualityLabel: (q: string) => q,
  setVideoQuality: () => {},
  useVideo: { subscribe: () => {}, getState: () => ({ surfaces: 0, fullSurfaces: 0, quality: 'auto', videoId: null }), setState: () => {} },
}));
const { driftNudge } = await import('./videoDeck');
describe('driftNudge', () => {
  it('ignores invisible drift and caps the nudge at 5%', () => {
    expect(driftNudge(0.05)).toBe(0);
    expect(driftNudge(-0.05)).toBe(0);
    expect(driftNudge(0.2)).toBe(-0.05);
    expect(driftNudge(-0.2)).toBe(0.05);
    expect(driftNudge(0.1)).toBe(-0.05);
  });
});

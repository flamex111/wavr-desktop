// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockConfigGet, mockConfigSet } = vi.hoisted(() => ({
  mockConfigGet: vi.fn(),
  mockConfigSet: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/desktop', () => ({
  desktop: {
    config: {
      get: (...args: unknown[]) => mockConfigGet(...args),
      set: (...args: unknown[]) => mockConfigSet(...args),
    },
  },
}));

import { startConfigSync } from '@/desktopConfigSync';
import { useAppleSettings } from '@/data/apple/motionArt';
import { useSpotifySettings } from '@/data/spotify/canvas';

const pushedKeys = () =>
  mockConfigSet.mock.calls.flatMap(([patch]) => Object.keys(patch as Record<string, unknown>));

beforeEach(() => {
  localStorage.clear();
  mockConfigGet.mockReset();
  mockConfigSet.mockClear();
  useAppleSettings.setState({ artistArt: true, motion: true, motionQuality: 'auto' });
  useSpotifySettings.setState({ canvas: true });
  mockConfigSet.mockClear();
});

describe('desktopConfigSync animated-artwork toggles', () => {
  it('does not overwrite saved Apple/Canvas toggles with defaults before reading them', async () => {
    let resolveGet!: (value: unknown) => void;
    mockConfigGet.mockReturnValue(new Promise((resolve) => (resolveGet = resolve)));
    const stop = startConfigSync();

    // Nothing animated-art related is written while the saved config loads.
    expect(pushedKeys()).not.toContain('apple');
    expect(pushedKeys()).not.toContain('spotify');

    resolveGet({
      apple: { artistArt: false, motion: false, motionQuality: 'low' },
      spotify: { canvas: false },
    });
    await vi.waitFor(() => {
      expect(useAppleSettings.getState().motion).toBe(false);
      expect(useSpotifySettings.getState().canvas).toBe(false);
    });
    expect(useAppleSettings.getState().artistArt).toBe(false);
    expect(useAppleSettings.getState().motionQuality).toBe('low');
    stop?.();
  });

  it('a toggle changed while the saved config loads wins over the saved value', async () => {
    let resolveGet!: (value: unknown) => void;
    mockConfigGet.mockReturnValue(new Promise((resolve) => (resolveGet = resolve)));
    const stop = startConfigSync();

    useAppleSettings.getState().setMotion(false);
    useSpotifySettings.getState().setCanvas(false);
    resolveGet({ apple: { motion: true }, spotify: { canvas: true } });

    await vi.waitFor(() => expect(mockConfigGet).toHaveBeenCalled());
    await Promise.resolve();
    expect(useAppleSettings.getState().motion).toBe(false);
    expect(useSpotifySettings.getState().canvas).toBe(false);
    expect(mockConfigSet).toHaveBeenCalledWith({ apple: expect.objectContaining({ motion: false }) });
    expect(mockConfigSet).toHaveBeenCalledWith({ spotify: { canvas: false } });
    stop?.();
  });
});

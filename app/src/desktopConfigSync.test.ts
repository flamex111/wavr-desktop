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
import { useUi } from '@/state/ui';
import { usePlayer } from '@/state/player';
import { useArtworkMode } from '@/data/artworkMode';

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

  it('hydrates appearance and player settings, applying them live', async () => {
    mockConfigGet.mockResolvedValue({
      appearance: { theme: 'light', glassBlur: 28, fullScreenTheme: 'glassy', artworkMode: 'static', artworkModeDefaultV2: true },
      player: { autoplay: false, crossfadeSec: 6, showNerdStats: true },
    });
    const stop = startConfigSync();
    await vi.waitFor(() => {
      expect(useUi.getState().theme).toBe('light');
      expect(usePlayer.getState().autoplay).toBe(false);
    });
    expect(useUi.getState().glassBlur).toBe(28);
    expect(document.documentElement.style.getPropertyValue('--wavr-glass-blur')).toBe('28px');
    expect(useUi.getState().fullScreenTheme).toBe('glassy');
    expect(useArtworkMode.getState().mode).toBe('static');
    expect(usePlayer.getState().crossfadeSec).toBe(6);
    expect(usePlayer.getState().showNerdStats).toBe(true);
    // A later change pushes live.
    mockConfigSet.mockClear();
    useUi.getState().setGlassBlur(8);
    expect(mockConfigSet).toHaveBeenCalledWith({
      appearance: expect.objectContaining({ glassBlur: 8 }),
    });
    stop?.();
  });
});

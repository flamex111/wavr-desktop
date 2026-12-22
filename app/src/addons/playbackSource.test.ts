// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config', () => ({ config: { desktop: true } }));

import type { AddonConfig } from './store';

const { activeAddons, providersOf, useAddons } = await import('./store');

const addon = (patch: Partial<AddonConfig>): AddonConfig => ({
  id: 'a1',
  label: 'Unified',
  baseUrl: 'https://addon.example/quality',
  enabled: true,
  qualityOptions: [],
  pickedQuality: null,
  wavrAuth: null,
  downloadsAllowed: null,
  ...patch,
});

describe('Playback Source', () => {
  beforeEach(() => {
    useAddons.setState({ sources: [], playbackSource: 'auto' });
  });

  it('auto asks enabled addons, then built-in Monochrome', () => {
    useAddons.setState({ sources: [addon({}), addon({ id: 'off', enabled: false })] });
    expect(activeAddons().map((s) => s.id)).toEqual(['a1', 'monochrome']);
  });

  it('monochrome asks only the built-in source', () => {
    useAddons.setState({ sources: [addon({})], playbackSource: 'monochrome' });
    expect(activeAddons().map((s) => s.id)).toEqual(['monochrome']);
  });

  it('tidal pins a generic addon to ?sources=tidal and skips Monochrome', () => {
    useAddons.setState({ sources: [addon({})], playbackSource: 'tidal' });
    const active = activeAddons();
    expect(active.map((s) => s.id)).toEqual(['a1']);
    expect(new URL(active[0]!.baseUrl).searchParams.get('sources')).toBe('tidal');
    // The stored config is not rewritten.
    expect(useAddons.getState().sources[0]!.baseUrl).toBe('https://addon.example/quality');
  });

  it('qobuz asks only the addon that names Qobuz', () => {
    useAddons.setState({
      sources: [
        addon({ id: 'tidal-one', label: 'Tidal Lossless' }),
        addon({ id: 'qobuz-one', label: 'Unified', baseUrl: 'https://addon.example/q?sources=qobuz,tidal' }),
      ],
      playbackSource: 'qobuz',
    });
    const active = activeAddons();
    expect(active.map((s) => s.id)).toEqual(['qobuz-one']);
    expect(new URL(active[0]!.baseUrl).searchParams.get('sources')).toBe('qobuz');
  });

  it('tidal/qobuz with no addon asks nothing (YouTube fallback, no invented source)', () => {
    useAddons.setState({ sources: [], playbackSource: 'tidal' });
    expect(activeAddons()).toEqual([]);
  });

  it('reads providers from label, host and ?sources=', () => {
    expect(providersOf(addon({ label: 'Qobuz Hi-Res' }))).toEqual(['qobuz']);
    expect(providersOf(addon({ baseUrl: 'https://tidal.example/x?sources=qobuz' })).sort()).toEqual(['qobuz', 'tidal']);
    expect(providersOf(addon({}))).toEqual([]);
  });
});

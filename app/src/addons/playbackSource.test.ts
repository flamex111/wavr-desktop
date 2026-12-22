// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config', () => ({ config: { desktop: true } }));

import type { AddonConfig } from './store';

const { activeAddons, isSourceEnabled, officialVideoEnabled, providersOf, useAddons } = await import('./store');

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
    useAddons.setState({ sources: [], playbackSource: 'auto', sourceEnabled: {} });
  });

  it('auto asks enabled addons, then the built-ins in source-list order', () => {
    useAddons.setState({ sources: [addon({}), addon({ id: 'off', enabled: false })] });
    expect(activeAddons().map((s) => s.id)).toEqual(['a1', 'qobuz', 'tidal', 'monochrome', 'jiosaavn', 'soundcloud']);
  });

  it('auto honours each built-in toggle, defaulting every source on', () => {
    expect(isSourceEnabled('jiosaavn')).toBe(true);
    expect(officialVideoEnabled()).toBe(true);
    useAddons.getState().setSourceEnabled('tidal', false);
    useAddons.getState().setSourceEnabled('soundcloud', false);
    useAddons.getState().setSourceEnabled('official-video', false);
    expect(activeAddons().map((s) => s.id)).toEqual(['qobuz', 'monochrome', 'jiosaavn']);
    expect(officialVideoEnabled()).toBe(false);
    // A toggled-off built-in is not asked even when Playback Source picks it.
    useAddons.setState({ playbackSource: 'tidal' });
    expect(activeAddons().map((s) => s.id)).toEqual([]);
  });

  it('monochrome asks only the built-in source', () => {
    useAddons.setState({ sources: [addon({})], playbackSource: 'monochrome' });
    expect(activeAddons().map((s) => s.id)).toEqual(['monochrome']);
  });

  it('tidal asks the built-in first, then pins a generic addon to ?sources=tidal', () => {
    useAddons.setState({ sources: [addon({})], playbackSource: 'tidal' });
    const active = activeAddons();
    expect(active.map((s) => s.id)).toEqual(['tidal', 'a1']);
    expect(new URL(active[1]!.baseUrl).searchParams.get('sources')).toBe('tidal');
    // The stored config is not rewritten.
    expect(useAddons.getState().sources[0]!.baseUrl).toBe('https://addon.example/quality');
  });

  it('qobuz asks the built-in, then only the addon that names Qobuz', () => {
    useAddons.setState({
      sources: [
        addon({ id: 'tidal-one', label: 'Tidal Lossless' }),
        addon({ id: 'qobuz-one', label: 'Unified', baseUrl: 'https://addon.example/q?sources=qobuz,tidal' }),
      ],
      playbackSource: 'qobuz',
    });
    const active = activeAddons();
    expect(active.map((s) => s.id)).toEqual(['qobuz', 'qobuz-one']);
    expect(new URL(active[1]!.baseUrl).searchParams.get('sources')).toBe('qobuz');
  });

  it('tidal/qobuz with no addon still asks the built-in', () => {
    useAddons.setState({ sources: [], playbackSource: 'tidal' });
    expect(activeAddons().map((s) => s.id)).toEqual(['tidal']);
    useAddons.setState({ sources: [], playbackSource: 'qobuz' });
    expect(activeAddons().map((s) => s.id)).toEqual(['qobuz']);
  });

  it('reads providers from label, host and ?sources=', () => {
    expect(providersOf(addon({ label: 'Qobuz Hi-Res' }))).toEqual(['qobuz']);
    expect(providersOf(addon({ baseUrl: 'https://tidal.example/x?sources=qobuz' })).sort()).toEqual(['qobuz', 'tidal']);
    expect(providersOf(addon({}))).toEqual([]);
  });
});

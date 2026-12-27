import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: () => 'C:\\tmp',
    on: () => {},
    whenReady: () => Promise.resolve(),
    quit: () => {},
  },
  BrowserWindow: class {},
  ipcMain: {
    handle: () => {},
    on: () => {},
  },
  Menu: {
    buildFromTemplate: (items: unknown[]) => items,
  },
  nativeImage: {
    createFromPath: () => ({}),
  },
  powerMonitor: {
    on: () => {},
  },
  screen: {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
  },
  Tray: class {},
}));

const { buildTrayMenuTemplate, cleanMiniPlayerPosition,
  cleanMiniSize, computeTrayPopupBounds, formatTrayTooltip, normalizeTrayState, resolveTrayRpc, shouldShowMiniLyrics, shouldShowMiniPlayer } = await import('./tray');

describe('tray', () => {
  it('normalizes playback state and sanitizes artwork URLs safely', () => {
    expect(normalizeTrayState(null)).toBeNull();
    expect(
      normalizeTrayState({
        hasTrack: 1,
        playing: 1,
        hasNext: 0,
        shuffle: 1,
        repeat: 'one',
        muted: 1,
        canRate: 1,
        canRadio: 1,
        radioActive: 1,
        liked: 1,
        title: '  Let Down  ',
        artist: '  Radiohead  ',
        artworkUrl: 'https://lh3.googleusercontent.com/cover.jpg',
        lyricLine: '  Let down and hanging around  ',
        lyricNext: 'Crushed like a bug in the ground',
        lyricWords: [
          { text: 'Let', startMs: 1000, endMs: 1400 },
          { text: 'कि', startMs: 1400, endMs: 1800 },
          { text: '  ', startMs: 1800, endMs: 2000 },
          { text: 'down', startMs: 'soon', endMs: 2200 },
        ],
        lyricPositionMs: 1250.6,
        lyricPlaying: 1,
      }),
    ).toEqual({
      hasTrack: true,
      playing: true,
      hasNext: false,
      shuffle: true,
      repeat: 'one',
      muted: true,
      canRate: true,
      canRadio: true,
      radioActive: true,
      liked: true,
      title: 'Let Down',
      artist: 'Radiohead',
      artworkUrl: 'https://lh3.googleusercontent.com/cover.jpg',
      lyricLine: 'Let down and hanging around',
      lyricNext: 'Crushed like a bug in the ground',
      lyricUpcoming: [],
      lyricWords: [
        { text: 'Let', startMs: 1000, endMs: 1400 },
        { text: 'कि', startMs: 1400, endMs: 1800 },
      ],
      lyricPositionMs: 1251,
      lyricPlaying: true,
      positionMs: null,
      durationMs: null,
      miniArtTransition: true,
      lyricShadow: true,
      lyricStyle: 'classic',
      lyricScale: 1,
      lyricColorMode: 'silver',
      lyricCustomColor: '#c9d6e2',
      lyricPosition: 'center',
      ambientEnabled: true,
      ambientIntensity: 0.45,
      lyricSentAt: null,
    });

    expect(
      normalizeTrayState({
        hasTrack: false,
        playing: false,
        hasNext: false,
        repeat: 'bogus',
        title: '   ',
        artist: undefined,
        artworkUrl: 'javascript:alert(1)',
      }),
    ).toEqual({
      hasTrack: false,
      playing: false,
      hasNext: false,
      shuffle: false,
      repeat: 'off',
      muted: false,
      canRate: false,
      canRadio: false,
      radioActive: false,
      liked: false,
      title: null,
      artist: null,
      artworkUrl: null,
      lyricLine: null,
      lyricNext: null,
      lyricUpcoming: [],
      lyricWords: null,
      lyricPositionMs: null,
      lyricPlaying: false,
      positionMs: null,
      durationMs: null,
      miniArtTransition: true,
      lyricShadow: true,
      lyricStyle: 'classic',
      lyricScale: 1,
      lyricColorMode: 'silver',
      lyricCustomColor: '#c9d6e2',
      lyricPosition: 'center',
      ambientEnabled: true,
      ambientIntensity: 0.45,
      lyricSentAt: null,
    });
  });

  it('positions the custom glass popup cleanly above bottom taskbars and below top taskbars', () => {
    const workArea = { x: 0, y: 0, width: 1920, height: 1032 };
    const bottomBounds = computeTrayPopupBounds(
      { x: 1760, y: 1036, width: 24, height: 40 },
      { x: 1772, y: 1050 },
      workArea,
      268,
      290,
    );
    // Centered on the tray icon and hovering cleanly above the bottom taskbar.
    expect(bottomBounds.x).toBe(1638);
    expect(bottomBounds.y).toBe(734);
    expect(bottomBounds.width).toBe(268);
    expect(bottomBounds.height).toBe(290);

    const topWorkArea = { x: 0, y: 40, width: 1920, height: 1040 };
    const topBounds = computeTrayPopupBounds(
      { x: 1700, y: 0, width: 24, height: 40 },
      { x: 1712, y: 20 },
      topWorkArea,
      268,
      290,
    );
    expect(topBounds.y).toBe(48);
  });

  it('formats tray tooltip with active track or app name', () => {
    expect(
      formatTrayTooltip({
        hasTrack: false,
        playing: false,
        hasNext: false,
        shuffle: false,
        repeat: 'off',
        muted: false,
        canRate: false,
        canRadio: false,
        radioActive: false,
        liked: false,
        title: null,
        artist: null,
        artworkUrl: null,
        lyricLine: null,
        lyricNext: null,
      }),
    ).toBe('wavr');

    expect(
      formatTrayTooltip({
        hasTrack: true,
        playing: true,
        hasNext: true,
        shuffle: false,
        repeat: 'off',
        muted: false,
        canRate: true,
        canRadio: true,
        radioActive: false,
        liked: false,
        title: 'Paranoid Android',
        artist: 'Radiohead',
        artworkUrl: null,
        lyricLine: null,
        lyricNext: null,
      }),
    ).toBe('Paranoid Android — Radiohead • wavr');
  });

  it('builds fallback menu template cleanly', () => {
    const onAction = vi.fn();
    const template = buildTrayMenuTemplate(
      {
        hasTrack: true,
        playing: true,
        hasNext: true,
        shuffle: true,
        repeat: 'all',
        muted: false,
        canRate: true,
        canRadio: true,
        radioActive: false,
        liked: false,
        title: 'Simon & Garfunkel',
        artist: 'Bridge Over Troubled Water',
        artworkUrl: null,
        lyricLine: null,
        lyricNext: null,
      },
      { windowVisible: true, onAction, onShow: vi.fn(), onHide: vi.fn(), onQuit: vi.fn() },
    );

    expect(template[0]).toMatchObject({
      label: 'Simon && Garfunkel — Bridge Over Troubled Water',
      enabled: false,
    });
    expect(template.find((item) => item.label === 'Minimize to Tray')).toBeDefined();
    expect(() => resolveTrayRpc({ id: 999, ok: true })).not.toThrow();
  });

  it('restores a saved mini-player position only when it is a real point', () => {
    expect(cleanMiniPlayerPosition({ x: 120.4, y: 860.6 })).toEqual({ x: 120, y: 861 });
    expect(cleanMiniPlayerPosition({ x: '120', y: 860 })).toBeNull();
    expect(cleanMiniPlayerPosition({ x: Number.NaN, y: 0 })).toBeNull();
    expect(cleanMiniPlayerPosition(null)).toBeNull();
  });

  it('shows the mini player when a track starts while minimized, unless dismissed', () => {
    const base = {
      hasTrack: true, miniVisible: false, dismissed: false,
      hasWindow: true, windowVisible: true, windowMinimized: true,
    };
    expect(shouldShowMiniPlayer(base)).toBe(true);
    expect(shouldShowMiniPlayer({ ...base, windowVisible: false, windowMinimized: false })).toBe(true);
    expect(shouldShowMiniPlayer({ ...base, dismissed: true })).toBe(false);
    expect(shouldShowMiniPlayer({ ...base, miniVisible: true })).toBe(false);
    expect(shouldShowMiniPlayer({ ...base, hasTrack: false })).toBe(false);
    expect(shouldShowMiniPlayer({ ...base, windowMinimized: false })).toBe(false);
    expect(shouldShowMiniPlayer({ ...base, hasWindow: false })).toBe(false);
  });

  it('shows the floating lyrics section only with the mini player, when enabled', () => {
    const base = { miniMode: true, enabled: true, hasTrack: true, dismissed: false };
    expect(shouldShowMiniLyrics(base)).toBe(true);
    expect(shouldShowMiniLyrics({ ...base, miniMode: false })).toBe(false);
    expect(shouldShowMiniLyrics({ ...base, enabled: false })).toBe(false);
    expect(shouldShowMiniLyrics({ ...base, hasTrack: false })).toBe(false);
    expect(shouldShowMiniLyrics({ ...base, dismissed: true })).toBe(false);
  });
});


describe('cleanMiniSize', () => {
  const limits = { minWidth: 260, maxWidth: 560, minHeight: 100, maxHeight: 240 };
  it('clamps a saved mini size and falls back on junk', () => {
    expect(cleanMiniSize({ width: 900, height: 40 }, { width: 320, height: 118 }, limits)).toEqual({ width: 560, height: 100 });
    expect(cleanMiniSize({ width: 400, height: 160 }, { width: 320, height: 118 }, limits)).toEqual({ width: 400, height: 160 });
    expect(cleanMiniSize(null, { width: 320, height: 118 }, limits)).toEqual({ width: 320, height: 118 });
    expect(cleanMiniSize({ width: 'wide' }, { width: 320, height: 118 }, limits)).toEqual({ width: 320, height: 118 });
  });
});

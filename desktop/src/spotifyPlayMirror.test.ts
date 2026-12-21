import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  BrowserWindow: class {},
  ipcMain: { on: () => {}, handle: () => {} },
  session: { defaultSession: { cookies: { get: async () => [] } } },
}));
vi.mock('../../extension/lib/spotify', () => ({
  playOnDevice: async () => ({ ok: true, status: 204 }),
}));
vi.mock('./configStore', () => ({
  configGet: () => ({}),
  configSet: () => {},
}));

const { isLanded, landWaitExpired, pagePositionAt, parseSpotifyTrackUri, shouldAlign, trackIdOfUri, wentOnByItself } =
  await import('./spotifyPlayMirror');
const { PLAY_COUNT_CONSOLE_PREFIX, spotifyPlayMirrorPageScript } = await import('./spotifyPlayMirrorPage');

const ID = '4uLU6hMCjMI75M1A2tKUQC';
const URI = `spotify:track:${ID}`;

describe('parseSpotifyTrackUri', () => {
  it('accepts a full track URI', () => {
    expect(parseSpotifyTrackUri(URI)).toBe(URI);
  });

  it('accepts a pending Spotify row videoId', () => {
    expect(parseSpotifyTrackUri(`spotify:${ID}`)).toBe(URI);
  });

  it('accepts an open.spotify.com track link', () => {
    expect(parseSpotifyTrackUri(`https://open.spotify.com/track/${ID}?si=abc`)).toBe(URI);
  });

  it('refuses anything that is not a track', () => {
    expect(parseSpotifyTrackUri(null)).toBeNull();
    expect(parseSpotifyTrackUri('')).toBeNull();
    expect(parseSpotifyTrackUri('dQw4w9WgXcQ')).toBeNull();
    expect(parseSpotifyTrackUri(`spotify:album:${ID}`)).toBeNull();
    expect(parseSpotifyTrackUri(`https://open.spotify.com/playlist/${ID}`)).toBeNull();
    expect(parseSpotifyTrackUri('spotify:track:short')).toBeNull();
  });
});

describe('trackIdOfUri', () => {
  it('extracts the id', () => {
    expect(trackIdOfUri(URI)).toBe(ID);
    expect(trackIdOfUri('spotify:track:nope')).toBeNull();
  });
});

describe('pagePositionAt', () => {
  const page = { positionMs: 10_000, timestampMs: 1_000, paused: false, buffering: false, durationMs: 200_000 };

  it('extrapolates the anchored position while playing', () => {
    expect(pagePositionAt(page, 6_000)).toBe(15_000);
  });

  it('does not extrapolate while paused or buffering', () => {
    expect(pagePositionAt({ ...page, paused: true }, 6_000)).toBe(10_000);
    expect(pagePositionAt({ ...page, buffering: true }, 6_000)).toBe(10_000);
  });

  it('caps at the duration and reports no media as -1', () => {
    expect(pagePositionAt(page, 999_000)).toBe(200_000);
    expect(pagePositionAt({ ...page, positionMs: -1 }, 6_000)).toBe(-1);
  });
});

describe('shouldAlign', () => {
  it('leaves the landing offset alone', () => {
    // Page landed 5 s behind and plays at the same speed: not drift.
    expect(shouldAlign(15_000, 20_000, 5_000, 60_000)).toBe(false);
  });

  it('aligns divergence beyond the offset, past the interval', () => {
    expect(shouldAlign(10_000, 20_000, 5_000, 60_000)).toBe(true);
    expect(shouldAlign(10_000, 20_000, 5_000, 5_000)).toBe(false);
  });
});

describe('wentOnByItself / isLanded', () => {
  it('pauses a page playing another track', () => {
    expect(wentOnByItself('spotify:track:other', URI, false, false)).toBe(true);
    expect(wentOnByItself(URI, URI, false, false)).toBe(false);
    expect(wentOnByItself('spotify:ad:1', URI, true, false)).toBe(false);
    expect(wentOnByItself('spotify:track:other', URI, false, true)).toBe(false);
  });

  it('lands only on the right track, playing, on an active device', () => {
    expect(isLanded(URI, URI, false, true)).toBe(true);
    expect(isLanded(URI, URI, false, null)).toBe(true);
    expect(isLanded(URI, URI, false, false)).toBe(false);
    expect(isLanded(URI, URI, true, true)).toBe(false);
    expect(isLanded(null, URI, false, true)).toBe(false);
  });
});

describe('landWaitExpired', () => {
  it('gives up a start that never lands, after the deadline', () => {
    expect(landWaitExpired(1_000, 30_000, false)).toBe(false);
    expect(landWaitExpired(1_000, 62_000, false)).toBe(true);
  });

  it('never expires while an ad is playing or before waiting starts', () => {
    expect(landWaitExpired(1_000, 999_000, true)).toBe(false);
    expect(landWaitExpired(0, 999_000, false)).toBe(false);
  });
});

describe('spotifyPlayMirrorPageScript', () => {
  it('bakes in the device name and short-ads flag and parses', () => {
    const script = spotifyPlayMirrorPageScript('Web Player (Chrome)', true);
    expect(script).toContain('var DEVICE_NAME = "Web Player (Chrome)";');
    expect(script).toContain('var shortAds = true;');
    expect(script).toContain(PLAY_COUNT_CONSOLE_PREFIX);
    expect(script).not.toContain('__DEVICE_NAME_JSON__');
    expect(() => new Function(script)).not.toThrow();
  });
});

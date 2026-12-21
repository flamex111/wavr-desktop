// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/extension/useSpotifyAuth', () => ({ useSpotifySignedIn: () => false }));

const { entryToItem, entryToTrack, useSpotifyCatalogue } = await import('./catalogue');

describe('Spotify catalogue default', () => {
  it('is ON unless explicitly turned off', () => {
    expect(useSpotifyCatalogue.getState().on).toBe(true);
  });
});

describe('entryToTrack', () => {
  it('turns a Home track entry into a matchable Spotify track', () => {
    expect(
      entryToTrack({ kind: 'track', id: 'abc', title: 'Song', subtitle: 'Artist', imageUrl: 'https://img' }),
    ).toEqual({ id: 'abc', title: 'Song', artist: 'Artist', album: null, durationMs: 0, imageUrl: 'https://img' });
  });

  it('refuses non-tracks, which stay shelf items', () => {
    const album = { kind: 'album' as const, id: 'alb', title: 'Album', subtitle: 'Artist', imageUrl: null };
    expect(entryToTrack(album)).toBeNull();
    expect(entryToItem(album).kind).toBe('spotify-album');
  });
});

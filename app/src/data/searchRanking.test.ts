import { describe, expect, it } from 'vitest';
import { isBusySearchError, rankSearchResults } from './searchRanking';

const track = (title: string, artist: string) => ({ title, artist });
const rank = (items: ReturnType<typeof track>[], query: string) =>
  rankSearchResults(items, query, (t) => ({ title: t.title, artist: t.artist })).map((t) => `${t.title} — ${t.artist}`);

describe('rankSearchResults', () => {
  it('puts the official song above sped-up, slowed, karaoke and cover twins', () => {
    expect(
      rank(
        [
          track('Starboy (Sped Up)', 'Speedy'),
          track('Starboy - Karaoke Version', 'Karaoke Kings'),
          track('Starboy (slowed + reverb)', 'lofi lab'),
          track('Starboy', 'Cover Crew'),
          track('Starboy', 'The Weeknd'),
        ],
        'starboy',
      )[0],
    ).toBe('Starboy — The Weeknd');
  });

  it('does not penalise a variant the listener asked for', () => {
    expect(
      rank([track('Starboy', 'The Weeknd'), track('Starboy (Sped Up)', 'Speedy')], 'starboy sped up')[0],
    ).toBe('Starboy (Sped Up) — Speedy');
  });

  it('rewards the named artist and keeps server order as the tiebreak', () => {
    expect(
      rank([track('Mood', 'Someone Else'), track('Mood', '24kGoldn')], 'mood 24kgoldn')[0],
    ).toBe('Mood — 24kGoldn');
    expect(rank([track('Alpha', 'A'), track('Beta', 'B')], 'gamma')).toEqual(['Alpha — A', 'Beta — B']);
  });
});

describe('isBusySearchError', () => {
  it('recognises busy / rate-limited answers only', () => {
    expect(isBusySearchError(new Error('Spotify is busy (429)'))).toBe(true);
    expect(isBusySearchError({ status: 503 })).toBe(true);
    expect(isBusySearchError(new Error('No such album'))).toBe(false);
  });
});

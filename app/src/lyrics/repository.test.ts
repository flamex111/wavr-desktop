// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { line } from './model';
import { lookupLyrics } from './repository';
import { useLyricsSettings } from './settings';

vi.mock('./http', () => ({ lyricsGet: async () => null }));
vi.mock('./providers', () => ({
  lrclib: async () => ({ lines: [line(1000, 'line timed')], ttml: '<tt/>' }),
  // QQ's stand-in for an instrumental: "this song has no lyrics, please enjoy".
  betterLyricsPortato: async () => ({
    lines: [line(0, '此歌曲为没有填词的纯音乐，请您欣赏', { words: [{ startMs: 0, endMs: 5000, text: '此歌曲为没有填词的纯音乐，请您欣赏', syllables: [] }] })],
    ttml: '<tt/>',
  }),
  lyricsPlus: async () => ({
    lines: [line(1000, 'word', { words: [{ startMs: 1000, endMs: 1500, text: 'word', syllables: [] }] })],
    ttml: '<tt/>',
  }),
  // Line-synced TTML in disguise: one sentence-length span per line.
  betterLyrics: async () => ({
    lines: [1000, 4000].map((timeMs) =>
      line(timeMs, 'the whole sentence at once', {
        words: [{ startMs: timeMs, endMs: timeMs + 2000, text: 'the whole sentence at once', syllables: [] }],
      }),
    ),
    ttml: '<tt/>',
  }),
  unison: async () => ({
    lines: [1000, 4000].map((timeMs) =>
      line(timeMs, 'word by word', {
        words: ['word', 'by', 'word'].map((text, i) => ({
          startMs: timeMs + i * 400,
          endMs: timeMs + (i + 1) * 400,
          text,
          syllables: [],
        })),
      }),
    ),
    ttml: null,
  }),
}));

describe('lookupLyrics', () => {
  it('asks again when "prefer syllable timing" changes', async () => {
    useLyricsSettings.setState({ order: ['lrclib', 'lyrics-plus'], disabled: [], preferSyllables: false });
    const track = { videoId: 'abcdefghijk', title: 'Song', artist: 'Artist', durationMs: 180_000, album: null };

    expect((await lookupLyrics(track))?.source).toBe('lrclib');
    useLyricsSettings.setState({ preferSyllables: true });
    expect((await lookupLyrics(track))?.source).toBe('lyrics-plus');
  });

  it('a sentence-span source does not beat a real word-timed source', async () => {
    useLyricsSettings.setState({ order: ['better-lyrics', 'unison'], disabled: [], preferSyllables: true });
    const track = { videoId: 'sentence12a', title: 'Song', artist: 'Artist', durationMs: 180_000, album: null };
    const result = await lookupLyrics(track);
    expect(result?.source).toBe('unison');
    expect(result?.wordSynced).toBe(true);
    expect(result?.strongWordSync).toBe(true);
  });

  it('line-timed fallback still displays word by word', async () => {
    useLyricsSettings.setState({ order: ['better-lyrics'], disabled: [], preferSyllables: true });
    const track = { videoId: 'sentence12b', title: 'Song', artist: 'Artist', durationMs: 180_000, album: null };
    const result = await lookupLyrics(track);
    expect(result?.source).toBe('better-lyrics');
    expect(result?.wordSynced).toBe(false);
    expect(result?.displayTtml).toContain('>the</span>');
    expect(result?.displayTtml).toContain('>sentence</span>');
    expect(result?.displayTtml).not.toContain('>the whole sentence at once</span>');
  });

  it("passes over a source that answers an instrumental with QQ's no-lyrics notice", async () => {
    useLyricsSettings.setState({ order: ['better-lyrics-portato', 'lrclib'], disabled: [], preferSyllables: false });
    const track = { videoId: 'instrumenta', title: 'Instrumental', artist: 'Artist', durationMs: 180_000, album: null };

    expect((await lookupLyrics(track))?.source).toBe('lrclib');
  });
});

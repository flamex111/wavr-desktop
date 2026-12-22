// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { displayWords, isWordSynced, line, lyricsTimingQuality, normalizedSyllables, wordsFromRuns, type LyricSyllable } from './model';
import { parseTtml } from './parse';
import { writeTtml } from './ttml';

const part = (startChar: number, endChar: number, startMs = 0, endMs = 100): LyricSyllable => ({
  startMs,
  endMs,
  startChar,
  endChar,
});

describe('normalizedSyllables', () => {
  it('never starts a syllable inside a Devanagari letter and its matra', () => {
    // "कि" is क + ि: a boundary between them would draw the matra alone.
    expect(normalizedSyllables([part(0, 1), part(1, 2)], 'कि')).toEqual([]);
  });

  it('keeps the timing of a part that snaps to the end of the word', () => {
    // "aकि": the matra's part snaps to the end and is merged into "कि", not dropped.
    expect(normalizedSyllables([part(0, 1, 0, 100), part(1, 2, 100, 200), part(2, 3, 200, 400)], 'aकि')).toEqual([
      { startMs: 0, endMs: 100, startChar: 0, endChar: 1 },
      { startMs: 100, endMs: 400, startChar: 1, endChar: 3 },
    ]);
  });

  it('keeps a conjunct together', () => {
    // "क्ष" is क + ् + ष, one grapheme cluster.
    expect(normalizedSyllables([part(0, 2), part(2, 3)], 'क्ष')).toEqual([]);
  });

  it('keeps a mark with the letter before it while still splitting real boundaries', () => {
    // "aकि": a | क + ि. The second boundary lands inside कि and moves past it.
    const spans = normalizedSyllables([part(0, 1), part(1, 2), part(2, 3)], 'aकि');
    expect(spans.map((s) => [s.startChar, s.endChar])).toEqual([
      [0, 1],
      [1, 3],
    ]);
  });

  it('preserves ordinary Latin syllable splits', () => {
    const spans = normalizedSyllables([part(0, 2), part(2, 5)], 'hello');
    expect(spans.map((s) => [s.startChar, s.endChar])).toEqual([
      [0, 2],
      [2, 5],
    ]);
  });

  it('handles Gurmukhi clusters', () => {
    // "ਸਤਿ" is ਸ + ਤਿ: the vowel sign stays with ਤ.
    const spans = normalizedSyllables([part(0, 1), part(1, 2), part(2, 3)], 'ਸਤਿ');
    expect(spans.map((s) => [s.startChar, s.endChar])).toEqual([
      [0, 1],
      [1, 3],
    ]);
  });

  it('keeps a Gurmukhi conjunct together across its virama', () => {
    // "ਕ੍ਰਿਪਾ" segments as ਕ੍ + ਰਿ + ਪਾ; a span may not start at ਰ, or ਕ੍ loses its join.
    const spans = normalizedSyllables(
      [part(0, 2), part(2, 4), part(4, 6)],
      'ਕ੍ਰਿਪਾ',
    );
    expect(spans.map((s) => [s.startChar, s.endChar])).toEqual([
      [0, 4],
      [4, 6],
    ]);
  });
});

describe('Indic TTML round trip', () => {
  it('does not split a letter from its matra when writing TTML back out', () => {
    const ttml =
      '<tt xmlns="http://www.w3.org/ns/ttml"><body><div>' +
      '<p begin="0.000" end="2.000"><span begin="0.000" end="1.000">क</span><span begin="1.000" end="2.000">ि</span></p>' +
      '</div></body></tt>';
    const [line] = parseTtml(ttml).filter((l) => l.text);
    expect(line!.text).toBe('कि');
    expect(line!.words[0]!.syllables).toEqual([]);
    const written = writeTtml([line!]);
    expect(written).toContain('कि');
    expect(written).not.toMatch(/क<\/span>[^<]*<span[^>]*>ि/);
  });
});


describe('word timing quality', () => {
  const sentenceSpan = (timeMs: number, text: string) =>
    line(timeMs, text, { words: [{ startMs: timeMs, endMs: timeMs + 2000, text, syllables: [] }] });
  const wordTimed = (timeMs: number, text: string) =>
    line(timeMs, text, {
      words: text.split(' ').map((w, i) => ({ startMs: timeMs + i * 400, endMs: timeMs + (i + 1) * 400, text: w, syllables: [] })),
    });

  it('a sentence-length span is not word-synced', () => {
    const l = sentenceSpan(1000, 'the whole sentence at once');
    expect(isWordSynced(l)).toBe(false);
    expect(lyricsTimingQuality([l, sentenceSpan(4000, 'another full line here')]).strong).toBe(false);
    expect(isWordSynced(wordTimed(1000, 'word by word'))).toBe(true);
    expect(lyricsTimingQuality([wordTimed(0, 'a b c'), wordTimed(2000, 'd e f')]).strong).toBe(true);
  });

  it('displayWords shares a line window over whole Hindi words', () => {
    const words = displayWords(line(1000, 'कि है क्षत्रिय', { sungUntilMs: 4000 }));
    expect(words.map((w) => w.text)).toEqual(['कि', 'है', 'क्षत्रिय']);
    expect(words[0]!.startMs).toBe(1000);
    expect(words.at(-1)!.endMs).toBe(4000);
    for (let i = 1; i < words.length; i++) expect(words[i]!.startMs).toBeGreaterThan(words[i - 1]!.startMs);
  });

  it('displayWords uses a sentence span window and keeps real words untouched', () => {
    const span = sentenceSpan(2000, 'one two three');
    const words = displayWords(span);
    expect(words.map((w) => w.text)).toEqual(['one', 'two', 'three']);
    expect(words[0]!.startMs).toBe(2000);
    expect(words.at(-1)!.endMs).toBe(4000);
    const real = wordTimed(0, 'a b');
    expect(displayWords(real)).toBe(real.words);
  });

  it('runs split between a letter and its matra join back into one word', () => {
    const words = wordsFromRuns([
      { startMs: 0, endMs: 300, raw: 'क ' },
      { startMs: 300, endMs: 600, raw: 'ि ' },
      { startMs: 600, endMs: 900, raw: 'है' },
    ]);
    expect(words.map((w) => w.text)).toEqual(['कि', 'है']);
    const conjunct = wordsFromRuns([
      { startMs: 0, endMs: 300, raw: 'क् ' },
      { startMs: 300, endMs: 600, raw: 'ष' },
    ]);
    expect(conjunct.map((w) => w.text)).toEqual(['क्ष']);
  });
});

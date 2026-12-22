import { displayWords, isGap, isWordSynced, normalizedSyllables, type LyricLine, type LyricWord } from './model';

/**
 * Writes lyric lines as the TTML am-lyrics reads (prompt §10.2: every result
 * reaches it through its `ttml` property, so it makes no requests of its own).
 * Apple-sourced documents are passed through untouched instead; this is for
 * everything else: LRC, karaoke, JSON and plain text.
 *
 * - Word-timed lines: one `<span>` per syllable, adjacent within a word and
 *   separated by a space between words, which is how am-lyrics (like Apple)
 *   tells a syllable from a word. Syllable boundaries are re-normalized here
 *   too, so a span can never start inside a Devanagari grapheme cluster
 *   (between a letter and its matra, or inside a conjunct), whoever built
 *   the lines.
 * - With `interpolateWords` (the display document), a line the provider only
 *   timed as a whole still gets one span per word, its window shared out by
 *   grapheme count (model.displayWords), so the highlight moves word by word
 *   instead of sweeping the full sentence. The saved document leaves this
 *   off: estimated boundaries are for drawing, not for keeping.
 * - The answering vocal: a `ttm:role="x-bg"` span holding its own spans.
 * - Line-timed lines: a bare `<p begin end>`; am-lyrics sweeps them whole.
 * - Untimed lyrics: paragraphs with no times, which am-lyrics shows unsynced.
 * - Duets: two voices, `v1` (a person) and `v2` (typed "other", so a song that
 *   opens on the answering side starts on the right), which am-lyrics lays
 *   out with the same alternation rule as LyricAlignments.kt.
 */

const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const clock = (ms: number) => (Math.max(0, ms) / 1000).toFixed(3);

function spansOf(words: LyricWord[]): string {
  return words
    .map((word) => {
      const syllables = normalizedSyllables(word.syllables, word.text);
      if (!syllables.length) {
        return `<span begin="${clock(word.startMs)}" end="${clock(word.endMs)}">${escape(word.text)}</span>`;
      }
      return syllables
        .map(
          (s) =>
            `<span begin="${clock(s.startMs)}" end="${clock(s.endMs)}">${escape(word.text.slice(s.startChar, s.endChar))}</span>`,
        )
        .join('');
    })
    .join(' ');
}

export function writeTtml(
  lines: LyricLine[],
  language = 'en',
  { interpolateWords = false }: { interpolateWords?: boolean } = {},
): string {
  const sung = lines.filter((l) => !isGap(l));
  const timed = sung.some((l) => l.timeMs > 0 || l.words.length);
  const wordTimed = sung.some((l) => isWordSynced(l) || (interpolateWords && l.timeMs > 0));
  const duet = sung.some((l) => l.alignment === 'end');

  const paragraphs = sung.map((l, index) => {
    const agent = duet ? ` ttm:agent="${l.alignment === 'end' ? 'v2' : 'v1'}"` : '';
    if (!timed) return `<p${agent}>${escape(l.text)}</p>`;
    const next = sung[index + 1]?.timeMs;
    const words = interpolateWords ? displayWords(l, next) : isWordSynced(l) ? l.words : [];
    if (words.length) {
      const backgroundWords = l.background
        ? interpolateWords
          ? displayWords(l.background, next)
          : isWordSynced(l.background)
            ? l.background.words
            : []
        : [];
      const lastEnd = Math.max(words.at(-1)!.endMs, backgroundWords.at(-1)?.endMs ?? 0);
      const background = backgroundWords.length
        ? ` <span ttm:role="x-bg">${spansOf(backgroundWords)}</span>`
        : l.background?.text
          ? ` <span ttm:role="x-bg">${escape(l.background.text)}</span>`
          : '';
      return `<p begin="${clock(l.timeMs)}" end="${clock(lastEnd)}"${agent}>${spansOf(words)}${background}</p>`;
    }
    // A line-timed answering vocal has no timing of its own to hang under the
    // lead, so it stays in the line, as the provider wrote it.
    const text = l.background ? `${l.text} ${l.background.text}` : l.text;
    const end = l.sungUntilMs ?? next ?? l.timeMs + 5000;
    return `<p begin="${clock(l.timeMs)}" end="${clock(Math.max(end, l.timeMs))}"${agent}>${escape(text)}</p>`;
  });

  const agents = duet ? '<ttm:agent type="person" xml:id="v1"/><ttm:agent type="other" xml:id="v2"/>' : '';
  return (
    `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" ` +
    `xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xml:lang="${escape(language)}" ` +
    `itunes:timing="${wordTimed ? 'Word' : timed ? 'Line' : 'None'}">` +
    `<head><metadata>${agents}</metadata></head><body><div>${paragraphs.join('')}</div></body></tt>`
  );
}

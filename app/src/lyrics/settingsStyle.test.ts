import { describe, expect, it } from 'vitest';
import {
  LYRIC_STYLES,
  clampAmbientIntensity,
  clampLyricScale,
  useLyricsSettings,
} from './settings';

describe('lyric style and ambient lighting settings', () => {
  it('keeps Classic as the default style and exposes extra Verci-inspired styles', () => {
    expect(LYRIC_STYLES[0]?.id).toBe('classic');
    expect(LYRIC_STYLES.length).toBeGreaterThanOrEqual(8);
    expect(useLyricsSettings.getState().lyricStyle).toBe('classic');
  });

  it('clamps font scale and ambient intensity safely', () => {
    expect(clampLyricScale(0.1)).toBe(0.75);
    expect(clampLyricScale(3.0)).toBe(1.5);
    expect(clampLyricScale(1.15)).toBe(1.15);
    expect(clampLyricScale(Number.NaN)).toBe(1.0);

    expect(clampAmbientIntensity(0.01)).toBe(0.15);
    expect(clampAmbientIntensity(2.5)).toBe(1.0);
    expect(clampAmbientIntensity(0.62)).toBe(0.62);
    expect(clampAmbientIntensity(Number.NaN)).toBe(0.45);
  });

  it('sanitizes invalid hydrated values without throwing', () => {
    useLyricsSettings.getState().hydrate({
      lyricStyle: 'invalid-style' as never,
      lyricCustomColor: 'not-a-hex',
      lyricScale: 99,
      ambientIntensity: -5,
    });
    const s = useLyricsSettings.getState();
    expect(s.lyricStyle).toBe('classic');
    expect(s.lyricCustomColor).toBe('#c9d6e2');
    expect(s.lyricScale).toBe(1.5);
    expect(s.ambientIntensity).toBe(0.15);
  });
});

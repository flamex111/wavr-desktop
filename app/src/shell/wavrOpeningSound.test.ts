import { describe, expect, it } from 'vitest';
import {
  OPENING_SOUND_FINAL_PEAK_DBFS,
  OPENING_SOUND_MASTER_GAIN,
  OPENING_SOUND_NOTES,
  OPENING_SOUND_SAMPLE_RATE,
  OPENING_SOUND_SECONDS,
  OPENING_SOUND_START_MS,
  renderOpeningSound,
  startOpeningSound,
} from './wavrOpeningSound';

const dbfs = (amplitude: number) => 20 * Math.log10(amplitude);
const peakOf = (samples: Float32Array) => Math.max(...Array.from(samples, Math.abs));
const rms = (samples: Float32Array, fromSec: number, toSec: number) => {
  const slice = samples.slice(
    Math.round(fromSec * OPENING_SOUND_SAMPLE_RATE),
    Math.round(toSec * OPENING_SOUND_SAMPLE_RATE),
  );
  return Math.sqrt(slice.reduce((sum, s) => sum + s * s, 0) / slice.length);
};

describe('opening sound synth', () => {
  it('is 1.6 s of stereo 44.1 kHz, starting 1.15 s into the opening', () => {
    const [left, right] = renderOpeningSound();
    expect(OPENING_SOUND_SAMPLE_RATE).toBe(44100);
    expect(OPENING_SOUND_SECONDS).toBe(1.6);
    expect(OPENING_SOUND_START_MS).toBe(1150);
    expect(left.length).toBe(70560);
    expect(right.length).toBe(70560);
    expect(right).toEqual(left);
  });

  it('plays 440 / 554.37 / 659.25 / 880 Hz at 0 / 0.35 / 0.70 / 1.05 s', () => {
    expect(OPENING_SOUND_NOTES).toEqual([
      { frequencyHz: 440, startSec: 0 },
      { frequencyHz: 554.37, startSec: 0.35 },
      { frequencyHz: 659.25, startSec: 0.7 },
      { frequencyHz: 880, startSec: 1.05 },
    ]);
    // Each onset is a fresh attack: energy just after it beats the decayed
    // tail just before it (the first note starts from silence).
    const [left] = renderOpeningSound();
    expect(Math.abs(left[0]!)).toBeLessThan(0.001);
    for (const { startSec } of OPENING_SOUND_NOTES.slice(1)) {
      expect(rms(left, startSec, startSec + 0.08)).toBeGreaterThan(rms(left, startSec - 0.08, startSec));
    }
  });

  it('peaks near -18 dBFS after the half-volume master gain', () => {
    const [left] = renderOpeningSound();
    expect(OPENING_SOUND_MASTER_GAIN).toBe(0.5);
    expect(dbfs(peakOf(left) * OPENING_SOUND_MASTER_GAIN)).toBeCloseTo(-18, 1);
    expect(OPENING_SOUND_FINAL_PEAK_DBFS).toBeCloseTo(-18.02, 2);
  });

  it('stays silent when music is already playing', () => {
    expect(startOpeningSound(true)).toBeNull();
  });
});

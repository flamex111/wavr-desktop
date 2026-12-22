/**
 * The opening SFX, synthesised exactly to spec (no audio asset):
 *
 * - Four notes — 440, 554.37, 659.25, 880 Hz — starting at 0, 0.35, 0.70
 *   and 1.05 s relative to the sound, which itself starts 1.15 s into the
 *   3.25 s opening (the pen reveal; see WavrOpening.tsx).
 * - Each note is a sine plus its second harmonic at 0.25 amplitude, with a
 *   fast (2.5 ms time-constant) attack and an exp(-3.2t) decay.
 * - A 110 Hz sine swell underneath, rising and falling over the whole clip.
 * - 1.6 s, stereo, 44.1 kHz. The rendered buffer peaks at -12 dBFS and is
 *   played through a half-volume (0.5) master gain, so what is heard peaks
 *   near -18 dBFS.
 *
 * The caller decides silence: if music is already playing when the reveal
 * starts, it passes `musicAlreadyPlaying` and nothing is scheduled. A click
 * skip fades the master gain to zero over 300 ms via `stop(300)`.
 */

export const OPENING_SOUND_SAMPLE_RATE = 44100;
export const OPENING_SOUND_SECONDS = 1.6;
export const OPENING_SOUND_START_MS = 1150;
export const OPENING_SOUND_MASTER_GAIN = 0.5;
/** Peak of the rendered buffer, before the half-volume master gain. */
export const OPENING_SOUND_BUFFER_PEAK_DBFS = -12;
/** Peak as heard: -12 dBFS through a 0.5 gain is -18.02 dBFS. */
export const OPENING_SOUND_FINAL_PEAK_DBFS =
  OPENING_SOUND_BUFFER_PEAK_DBFS + 20 * Math.log10(OPENING_SOUND_MASTER_GAIN);

export const OPENING_SOUND_NOTES: ReadonlyArray<{ frequencyHz: number; startSec: number }> = [
  { frequencyHz: 440, startSec: 0 },
  { frequencyHz: 554.37, startSec: 0.35 },
  { frequencyHz: 659.25, startSec: 0.7 },
  { frequencyHz: 880, startSec: 1.05 },
];

const HARMONIC_AMPLITUDE = 0.25;
const DECAY_PER_SECOND = 3.2;
const ATTACK_TIME_CONSTANT_SEC = 0.0025;
const SWELL_FREQUENCY_HZ = 110;
const SWELL_AMPLITUDE = 0.3;

/**
 * Renders the stereo clip (identical channels, so the peak is exact in
 * both). Pure and deterministic, so tests and the preview video can render
 * the very samples the app plays.
 */
export function renderOpeningSound(): [Float32Array, Float32Array] {
  const frames = Math.round(OPENING_SOUND_SECONDS * OPENING_SOUND_SAMPLE_RATE);
  const mono = new Float32Array(frames);

  for (let i = 0; i < frames; i++) {
    const t = i / OPENING_SOUND_SAMPLE_RATE;
    let sample = 0;

    for (const note of OPENING_SOUND_NOTES) {
      const dt = t - note.startSec;
      if (dt < 0) continue;
      const envelope = (1 - Math.exp(-dt / ATTACK_TIME_CONSTANT_SEC)) * Math.exp(-DECAY_PER_SECOND * dt);
      const phase = 2 * Math.PI * note.frequencyHz * dt;
      sample += envelope * (Math.sin(phase) + HARMONIC_AMPLITUDE * Math.sin(2 * phase));
    }

    // 110 Hz swell: sin^2 window, silent at both ends, fullest mid-clip.
    const swellWindow = Math.sin((Math.PI * t) / OPENING_SOUND_SECONDS) ** 2;
    sample += SWELL_AMPLITUDE * swellWindow * Math.sin(2 * Math.PI * SWELL_FREQUENCY_HZ * t);

    mono[i] = sample;
  }

  let peak = 0;
  for (const sample of mono) peak = Math.max(peak, Math.abs(sample));
  const scale = 10 ** (OPENING_SOUND_BUFFER_PEAK_DBFS / 20) / peak;
  for (let i = 0; i < frames; i++) mono[i] = mono[i]! * scale;

  return [mono, new Float32Array(mono)];
}

export interface OpeningSound {
  /** Fades the master gain to zero over `fadeMs`, then closes the context. */
  stop: (fadeMs: number) => void;
}

/**
 * Starts the sound now (the caller calls this at 1.15 s into the opening).
 * Returns null — silence — when music is already playing, or when the
 * platform keeps the context suspended, rather than playing late.
 */
export function startOpeningSound(musicAlreadyPlaying: boolean): OpeningSound | null {
  return null; // opening sound removed
  if (musicAlreadyPlaying) return null;
  try {
    const ctx = new AudioContext({ sampleRate: OPENING_SOUND_SAMPLE_RATE });
    const [left, right] = renderOpeningSound();
    const buffer = ctx.createBuffer(2, left.length, OPENING_SOUND_SAMPLE_RATE);
    buffer.copyToChannel(left as Float32Array<ArrayBuffer>, 0);
    buffer.copyToChannel(right as Float32Array<ArrayBuffer>, 1);

    const master = ctx.createGain();
    master.gain.value = OPENING_SOUND_MASTER_GAIN;
    master.connect(ctx.destination);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(master);
    source.start();
    source.stop(ctx.currentTime + OPENING_SOUND_SECONDS + 0.05);

    let stopped = false;
    const stop = (fadeMs: number) => {
      if (stopped) return;
      stopped = true;
      const t = ctx.currentTime;
      master.gain.cancelScheduledValues(t);
      master.gain.setValueAtTime(master.gain.value, t);
      master.gain.linearRampToValueAtTime(0, t + fadeMs / 1000);
      window.setTimeout(() => void ctx.close().catch(() => undefined), fadeMs + 60);
    };

    // Autoplay policy: Electron is configured no-user-gesture-required, but
    // if the context stays suspended the clip would start late on some
    // later gesture — drop it instead.
    void ctx
      .resume()
      .then(() => {
        if (ctx.state !== 'running') stop(0);
      })
      .catch(() => stop(0));
    // Natural end: close the context once the clip has played out.
    window.setTimeout(() => stop(60), OPENING_SOUND_SECONDS * 1000 + 100);

    return { stop };
  } catch {
    return null;
  }
}

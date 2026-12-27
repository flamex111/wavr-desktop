import { create } from 'zustand';
import { LYRICS_SOURCES, orderedSources, type LyricsSourceId } from './sources';

export const MIN_LYRICS_OFFSET_MS = -5_000;
export const MAX_LYRICS_OFFSET_MS = 5_000;
export const LYRICS_OFFSET_STEP_MS = 100;

export function normalizeLyricsOffsetMs(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(MIN_LYRICS_OFFSET_MS, Math.min(MAX_LYRICS_OFFSET_MS, Math.round(value)));
}

/** Shifts playback time by user offset: positive values delay lyrics, negative bring them forward. */
export function adjustedLyricsPositionMs(positionMs: number, offsetMs: number): number {
  return Math.max(0, positionMs - offsetMs);
}

/** Inverts [adjustedLyricsPositionMs] so tapping a lyric seeks the audio to match the displayed offset. */
export function adjustedLyricsSeekTargetSec(lineTimeMs: number, offsetMs: number): number {
  return Math.max(0, (lineTimeMs + offsetMs) / 1000);
}

export function formatLyricsOffset(offsetMs: number): string {
  const sec = offsetMs / 1000;
  return `${sec >= 0 ? '+' : ''}${sec.toFixed(1)} s`;
}

export type LyricStyleFamily = 'Default' | 'Kinetic Type' | 'Motion Scenes' | 'Magnetic' | 'Native Design';

export type LyricStyleId =
  | 'classic'
  | 'broadcast'
  | 'kinetic-glow'
  | 'ship'
  | 'fisheye'
  | 'visual'
  | 'fisheye-visual'
  | 'wall'
  | 'butter'
  | 'slot'
  | 'silk'
  | 'codestyle'
  | 'codestyle-visual'
  | 'branches'
  | 'web'
  | 'constellation'
  | 'record'
  | 'magnetic-rose'
  | 'bubble'
  | 'money'
  | 'map'
  | 'notifications';

export const LYRIC_STYLES: ReadonlyArray<{
  id: LyricStyleId;
  label: string;
  family: LyricStyleFamily;
  detail: string;
}> = [
  { id: 'classic', label: 'Classic', family: 'Default', detail: 'Standard word-synced scrolling lyrics' },
  // Kinetic Type
  { id: 'broadcast', label: 'Broadcast', family: 'Kinetic Type', detail: 'Boxed active word highlight with monochrome inline icons' },
  { id: 'kinetic-glow', label: 'Kinetic Glow', family: 'Kinetic Type', detail: 'Big bold words with spring motion and glowing active word' },
  { id: 'ship', label: 'Ship', family: 'Kinetic Type', detail: 'Words land one by one on a wall drifting in 3D' },
  { id: 'fisheye', label: 'Fisheye', family: 'Kinetic Type', detail: 'Tight stack of three words bulging through a lens' },
  { id: 'visual', label: 'Visual', family: 'Kinetic Type', detail: 'Centered stack with an icon beside words that have one' },
  { id: 'fisheye-visual', label: 'Fisheye Visual', family: 'Kinetic Type', detail: 'Lens-bulged word stack paired with expressive icons' },
  { id: 'wall', label: 'Wall', family: 'Kinetic Type', detail: 'Whole song on a rising bold wall popping word by word' },
  { id: 'butter', label: 'Butter', family: 'Kinetic Type', detail: 'Short phrases gliding in and out with a passing light' },
  { id: 'slot', label: 'Slot', family: 'Kinetic Type', detail: 'Three words at a time dropping like reels beside an icon' },
  { id: 'silk', label: 'Silk', family: 'Kinetic Type', detail: 'Words sharpening into focus where they stand' },
  // Motion Scenes
  { id: 'codestyle', label: 'Codestyle', family: 'Motion Scenes', detail: 'Lyric typed out as code under a blinking red cursor' },
  { id: 'codestyle-visual', label: 'Codestyle Visual', family: 'Motion Scenes', detail: 'Typed code lyric with inline icons' },
  { id: 'branches', label: 'Branches', family: 'Motion Scenes', detail: 'A line draws itself and each word lights a node' },
  { id: 'web', label: 'Web', family: 'Motion Scenes', detail: 'Each line spun into a web, one strand per word' },
  { id: 'constellation', label: 'Constellation', family: 'Motion Scenes', detail: 'Each line traced star by star across the night sky' },
  // Magnetic
  { id: 'record', label: 'Record', family: 'Magnetic', detail: 'Spinning dotted vinyl record that parts around your pointer' },
  { id: 'magnetic-rose', label: 'Magnetic Rose', family: 'Magnetic', detail: 'Swaying dotted rose whose petals part around your pointer' },
  // Native Design
  { id: 'bubble', label: 'Messages', family: 'Native Design', detail: 'Chat-style bubbles, one bubble for every line' },
  { id: 'money', label: 'Money', family: 'Native Design', detail: 'Song as a stream of sleek transaction cards' },
  { id: 'map', label: 'Map', family: 'Native Design', detail: 'Stylized dark city map with a glowing pin per line' },
  { id: 'notifications', label: 'Notifications', family: 'Native Design', detail: 'Lines arrive as frosted lock-screen notification stacks' },
];

export type LyricColorMode = 'silver' | 'album' | 'custom';
export type LyricPosition = 'top' | 'center' | 'bottom';
export type AmbientLightMode = 'beat' | 'breathing' | 'static';
export type AmbientColorMode = 'dual' | 'single' | 'album';

const LYRIC_STYLE_IDS = new Set<string>(LYRIC_STYLES.map((s) => s.id));
const COLOR_MODES = new Set<string>(['silver', 'album', 'custom']);
const POSITIONS = new Set<string>(['top', 'center', 'bottom']);
const AMBIENT_MODES = new Set<string>(['beat', 'breathing', 'static']);
const AMBIENT_COLOR_MODES = new Set<string>(['dual', 'single', 'album']);

/**
 * Which lyric providers are asked, and in what order, plus lyric animation style
 * and ambient edge lighting preferences. Kept in localStorage and synced to
 * desktop config/settings.json.
 */
interface LyricsSettings {
  order: LyricsSourceId[];
  disabled: LyricsSourceId[];
  preferSyllables: boolean;
  offsetMs: number;
  overlayShadow: boolean;
  lyricStyle: LyricStyleId;
  lyricScale: number;
  lyricColorMode: LyricColorMode;
  lyricCustomColor: string;
  lyricPosition: LyricPosition;
  ambientEnabled: boolean;
  ambientIntensity: number;
  ambientMode: AmbientLightMode;
  ambientColorMode: AmbientColorMode;
  ambientMotionArtwork: boolean;
  setEnabled: (id: LyricsSourceId, on: boolean) => void;
  move: (id: LyricsSourceId, by: -1 | 1) => void;
  setPreferSyllables: (on: boolean) => void;
  setOverlayShadow: (on: boolean) => void;
  setOffsetMs: (ms: number) => void;
  setLyricStyle: (style: LyricStyleId) => void;
  setLyricScale: (scale: number) => void;
  setLyricColorMode: (mode: LyricColorMode) => void;
  setLyricCustomColor: (color: string) => void;
  setLyricPosition: (position: LyricPosition) => void;
  setAmbientEnabled: (on: boolean) => void;
  setAmbientIntensity: (value: number) => void;
  setAmbientMode: (mode: AmbientLightMode) => void;
  setAmbientColorMode: (mode: AmbientColorMode) => void;
  setAmbientMotionArtwork: (on: boolean) => void;
  hydrate: (saved: Partial<Saved>) => void;
  reset: () => void;
}

const KEY = 'wavr:lyrics';
type Saved = Pick<
  LyricsSettings,
  | 'order'
  | 'disabled'
  | 'preferSyllables'
  | 'offsetMs'
  | 'overlayShadow'
  | 'lyricStyle'
  | 'lyricScale'
  | 'lyricColorMode'
  | 'lyricCustomColor'
  | 'lyricPosition'
  | 'ambientEnabled'
  | 'ambientIntensity'
  | 'ambientMode'
  | 'ambientColorMode'
  | 'ambientMotionArtwork'
>;
const OFFERED = new Set<string>(LYRICS_SOURCES.map((s) => s.id));

const DEFAULTS: Saved = {
  order: LYRICS_SOURCES.map((s) => s.id),
  disabled: [],
  preferSyllables: true,
  offsetMs: 0,
  overlayShadow: true,
  lyricStyle: 'classic',
  lyricScale: 1.0,
  lyricColorMode: 'silver',
  lyricCustomColor: '#c9d6e2',
  lyricPosition: 'center',
  ambientEnabled: true,
  ambientIntensity: 0.45,
  ambientMode: 'beat',
  ambientColorMode: 'dual',
  ambientMotionArtwork: true,
};

export function clampLyricScale(value: number): number {
  if (!Number.isFinite(value)) return DEFAULTS.lyricScale;
  return Math.max(0.75, Math.min(1.5, Math.round(value * 100) / 100));
}

export function clampAmbientIntensity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULTS.ambientIntensity;
  return Math.max(0.15, Math.min(1.0, Math.round(value * 100) / 100));
}

function sanitizeHexColor(value: unknown): string {
  if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim())) return value.trim();
  return DEFAULTS.lyricCustomColor;
}

function sanitize(saved: Partial<Saved>): Saved {
  return {
    order: orderedSources(saved.order ?? DEFAULTS.order),
    disabled: (saved.disabled ?? DEFAULTS.disabled).filter((id): id is LyricsSourceId => OFFERED.has(id)),
    preferSyllables: typeof saved.preferSyllables === 'boolean' ? saved.preferSyllables : DEFAULTS.preferSyllables,
    offsetMs: typeof saved.offsetMs === 'number' ? normalizeLyricsOffsetMs(saved.offsetMs) : DEFAULTS.offsetMs,
    overlayShadow: typeof saved.overlayShadow === 'boolean' ? saved.overlayShadow : DEFAULTS.overlayShadow,
    lyricStyle: typeof saved.lyricStyle === 'string' && LYRIC_STYLE_IDS.has(saved.lyricStyle)
      ? (saved.lyricStyle as LyricStyleId)
      : DEFAULTS.lyricStyle,
    lyricScale: typeof saved.lyricScale === 'number' ? clampLyricScale(saved.lyricScale) : DEFAULTS.lyricScale,
    lyricColorMode: typeof saved.lyricColorMode === 'string' && COLOR_MODES.has(saved.lyricColorMode)
      ? (saved.lyricColorMode as LyricColorMode)
      : DEFAULTS.lyricColorMode,
    lyricCustomColor: sanitizeHexColor(saved.lyricCustomColor),
    lyricPosition: typeof saved.lyricPosition === 'string' && POSITIONS.has(saved.lyricPosition)
      ? (saved.lyricPosition as LyricPosition)
      : DEFAULTS.lyricPosition,
    ambientEnabled: typeof saved.ambientEnabled === 'boolean' ? saved.ambientEnabled : DEFAULTS.ambientEnabled,
    ambientIntensity: typeof saved.ambientIntensity === 'number' ? clampAmbientIntensity(saved.ambientIntensity) : DEFAULTS.ambientIntensity,
    ambientMode: typeof saved.ambientMode === 'string' && AMBIENT_MODES.has(saved.ambientMode)
      ? (saved.ambientMode as AmbientLightMode)
      : DEFAULTS.ambientMode,
    ambientColorMode: typeof saved.ambientColorMode === 'string' && AMBIENT_COLOR_MODES.has(saved.ambientColorMode)
      ? (saved.ambientColorMode as AmbientColorMode)
      : DEFAULTS.ambientColorMode,
    ambientMotionArtwork: typeof saved.ambientMotionArtwork === 'boolean' ? saved.ambientMotionArtwork : DEFAULTS.ambientMotionArtwork,
  };
}

function load(): Saved {
  try {
    return sanitize(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Saved>);
  } catch {
    return DEFAULTS;
  }
}

function snapshot(state: LyricsSettings): Saved {
  return {
    order: state.order,
    disabled: state.disabled,
    preferSyllables: state.preferSyllables,
    offsetMs: state.offsetMs,
    overlayShadow: state.overlayShadow,
    lyricStyle: state.lyricStyle,
    lyricScale: state.lyricScale,
    lyricColorMode: state.lyricColorMode,
    lyricCustomColor: state.lyricCustomColor,
    lyricPosition: state.lyricPosition,
    ambientEnabled: state.ambientEnabled,
    ambientIntensity: state.ambientIntensity,
    ambientMode: state.ambientMode,
    ambientColorMode: state.ambientColorMode,
    ambientMotionArtwork: state.ambientMotionArtwork,
  };
}

export const useLyricsSettings = create<LyricsSettings>()((set, get) => {
  const save = (change: Partial<Saved>) => {
    set(change);
    try {
      localStorage.setItem(KEY, JSON.stringify(snapshot(get())));
    } catch {
      // Ignore storage quota errors in restricted environments.
    }
  };
  return {
    ...load(),
    setEnabled: (id, on) => save({ disabled: on ? get().disabled.filter((d) => d !== id) : [...new Set([...get().disabled, id])] }),
    move: (id, by) => {
      const order = [...get().order];
      const at = order.indexOf(id);
      const to = at + by;
      if (at < 0 || to < 0 || to >= order.length) return;
      [order[at], order[to]] = [order[to]!, order[at]!];
      save({ order });
    },
    setPreferSyllables: (preferSyllables) => save({ preferSyllables }),
    setOverlayShadow: (overlayShadow) => save({ overlayShadow }),
    setOffsetMs: (value) => {
      const normalized = normalizeLyricsOffsetMs(value);
      if (normalized !== get().offsetMs) save({ offsetMs: normalized });
    },
    setLyricStyle: (lyricStyle) => save({ lyricStyle }),
    setLyricScale: (lyricScale) => save({ lyricScale: clampLyricScale(lyricScale) }),
    setLyricColorMode: (lyricColorMode) => save({ lyricColorMode }),
    setLyricCustomColor: (lyricCustomColor) => save({ lyricCustomColor: sanitizeHexColor(lyricCustomColor) }),
    setLyricPosition: (lyricPosition) => save({ lyricPosition }),
    setAmbientEnabled: (ambientEnabled) => save({ ambientEnabled }),
    setAmbientIntensity: (ambientIntensity) => save({ ambientIntensity: clampAmbientIntensity(ambientIntensity) }),
    setAmbientMode: (ambientMode) => save({ ambientMode }),
    setAmbientColorMode: (ambientColorMode) => save({ ambientColorMode }),
    setAmbientMotionArtwork: (ambientMotionArtwork) => save({ ambientMotionArtwork }),
    hydrate: (saved) => {
      save(sanitize({ ...snapshot(get()), ...saved }));
    },
    reset: () => save({ order: DEFAULTS.order, disabled: DEFAULTS.disabled, preferSyllables: DEFAULTS.preferSyllables, overlayShadow: DEFAULTS.overlayShadow }),
  };
});

/** The sources that will be asked, in the order they're asked. */
export function enabledSources(): LyricsSourceId[] {
  const { order, disabled } = useLyricsSettings.getState();
  return order.filter((id) => !disabled.includes(id));
}

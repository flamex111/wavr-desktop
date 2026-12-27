import { Sparkles, Type } from 'lucide-react';
import { useEffect, useState } from 'react';
import { LiquidSwitch } from '@/components/LiquidSwitch';
import type { LyricLine } from '@/lyrics/model';
import {
  LYRIC_STYLES,
  useLyricsSettings,
  type AmbientColorMode,
  type AmbientLightMode,
  type LyricColorMode,
  type LyricPosition,
  type LyricStyleFamily,
} from '@/lyrics/settings';
import { settingsUi } from '@/pages/settingsStyles';
import { KineticLyricsView } from './KineticLyricsView';

const SWATCHES = ['#c9d6e2', '#ffffff', '#67e8f9', '#a78bfa', '#f472b6', '#fbbf24', '#4ade80', '#fb7185'];
const COLOR_MODE_OPTIONS: ReadonlyArray<{ value: LyricColorMode; label: string }> = [
  { value: 'silver', label: 'Silver Ice' },
  { value: 'album', label: 'Match Album' },
  { value: 'custom', label: 'Custom' },
];
const POSITION_OPTIONS: ReadonlyArray<{ value: LyricPosition; label: string }> = [
  { value: 'top', label: 'Top' },
  { value: 'center', label: 'Center' },
  { value: 'bottom', label: 'Bottom' },
];
const AMBIENT_COLOR_OPTIONS: ReadonlyArray<{ value: AmbientColorMode; label: string }> = [
  { value: 'dual', label: 'Dual Gradient' },
  { value: 'single', label: 'Single Color' },
  { value: 'album', label: 'Album Accent' },
];
const AMBIENT_MODE_OPTIONS: ReadonlyArray<{ value: AmbientLightMode; label: string }> = [
  { value: 'beat', label: 'Beat Sync' },
  { value: 'breathing', label: 'Breathing' },
  { value: 'static', label: 'Static' },
];
const FAMILIES: ReadonlyArray<LyricStyleFamily> = [
  'Default',
  'Kinetic Type',
  'Motion Scenes',
  'Magnetic',
  'Native Design',
];

/** Built-in looping demo track (English + Hindi) so users can preview every style live with no song playing. */
const DEMO_LINES: LyricLine[] = [
  {
    timeMs: 0,
    text: 'Wait another minute under starlight',
    sungUntilMs: 2800,
    background: null,
    alignment: 'start',
    words: [
      { text: 'Wait', startMs: 0, endMs: 550, syllables: [] },
      { text: 'another', startMs: 550, endMs: 1150, syllables: [] },
      { text: 'minute', startMs: 1150, endMs: 1700, syllables: [] },
      { text: 'under', startMs: 1700, endMs: 2150, syllables: [] },
      { text: 'starlight', startMs: 2150, endMs: 2800, syllables: [] },
    ],
  },
  {
    timeMs: 2800,
    text: 'रात के सितारे दिल में प्यार लाएं',
    sungUntilMs: 6000,
    background: null,
    alignment: 'start',
    words: [
      { text: 'रात', startMs: 2800, endMs: 3300, syllables: [] },
      { text: 'के', startMs: 3300, endMs: 3650, syllables: [] },
      { text: 'सितारे', startMs: 3650, endMs: 4350, syllables: [] },
      { text: 'दिल', startMs: 4350, endMs: 4750, syllables: [] },
      { text: 'में', startMs: 4750, endMs: 5050, syllables: [] },
      { text: 'प्यार', startMs: 5050, endMs: 5550, syllables: [] },
      { text: 'लाएं', startMs: 5550, endMs: 6000, syllables: [] },
    ],
  },
  {
    timeMs: 6000,
    text: 'Feel every frequency glow tonight',
    sungUntilMs: 9200,
    background: null,
    alignment: 'start',
    words: [
      { text: 'Feel', startMs: 6000, endMs: 6550, syllables: [] },
      { text: 'every', startMs: 6550, endMs: 7100, syllables: [] },
      { text: 'frequency', startMs: 7100, endMs: 7900, syllables: [] },
      { text: 'glow', startMs: 7900, endMs: 8500, syllables: [] },
      { text: 'tonight', startMs: 8500, endMs: 9200, syllables: [] },
    ],
  },
];

function chipClass(active: boolean): string {
  return `rounded-full border px-3 py-1.5 text-[12px] font-medium transition-all duration-150 ${
    active
      ? 'border-[#c9d6e2]/65 bg-[#c9d6e2]/20 text-white shadow-[0_0_16px_rgba(201,214,226,0.18)]'
      : 'border-white/12 bg-white/[0.04] text-secondary hover:bg-white/[0.08] hover:text-primary'
  }`;
}

export function LyricsAndLightingCard() {
  const lyricStyle = useLyricsSettings((s) => s.lyricStyle);
  const lyricScale = useLyricsSettings((s) => s.lyricScale);
  const lyricColorMode = useLyricsSettings((s) => s.lyricColorMode);
  const lyricCustomColor = useLyricsSettings((s) => s.lyricCustomColor);
  const lyricPosition = useLyricsSettings((s) => s.lyricPosition);
  const setLyricStyle = useLyricsSettings((s) => s.setLyricStyle);
  const setLyricScale = useLyricsSettings((s) => s.setLyricScale);
  const setLyricColorMode = useLyricsSettings((s) => s.setLyricColorMode);
  const setLyricCustomColor = useLyricsSettings((s) => s.setLyricCustomColor);
  const setLyricPosition = useLyricsSettings((s) => s.setLyricPosition);

  const ambientEnabled = useLyricsSettings((s) => s.ambientEnabled);
  const ambientIntensity = useLyricsSettings((s) => s.ambientIntensity);
  const ambientMode = useLyricsSettings((s) => s.ambientMode);
  const ambientColorMode = useLyricsSettings((s) => s.ambientColorMode);
  const ambientMotionArtwork = useLyricsSettings((s) => s.ambientMotionArtwork);
  const setAmbientEnabled = useLyricsSettings((s) => s.setAmbientEnabled);
  const setAmbientIntensity = useLyricsSettings((s) => s.setAmbientIntensity);
  const setAmbientMode = useLyricsSettings((s) => s.setAmbientMode);
  const setAmbientColorMode = useLyricsSettings((s) => s.setAmbientColorMode);
  const setAmbientMotionArtwork = useLyricsSettings((s) => s.setAmbientMotionArtwork);

  const [demoTimeMs, setDemoTimeMs] = useState(800);
  useEffect(() => {
    if (lyricStyle === 'classic') return;
    const start = performance.now();
    const id = window.setInterval(() => {
      setDemoTimeMs((performance.now() - start) % 9200);
    }, 50);
    return () => window.clearInterval(id);
  }, [lyricStyle]);

  const activeStyle = LYRIC_STYLES.find((s) => s.id === lyricStyle);

  return (
    <>
      <section className={`${settingsUi.group} mt-3`}>
        <div className="flex flex-col gap-3 px-4 py-3.5">
          <div className="flex items-start gap-3">
            <span className={settingsUi.rowIcon} aria-hidden="true"><Type size={18} /></span>
            <div className="min-w-0 flex-1">
              <div className={settingsUi.rowLabel}>Lyrics Style ({LYRIC_STYLES.length} Styles)</div>
              <div className={settingsUi.rowDetail}>
                Keep Classic or pick from Kinetic Type, Motion Scenes, Magnetic dots, and Native Design — completely free. Powered by lrc.red &amp; fallbacks.
              </div>
            </div>
          </div>

          {/* Live animated preview box */}
          {lyricStyle !== 'classic' && (
            <div className="relative flex h-[240px] w-full flex-col overflow-hidden rounded-[18px] border border-white/12 bg-[radial-gradient(circle_at_30%_20%,rgba(143,165,184,0.22),rgba(8,10,15,0.96)_68%)]">
              <div className="pointer-events-none absolute top-2.5 left-3 z-[2] rounded-full border border-white/15 bg-black/45 px-2.5 py-0.5 text-[10px] font-medium text-white/75 backdrop-blur-md">
                Live Preview · {activeStyle?.label}
              </div>
              <KineticLyricsView
                lines={DEMO_LINES}
                full={false}
                styleId={lyricStyle}
                demoTimeMs={demoTimeMs}
              />
            </div>
          )}

          {/* Grouped family picker */}
          <div className="flex flex-col gap-3">
            {FAMILIES.map((family) => {
              const styles = LYRIC_STYLES.filter((s) => s.family === family);
              return (
                <div key={family} className="flex flex-col gap-1.5">
                  <span className="text-[11px] font-semibold tracking-[0.06em] text-secondary uppercase">{family}</span>
                  <div className="flex flex-wrap gap-2">
                    {styles.map((style) => (
                      <button
                        key={style.id}
                        type="button"
                        className={chipClass(lyricStyle === style.id)}
                        onClick={() => setLyricStyle(style.id)}
                      >
                        {style.label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          {activeStyle && lyricStyle !== 'classic' && (
            <div className="flex flex-col gap-3 border-t border-white/8 pt-3">
              <span className="text-[12px] text-[#c9d6e2]">{activeStyle.detail}</span>

              <label className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-[13px]">
                  <span className="text-primary">Font Size</span>
                  <span className="text-secondary">{Math.round(lyricScale * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.75}
                  max={1.5}
                  step={0.05}
                  value={lyricScale}
                  onChange={(e) => setLyricScale(Number(e.target.value))}
                  className="accent-[#c9d6e2]"
                />
              </label>

              <div className="flex flex-col gap-1.5">
                <span className="text-[13px] text-primary">Highlight Color</span>
                <div className="flex flex-wrap gap-2">
                  {COLOR_MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={chipClass(lyricColorMode === opt.value)}
                      onClick={() => setLyricColorMode(opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {lyricColorMode === 'custom' && (
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    {SWATCHES.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        aria-label={`Use color ${hex}`}
                        onClick={() => setLyricCustomColor(hex)}
                        className="size-6 rounded-full border transition-transform hover:scale-110"
                        style={{
                          background: hex,
                          borderColor: lyricCustomColor.toLowerCase() === hex ? '#ffffff' : 'rgba(255,255,255,0.25)',
                          boxShadow: lyricCustomColor.toLowerCase() === hex ? `0 0 10px ${hex}` : 'none',
                        }}
                      />
                    ))}
                    <input
                      type="color"
                      value={lyricCustomColor}
                      onChange={(e) => setLyricCustomColor(e.target.value)}
                      className="size-6 cursor-pointer rounded-full border border-white/20 bg-transparent p-0"
                    />
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-[13px] text-primary">Lyric Position</span>
                <div className="flex flex-wrap gap-2">
                  {POSITION_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={chipClass(lyricPosition === opt.value)}
                      onClick={() => setLyricPosition(opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      <section className={`${settingsUi.group} mt-3`}>
        <div className="flex flex-col gap-3 px-4 py-3.5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <span className={settingsUi.rowIcon} aria-hidden="true"><Sparkles size={18} /></span>
              <div className="min-w-0">
                <div className={settingsUi.rowLabel}>Ambient Edge Lighting</div>
                <div className={settingsUi.rowDetail}>
                  Glow around screen edges colored by the album cover, pulsing with the music.
                </div>
              </div>
            </div>
            <LiquidSwitch checked={ambientEnabled} onChange={setAmbientEnabled} />
          </div>

          {ambientEnabled && (
            <div className="flex flex-col gap-3 border-t border-white/8 pt-3">
              <label className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-[13px]">
                  <span className="text-primary">Intensity</span>
                  <span className="text-secondary">{Math.round(ambientIntensity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.15}
                  max={1.0}
                  step={0.05}
                  value={ambientIntensity}
                  onChange={(e) => setAmbientIntensity(Number(e.target.value))}
                  className="accent-[#c9d6e2]"
                />
              </label>

              <div className="flex flex-col gap-1.5">
                <span className="text-[13px] text-primary">Gradient Mode</span>
                <div className="flex flex-wrap gap-2">
                  {AMBIENT_COLOR_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={chipClass(ambientColorMode === opt.value)}
                      onClick={() => setAmbientColorMode(opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-[13px] text-primary">Motion</span>
                <div className="flex flex-wrap gap-2">
                  {AMBIENT_MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={chipClass(ambientMode === opt.value)}
                      onClick={() => setAmbientMode(opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 pt-1">
                <div className="min-w-0">
                  <div className="text-[13px] text-primary">Motion Artwork Pulse</div>
                  <div className="text-[12px] text-secondary">Subtle breathing scale on full-screen album art</div>
                </div>
                <LiquidSwitch
                  checked={ambientMotionArtwork}
                  onChange={setAmbientMotionArtwork}
                />
              </div>
            </div>
          )}
        </div>
      </section>
    </>
  );
}

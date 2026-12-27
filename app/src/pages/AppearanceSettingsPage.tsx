import { lazy, Suspense, useEffect, useState } from 'react';
import { AudioLines, ChevronRight, Gauge, Layers, Link2, Palette, PenTool, Quote, ShieldCheck } from 'lucide-react';
import { config } from '@/config';
import { flashSettingApplied } from '@/components/SettingFeedback';
import { PageHeader } from '@/components/PageHeader';
import { useAppleSettings, type MotionQuality } from '@/data/apple/motionArt';
import { useArtworkMode, type ArtworkMode } from '@/data/artworkMode';
import { useWinterTheme } from '@/data/winterTheme';
import {
  checkSignatureHealth,
  isValidSignatureApiUrl,
  normalizeSignatureApiUrl,
  useArtistSignatureSettings,
} from '@/data/artistSignature';
import { useExtension } from '@/extension/useExtension';
import { queryClient } from '@/lib/queryClient';
import { useLyricsSettings } from '@/lyrics/settings';
import { LyricsAndLightingCard } from '@/shell/LyricsAndLightingCard';
import { AppleMusicToggles, CanvasToggle, LyricSourcesAccess, Toggle } from './IntegrationSettings';
import { settingsUi } from './settingsStyles';
import {
  GLASS_BLUR_MAX,
  GLASS_OPACITY_MAX,
  GLASS_OPACITY_MIN,
  useUi,
  type FullScreenTheme,
  type MotionMode,
  type ThemePreference,
  type UiScale,
} from '@/state/ui';

const LyricsSettings = lazy(() => import('@/shell/LyricsSettings').then((m) => ({ default: m.LyricsSettings })));

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
];

const FULLSCREEN_THEME_OPTIONS: { value: FullScreenTheme; label: string }[] = [
  { value: 'simple', label: 'Simple' },
  { value: 'glassy', label: 'Glassy' },
];

const ARTWORK_MODE_OPTIONS: { value: ArtworkMode; label: string }[] = [
  { value: 'animated', label: 'Animated' },
  { value: 'static', label: 'Static' },
];

const MOTION_QUALITY_OPTIONS: { value: MotionQuality; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'high', label: 'High' },
  { value: 'low', label: 'Low' },
];

const MOTION_MODE_OPTIONS: { value: MotionMode; label: string }[] = [
  { value: 'full', label: '60 fps' },
  { value: 'balanced', label: '30 fps' },
  { value: 'minimal', label: 'Minimal' },
];

const UI_SCALE_OPTIONS: { value: string; label: string }[] = [
  { value: '90', label: '90%' },
  { value: '100', label: '100%' },
  { value: '110', label: '110%' },
];

function SegmentedPills<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex flex-none items-center gap-0.5 rounded-pill bg-quaternary p-[3px]"
    >
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => {
              onChange(option.value);
              flashSettingApplied(`${label}: ${option.label}`);
            }}
            className={`rounded-pill px-3 py-1 type-callout-emphasized transition-[background-color,color,box-shadow] duration-150 ${
              active
                ? 'bg-page text-primary shadow-[0_1px_4px_rgb(0_0_0/0.22)]'
                : 'text-secondary hover:text-primary'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Artist Signatures toggle + inline API URL editor mirroring Android's SignatureApiEditor. */
function ArtistSignatureSettings() {
  const { enabled, apiUrl, setEnabled, setApiUrl } = useArtistSignatureSettings();
  const [draft, setDraft] = useState(apiUrl);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    setDraft(apiUrl);
  }, [apiUrl]);

  const verify = async (saveOnSuccess: boolean) => {
    const normalized = normalizeSignatureApiUrl(draft);
    if (!isValidSignatureApiUrl(normalized)) {
      setStatus({ text: 'Enter a valid http:// or https:// URL.', ok: false });
      return;
    }
    setBusy(true);
    setStatus(null);
    const ok = await checkSignatureHealth(normalized);
    setBusy(false);
    setStatus({
      text: ok ? 'Connected' : 'Could not reach the API at that URL',
      ok,
    });
    if (ok && saveOnSuccess) {
      setApiUrl(normalized);
      void queryClient.invalidateQueries({ queryKey: ['artist-signature'] });
    }
  };

  const removeUrl = () => {
    setApiUrl('');
    setDraft('');
    setStatus(null);
    void queryClient.invalidateQueries({ queryKey: ['artist-signature'] });
  };

  return (
    <>
      <Toggle
        label="Artist Signatures"
        detail="Shows a handwritten signature when Apple Music has no title logo."
        icon={<PenTool size={18} />}
        checked={enabled}
        onChange={setEnabled}
      />
      {enabled && (
        <div className="relative flex flex-col items-stretch gap-2 px-4 py-[11px] hairline-[16px]">
          <div className="flex items-center gap-2">
            <span className={settingsUi.rowIcon} aria-hidden="true"><Link2 size={18} /></span>
            <input
              type="url"
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setStatus(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !busy && draft.trim()) void verify(true);
              }}
              placeholder="https://signatures.example.com"
              aria-label="Signature API URL"
              className={settingsUi.inputWide}
            />
            <div className="flex flex-none items-center gap-2">
              <button
                type="button"
                disabled={busy || !draft.trim()}
                onClick={() => void verify(false)}
                className={settingsUi.secondaryButton}
              >
                {busy ? 'Testing…' : 'Test'}
              </button>
              <button
                type="button"
                disabled={busy || !draft.trim()}
                onClick={() => void verify(true)}
                className={settingsUi.primaryButton}
              >
                Save
              </button>
              {apiUrl && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={removeUrl}
                  className={`${settingsUi.secondaryButton} text-destructive!`}
                >
                  Remove
                </button>
              )}
            </div>
          </div>
          {status && (
            <p className={`pl-8 type-callout ${status.ok ? 'text-green' : 'text-destructive'}`}>
              {status.text}
            </p>
          )}
        </div>
      )}
    </>
  );
}

/** Appearance: theme, artwork and lyric sources. */
export default function AppearanceSettingsPage() {
  const extension = useExtension();
  const present = extension.state === 'present';
  const [lyrics, setLyrics] = useState(false);
  const theme = useUi((s) => s.theme);
  const setTheme = useUi((s) => s.setTheme);
  const glassBlur = useUi((s) => s.glassBlur);
  const setGlassBlur = useUi((s) => s.setGlassBlur);
  const glassOpacity = useUi((s) => s.glassOpacity);
  const setGlassOpacity = useUi((s) => s.setGlassOpacity);
  const motionMode = useUi((s) => s.motionMode);
  const setMotionMode = useUi((s) => s.setMotionMode);
  const uiScale = useUi((s) => s.uiScale);
  const setUiScale = useUi((s) => s.setUiScale);
  const albumTint = useUi((s) => s.albumTint);
  const setAlbumTint = useUi((s) => s.setAlbumTint);
  const sidebarCollapsed = useUi((s) => s.sidebarCollapsed);
  const toggleSidebarCollapsed = useUi((s) => s.toggleSidebarCollapsed);
  const resetAppearance = useUi((s) => s.resetAppearance);
  const fullScreenTheme = useUi((s) => s.fullScreenTheme);
  const setFullScreenTheme = useUi((s) => s.setFullScreenTheme);
  const motion = useAppleSettings((s) => s.motion);
  const motionQuality = useAppleSettings((s) => s.motionQuality);
  const setMotionQuality = useAppleSettings((s) => s.setMotionQuality);
  const artworkMode = useArtworkMode((s) => s.mode);
  const winterOn = useWinterTheme((s) => s.on);
  const setWinterOn = useWinterTheme((s) => s.setOn);
  const setArtworkMode = useArtworkMode((s) => s.setMode);
  const { preferSyllables, setPreferSyllables } = useLyricsSettings();
  const artTransition = useUi((s) => s.artTransition);
  const setArtTransition = useUi((s) => s.setArtTransition);
  const miniArtTransition = useUi((s) => s.miniArtTransition);
  const setMiniArtTransition = useUi((s) => s.setMiniArtTransition);

  return (
    <div className={settingsUi.centered}>
      <PageHeader title="Appearance" back fallback="/settings" />
      <div className={settingsUi.body}>
        <section className={settingsUi.group}>
          <div className={`${settingsUi.row} gap-4`}>
            <span className={settingsUi.rowIcon} aria-hidden="true"><Palette size={18} /></span>
            <span className={settingsUi.rowLabel}>Theme</span>
            <SegmentedPills label="Theme" value={theme} options={THEME_OPTIONS} onChange={setTheme} />
          </div>
          <div className={`${settingsUi.row} gap-4`}>
            <span className={settingsUi.rowIcon} aria-hidden="true"><Layers size={18} /></span>
            <span className={settingsUi.rowText}>
              <span>Glass Blur</span>
              <span className={settingsUi.rowDetail}>How much glass cards, the sidebar and the player blur what is behind them. The window itself stays opaque.</span>
            </span>
            <span className="flex flex-none items-center gap-3">
              <input
                type="range"
                min={0}
                max={GLASS_BLUR_MAX}
                step={1}
                value={glassBlur}
                onChange={(e) => setGlassBlur(Number(e.target.value))}
                aria-label="Glass Blur"
                className="h-8 w-36 cursor-pointer appearance-none bg-transparent [&::-moz-range-thumb]:size-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:shadow-[0_0_2px_#0006] [&::-moz-range-track]:h-1 [&::-moz-range-track]:rounded-[2px] [&::-moz-range-track]:bg-[linear-gradient(to_right,var(--systemPrimary)_var(--fill),var(--systemQuaternary)_var(--fill))] [&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-[2px] [&::-webkit-slider-runnable-track]:bg-[linear-gradient(to_right,var(--systemPrimary)_var(--fill),var(--systemQuaternary)_var(--fill))] [&::-webkit-slider-thumb]:-mt-1 [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-[0_0_2px_#0006]"
                style={{ '--fill': `${(glassBlur / GLASS_BLUR_MAX) * 100}%` } as React.CSSProperties}
              />
              <span className="w-10 text-right type-callout text-secondary">{glassBlur}px</span>
            </span>
          </div>
          <div className={`${settingsUi.row} gap-4`}>
            <span className={settingsUi.rowIcon} aria-hidden="true"><Layers size={18} /></span>
            <span className={settingsUi.rowText}>
              <span>Glass Opacity</span>
              <span className={settingsUi.rowDetail}>Control how translucent or solid frosted glass panels look.</span>
            </span>
            <span className="flex flex-none items-center gap-3">
              <input
                type="range"
                min={GLASS_OPACITY_MIN}
                max={GLASS_OPACITY_MAX}
                step={1}
                value={glassOpacity}
                onChange={(e) => setGlassOpacity(Number(e.target.value))}
                aria-label="Glass Opacity"
                className="h-8 w-36 cursor-pointer appearance-none bg-transparent [&::-moz-range-thumb]:size-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:shadow-[0_0_2px_#0006] [&::-moz-range-track]:h-1 [&::-moz-range-track]:rounded-[2px] [&::-moz-range-track]:bg-[linear-gradient(to_right,var(--systemPrimary)_var(--fill),var(--systemQuaternary)_var(--fill))] [&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-[2px] [&::-webkit-slider-runnable-track]:bg-[linear-gradient(to_right,var(--systemPrimary)_var(--fill),var(--systemQuaternary)_var(--fill))] [&::-webkit-slider-thumb]:-mt-1 [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-[0_0_2px_#0006]"
                style={{ '--fill': `${((glassOpacity - GLASS_OPACITY_MIN) / (GLASS_OPACITY_MAX - GLASS_OPACITY_MIN)) * 100}%` } as React.CSSProperties}
              />
              <span className="w-10 text-right type-callout text-secondary">{glassOpacity}%</span>
            </span>
          </div>
          {/* Live preview: glass over a flat page colour shows no blur at
              all, so the slider looked dead. Over this artwork-like
              backdrop the change is visible as it moves. */}
          <div className="relative mx-4 mb-4 h-24 overflow-hidden rounded-[12px]" aria-hidden="true">
            <div className="absolute inset-0 bg-[conic-gradient(from_210deg_at_30%_40%,#8fa5b8,#1d4ed8_25%,#b45309_45%,#065f46_65%,#7c3aed_85%,#8fa5b8)]" />
            <div
              className="absolute inset-x-6 top-1/2 flex h-12 -translate-y-1/2 items-center justify-center rounded-pill border border-white/25 type-callout-emphasized text-white"
              style={{
                backgroundColor: `rgba(14, 18, 26, ${(glassOpacity / 100).toFixed(2)})`,
                backdropFilter: `saturate(1.6) blur(${glassBlur}px)`,
                WebkitBackdropFilter: `saturate(1.6) blur(${glassBlur}px)`,
              }}
            >
              Glass preview · {glassBlur}px · {glassOpacity}%
            </div>
          </div>
          <Toggle
            label="Dynamic Album-Art Tint"
            detail="Tint the app background and glass accent to match the currently playing song."
            icon={<Palette size={18} />}
            checked={albumTint}
            onChange={setAlbumTint}
          />
          <Toggle
            label="Compact Sidebar Rail"
            detail="Collapse the left sidebar to icons only for more browsing space (shortcut: Ctrl+B)."
            icon={<Layers size={18} />}
            checked={sidebarCollapsed}
            onChange={() => toggleSidebarCollapsed()}
          />
          <div className={`${settingsUi.row} gap-4`}>
            <span className={settingsUi.rowIcon} aria-hidden="true"><Gauge size={18} /></span>
            <span className={settingsUi.rowText}>
              <span>UI Scale</span>
              <span className={settingsUi.rowDetail}>Adjust overall interface size for smaller or larger screens.</span>
            </span>
            <SegmentedPills
              label="UI Scale"
              value={String(uiScale)}
              options={UI_SCALE_OPTIONS}
              onChange={(v) => setUiScale(Number(v) as UiScale)}
            />
          </div>
          <div className={`${settingsUi.row} gap-4`}>
            <span className={settingsUi.rowIcon} aria-hidden="true"><Gauge size={18} /></span>
            <span className={settingsUi.rowText}>
              <span>Motion & Performance</span>
              <span className={settingsUi.rowDetail}>60 fps for max smoothness, 30 fps for lower GPU usage, Minimal for instant snappy UI.</span>
            </span>
            <SegmentedPills
              label="Motion & Performance"
              value={motionMode}
              options={MOTION_MODE_OPTIONS}
              onChange={setMotionMode}
            />
          </div>
          <div className={`${settingsUi.row} gap-4`}>
            <span className={settingsUi.rowText}>
              <span>Reset Appearance</span>
              <span className={settingsUi.rowDetail}>Restore default dark glass theme, blur, opacity, scale and animations.</span>
            </span>
            <button type="button" className={settingsUi.secondaryButton} onClick={resetAppearance}>
              Reset
            </button>
          </div>
        </section>

        <section className={`${settingsUi.group} mt-3`}>
          <div className={`${settingsUi.row} gap-4`}>
            <span className={settingsUi.rowIcon} aria-hidden="true"><Layers size={18} /></span>
            <span className={settingsUi.rowText}>
              <span>Album Art</span>
              <span className={settingsUi.rowDetail}>Animated shows Apple Music’s moving cover first, Spotify Canvas as fallback. Static keeps the still cover.</span>
            </span>
            <SegmentedPills label="Album Art" value={artworkMode} options={ARTWORK_MODE_OPTIONS} onChange={setArtworkMode} />
          </div>
          <AppleMusicToggles />
          {/* Canvas is the animated-artwork fallback, so its toggle lives
              here too (it also remains under Account & Integrations). */}
          <CanvasToggle />
          {motion && (
            <div className={`${settingsUi.row} gap-4`}>
              <span className={settingsUi.rowIcon} aria-hidden="true"><Gauge size={18} /></span>
              <span className={settingsUi.rowText}>
                <span>Animated Artwork Quality</span>
                <span className={settingsUi.rowDetail}>Auto adjusts to your connection speed; High uses max quality with fallback.</span>
              </span>
              <SegmentedPills
                label="Animated Artwork Quality"
                value={motionQuality}
                options={MOTION_QUALITY_OPTIONS}
                onChange={setMotionQuality}
              />
            </div>
          )}
          <Toggle
            label="Winter theme"
            detail="Falling snow and festive lights for Christmas and New Year, as on the phone."
            icon={<Palette size={18} />}
            checked={winterOn}
            onChange={setWinterOn}
          />
          <Toggle
            label="Art Transition"
            detail="Blend the cover into the next song's cover in the full-screen player, instead of cutting."
            icon={<Layers size={18} />}
            checked={artTransition}
            onChange={setArtTransition}
          />
          <Toggle
            label="Mini-player Art Transition"
            detail="Blend the cover into the next song's cover in the mini player, instead of cutting."
            icon={<Layers size={18} />}
            checked={miniArtTransition}
            onChange={setMiniArtTransition}
          />
          <div className={`${settingsUi.row} gap-4`}>
            <span className={settingsUi.rowIcon} aria-hidden="true"><Layers size={18} /></span>
            <span className={settingsUi.rowLabel}>Full Screen Theme</span>
            <SegmentedPills
              label="Full Screen Theme"
              value={fullScreenTheme}
              options={FULLSCREEN_THEME_OPTIONS}
              onChange={setFullScreenTheme}
            />
          </div>
        </section>

        {!config.desktop && (
          <section className={`${settingsUi.group} mt-3`}>
            <div className={settingsUi.integration}>
              <span className={settingsUi.rowIcon} aria-hidden="true"><ShieldCheck size={18} /></span>
              <span className={settingsUi.integrationName}>Lyric Sources Access</span>
              {present ? <LyricSourcesAccess /> : <span className={settingsUi.value}>Needs the extension</span>}
            </div>
          </section>
        )}

        <section className={`${settingsUi.group} mt-3`}>
          <ArtistSignatureSettings />
          <button
            type="button"
            className={`${settingsUi.controlRow} w-full text-start`}
            onClick={() => setLyrics(true)}
          >
            <span className={settingsUi.rowIcon} aria-hidden="true"><Quote size={18} /></span>
            <span className={settingsUi.rowText}>
              <span>Lyric Sources</span>
              <span className={settingsUi.rowDetail}>Order and enabled providers</span>
            </span>
            <ChevronRight size={16} className={settingsUi.chevron} />
          </button>
        </section>

        <section className={`${settingsUi.group} mt-3`}>
          <Toggle
            label="Prefer syllable timing"
            detail="Keep looking past a line-timed answer for a word-timed one."
            icon={<AudioLines size={18} />}
            checked={preferSyllables}
            onChange={setPreferSyllables}
          />
        </section>

        <LyricsAndLightingCard />
      </div>
      {lyrics && (
        <Suspense fallback={null}>
          <LyricsSettings onClose={() => setLyrics(false)} />
        </Suspense>
      )}
    </div>
  );
}

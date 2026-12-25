import { create } from 'zustand';

export type SidePanel = 'up-next' | 'lyrics' | null;
export type FullScreenPanel = 'lyrics' | 'queue' | null;
export type FullScreenTheme = 'simple' | 'glassy';
export type ThemePreference = 'system' | 'light' | 'dark';
export type FullScreenPhase = 'closed' | 'opening' | 'open' | 'closing';
export type MotionMode = 'full' | 'balanced' | 'minimal';
export type UiScale = 90 | 100 | 110;

interface UiState {
  /** The right-hand glass panel (report §7); one of Up Next or Lyrics at a time. */
  sidePanel: SidePanel;
  toggleSidePanel: (panel: Exclude<SidePanel, null>) => void;
  setSidePanel: (panel: SidePanel) => void;
  closeSidePanel: () => void;
  /** The full-screen player: artwork, controls and lyrics over the artwork's mesh (report §7). */
  fullScreen: boolean;
  fullScreenPhase: FullScreenPhase;
  /** Full-screen backdrop style: 'simple' (colored mesh) or 'glassy' (frosted refractive glass). */
  fullScreenTheme: FullScreenTheme;
  setFullScreenTheme: (theme: FullScreenTheme) => void;
  /** Remembered right-hand column in the full-screen player; closed by default. */
  fullScreenPanel: FullScreenPanel;
  setFullScreenPanel: (panel: FullScreenPanel) => void;
  setFullScreen: (open: boolean) => void;
  setFullScreenPhase: (phase: FullScreenPhase) => void;
  finishCloseFullScreen: () => void;
  /** The sidebar as a drawer, below 484px where it's otherwise hidden. */
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
  /** Desktop sidebar collapsed to an icon rail; remembered. */
  sidebarCollapsed: boolean;
  toggleSidebarCollapsed: () => void;
  /** The extension install banner, dismissed for this tab only. */
  installBannerDismissed: boolean;
  dismissInstallBanner: () => void;
  /** Appearance: follows the OS ('system'), or forced 'light' / 'dark'. */
  theme: ThemePreference;
  setTheme: (theme: ThemePreference) => void;
  /** Glass material blur in px (Appearance slider); 32 = Glassify-style frost default. */
  glassBlur: number;
  setGlassBlur: (px: number) => void;
  /** Glass tint opacity in % (20–88, Appearance slider). */
  glassOpacity: number;
  setGlassOpacity: (pct: number) => void;
  /** Animation & GPU pacing: 'full' (60fps), 'balanced' (30fps), or 'minimal' (static mesh, snappy transitions). */
  motionMode: MotionMode;
  setMotionMode: (mode: MotionMode) => void;
  /** Global UI zoom scale in % (90 / 100 / 110). */
  uiScale: UiScale;
  setUiScale: (scale: UiScale) => void;
  /** Tint the app theme to match the playing song's album art. */
  albumTint: boolean;
  setAlbumTint: (on: boolean) => void;
  /** Reset all appearance & customization controls back to defaults. */
  resetAppearance: () => void;
  /** Cover crossfade blend on track change in the full-screen player. */
  artTransition: boolean;
  setArtTransition: (on: boolean) => void;
  /** Cover crossfade blend on track change in the mini player (pill + desktop mini window). */
  miniArtTransition: boolean;
  setMiniArtTransition: (on: boolean) => void;
  /** Saved appearance from the desktop config file, applied live (desktopConfigSync). */
  hydrateAppearance: (patch: {
    theme?: ThemePreference;
    glassBlur?: number;
    fullScreenTheme?: FullScreenTheme;
    sidebarCollapsed?: boolean;
    artTransition?: boolean;
    miniArtTransition?: boolean;
  }) => void;
  /** Open modals that push the underlying surface back. */
  modalDepth: number;
  pushModalDepth: () => void;
  popModalDepth: () => void;
  /** Audio Pipeline telemetry sheet opened from QualityBadge (miniplayer or full-screen). */
  audioPipelineOpen: boolean;
  setAudioPipelineOpen: (open: boolean) => void;
  /** Android-parity Automix overview popup opened from player menu or Mixing label. */
  automixOverviewOpen: boolean;
  setAutomixOverviewOpen: (open: boolean) => void;
  /** Monotonic token bumped by keyboard volume/mute shortcuts to briefly slide out the VolumeControl. */
  volumeRevealToken: number;
  revealVolume: () => void;
}

const BANNER_KEY = 'wavr:install-banner-dismissed';
const THEME_KEY = 'wavr:theme';
const FS_PANEL_KEY = 'wavr:fs-panel';
const FS_THEME_KEY = 'wavr:fs-theme';
const SIDEBAR_KEY = 'wavr:sidebar-collapsed';
const GLASS_BLUR_KEY = 'wavr:glass-blur';
const GLASS_OPACITY_KEY = 'wavr:glass-opacity';
const MOTION_MODE_KEY = 'wavr:motion-mode';
const UI_SCALE_KEY = 'wavr:ui-scale';
const ALBUM_TINT_KEY = 'wavr:album-tint';
const ART_TRANSITION_KEY = 'wavr:art-transition';
const MINI_ART_TRANSITION_KEY = 'wavr:mini-art-transition';
export const GLASS_BLUR_DEFAULT = 32;
export const GLASS_BLUR_MAX = 40;
export const GLASS_OPACITY_DEFAULT = 48;
export const GLASS_OPACITY_MIN = 20;
export const GLASS_OPACITY_MAX = 88;

function applyGlassBlur(px: number) {
  document.documentElement.style.setProperty('--wavr-glass-blur', `${px}px`);
}

function applyGlassOpacity(pct: number) {
  document.documentElement.style.setProperty('--wavr-glass-opacity', `${pct}%`);
}

function applyMotionMode(mode: MotionMode) {
  document.documentElement.dataset.motion = mode;
}

function applyUiScale(scale: UiScale) {
  (document.documentElement.style as CSSStyleDeclaration & { zoom?: string }).zoom =
    scale === 100 ? '' : `${scale}%`;
}

function readInitialGlassOpacity(): number {
  const raw = Number(localStorage.getItem(GLASS_OPACITY_KEY));
  const pct = Number.isFinite(raw) && raw > 0 ? Math.min(Math.max(Math.round(raw), GLASS_OPACITY_MIN), GLASS_OPACITY_MAX) : GLASS_OPACITY_DEFAULT;
  applyGlassOpacity(pct);
  return pct;
}

function readInitialMotionMode(): MotionMode {
  const saved = localStorage.getItem(MOTION_MODE_KEY);
  const mode: MotionMode = saved === 'balanced' || saved === 'minimal' ? saved : 'full';
  applyMotionMode(mode);
  return mode;
}

function readInitialUiScale(): UiScale {
  const raw = Number(localStorage.getItem(UI_SCALE_KEY));
  const scale: UiScale = raw === 90 || raw === 110 ? raw : 100;
  applyUiScale(scale);
  return scale;
}

function readInitialGlassBlur(): number {
  const raw = localStorage.getItem(GLASS_BLUR_KEY);
  const saved = raw === null ? NaN : Number(raw);
  const px = Number.isFinite(saved) ? Math.min(Math.max(saved, 0), GLASS_BLUR_MAX) : GLASS_BLUR_DEFAULT;
  applyGlassBlur(px);
  return px;
}

function readInitialFsPanel(): FullScreenPanel {
  const saved = localStorage.getItem(FS_PANEL_KEY);
  return saved === 'lyrics' || saved === 'queue' ? saved : null;
}

function readInitialFsTheme(): FullScreenTheme {
  const saved = localStorage.getItem(FS_THEME_KEY);
  return saved === 'glassy' ? 'glassy' : 'simple';
}
const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');

function resolveTheme(pref: ThemePreference): 'light' | 'dark' {
  return pref === 'system' ? (darkMedia.matches ? 'dark' : 'light') : pref;
}

function applyTheme(pref: ThemePreference, animate: boolean) {
  const resolved = resolveTheme(pref);
  const current = document.documentElement.dataset.theme;
  if (current === resolved) return;
  const commit = () => {
    document.documentElement.dataset.theme = resolved;
  };
  if (animate && typeof document.startViewTransition === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.startViewTransition(commit);
  } else {
    commit();
  }
}

function readInitialTheme(): ThemePreference {
  const saved = localStorage.getItem(THEME_KEY);
  const pref: ThemePreference = saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'dark';
  document.documentElement.dataset.theme = resolveTheme(pref);
  return pref;
}

export const useUi = create<UiState>()((set) => ({
  sidePanel: null,
  toggleSidePanel: (panel) => set((s) => ({ sidePanel: s.sidePanel === panel ? null : panel })),
  setSidePanel: (sidePanel) => set({ sidePanel }),
  closeSidePanel: () => set({ sidePanel: null }),
  fullScreen: false,
  fullScreenPhase: 'closed',
  fullScreenTheme: readInitialFsTheme(),
  setFullScreenTheme: (fullScreenTheme) => {
    localStorage.setItem(FS_THEME_KEY, fullScreenTheme);
    set({ fullScreenTheme });
  },
  fullScreenPanel: readInitialFsPanel(),
  setFullScreenPanel: (fullScreenPanel) => {
    if (fullScreenPanel) localStorage.setItem(FS_PANEL_KEY, fullScreenPanel);
    else localStorage.removeItem(FS_PANEL_KEY);
    set({ fullScreenPanel });
  },
  setFullScreen: (open) =>
    set((s) => {
      if (open) {
        if (s.fullScreenPhase === 'open' || s.fullScreenPhase === 'opening') return s;
        return { fullScreen: true, fullScreenPhase: 'opening' };
      }
      if (s.fullScreenPhase === 'closed' || s.fullScreenPhase === 'closing') return s;
      return { fullScreen: true, fullScreenPhase: 'closing' };
    }),
  setFullScreenPhase: (phase) => set({ fullScreenPhase: phase, fullScreen: phase !== 'closed' }),
  finishCloseFullScreen: () =>
    set((s) => (s.fullScreenPhase === 'closing' ? { fullScreenPhase: 'closed', fullScreen: false } : s)),
  drawerOpen: false,
  setDrawerOpen: (drawerOpen) => set({ drawerOpen }),
  sidebarCollapsed: (() => {
    const collapsed = localStorage.getItem(SIDEBAR_KEY) === '1';
    document.documentElement.dataset.sidebar = collapsed ? 'collapsed' : 'expanded';
    return collapsed;
  })(),
  toggleSidebarCollapsed: () =>
    set((s) => {
      const sidebarCollapsed = !s.sidebarCollapsed;
      localStorage.setItem(SIDEBAR_KEY, sidebarCollapsed ? '1' : '0');
      document.documentElement.dataset.sidebar = sidebarCollapsed ? 'collapsed' : 'expanded';
      return { sidebarCollapsed };
    }),
  installBannerDismissed: sessionStorage.getItem(BANNER_KEY) === '1',
  dismissInstallBanner: () => {
    sessionStorage.setItem(BANNER_KEY, '1');
    set({ installBannerDismissed: true });
  },
  theme: readInitialTheme(),
  setTheme: (theme) => {
    localStorage.setItem(THEME_KEY, theme);
    applyTheme(theme, true);
    set({ theme });
  },
  glassBlur: readInitialGlassBlur(),
  setGlassBlur: (px) => {
    const glassBlur = Math.round(Math.min(Math.max(px, 0), GLASS_BLUR_MAX));
    localStorage.setItem(GLASS_BLUR_KEY, String(glassBlur));
    applyGlassBlur(glassBlur);
    set({ glassBlur });
  },
  glassOpacity: readInitialGlassOpacity(),
  setGlassOpacity: (pct) => {
    const glassOpacity = Math.round(Math.min(Math.max(pct, GLASS_OPACITY_MIN), GLASS_OPACITY_MAX));
    localStorage.setItem(GLASS_OPACITY_KEY, String(glassOpacity));
    applyGlassOpacity(glassOpacity);
    set({ glassOpacity });
  },
  motionMode: readInitialMotionMode(),
  setMotionMode: (motionMode) => {
    localStorage.setItem(MOTION_MODE_KEY, motionMode);
    applyMotionMode(motionMode);
    set({ motionMode });
  },
  uiScale: readInitialUiScale(),
  setUiScale: (uiScale) => {
    localStorage.setItem(UI_SCALE_KEY, String(uiScale));
    applyUiScale(uiScale);
    set({ uiScale });
  },
  albumTint: localStorage.getItem(ALBUM_TINT_KEY) !== '0',
  setAlbumTint: (albumTint) => {
    localStorage.setItem(ALBUM_TINT_KEY, albumTint ? '1' : '0');
    set({ albumTint });
  },
  resetAppearance: () => {
    localStorage.removeItem(THEME_KEY);
    localStorage.removeItem(GLASS_BLUR_KEY);
    localStorage.removeItem(GLASS_OPACITY_KEY);
    localStorage.removeItem(MOTION_MODE_KEY);
    localStorage.removeItem(UI_SCALE_KEY);
    localStorage.removeItem(ALBUM_TINT_KEY);
    localStorage.removeItem(FS_THEME_KEY);
    localStorage.removeItem(ART_TRANSITION_KEY);
    localStorage.removeItem(MINI_ART_TRANSITION_KEY);
    applyTheme('dark', true);
    applyGlassBlur(GLASS_BLUR_DEFAULT);
    applyGlassOpacity(GLASS_OPACITY_DEFAULT);
    applyMotionMode('full');
    applyUiScale(100);
    set({
      theme: 'dark',
      glassBlur: GLASS_BLUR_DEFAULT,
      glassOpacity: GLASS_OPACITY_DEFAULT,
      motionMode: 'full',
      uiScale: 100,
      albumTint: true,
      fullScreenTheme: 'simple',
      artTransition: true,
      miniArtTransition: true,
    });
  },
  artTransition: localStorage.getItem(ART_TRANSITION_KEY) !== '0',
  setArtTransition: (artTransition) => {
    localStorage.setItem(ART_TRANSITION_KEY, artTransition ? '1' : '0');
    set({ artTransition });
  },
  miniArtTransition: localStorage.getItem(MINI_ART_TRANSITION_KEY) !== '0',
  setMiniArtTransition: (miniArtTransition) => {
    localStorage.setItem(MINI_ART_TRANSITION_KEY, miniArtTransition ? '1' : '0');
    set({ miniArtTransition });
  },
  hydrateAppearance: (patch) => {
    const state = useUi.getState();
    if (patch.theme && patch.theme !== state.theme) state.setTheme(patch.theme);
    if (typeof patch.glassBlur === 'number' && Number.isFinite(patch.glassBlur)) {
      const glassBlur = Math.round(Math.min(Math.max(patch.glassBlur, 0), GLASS_BLUR_MAX));
      if (glassBlur !== useUi.getState().glassBlur) useUi.getState().setGlassBlur(glassBlur);
    }
    if (patch.fullScreenTheme && patch.fullScreenTheme !== useUi.getState().fullScreenTheme) {
      useUi.getState().setFullScreenTheme(patch.fullScreenTheme);
    }
    if (
      typeof patch.sidebarCollapsed === 'boolean' &&
      patch.sidebarCollapsed !== useUi.getState().sidebarCollapsed
    ) {
      useUi.getState().toggleSidebarCollapsed();
    }
    if (typeof patch.artTransition === 'boolean' && patch.artTransition !== useUi.getState().artTransition) {
      useUi.getState().setArtTransition(patch.artTransition);
    }
    if (
      typeof patch.miniArtTransition === 'boolean' &&
      patch.miniArtTransition !== useUi.getState().miniArtTransition
    ) {
      useUi.getState().setMiniArtTransition(patch.miniArtTransition);
    }
  },
  modalDepth: 0,
  pushModalDepth: () => set((s) => ({ modalDepth: s.modalDepth + 1 })),
  popModalDepth: () => set((s) => ({ modalDepth: Math.max(0, s.modalDepth - 1) })),
  audioPipelineOpen: false,
  setAudioPipelineOpen: (audioPipelineOpen) => set({ audioPipelineOpen }),
  automixOverviewOpen: false,
  setAutomixOverviewOpen: (automixOverviewOpen) => set({ automixOverviewOpen }),
  volumeRevealToken: 0,
  revealVolume: () => set((s) => ({ volumeRevealToken: s.volumeRevealToken + 1 })),
}));

darkMedia.addEventListener('change', () => {
  if (useUi.getState().theme === 'system') applyTheme('system', true);
});

// For browser-driven tests, next to __bcPlayer.
if (import.meta.env.DEV) Object.assign(window, { __bcUi: useUi });

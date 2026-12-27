import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  powerMonitor,
  screen,
  Tray,
  type MenuItemConstructorOptions,
  type Point,
  type Rectangle,
} from 'electron';
import { join } from 'node:path';
import { FileStorage } from './storage';
import { configSet } from './configStore';
import { pushCompanionState, startCompanionServer, stopCompanionServer } from './companionServer';

/**
 * Closing the window can keep wavr running in the system tray (the menu
 * bar on macOS), still playing; the tray icon brings it back or quits. On by
 * default; the site's Settings page turns it off (app/src/desktop.ts).
 */

export interface DesktopSettings {
  closeToTray: boolean;
  /** Show the floating mini player card when wavr is minimized. */
  miniPlayerEnabled: boolean;
  /** Mini player frosted blur intensity in px (0–36). */
  miniBlur: number;
  /** Mini player part 2: the separate transparent floating lyrics section. */
  miniLyrics: boolean;
  /** Lyrics-only mini player: hide the song card, show just synced lyrics. */
  miniLyricsOnly: boolean;
  /** Place lock: the mini player card and lyrics section cannot be dragged. */
  miniPlaceLocked: boolean;
  bitPerfectAudio: boolean;
  bitPerfectDeviceId: string | null;
  bitPerfectAutoExternalOnly: boolean;
}

export type TrayRepeatMode = 'off' | 'all' | 'one';

export type TrayPlaybackAction =
  | 'togglePlay'
  | 'previous'
  | 'next'
  | 'toggleShuffle'
  | 'cycleRepeat'
  | 'repeatOff'
  | 'repeatAll'
  | 'repeatOne'
  | 'toggleMute'
  | 'toggleLike'
  | 'startRadio'
  | 'openArtist'
  | 'openSong';

export interface TrayPlaybackState {
  hasTrack: boolean;
  playing: boolean;
  hasNext: boolean;
  shuffle: boolean;
  repeat: TrayRepeatMode;
  muted: boolean;
  canRate: boolean;
  canRadio: boolean;
  radioActive: boolean;
  liked: boolean;
  title: string | null;
  artist: string | null;
  artworkUrl: string | null;
  /** Synced lyric being sung now / next, for the floating lyrics section. */
  lyricLine: string | null;
  lyricNext: string | null;
  lyricUpcoming?: string[];
  /** The current line's words with timings, for word-by-word highlighting. */
  lyricWords?: TrayLyricWord[] | null;
  /** Song position (ms) when this state was taken; the mini window clocks from here. */
  lyricPositionMs?: number | null;
  lyricPlaying?: boolean;
  /** Playback progress position (ms) and total duration (ms) for the mini-player seek bar. */
  positionMs?: number | null;
  durationMs?: number | null;
  /** Wall-clock send time, so the overlay can repay IPC transit delay. */
  lyricSentAt?: number | null;
  /** Mini-player cover crossfade on track change (Appearance setting). */
  miniArtTransition?: boolean;
  /** Text shadow behind the floating lyrics overlay (Desktop setting). */
  lyricShadow?: boolean;
  lyricStyle?: string;
  lyricScale?: number;
  lyricColorMode?: string;
  lyricCustomColor?: string;
  lyricPosition?: string;
  ambientEnabled?: boolean;
  ambientIntensity?: number;
}

export interface TrayLyricWord {
  text: string;
  startMs: number;
  endMs: number;
}

const DEFAULT_PLAYBACK: TrayPlaybackState = {
  hasTrack: false,
  playing: false,
  hasNext: false,
  shuffle: false,
  repeat: 'off',
  muted: false,
  canRate: false,
  canRadio: false,
  radioActive: false,
  liked: false,
  title: null,
  artist: null,
  artworkUrl: null,
  lyricLine: null,
  lyricNext: null,
  lyricUpcoming: [],
  lyricWords: null,
  lyricPositionMs: null,
  lyricPlaying: false,
  positionMs: null,
  durationMs: null,
  lyricSentAt: null,
};

const DEFAULTS: DesktopSettings = {
  closeToTray: true,
  miniPlayerEnabled: true,
  miniBlur: 22,
  miniLyrics: true,
  miniLyricsOnly: false,
  miniPlaceLocked: false,
  bitPerfectAudio: false,
  bitPerfectDeviceId: null,
  bitPerfectAutoExternalOnly: true,
};
const TRAY_POPUP_WIDTH = 268;
const TRAY_POPUP_DEFAULT_HEIGHT = 290;
const TRAY_POPUP_GAP = 8;
const MINI_PLAYER_WIDTH = 368;
const MINI_PLAYER_HEIGHT = 172;
const MINI_LYRICS_WIDTH = 460;
const MINI_LYRICS_HEIGHT = 168;

export interface MiniSize { width: number; height: number }
export type MiniDockMode = 'none' | 'vertical' | 'side';
const MINI_PLAYER_LIMITS = { minWidth: 336, maxWidth: 580, minHeight: 162, maxHeight: 280 };
const MINI_LYRICS_LIMITS = { minWidth: 300, maxWidth: 960, minHeight: 116, maxHeight: 380 };

/** Auto-dock floating lyrics inside the mini player card when stretched tall or wide enough. */
export function miniLyricsDockMode(size: MiniSize): MiniDockMode {
  if (size.width >= 490) return 'side';
  if (size.height >= 195) return 'vertical';
  return 'none';
}

/** A saved mini window size, clamped to its limits (resizable length/width). */
export function cleanMiniSize(
  raw: unknown,
  fallback: MiniSize,
  limits: typeof MINI_PLAYER_LIMITS,
): MiniSize {
  if (!raw || typeof raw !== 'object') return fallback;
  const { width, height } = raw as { width?: unknown; height?: unknown };
  const clamp = (v: unknown, min: number, max: number, fb: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fb;
  return {
    width: clamp(width, limits.minWidth, limits.maxWidth, fallback.width),
    height: clamp(height, limits.minHeight, limits.maxHeight, fallback.height),
  };
}

let store: FileStorage | null = null;
function settingsStore(): FileStorage {
  store ??= new FileStorage(join(app.getPath('userData'), 'wavr-desktop.json'));
  return store;
}

export async function desktopSettings(): Promise<DesktopSettings> {
  const data = await settingsStore().get(['settings', 'miniLyricsOnlyDefaultV1']);
  const stored = data.settings as Partial<DesktopSettings> | undefined;
  const merged = { ...DEFAULTS, ...stored };
  if (data.miniLyricsOnlyDefaultV1 && stored?.miniLyricsOnly === true && merged.miniLyricsOnly) {
    merged.miniLyricsOnly = false;
    void settingsStore().set({ settings: merged, miniLyricsOnlyDefaultV1: false });
  }
  return merged;
}

let current: DesktopSettings = { ...DEFAULTS };
/** The settings as last read, for the window's close handler (which can't wait). */
export const settingsNow = () => current;

export function flushDesktopSettings(): void {
  store?.flush();
}

// ---- The tray icon & custom glass popup -------------------------------------

let tray: Tray | null = null;
let trayPopup: BrowserWindow | null = null;
let trayPopupReady = false;
let trayIpcInstalled = false;
let popupHeight = TRAY_POPUP_DEFAULT_HEIGHT;
let lastShownAt = 0;
let miniPlayerMode = false;
let miniPlayerPosition: Point | null = null;
let miniPlayerSize: MiniSize = { width: MINI_PLAYER_WIDTH, height: MINI_PLAYER_HEIGHT };
let miniLyricsWindow: BrowserWindow | null = null;
let miniLyricsReady = false;
let miniLyricsPosition: Point | null = null;
let miniLyricsSize: MiniSize = { width: MINI_LYRICS_WIDTH, height: MINI_LYRICS_HEIGHT };
/** The user hid the mini player with its minimize/close button: it stays
 * hidden until the main window is minimized/hidden again. */
let miniPlayerDismissed = false;

/** A saved mini-player position, or null when it isn't a usable point. */
export function cleanMiniPlayerPosition(raw: unknown): Point | null {
  if (!raw || typeof raw !== 'object') return null;
  const { x, y } = raw as { x?: unknown; y?: unknown };
  return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
    ? { x: Math.round(x), y: Math.round(y) }
    : null;
}

/**
 * Whether a playback change should bring the mini player up by itself: a
 * track is playing, the main window is minimized/hidden, and the user has
 * not dismissed the mini player since. Covers a track starting (or the app
 * restoring playback) while the window was already minimized with nothing
 * playing, when no minimize event fires to show it.
 */
export function shouldShowMiniPlayer(state: {
  hasTrack: boolean;
  miniVisible: boolean;
  dismissed: boolean;
  hasWindow: boolean;
  windowVisible: boolean;
  windowMinimized: boolean;
}): boolean {
  return (
    state.hasTrack &&
    !state.miniVisible &&
    !state.dismissed &&
    state.hasWindow &&
    (!state.windowVisible || state.windowMinimized)
  );
}

let quitting = false;
let playbackState: TrayPlaybackState = { ...DEFAULT_PLAYBACK };
let trayWindowGetter: (() => BrowserWindow | null) | null = null;
let trayWindowCreator: (() => void) | null = null;

/** Set once the app is really quitting, so the close handler lets the window go. */
export const isQuitting = () => quitting;
const letGo = () => {
  quitting = true;
  stopCompanionServer();
};
app.on('before-quit', letGo);
// A hidden window that refused to close would hold up shutting down or logging off.
app.whenReady().then(() => powerMonitor.on('shutdown', letGo));
export const onSessionEnd = letGo;

/** tray.png, with tray@2x.png and tray@3x.png picked up for high-density screens. */
const trayImage = () => nativeImage.createFromPath(join(__dirname, '..', 'build', 'tray.png'));

function showWindow(window: BrowserWindow | null, create: () => void): void {
  if (!window || window.isDestroyed()) return create();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function isWindowVisible(window: BrowserWindow | null): boolean {
  return Boolean(window && !window.isDestroyed() && window.isVisible() && !window.isMinimized());
}

const graphemeSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

/** Truncates by grapheme cluster, never cutting a Devanagari letter from its matra. */
function truncateText(text: string, maxLen: number): string {
  const trimmed = text.trim();
  const clusters = graphemeSegmenter
    ? [...graphemeSegmenter.segment(trimmed)].map((part) => part.segment)
    : [...trimmed];
  if (clusters.length <= maxLen) return trimmed;
  return `${clusters.slice(0, maxLen - 1).join('').trimEnd()}…`;
}

function escapeMenuLabel(text: string): string {
  return text.replaceAll('&', '&&');
}

function cleanText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

function cleanArtworkUrl(raw: unknown): string | null {
  const value = cleanText(raw);
  if (!value) return null;
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:' ? value : null;
  } catch {
    return null;
  }
}

function cleanLyricWords(raw: unknown): TrayLyricWord[] | null {
  if (!Array.isArray(raw)) return null;
  const words: TrayLyricWord[] = [];
  for (const entry of raw.slice(0, 64)) {
    if (!entry || typeof entry !== 'object') continue;
    const { text, startMs, endMs } = entry as Partial<TrayLyricWord>;
    const clean = cleanText(text);
    if (!clean || typeof startMs !== 'number' || !Number.isFinite(startMs)) continue;
    const start = Math.max(0, Math.round(startMs));
    const end =
      typeof endMs === 'number' && Number.isFinite(endMs) ? Math.max(start, Math.round(endMs)) : start;
    words.push({ text: truncateText(clean, 48), startMs: start, endMs: end });
  }
  return words.length ? words : null;
}

export function normalizeTrayState(raw: unknown): TrayPlaybackState | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<TrayPlaybackState>;
  const repeat: TrayRepeatMode = value.repeat === 'one' || value.repeat === 'all' ? value.repeat : 'off';
  return {
    hasTrack: Boolean(value.hasTrack),
    playing: Boolean(value.playing),
    hasNext: Boolean(value.hasNext),
    shuffle: Boolean(value.shuffle),
    repeat,
    muted: Boolean(value.muted),
    canRate: Boolean(value.canRate),
    canRadio: Boolean(value.canRadio),
    radioActive: Boolean(value.radioActive),
    liked: Boolean(value.liked),
    title: cleanText(value.title),
    artist: cleanText(value.artist),
    artworkUrl: cleanArtworkUrl(value.artworkUrl),
    lyricLine: cleanText(value.lyricLine),
    lyricNext: cleanText(value.lyricNext),
    lyricUpcoming: Array.isArray(value.lyricUpcoming)
      ? value.lyricUpcoming.map(cleanText).filter((v): v is string => Boolean(v)).slice(0, 2)
      : [],
    lyricWords: cleanLyricWords(value.lyricWords),
    lyricPositionMs:
      typeof value.lyricPositionMs === 'number' && Number.isFinite(value.lyricPositionMs)
        ? Math.max(0, Math.round(value.lyricPositionMs))
        : null,
    lyricPlaying: Boolean(value.lyricPlaying),
    positionMs:
      typeof value.positionMs === 'number' && Number.isFinite(value.positionMs)
        ? Math.max(0, Math.round(value.positionMs))
        : null,
    durationMs:
      typeof value.durationMs === 'number' && Number.isFinite(value.durationMs)
        ? Math.max(0, Math.round(value.durationMs))
        : null,
    miniArtTransition: value.miniArtTransition !== false,
    lyricShadow: value.lyricShadow !== false,
    lyricStyle: typeof value.lyricStyle === 'string' ? value.lyricStyle : 'classic',
    lyricScale: typeof value.lyricScale === 'number' && Number.isFinite(value.lyricScale) ? value.lyricScale : 1,
    lyricColorMode: typeof value.lyricColorMode === 'string' ? value.lyricColorMode : 'silver',
    lyricCustomColor: typeof value.lyricCustomColor === 'string' ? value.lyricCustomColor : '#c9d6e2',
    lyricPosition: typeof value.lyricPosition === 'string' ? value.lyricPosition : 'center',
    ambientEnabled: value.ambientEnabled !== false,
    ambientIntensity: typeof value.ambientIntensity === 'number' && Number.isFinite(value.ambientIntensity) ? value.ambientIntensity : 0.45,
    lyricSentAt:
      typeof value.lyricSentAt === 'number' && Number.isFinite(value.lyricSentAt) ? value.lyricSentAt : null,
  };
}

export function sameTrayState(a: TrayPlaybackState, b: TrayPlaybackState): boolean {
  return (
    a.hasTrack === b.hasTrack &&
    a.playing === b.playing &&
    a.hasNext === b.hasNext &&
    a.shuffle === b.shuffle &&
    a.repeat === b.repeat &&
    a.muted === b.muted &&
    a.canRate === b.canRate &&
    a.canRadio === b.canRadio &&
    a.radioActive === b.radioActive &&
    a.liked === b.liked &&
    a.title === b.title &&
    a.artist === b.artist &&
    a.artworkUrl === b.artworkUrl &&
    a.lyricLine === b.lyricLine &&
    a.lyricNext === b.lyricNext &&
    (a.lyricUpcoming ?? []).join('\n') === (b.lyricUpcoming ?? []).join('\n') &&
    a.lyricPositionMs === b.lyricPositionMs &&
    Boolean(a.lyricPlaying) === Boolean(b.lyricPlaying) &&
    a.positionMs === b.positionMs &&
    a.durationMs === b.durationMs &&
    a.miniArtTransition === b.miniArtTransition &&
    a.lyricShadow === b.lyricShadow &&
    a.lyricStyle === b.lyricStyle &&
    a.lyricScale === b.lyricScale &&
    a.lyricColorMode === b.lyricColorMode &&
    a.lyricCustomColor === b.lyricCustomColor &&
    a.lyricPosition === b.lyricPosition &&
    a.ambientEnabled === b.ambientEnabled &&
    a.ambientIntensity === b.ambientIntensity &&
    sameLyricWords(a.lyricWords, b.lyricWords)
  );
}

function sameLyricWords(a: TrayLyricWord[] | null | undefined, b: TrayLyricWord[] | null | undefined): boolean {
  if (!a?.length || !b?.length) return !a?.length && !b?.length;
  return (
    a.length === b.length &&
    a.every((w, i) => w.text === b[i]!.text && w.startMs === b[i]!.startMs && w.endMs === b[i]!.endMs)
  );
}

/** Only the lyric timing anchor/words or playhead position moved: push to the mini window, skip menu/tooltip work. */
function onlyLyricTimingChanged(a: TrayPlaybackState, b: TrayPlaybackState): boolean {
  return sameTrayState(
    { ...a, lyricWords: null, lyricPositionMs: null, lyricPlaying: false, positionMs: null, durationMs: null },
    { ...b, lyricWords: null, lyricPositionMs: null, lyricPlaying: false, positionMs: null, durationMs: null },
  );
}

export function formatTrayTooltip(state: TrayPlaybackState): string {
  if (!state.hasTrack || !state.title) return 'wavr';
  const summary = state.artist ? `${state.title} — ${state.artist}` : state.title;
  return `${truncateText(summary, 96)} • wavr`;
}

export function computeTrayPopupBounds(
  trayBounds: Rectangle,
  cursorPoint: Point,
  workArea: Rectangle,
  width = TRAY_POPUP_WIDTH,
  height = popupHeight,
): Rectangle {
  const hasTrayBounds = trayBounds.width > 0 && trayBounds.height > 0;
  const anchorX = hasTrayBounds ? trayBounds.x + trayBounds.width / 2 : cursorPoint.x;
  const anchorY = hasTrayBounds ? trayBounds.y + trayBounds.height / 2 : cursorPoint.y;

  const minX = workArea.x + 6;
  const maxX = Math.max(minX, workArea.x + workArea.width - width - 6);
  const x = Math.min(maxX, Math.max(minX, Math.round(anchorX - width / 2)));

  const onTopEdge = anchorY < workArea.y + workArea.height / 2;
  const rawY = onTopEdge
    ? Math.max(workArea.y, hasTrayBounds ? trayBounds.y + trayBounds.height : cursorPoint.y) + TRAY_POPUP_GAP
    : Math.min(workArea.y + workArea.height, hasTrayBounds ? trayBounds.y : cursorPoint.y) - height - TRAY_POPUP_GAP;

  const minY = workArea.y + 4;
  const maxY = Math.max(minY, workArea.y + workArea.height - height - 4);
  const y = Math.min(maxY, Math.max(minY, Math.round(rawY)));

  return { x, y, width, height };
}

export interface TrayMenuCallbacks {
  windowVisible: boolean;
  onAction: (action: TrayPlaybackAction) => void;
  onShow: () => void;
  onHide: () => void;
  onQuit: () => void;
}

export function buildTrayMenuTemplate(
  state: TrayPlaybackState,
  callbacks: TrayMenuCallbacks,
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [];

  if (state.hasTrack && state.title) {
    const header = state.artist ? `${state.title} — ${state.artist}` : state.title;
    items.push(
      { label: escapeMenuLabel(truncateText(header, 48)), enabled: false },
      { type: 'separator' },
    );
  }

  items.push(
    { label: state.playing ? 'Pause' : 'Play', enabled: state.hasTrack, click: () => callbacks.onAction('togglePlay') },
    { label: 'Previous', enabled: state.hasTrack, click: () => callbacks.onAction('previous') },
    { label: 'Next', enabled: state.hasNext, click: () => callbacks.onAction('next') },
    { type: 'separator' },
    { label: 'Shuffle', type: 'checkbox', checked: state.shuffle, click: () => callbacks.onAction('toggleShuffle') },
    {
      label: 'Repeat',
      submenu: [
        { label: 'Off', type: 'radio', checked: state.repeat === 'off', click: () => callbacks.onAction('repeatOff') },
        { label: 'Repeat All', type: 'radio', checked: state.repeat === 'all', click: () => callbacks.onAction('repeatAll') },
        { label: 'Repeat One', type: 'radio', checked: state.repeat === 'one', click: () => callbacks.onAction('repeatOne') },
      ],
    },
    { label: state.muted ? 'Unmute' : 'Mute', type: 'checkbox', checked: state.muted, click: () => callbacks.onAction('toggleMute') },
    { type: 'separator' },
    { label: 'Open wavr', click: callbacks.onShow },
  );

  if (callbacks.windowVisible) {
    items.push({ label: 'Minimize to Tray', click: callbacks.onHide });
  }

  items.push(
    { type: 'separator' },
    { label: 'Quit wavr', click: callbacks.onQuit },
  );

  return items;
}

function sendTrayAction(action: TrayPlaybackAction): void {
  const win = trayWindowGetter?.();
  if (!win || win.isDestroyed()) return;
  win.webContents.send('wavr-playback:tray-action', action);
}

function popupPayload() {
  const miniDockMode: MiniDockMode =
    miniPlayerMode && current.miniLyrics && !current.miniLyricsOnly
      ? miniLyricsDockMode(miniPlayerSize)
      : 'none';
  return {
    ...playbackState,
    windowVisible: isWindowVisible(trayWindowGetter?.() ?? null),
    mini: miniPlayerMode,
    miniPlayerEnabled: current.miniPlayerEnabled,
    miniBlur: current.miniBlur,
    miniDockMode,
    miniLyrics: current.miniLyrics || current.miniLyricsOnly,
    miniLyricsOnly: current.miniLyricsOnly,
    placeLocked: current.miniPlaceLocked,
  };
}

function pushPopupState(): void {
  const payload = popupPayload();
  if (trayPopup && !trayPopup.isDestroyed() && trayPopupReady) {
    trayPopup.webContents.send('wavr-tray:state', payload);
  }
  if (miniLyricsWindow && !miniLyricsWindow.isDestroyed() && miniLyricsReady) {
    miniLyricsWindow.webContents.send('wavr-tray:state', payload);
  }
  pushCompanionState(payload);
}

/** Whether the floating lyrics section should be up right now. */
export function shouldShowMiniLyrics(state: {
  miniMode: boolean;
  enabled: boolean;
  hasTrack: boolean;
  dismissed: boolean;
}): boolean {
  return state.miniMode && state.enabled && state.hasTrack && !state.dismissed;
}

function positionPopup(popup: BrowserWindow): void {
  if (!tray) return;
  const cursor = screen.getCursorScreenPoint();
  const trayBounds = tray.getBounds();
  const display = screen.getDisplayNearestPoint(
    trayBounds.width > 0 && trayBounds.height > 0 ? { x: trayBounds.x, y: trayBounds.y } : cursor,
  );
  popup.setBounds(computeTrayPopupBounds(trayBounds, cursor, display.workArea, miniPlayerMode ? miniPlayerSize.width : TRAY_POPUP_WIDTH, popupHeight));
}

let nextRpcId = 1;
const pendingRpc = new Map<number, { resolve: (value: unknown) => void; timer: ReturnType<typeof setTimeout> }>();

export function resolveTrayRpc(raw: unknown): void {
  if (!raw || typeof raw !== 'object') return;
  const result = raw as { id?: unknown };
  if (typeof result.id !== 'number') return;
  const entry = pendingRpc.get(result.id);
  if (!entry) return;
  pendingRpc.delete(result.id);
  clearTimeout(entry.timer);
  entry.resolve(result);
}

function callMainTrayRpc(payload: { type: 'getPlaylists' } | { type: 'addToPlaylist'; playlistId: string }): Promise<unknown> {
  const win = trayWindowGetter?.();
  if (!win || win.isDestroyed()) {
    return Promise.resolve({ ok: false, playlists: [], error: 'wavr window is not ready' });
  }
  const id = nextRpcId++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingRpc.delete(id);
      resolve({ ok: false, playlists: [], error: 'Timed out' });
    }, 12_000);
    pendingRpc.set(id, { resolve, timer });
    win.webContents.send('wavr-playback:tray-rpc', { id, ...payload });
  });
}

function installTrayPopupIpc(): void {
  if (trayIpcInstalled) return;
  trayIpcInstalled = true;

  const isPopup = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) =>
    Boolean(trayPopup && !trayPopup.isDestroyed() && event.sender === trayPopup.webContents);
  const isMiniSurface = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) =>
    isPopup(event) ||
    Boolean(miniLyricsWindow && !miniLyricsWindow.isDestroyed() && event.sender === miniLyricsWindow.webContents);

  ipcMain.handle('wavr-tray:get-state', (event) => (isMiniSurface(event) ? popupPayload() : null));

  // Place lock / lyrics on-off, from the mini card or the lyrics section.
  ipcMain.on('wavr-tray:toggle-place-lock', (event) => {
    if (isMiniSurface(event)) setMiniPlaceLocked(!current.miniPlaceLocked);
  });
  ipcMain.on('wavr-tray:toggle-lyrics', (event) => {
    if (isMiniSurface(event)) setMiniLyrics(!current.miniLyrics);
  });

  ipcMain.handle('wavr-tray:get-playlists', async (event) =>
    isPopup(event) ? callMainTrayRpc({ type: 'getPlaylists' }) : { ok: false, playlists: [] },
  );

  ipcMain.handle('wavr-tray:add-to-playlist', async (event, playlistId: unknown) => {
    if (!isPopup(event) || typeof playlistId !== 'string' || !playlistId.trim()) {
      return { ok: false, error: 'Invalid playlist' };
    }
    return callMainTrayRpc({ type: 'addToPlaylist', playlistId });
  });

  ipcMain.on('wavr-tray:resize', (event, height: unknown) => {
    if (!isPopup(event) || typeof height !== 'number' || !Number.isFinite(height)) return;
    // Mini player is user-resizable; its card fills the window, so the
    // content-height report must not snap it back.
    if (miniPlayerMode) return;
    const clamped = Math.max(160, Math.min(440, Math.round(height)));
    if (clamped === popupHeight) return;
    popupHeight = clamped;
    if (trayPopup && !trayPopup.isDestroyed()) {
      if (trayPopup.isVisible()) positionPopup(trayPopup);
      else trayPopup.setSize(TRAY_POPUP_WIDTH, popupHeight);
    }
  });

  ipcMain.on('wavr-tray:dismiss', (event) => {
    if (!isMiniSurface(event)) return;
    // Hide/close button on the mini player: stays hidden until next minimize.
    miniPlayerMode = false;
    miniPlayerDismissed = true;
    trayPopup?.hide();
    hideMiniLyrics();
  });

  ipcMain.on('wavr-tray:seek', (event, fraction: unknown) => {
    if (!isPopup(event) || typeof fraction !== 'number' || !Number.isFinite(fraction)) return;
    const clamped = Math.min(1, Math.max(0, fraction));
    const win = trayWindowGetter?.();
    if (!win || win.isDestroyed()) return;
    win.webContents.send('wavr-playback:tray-seek', clamped);
  });

  ipcMain.on('wavr-tray:action', (event, action: unknown) => {
    if (!isMiniSurface(event) || typeof action !== 'string') return;
    switch (action) {
      case 'togglePlay':
      case 'previous':
      case 'next':
      case 'toggleShuffle':
      case 'cycleRepeat':
      case 'repeatOff':
      case 'repeatAll':
      case 'repeatOne':
      case 'toggleMute':
      case 'toggleLike':
      case 'startRadio':
        sendTrayAction(action);
        break;
      case 'openArtist':
      case 'openSong':
        trayPopup?.hide();
        if (trayWindowCreator) showWindow(trayWindowGetter?.() ?? null, trayWindowCreator);
        sendTrayAction(action);
        break;
      case 'show':
        miniPlayerMode = false;
        trayPopup?.hide();
        hideMiniLyrics();
        if (trayWindowCreator) showWindow(trayWindowGetter?.() ?? null, trayWindowCreator);
        break;
      case 'hide': {
        trayPopup?.hide();
        const win = trayWindowGetter?.();
        if (win && !win.isDestroyed()) win.hide();
        break;
      }
      case 'quit':
        trayPopup?.hide();
        app.quit();
        break;
    }
  });
}

function ensureTrayPopup(): BrowserWindow {
  installTrayPopupIpc();
  if (trayPopup && !trayPopup.isDestroyed()) return trayPopup;

  trayPopupReady = false;
  const popup = new BrowserWindow({
    width: TRAY_POPUP_WIDTH,
    height: popupHeight,
    show: false,
    frame: false,
    transparent: true,
    // Resizable only as the mini player; the tray menu keeps its size
    // (setResizable toggled in showMiniPlayer/toggleTrayPopup).
    resizable: true,
    movable: !current.miniPlaceLocked,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, 'trayPreload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  popup.setAlwaysOnTop(true, 'pop-up-menu');
  popup.webContents.once('did-finish-load', () => {
    trayPopupReady = true;
    pushPopupState();
  });
  popup.on('moved', () => {
    if (!miniPlayerMode || popup.isDestroyed()) return;
    const { x, y } = popup.getBounds();
    miniPlayerPosition = { x, y };
    // Remember where it was dragged to, across restarts (FileStorage
    // debounces the actual write, so a drag does not thrash the disk).
    void settingsStore().set({ miniPlayerPosition });
  });
  let lastDockMode: MiniDockMode = 'none';
  popup.on('resize', () => {
    if (!miniPlayerMode || current.miniLyricsOnly || popup.isDestroyed()) return;
    const { width, height } = popup.getBounds();
    miniPlayerSize = cleanMiniSize({ width, height }, miniPlayerSize, MINI_PLAYER_LIMITS);
    popupHeight = miniPlayerSize.height;
    const nextDock = current.miniLyrics && !current.miniLyricsOnly ? miniLyricsDockMode(miniPlayerSize) : 'none';
    if (nextDock !== lastDockMode) {
      lastDockMode = nextDock;
      pushPopupState();
      syncMiniLyrics();
    }
    void settingsStore().set({ miniPlayerSize });
  });
  popup.on('blur', () => {
    if (!miniPlayerMode && Date.now() - lastShownAt > 140) popup.hide();
  });
  popup.on('hide', () => {
    if (trayPopupReady && !popup.isDestroyed()) popup.webContents.send('wavr-tray:reset');
  });
  popup.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    popup.hide();
  });
  popup.on('closed', () => {
    trayPopup = null;
    trayPopupReady = false;
  });

  void popup.loadFile(join(__dirname, 'tray.html'));
  trayPopup = popup;
  return popup;
}

// ---- Mini player part 2: separate transparent floating lyrics section ----
// Its own window, so it drags (and remembers its place) independently of the
// player card. The place lock freezes both parts where they are.

function applyPlaceLock(): void {
  const movable = !current.miniPlaceLocked;
  if (trayPopup && !trayPopup.isDestroyed()) trayPopup.setMovable(movable);
  if (miniLyricsWindow && !miniLyricsWindow.isDestroyed()) miniLyricsWindow.setMovable(movable);
}

function persistMiniSettings(): void {
  void settingsStore().set({ settings: current });
  configSet({ desktop: current });
  pushPopupState();
}

function setMiniPlaceLocked(on: boolean): void {
  current = { ...current, miniPlaceLocked: on };
  applyPlaceLock();
  persistMiniSettings();
}

function setMiniLyrics(on: boolean): void {
  current = { ...current, miniLyrics: on };
  persistMiniSettings();
  if (on) syncMiniLyrics();
  else hideMiniLyrics();
}

function ensureMiniLyricsWindow(): BrowserWindow {
  installTrayPopupIpc();
  if (miniLyricsWindow && !miniLyricsWindow.isDestroyed()) return miniLyricsWindow;

  miniLyricsReady = false;
  const win = new BrowserWindow({
    width: miniLyricsSize.width,
    height: miniLyricsSize.height,
    minWidth: MINI_LYRICS_LIMITS.minWidth,
    maxWidth: MINI_LYRICS_LIMITS.maxWidth,
    minHeight: MINI_LYRICS_LIMITS.minHeight,
    maxHeight: MINI_LYRICS_LIMITS.maxHeight,
    show: false,
    frame: false,
    transparent: true,
    resizable: true,
    movable: !current.miniPlaceLocked,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, 'trayPreload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setAlwaysOnTop(true, 'pop-up-menu');
  win.webContents.once('did-finish-load', () => {
    miniLyricsReady = true;
    pushPopupState();
  });
  win.on('moved', () => {
    if (win.isDestroyed()) return;
    const { x, y } = win.getBounds();
    miniLyricsPosition = { x, y };
    void settingsStore().set({ miniLyricsPosition });
  });
  win.on('resize', () => {
    if (win.isDestroyed()) return;
    const { width, height } = win.getBounds();
    miniLyricsSize = cleanMiniSize({ width, height }, miniLyricsSize, MINI_LYRICS_LIMITS);
    void settingsStore().set({ miniLyricsSize });
  });
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
  });
  win.on('closed', () => {
    miniLyricsWindow = null;
    miniLyricsReady = false;
  });
  void win.loadFile(join(__dirname, 'miniLyrics.html'));
  miniLyricsWindow = win;
  return win;
}

function hideMiniLyrics(): void {
  if (miniLyricsWindow && !miniLyricsWindow.isDestroyed()) miniLyricsWindow.hide();
}

/** Shows/hides the lyrics section to match mini mode, enabled, dock state and track. */
function syncMiniLyrics(): void {
  const docked =
    miniPlayerMode && current.miniLyrics && !current.miniLyricsOnly && miniLyricsDockMode(miniPlayerSize) !== 'none';
  if (
    docked ||
    !shouldShowMiniLyrics({
      miniMode: miniPlayerMode,
      enabled: current.miniLyrics || current.miniLyricsOnly,
      hasTrack: playbackState.hasTrack,
      dismissed: miniPlayerDismissed,
    })
  ) {
    hideMiniLyrics();
    return;
  }
  const win = ensureMiniLyricsWindow();
  const visibleCard =
    trayPopup && !trayPopup.isDestroyed() && trayPopup.isVisible() && !current.miniLyricsOnly
      ? trayPopup.getBounds()
      : null;
  const display = miniLyricsPosition
    ? screen.getDisplayNearestPoint(miniLyricsPosition)
    : visibleCard
      ? screen.getDisplayNearestPoint({ x: visibleCard.x, y: visibleCard.y })
      : screen.getPrimaryDisplay();
  const wa = display.workArea;
  // When the player card is visible, sit centred just above it; in lyrics-only
  // mode (or before the card is shown), start cleanly at bottom-right.
  const fallback = visibleCard
    ? {
        x: visibleCard.x + Math.round((visibleCard.width - miniLyricsSize.width) / 2),
        y: visibleCard.y - miniLyricsSize.height - 10 >= wa.y + 4
          ? visibleCard.y - miniLyricsSize.height - 10
          : visibleCard.y + visibleCard.height + 10,
      }
    : {
        x: wa.x + wa.width - miniLyricsSize.width - 24,
        y: wa.y + wa.height - miniLyricsSize.height - 24,
      };
  const wanted = miniLyricsPosition ?? fallback;
  const x = Math.min(wa.x + wa.width - miniLyricsSize.width - 4, Math.max(wa.x + 4, wanted.x));
  const y = Math.min(wa.y + wa.height - miniLyricsSize.height - 4, Math.max(wa.y + 4, wanted.y));
  win.setBounds({ x, y, width: miniLyricsSize.width, height: miniLyricsSize.height });
  pushPopupState();
  win.showInactive();
}

function toggleTrayPopup(): void {
  const wasMini = miniPlayerMode;
  miniPlayerMode = false;
  hideMiniLyrics();
  popupHeight = TRAY_POPUP_DEFAULT_HEIGHT;
  const popup = ensureTrayPopup();
  popup.setResizable(false);
  popup.setMinimumSize(TRAY_POPUP_WIDTH, 160);
  popup.setMaximumSize(TRAY_POPUP_WIDTH, 440);
  if (popup.isVisible() && !wasMini) {
    popup.hide();
    return;
  }
  // Right-clicking the tray while the mini player is up opens the tray menu
  // (below), rather than only hiding the mini player.
  pushPopupState();
  positionPopup(popup);
  lastShownAt = Date.now();
  popup.show();
  popup.focus();
}

function destroyMiniLyrics(): void {
  if (!miniLyricsWindow || miniLyricsWindow.isDestroyed()) return;
  const lyrics = miniLyricsWindow;
  miniLyricsWindow = null;
  miniLyricsReady = false;
  lyrics.destroy();
}

function showMiniPlayer(): void {
  if (!current.miniPlayerEnabled || !playbackState.hasTrack) return;
  if (current.miniLyricsOnly) {
    // Lyrics only: no song card at all, just the floating synced lyrics.
    miniPlayerMode = true;
    trayPopup?.hide();
    lastShownAt = Date.now();
    syncMiniLyrics();
    pushPopupState();
    return;
  }
  const popup = ensureTrayPopup();
  miniPlayerMode = true;
  popupHeight = miniPlayerSize.height;
  popup.setResizable(true);
  popup.setMinimumSize(MINI_PLAYER_LIMITS.minWidth, MINI_PLAYER_LIMITS.minHeight);
  popup.setMaximumSize(MINI_PLAYER_LIMITS.maxWidth, MINI_PLAYER_LIMITS.maxHeight);
  pushPopupState();
  const display = miniPlayerPosition
    ? screen.getDisplayNearestPoint(miniPlayerPosition)
    : screen.getPrimaryDisplay();
  const wa = display.workArea;
  const fallback = { x: wa.x + wa.width - miniPlayerSize.width - 16, y: wa.y + wa.height - miniPlayerSize.height - 16 };
  const wanted = miniPlayerPosition ?? fallback;
  const x = Math.min(wa.x + wa.width - miniPlayerSize.width - 4, Math.max(wa.x + 4, wanted.x));
  const y = Math.min(wa.y + wa.height - miniPlayerSize.height - 4, Math.max(wa.y + 4, wanted.y));
  popup.setBounds({ x, y, width: miniPlayerSize.width, height: miniPlayerSize.height });
  lastShownAt = Date.now();
  popup.showInactive();
  syncMiniLyrics();
}
function hideMiniPlayer(): void {
  miniPlayerMode = false;
  if (trayPopup && !trayPopup.isDestroyed()) trayPopup.hide();
  destroyMiniLyrics();
}
function refreshTrayMenu(): void {
  if (!tray) return;
  tray.setToolTip(formatTrayTooltip(playbackState));
  pushPopupState();
}

function buildTray(getWindow: () => BrowserWindow | null, create: () => void): Tray {
  trayWindowGetter = getWindow;
  trayWindowCreator = create;
  const icon = new Tray(trayImage());
  tray = icon;
  refreshTrayMenu();
  // Lazy-create trayPopup on first minimize/right-click to save ~85 MB idle RAM.

  // Left click restores wavr on Windows/Linux (or toggles the glass menu on macOS);
  // right click always opens the custom wavr glass tray menu.
  icon.on('click', () => {
    if (process.platform === 'darwin') {
      toggleTrayPopup();
      return;
    }
    if (trayPopup && !trayPopup.isDestroyed() && trayPopup.isVisible()) trayPopup.hide();
    showWindow(getWindow(), create);
  });
  icon.on('right-click', toggleTrayPopup);
  return icon;
}

function destroyTrayPopup(): void {
  if (miniLyricsWindow && !miniLyricsWindow.isDestroyed()) {
    const lyrics = miniLyricsWindow;
    miniLyricsWindow = null;
    miniLyricsReady = false;
    lyrics.destroy();
  }
  if (!trayPopup || trayPopup.isDestroyed()) return;
  const popup = trayPopup;
  trayPopup = null;
  trayPopupReady = false;
  popup.destroy();
}

function syncTray(getWindow: () => BrowserWindow | null, create: () => void): void {
  trayWindowGetter = getWindow;
  trayWindowCreator = create;
  if (current.closeToTray && !tray) tray = buildTray(getWindow, create);
  if (!current.closeToTray && tray) {
    tray.destroy();
    tray = null;
    destroyTrayPopup();
  }
}

export function updateTrayPlayback(raw: unknown): void {
  const next = normalizeTrayState(raw);
  if (!next || sameTrayState(playbackState, next)) return;
  const timingOnly = onlyLyricTimingChanged(playbackState, next);
  playbackState = next;
  if (timingOnly) {
    pushPopupState();
    return;
  }
  refreshTrayMenu();
  const win = trayWindowGetter?.() ?? null;
  const miniVisible = Boolean(
    miniPlayerMode &&
      ((trayPopup && !trayPopup.isDestroyed() && trayPopup.isVisible()) ||
        (current.miniLyricsOnly &&
          miniLyricsWindow &&
          !miniLyricsWindow.isDestroyed() &&
          miniLyricsWindow.isVisible())),
  );
  if (!next.hasTrack && miniVisible) {
    hideMiniPlayer();
  } else if (
    shouldShowMiniPlayer({
      hasTrack: next.hasTrack,
      miniVisible,
      dismissed: miniPlayerDismissed,
      hasWindow: Boolean(win && !win.isDestroyed()),
      windowVisible: Boolean(win && !win.isDestroyed() && win.isVisible()),
      windowMinimized: Boolean(win && !win.isDestroyed() && win.isMinimized()),
    })
  ) {
    showMiniPlayer();
  }
}

export function attachTrayWindow(window: BrowserWindow): void {
  window.on('show', () => { hideMiniPlayer(); refreshTrayMenu(); });
  window.on('hide', () => { miniPlayerDismissed = false; showMiniPlayer(); refreshTrayMenu(); });
  window.on('minimize', () => { miniPlayerDismissed = false; showMiniPlayer(); refreshTrayMenu(); });
  window.on('restore', () => { hideMiniPlayer(); refreshTrayMenu(); });
}

/**
 * Reads the settings, puts up the tray icon if they ask for it, and returns
 * the setter the page's Settings toggle calls.
 */
export async function setUpTray(
  getWindow: () => BrowserWindow | null,
  create: () => void,
): Promise<(change: Partial<DesktopSettings>) => Promise<DesktopSettings>> {
  current = await desktopSettings();
  miniPlayerPosition = cleanMiniPlayerPosition(
    (await settingsStore().get('miniPlayerPosition')).miniPlayerPosition,
  );
  miniLyricsPosition = cleanMiniPlayerPosition(
    (await settingsStore().get('miniLyricsPosition')).miniLyricsPosition,
  );
  miniPlayerSize = cleanMiniSize(
    (await settingsStore().get('miniPlayerSize')).miniPlayerSize,
    miniPlayerSize,
    MINI_PLAYER_LIMITS,
  );
  miniLyricsSize = cleanMiniSize(
    (await settingsStore().get('miniLyricsSize')).miniLyricsSize,
    miniLyricsSize,
    MINI_LYRICS_LIMITS,
  );
  syncTray(getWindow, create);
  startCompanionServer({
    getState: () => popupPayload(),
    onAction: (action) => sendTrayAction(action),
    onSeek: (fraction) => {
      const win = trayWindowGetter?.();
      if (!win || win.isDestroyed()) return;
      win.webContents.send('wavr-playback:tray-seek', fraction);
    },
  });
  return async (change) => {
    current = {
      ...current,
      ...(typeof change.closeToTray === 'boolean' && { closeToTray: change.closeToTray }),
      ...(typeof change.miniPlayerEnabled === 'boolean' && { miniPlayerEnabled: change.miniPlayerEnabled }),
      ...(typeof change.miniBlur === 'number' && Number.isFinite(change.miniBlur) && {
        miniBlur: Math.min(36, Math.max(0, Math.round(change.miniBlur))),
      }),
      ...(typeof change.miniLyrics === 'boolean' && { miniLyrics: change.miniLyrics }),
      ...(typeof change.miniLyricsOnly === 'boolean' && { miniLyricsOnly: change.miniLyricsOnly }),
      ...(typeof change.miniPlaceLocked === 'boolean' && { miniPlaceLocked: change.miniPlaceLocked }),
      ...(typeof change.bitPerfectAudio === 'boolean' && { bitPerfectAudio: change.bitPerfectAudio }),
      ...(typeof change.bitPerfectAutoExternalOnly === 'boolean' && {
        bitPerfectAutoExternalOnly: change.bitPerfectAutoExternalOnly,
      }),
      ...('bitPerfectDeviceId' in change && {
        bitPerfectDeviceId:
          typeof change.bitPerfectDeviceId === 'string' && change.bitPerfectDeviceId.trim()
            ? change.bitPerfectDeviceId.trim()
            : null,
      }),
    };
    await settingsStore().set({ settings: current });
    configSet({ desktop: current });
    syncTray(getWindow, create);
    applyPlaceLock();
    if (!current.miniPlayerEnabled) {
      hideMiniPlayer();
      destroyMiniLyrics();
    } else if (miniPlayerMode) {
      if (current.miniLyricsOnly) showMiniPlayer();
      else if (!current.miniLyrics) destroyMiniLyrics();
      else { showMiniPlayer(); syncMiniLyrics(); }
    } else if (!current.miniLyrics && !current.miniLyricsOnly) {
      destroyMiniLyrics();
    }
    pushPopupState();
    return current;
  };
}

/**
 * The window's close: hidden instead when the tray keeps the app running.
 * The first time, Windows says where it went.
 */
export function closeToTray(window: BrowserWindow, event: Electron.Event): void {
  if (quitting || !current.closeToTray || !tray) return;
  event.preventDefault();
  window.hide();
  void (async () => {
    const seen = (await settingsStore().get('trayHintShown')).trayHintShown === true;
    if (seen || process.platform !== 'win32' || !tray) return;
    tray.displayBalloon({
      iconType: 'info',
      title: 'wavr is still running',
      content: 'Music keeps playing. Click the tray icon to bring wavr back, or right-click it to quit.',
    });
    await settingsStore().set({ trayHintShown: true });
  })();
}

// Keep Menu referenced only for optional native menu template builders/tests.
void Menu;

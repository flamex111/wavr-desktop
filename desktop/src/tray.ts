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

/**
 * Closing the window can keep wavr running in the system tray (the menu
 * bar on macOS), still playing; the tray icon brings it back or quits. On by
 * default; the site's Settings page turns it off (app/src/desktop.ts).
 */

export interface DesktopSettings {
  closeToTray: boolean;
  /** Mini player part 2: the separate transparent floating lyrics section. */
  miniLyrics: boolean;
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
};

const DEFAULTS: DesktopSettings = {
  closeToTray: true,
  miniLyrics: true,
  miniPlaceLocked: false,
  bitPerfectAudio: false,
  bitPerfectDeviceId: null,
  bitPerfectAutoExternalOnly: true,
};
const TRAY_POPUP_WIDTH = 268;
const TRAY_POPUP_DEFAULT_HEIGHT = 290;
const TRAY_POPUP_GAP = 8;
const MINI_PLAYER_WIDTH = 320;
const MINI_PLAYER_HEIGHT = 118;
const MINI_LYRICS_WIDTH = 440;
const MINI_LYRICS_HEIGHT = 96;

let store: FileStorage | null = null;
function settingsStore(): FileStorage {
  store ??= new FileStorage(join(app.getPath('userData'), 'wavr-desktop.json'));
  return store;
}

export async function desktopSettings(): Promise<DesktopSettings> {
  const stored = (await settingsStore().get('settings')).settings as Partial<DesktopSettings> | undefined;
  return { ...DEFAULTS, ...stored };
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
let miniLyricsWindow: BrowserWindow | null = null;
let miniLyricsReady = false;
let miniLyricsPosition: Point | null = null;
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

function truncateText(text: string, maxLen: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1).trimEnd()}…`;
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
    a.lyricNext === b.lyricNext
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
  return {
    ...playbackState,
    windowVisible: isWindowVisible(trayWindowGetter?.() ?? null),
    mini: miniPlayerMode,
    miniLyrics: current.miniLyrics,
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
  popup.setBounds(computeTrayPopupBounds(trayBounds, cursor, display.workArea, miniPlayerMode ? MINI_PLAYER_WIDTH : TRAY_POPUP_WIDTH, popupHeight));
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
    const clamped = Math.max(miniPlayerMode ? 100 : 160, Math.min(440, Math.round(height)));
    if (clamped === popupHeight) return;
    popupHeight = clamped;
    if (trayPopup && !trayPopup.isDestroyed()) {
      if (miniPlayerMode) {
        const bounds = trayPopup.getBounds();
        trayPopup.setBounds({ ...bounds, width: MINI_PLAYER_WIDTH, height: popupHeight });
      } else if (trayPopup.isVisible()) positionPopup(trayPopup);
      else trayPopup.setSize(TRAY_POPUP_WIDTH, popupHeight);
    }
  });

  ipcMain.on('wavr-tray:dismiss', (event) => {
    if (!isPopup(event) || !trayPopup || trayPopup.isDestroyed()) return;
    // Hide/close button on the mini player: stays hidden until next minimize.
    miniPlayerMode = false;
    miniPlayerDismissed = true;
    trayPopup.hide();
    hideMiniLyrics();
  });

  ipcMain.on('wavr-tray:action', (event, action: unknown) => {
    if (!isPopup(event) || typeof action !== 'string') return;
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
        trayPopup?.hide();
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
    resizable: false,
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
    width: MINI_LYRICS_WIDTH,
    height: MINI_LYRICS_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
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

/** Shows/hides the lyrics section to match mini mode, enabled and track. */
function syncMiniLyrics(): void {
  if (
    !shouldShowMiniLyrics({
      miniMode: miniPlayerMode,
      enabled: current.miniLyrics,
      hasTrack: playbackState.hasTrack,
      dismissed: miniPlayerDismissed,
    })
  ) {
    hideMiniLyrics();
    return;
  }
  const win = ensureMiniLyricsWindow();
  const card =
    trayPopup && !trayPopup.isDestroyed()
      ? trayPopup.getBounds()
      : { x: 0, y: 0, width: MINI_PLAYER_WIDTH, height: MINI_PLAYER_HEIGHT };
  const display = miniLyricsPosition
    ? screen.getDisplayNearestPoint(miniLyricsPosition)
    : screen.getDisplayNearestPoint({ x: card.x, y: card.y });
  const wa = display.workArea;
  // First time: centred over the player card, just above it (below when the
  // card sits at the top of the screen). After that, wherever it was dragged.
  const above = card.y - MINI_LYRICS_HEIGHT - 10;
  const fallback = {
    x: card.x + Math.round((card.width - MINI_LYRICS_WIDTH) / 2),
    y: above >= wa.y + 4 ? above : card.y + card.height + 10,
  };
  const wanted = miniLyricsPosition ?? fallback;
  const x = Math.min(wa.x + wa.width - MINI_LYRICS_WIDTH - 4, Math.max(wa.x + 4, wanted.x));
  const y = Math.min(wa.y + wa.height - MINI_LYRICS_HEIGHT - 4, Math.max(wa.y + 4, wanted.y));
  win.setBounds({ x, y, width: MINI_LYRICS_WIDTH, height: MINI_LYRICS_HEIGHT });
  pushPopupState();
  win.showInactive();
}

function toggleTrayPopup(): void {
  const wasMini = miniPlayerMode;
  miniPlayerMode = false;
  hideMiniLyrics();
  popupHeight = TRAY_POPUP_DEFAULT_HEIGHT;
  const popup = ensureTrayPopup();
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

function showMiniPlayer(): void {
  if (!playbackState.hasTrack) return;
  const popup = ensureTrayPopup();
  miniPlayerMode = true;
  popupHeight = MINI_PLAYER_HEIGHT;
  pushPopupState();
  const display = miniPlayerPosition
    ? screen.getDisplayNearestPoint(miniPlayerPosition)
    : screen.getPrimaryDisplay();
  const wa = display.workArea;
  const fallback = { x: wa.x + wa.width - MINI_PLAYER_WIDTH - 16, y: wa.y + wa.height - MINI_PLAYER_HEIGHT - 16 };
  const wanted = miniPlayerPosition ?? fallback;
  const x = Math.min(wa.x + wa.width - MINI_PLAYER_WIDTH - 4, Math.max(wa.x + 4, wanted.x));
  const y = Math.min(wa.y + wa.height - MINI_PLAYER_HEIGHT - 4, Math.max(wa.y + 4, wanted.y));
  popup.setBounds({ x, y, width: MINI_PLAYER_WIDTH, height: MINI_PLAYER_HEIGHT });
  lastShownAt = Date.now();
  popup.showInactive();
  syncMiniLyrics();
}
function hideMiniPlayer(): void {
  miniPlayerMode = false;
  if (trayPopup && !trayPopup.isDestroyed()) trayPopup.hide();
  hideMiniLyrics();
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
  ensureTrayPopup();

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
  playbackState = next;
  refreshTrayMenu();
  const win = trayWindowGetter?.() ?? null;
  const miniVisible = Boolean(miniPlayerMode && trayPopup && !trayPopup.isDestroyed() && trayPopup.isVisible());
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
  syncTray(getWindow, create);
  return async (change) => {
    current = {
      ...current,
      ...(typeof change.closeToTray === 'boolean' && { closeToTray: change.closeToTray }),
      ...(typeof change.miniLyrics === 'boolean' && { miniLyrics: change.miniLyrics }),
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
    if (miniPlayerMode) syncMiniLyrics();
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

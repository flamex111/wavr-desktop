// First: the `browser` global the extension's lib code expects.
import { chromeUserAgent, EXTENSION_ORIGIN, extensionStorage, setTabsHost } from './browserShim';

import { app, BrowserWindow, ipcMain, net, protocol, session } from 'electron';
// Namespace import only for the castlabs-only `components` API below,
// which stock Electron (and its types) does not have.
import * as electronModule from 'electron';
import { existsSync, statSync } from 'node:fs';
import { join, normalize, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { errorResponse, isBridgeRequest, okResponse, type BridgeEvent, type Capability } from '@wavr/shared/bridge';
import { handleAddonRequest, isAddonRequest, mediaScheme, serveAddonMedia } from './addons';
import * as discord from '../../extension/lib/discord';
import { createCookieWatcher, createDispatcher } from '../../extension/lib/dispatch';
import { LYRIC_ORIGINS } from '../../extension/lib/lyricHosts';
import { installRules } from '../../extension/lib/rules';
import { installEngine, type RequestContext } from './dnr';
import { releaseMemoryWhileHidden } from './memory';
import { attachTrayWindow, closeToTray, flushDesktopSettings, onSessionEnd, resolveTrayRpc, settingsNow, setUpTray, updateTrayPlayback } from './tray';
import { setUpThumbar, type ThumbarController } from './thumbar';
import { ensureAppFolders, migrateLegacyStoreFiles } from './appPaths';
import { detectDesktopLogHeading } from './deviceInfo';
import { deleteDownload, downloadExists, findAnimatedArt, handleLocalAudioRequest, handleLocalThumbRequest, listDownloads, readDownloadCover, readLyrics, revealDownload, saveAnimatedArt, saveDownload, saveLyrics } from './downloads';
import { configFlush, configGet, configSet } from './configStore';
import { playbackFlush, playbackGet, playbackSaveNow, playbackSet } from './playbackStore';
import { browserWindows, closeBrowserWindow, openBrowserWindow, openExternally, opensInApp } from './windows';
import {
  disposeExclusiveSync,
  getExclusiveCapabilities,
  getExclusivePlaybackState,
  isExclusiveSupported,
  listExclusiveDevices,
  onExclusiveState,
  pauseExclusivePlayback,
  resumeExclusivePlayback,
  seekExclusivePlayback,
  startExclusivePlayback,
  stopExclusivePlayback,
} from './exclusiveAudio';
import { serveConnect } from './connect/ipc';
import { serveUpdates } from './updates';
import { serveMonochrome } from './monochrome';
import { serveLossless } from './lossless';
import {
  disposeSpotifyPlayMirror,
  serveSpotifyPlayMirror,
  spotifyMirrorCardActive,
} from './spotifyPlayMirror';
import { activityOf, discordRpc } from './discordRpc';
import { discordOAuth } from './discordOAuth';


/**
 * wavr's desktop app: the web player (app's build) in a window, with
 * the companion extension's work done here instead of in a browser
 * extension. The page finds it as it finds the Firefox extension, through
 * window messages (preload.ts relays them over IPC), so the site's code is
 * the same.
 */

const APP_SCHEME = 'app';
const APP_ORIGIN = `${APP_SCHEME}://wavr`;
const DEV_ORIGIN = 'http://localhost:5173';
const DEV = process.argv.includes('--dev');
const PAGE_ORIGIN = DEV ? DEV_ORIGIN : APP_ORIGIN;

const RENDERER_DIR = join(__dirname, '..', 'renderer');

const COVER_SCHEME = 'wavr-cover';
const LOCAL_SCHEME = 'wavr-local';
const THUMB_SCHEME = 'wavr-thumb';

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
  },
  // Addon audio, fetched without an Origin (addons.ts).
  mediaScheme,
  {
    scheme: COVER_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
  {
    scheme: LOCAL_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
  {
    scheme: THUMB_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

// Sites see Chrome; Google's sign-in windows keep Electron's own agent (windows.ts).
app.userAgentFallback = chromeUserAgent();

// A music player works while it's behind other windows or in the tray. Left
// to itself, Chromium treats a window that isn't in front as backgrounded and
// runs it at a lower priority (on Windows 11, in efficiency mode): Automix's
// analysis of a song took 172 s instead of 70 s, and its memory stayed up
// for as long.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-background-timer-throttling');

// `gc()` for the page (app/src/lib/gc.ts): Automix lets go of ~90 MB
// decodes that an otherwise quiet music player can leave uncollected for
// minutes. Measured: 273 MB → 123 MB in the page's process.
app.commandLine.appendSwitch('js-flags', '--expose-gc');

// Unique wavr identity: own name, AppUserModelID and userData/session
// folders, so wavr runs beside any other player at the same time
// (the single-instance lock is keyed by userData).
app.setName('wavr');
if (process.platform === 'win32') app.setAppUserModelId('com.music.wavr.desktop');
app.setPath('userData', join(app.getPath('appData'), 'wavr'));
app.setPath('sessionData', join(app.getPath('appData'), 'wavr', 'session'));
if (!app.requestSingleInstanceLock()) app.quit();

let mainWindow: BrowserWindow | null = null;
let thumbar: ThumbarController | null = null;

// ---- The site, from the app's own files ------------------------------------------

/** app://wavr/<path> → renderer/<path>; anything that isn't a file is the SPA's index.html. */
function serveRenderer(): void {
  protocol.handle(APP_SCHEME, (request) => {
    const { pathname } = new URL(request.url);
    const relative = normalize(decodeURIComponent(pathname)).replace(/^[\\/]+/, '');
    let file = join(RENDERER_DIR, relative);
    if (!file.startsWith(RENDERER_DIR + sep) || !existsSync(file) || statSync(file).isDirectory()) {
      file = join(RENDERER_DIR, 'index.html');
    }
    return net.fetch(pathToFileURL(file).toString(), { bypassCustomProtocolHandlers: true });
  });
}

// ---- Header rules ----------------------------------------------------------------

const appHost = () => new URL(PAGE_ORIGIN).hostname;

/** `scheme://host[:port]`. Node's URL calls a custom scheme's origin "null", so it's built by hand. */
function originOf(url: string | undefined): string | null {
  try {
    const { protocol, host } = new URL(url ?? '');
    return `${protocol}//${host}`;
  } catch {
    return null;
  }
}

/** wavr's Listen Together and presence API, on whichever server the user picked. */
const PARTY_PATH = /^\/(api\/(time|parties|presence|stats\/live)|ws\/parties)(\/|$)/;

function isPartyRequest(request: RequestContext): boolean {
  if (request.own || request.initiator !== appHost()) return false;
  try {
    return PARTY_PATH.test(new URL(request.url).pathname);
  } catch {
    return false;
  }
}

const LYRIC_HOSTS = new Set<string>(LYRIC_ORIGINS);

/**
 * The page asking a lyric provider directly. Some answer only the origins they
 * list (BetterLyrics, PaxSenix), so from app:// they'd fail CORS and fall back
 * to the bridge, with an error in the console each time; their replies get
 * `Access-Control-Allow-Origin: *` instead. The requests carry no cookies.
 */
function isLyricRequest(request: RequestContext): boolean {
  if (request.own || request.initiator !== appHost()) return false;
  try {
    return LYRIC_HOSTS.has(new URL(request.url).origin);
  } catch {
    return false;
  }
}

function deleteHeader(headers: Record<string, unknown>, name: string): void {
  for (const key of Object.keys(headers)) if (key.toLowerCase() === name) delete headers[key];
}

function installHeaderRules(): void {
  installEngine(session.defaultSession, {
    isAppContents: (id) => id !== undefined && mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.webContents.id === id,
    appHost,
    // The party server accepts the browser origins it lists and native
    // clients, which send no Origin. The desktop app is the latter, as the
    // Android app is; its replies then get the CORS headers the page needs.
    extraRequestHeaders(request, headers) {
      if (isPartyRequest(request)) deleteHeader(headers, 'origin');
    },
    extraResponseHeaders(request, headers) {
      if (isLyricRequest(request)) {
        deleteHeader(headers, 'access-control-allow-origin');
        headers['Access-Control-Allow-Origin'] = ['*'];
        return;
      }
      if (!isPartyRequest(request) || request.resourceType === 'webSocket') return;
      deleteHeader(headers, 'access-control-allow-origin');
      headers['Access-Control-Allow-Origin'] = ['*'];
      headers['Access-Control-Allow-Methods'] = ['GET, POST, OPTIONS'];
      headers['Access-Control-Allow-Headers'] = ['Content-Type, Authorization'];
    },
  });
  void installRules([APP_ORIGIN, DEV_ORIGIN]);
}

// ---- The bridge ------------------------------------------------------------------

const CAPABILITIES: Capability[] = [
  'yt',
  'yt.auth',
  'yt.stats',
  'addon',
  'lyrics',
  'spotify',
  ...(discord.AVAILABLE ? (['discord'] as const) : []),
];

function broadcast(event: BridgeEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('wavr-bridge:event', event);
}

const dispatch = createDispatcher({
  version: __BRIDGE_VERSION__,
  browser: 'chromium',
  capabilities: CAPABILITIES,
  broadcast,
});

/** Only the app's own page, at its own origin, talks to the bridge. */
function fromPage(event: { sender: Electron.WebContents; senderFrame?: Electron.WebFrameMain | null }): boolean {
  if (!mainWindow || event.sender !== mainWindow.webContents) return false;
  return originOf(event.senderFrame?.url) === PAGE_ORIGIN;
}

// Last Discord presence outcome, for Copy log: which route carried the card
// (local app RPC or the gateway), or why none did.
let lastDiscordPresence: {
  route: 'local-rpc' | 'gateway' | 'off' | 'cleared' | 'none' | 'spotify';
  track: string | null;
  at: string;
} | null = null;
// The last card options the page sent, so the Spotify-card watchdog
// below can clear a wavr card without waiting for the next presence
// push. Card choice never stands the mirror/counting down.
let lastDiscordOptions: Parameters<typeof activityOf>[1] | null = null;

function serveBridge(): void {
  // Whether the gateway fallback put a card up: when the local app answers
  // again, that card has to come down or the profile shows both.
  let gatewayCard = false;
  // Spotify card chosen (the default): never both cards, even between
  // presence pushes — the moment the mirror page lands and Discord's
  // real Spotify card goes up, a wavr fallback card comes down. Wavr
  // card chosen: counting keeps playing, so both may show; only the
  // explicit Spotify Background Player switch stops the Spotify card.
  // The renderer polls too; this is the backstop if it is busy/gone.
  const spotifyCardWatchdog = setInterval(() => {
    if (!spotifyMirrorCardActive()) return;
    if (lastDiscordOptions?.spotifyCard === false) return;
    if (lastDiscordPresence?.route !== 'gateway' && lastDiscordPresence?.route !== 'local-rpc') return;
    const options = lastDiscordOptions;
    lastDiscordPresence = { route: 'spotify', track: null, at: new Date().toISOString() };
    console.info('wavr: Discord wavr card suppressed: Spotify card is active');
    if (discordRpc.connected) void discordRpc.setActivity(null).catch(() => false);
    if (gatewayCard && options) {
      gatewayCard = false;
      void discordOAuth.setPresence(null, options).catch(() => undefined);
      void discord.setPresence(null, options).catch(() => undefined);
    }
    broadcastDiscordState();
  }, 2_000);
  spotifyCardWatchdog.unref?.();
  ipcMain.handle('wavr-discord:status', (event) =>
    fromPage(event)
      ? { localRpcConnected: discordRpc.connected, gatewayCard, lastPresence: lastDiscordPresence }
      : null,
  );
  /**
   * The Discord state as the page should see it on desktop: a running
   * Discord app (local RPC) is a connection even with no gateway account,
   * and a gateway broadcast must not overwrite that with connected=false.
   * Probing connects the pipe, so the state is true before the first
   * track instead of only after the first presence lazily connected it.
   */
  const discordStateForPage = async (probe = false) => {
    const base = await discord.discordState();
    const oauth = discordOAuth.state();
    const state = oauth.connected
      ? { ...base, connected: true, user: oauth.user ?? base.user, gateway: oauth.gateway, problem: oauth.problem, connecting: oauth.connecting }
      : { ...base, connecting: oauth.connecting ?? base.connecting, problem: oauth.problem ?? base.problem };
    const rpcUp = discordRpc.connected || (probe && (await discordRpc.probe().catch(() => false)));
    if (!rpcUp) return state;
    return {
      ...state,
      connected: true,
      user: state.user ?? { name: 'Discord app', username: 'this PC', avatarUrl: null },
      // Gateway status stays the OAuth gateway's own: a live local pipe
      // must not read as "gateway ready" in the log (it hid that the
      // gateway card was down while presence rode local RPC).
      problem: oauth.connected ? state.problem : null,
    };
  };
  const broadcastDiscordState = () => {
    void discordStateForPage().then((data) => broadcast({ event: 'discord.state', data })).catch(() => undefined);
  };
  ipcMain.handle('wavr-bridge:call', async (event, message: unknown) => {
    if (!isBridgeRequest(message)) return null;
    if (!fromPage(event)) return errorResponse(message.id, 'forbidden', 'Only the wavr page may use the bridge.');
    // Discord: local app RPC first (no token needed), gateway fallback.
    if (message.method === 'discord.presence') {
      const { track, options } = message.params as { track: Parameters<typeof activityOf>[0] | null; options: Parameters<typeof activityOf>[1] };
      // On unless the user turned it off (extension/lib/discord.ts enabled()):
      // the local app needs no account connect, so an unset flag must not
      // keep the card from ever showing.
      const enabled = (await extensionStorage().get('discord.enabled'))['discord.enabled'] !== false;
      lastDiscordOptions = options;
      // Card preference is decoupled from counting: neither the Discord
      // toggle nor the Spotify-card toggle touches the mirror. The
      // Discord toggle controls the wavr card only (off: the real
      // Spotify card still shows while counting plays); choosing the
      // wavr card publishes it beside the Spotify card instead of
      // killing counting/Catchup to hide the Spotify one.
      if (!enabled) {
        lastDiscordPresence = { route: 'off', track: null, at: new Date().toISOString() };
        // Turning presence off takes both cards down, not just the gateway's.
        if (discordRpc.connected) await discordRpc.setActivity(null).catch(() => false);
        if (gatewayCard) {
          gatewayCard = false;
          await discordOAuth.setPresence(null, options).catch(() => undefined);
          await discord.setPresence(null, options).catch(() => undefined);
        }
        broadcastDiscordState();
        return okResponse<'discord.presence'>(message.id, {});
      }
      // While the real Spotify card is up and chosen (the default), a
      // wavr push clears instead of publishing. Before the page lands
      // the wavr card is the fallback; with the wavr card chosen it
      // publishes and counting is left alone.
      if (track && options.spotifyCard !== false && spotifyMirrorCardActive()) {
        lastDiscordPresence = { route: 'spotify', track: null, at: new Date().toISOString() };
        if (discordRpc.connected) await discordRpc.setActivity(null).catch(() => false);
        if (gatewayCard) {
          gatewayCard = false;
          await discordOAuth.setPresence(null, options).catch(() => undefined);
          await discord.setPresence(null, options).catch(() => undefined);
        }
        broadcastDiscordState();
        return okResponse<'discord.presence'>(message.id, {});
      }
      // OAuth gateway first when an account is connected (the Metrolist
      // route): its card carries title/artist/art. Local RPC used to win
      // whenever the Discord app answered, the gateway card was cleared,
      // and the profile showed only generic "Playing wavr" with a ? icon.
      const oauthState = discordOAuth.state();
      if (track && oauthState.connected && oauthState.gateway !== 'error') {
        const oauthTook = await discordOAuth.setPresence(track, options).catch(() => false);
        if (oauthTook) {
          gatewayCard = true;
          lastDiscordPresence = { route: 'gateway', track: `${track.title} — ${track.artist}`, at: new Date().toISOString() };
          if (discordRpc.connected) void discordRpc.setActivity(null).catch(() => false);
          broadcastDiscordState();
          return okResponse<'discord.presence'>(message.id, {});
        }
      }
      if (await discordRpc.setActivity(track ? activityOf(track, options) : null)) {
        lastDiscordPresence = {
          route: track ? 'local-rpc' : 'cleared',
          track: track ? `${track.title} — ${track.artist}` : null,
          at: new Date().toISOString(),
        };
        if (gatewayCard) {
          gatewayCard = false;
          void discordOAuth.setPresence(null, options).catch(() => undefined);
          void discord.setPresence(null, options).catch(() => undefined);
        }
        broadcastDiscordState();
        return okResponse<'discord.presence'>(message.id, {});
      }
      // The Discord app isn't answering: the gateway session, if one is
      // connected, carries the card. It says whether it took it (sent or
      // queued to replay on reconnect); with no gateway account the card
      // is down and the log must say so, not claim a gateway card.
      // OAuth gateway first (website authorise, no Discord app needed),
      // then the older in-app-login gateway session.
      const oauthTook = await discordOAuth.setPresence(track, options).catch(() => false);
      const gatewayTook = oauthTook || (await discord.setPresence(track, options).catch(() => false));
      gatewayCard = gatewayTook && track !== null;
      lastDiscordPresence = {
        route: !track ? 'cleared' : gatewayTook ? 'gateway' : 'none',
        track: track ? `${track.title} — ${track.artist}` : null,
        at: new Date().toISOString(),
      };
      broadcastDiscordState();
      if (track && !gatewayTook) {
        console.warn('wavr: Discord card down: local app not answering and no gateway account connected');
        // Answer as the failure it is: ok here left the renderer
        // believing the card was up, so it only retried on the 30 s
        // republish instead of its 5 s failed-push retry.
        return errorResponse(message.id, 'network', 'Discord card down: local app not answering and no gateway account connected');
      }
      return okResponse<'discord.presence'>(message.id, {});
    }
    if (message.method === 'discord.state') {
      return okResponse<'discord.state'>(message.id, await discordStateForPage(true));
    }
    if (message.method === 'discord.connect') {
      // Metrolist route: Discord's authorise page in the system browser,
      // wavr-auth:// callback handled below. Says wavr (own application).
      await discordOAuth.connect().catch((error: unknown) => console.warn('wavr: Discord OAuth connect failed', error));
      broadcastDiscordState();
      return okResponse<'discord.connect'>(message.id, {});
    }
    if (message.method === 'discord.disconnect') {
      discordOAuth.disconnect();
      await discord.disconnect().catch(() => undefined);
      broadcastDiscordState();
      return okResponse<'discord.disconnect'>(message.id, await discordStateForPage());
    }
    return (isAddonRequest(message) ? handleAddonRequest(message) : dispatch(message)).catch((error: unknown) => errorResponse(message.id, 'internal', String(error)));
  });

  const onCookie = createCookieWatcher(broadcast);
  browser.cookies.onChanged.addListener(({ cookie }) => onCookie(cookie));

  // Gateway/storage changes re-read through the desktop override, so a
  // gateway "off/connecting" broadcast never flips a live local-app
  // connection back to connected=false in the page.
  discord.onDiscordState(() => broadcastDiscordState());
  discordOAuth.onChange = () => broadcastDiscordState();
  discordOAuth.resume();
  void discord.resumeGateway().catch(() => undefined);
  void discordRpc.probe().then(() => broadcastDiscordState()).catch(() => undefined);
  extensionStorage().onChanged((changes) => {
    if (!Object.keys(changes).some((key) => key.startsWith('discord.'))) return;
    broadcastDiscordState();
  });

  setTabsHost({
    async open(url) {
      return openBrowserWindow(url, mainWindow).webContents.id;
    },
    list: browserWindows,
    close: closeBrowserWindow,
    async openExtensionPage(path) {
      // The extension's connect page asks for discord.com and then reads the
      // session; a desktop app has nothing to ask, so it goes straight on.
      if (path.startsWith('/discord.html')) {
        // Progress rides the discord.state broadcast (connecting field,
        // extension/lib/discord.ts); log it too so Copy log shows the wait.
        discord
          .connectFromTab((message) => console.info(`wavr: discord connect: ${message}`))
          .catch((error: unknown) => console.warn('wavr: connecting Discord failed', error));
        return;
      }
      console.warn(`wavr: no desktop page for ${EXTENSION_ORIGIN}${path}`);
    },
  });
}

// ---- The window ------------------------------------------------------------------

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 940,
    minHeight: 620,
    title: 'wavr',
    show: false,
    // Frosted glass window material (VS Code-style acrylic blur on Windows,
    // vibrancy on macOS). The web layer keeps semi-transparent surfaces
    // so text stays crisp while the blurred desktop subtly shows through.
    ...(process.platform === 'win32'
      ? { backgroundMaterial: 'acrylic' as const, backgroundColor: '#00000000' }
      : process.platform === 'darwin'
        ? { vibrancy: 'under-window' as const, visualEffectState: 'active' as const, backgroundColor: '#00000000' }
        : { backgroundColor: '#000000' }),
    roundedCorners: true,
    hasShadow: true,
    minimizable: true,
    maximizable: true,
    resizable: true,
    autoHideMenuBar: true,
    frame: false,
    titleBarStyle: 'hidden',
    // macOS keeps its own window buttons with the title bar hidden; they sit
    // at the top of the sidebar, above the wavr logo, which the sidebar
    // leaves room for (app/src/shell/Sidebar.tsx, MAC_TRAFFIC_LIGHTS).
    ...(process.platform === 'darwin' && { trafficLightPosition: { x: 18, y: 18 } }),
    icon: join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Playback keeps going, and its timers keep their pace, while minimised.
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  thumbar?.attach(mainWindow);
  attachTrayWindow(mainWindow);

  // Tell the page when the window enters or leaves OS full screen, so the
  // full-screen player can show or hide its own toggle accordingly.
  // The page needs both flags: a maximized window already fills the screen (so
  // the in-app full-screen button is redundant there), while OS full screen is
  // the state the button itself enters and exits.
  const broadcastWindowState = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('wavr-desktop:window-state', {
      maximized: mainWindow.isMaximized(),
      fullscreen: mainWindow.isFullScreen(),
      minimized: mainWindow.isMinimized(),
    });
  };
  mainWindow.on('enter-full-screen', broadcastWindowState);
  mainWindow.on('leave-full-screen', broadcastWindowState);
  mainWindow.on('maximize', broadcastWindowState);
  mainWindow.on('unmaximize', broadcastWindowState);
  // Restore entrance animation in the page, whichever way it was minimized
  // (in-app button, taskbar, Win+M): it keys off minimized flipping back.
  mainWindow.on('minimize', broadcastWindowState);
  mainWindow.on('restore', broadcastWindowState);
  mainWindow.on('show', broadcastWindowState);

  // Sign-ins open in the app's own browser; every other link in the system's.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (opensInApp(url)) openBrowserWindow(url, mainWindow);
    else openExternally(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (originOf(url) === PAGE_ORIGIN) return;
    event.preventDefault();
    if (opensInApp(url)) openBrowserWindow(url, mainWindow);
    else openExternally(url);
  });

  // With the tray on, closing hides the window and the music keeps playing (tray.ts).
  mainWindow.on('close', (event) => mainWindow && closeToTray(mainWindow, event));
  // Windows: logging off or shutting down closes it for real.
  mainWindow.on('session-end', onSessionEnd);
  // Minimised or in the tray: the page goes to the background and lets go of memory.
  releaseMemoryWhileHidden(mainWindow);

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (discordRpc.connected) void discordRpc.setActivity(null);
    discord.allPagesClosed();
    // Sign-in windows don't outlive the player (macOS keeps the app itself running).
    for (const { id } of browserWindows()) closeBrowserWindow(id);
  });

  void mainWindow.loadURL(`${PAGE_ORIGIN}/`);
  if (DEV) mainWindow.webContents.openDevTools({ mode: 'detach' });
}

/** Brings the window back: from the tray, the dock, or launching wavr again. */
function showMainWindow(): void {
  if (!mainWindow) return createMainWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// Discord OAuth callback (discordOAuth.ts): the browser redirects to
// wavr-auth://discord/callback, Windows relaunches wavr with that URL.
if (process.defaultApp && process.argv[1]) {
  app.setAsDefaultProtocolClient('wavr-auth', process.execPath, [resolve(process.argv[1])]);
} else {
  app.setAsDefaultProtocolClient('wavr-auth');
}
const oauthCallbackIn = (argv: string[]) => argv.find((arg) => arg.startsWith('wavr-auth://'));
app.on('second-instance', (_event, argv) => {
  const callback = oauthCallbackIn(argv);
  if (callback) void discordOAuth.handleCallback(callback);
  showMainWindow();
});
app.on('open-url', (event, url) => {
  event.preventDefault();
  void discordOAuth.handleCallback(url);
});

/** The page's Settings → Desktop section (app/src/desktop.ts, through preload.ts). */
async function serveDesktopSettings(): Promise<void> {
  const update = await setUpTray(() => mainWindow, createMainWindow);
  const deviceHeading = detectDesktopLogHeading(app.getVersion());
  ipcMain.handle('wavr-desktop:settings', (event) => (fromPage(event) ? settingsNow() : null));
  ipcMain.handle('wavr-desktop:set-settings', (event, change: unknown) =>
    fromPage(event) && change && typeof change === 'object' ? update(change) : null,
  );
  ipcMain.handle('wavr-desktop:device-heading', (event) => (fromPage(event) ? deviceHeading : null));
}

/** Serves embedded cover art directly from downloaded audio files inside `wavr/songs`. */
function serveDownloadedCovers(): void {
  protocol.handle(COVER_SCHEME, async (request) => {
    try {
      const { pathname } = new URL(request.url);
      const rawName = decodeURIComponent(pathname.replace(/^\/+/, ''));
      const cover = await readDownloadCover(rawName);
      if (!cover) return new Response(null, { status: 404 });
      return new Response(new Uint8Array(cover.bytes), {
        status: 200,
        headers: {
          'Content-Type': cover.mime,
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'public, max-age=86400',
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}

/**
 * Widevine CDM readiness (castlabs Electron-for-Content-Security fork,
 * desktop/package.json). Stock Electron ships no CDM, so the Spotify
 * play-count mirror's hidden web player could sign in and accept play
 * commands but never actually play protected content (status stuck at
 * "loading"). The fork installs the CDM through Chromium's Component
 * Updater; `components.whenReady()` forces that install immediately
 * instead of on a background timer, and must settle before any window
 * that might play protected content is created.
 *
 * Declared structurally here rather than imported: `components` exists
 * only in the fork, so on a stock-Electron build it is undefined and
 * this is a no-op (the mirror then fails fast with its no-Widevine
 * reason, as before). Failure or a slow first-launch download must
 * never keep the app itself from opening, hence the catch and the
 * timeout race — the install keeps going in the background either way,
 * and the mirror window is only created when a track actually plays.
 */
interface WidevineComponents {
  whenReady(): Promise<unknown>;
  status(): unknown;
}

async function ensureWidevineComponents(): Promise<void> {
  const components = (electronModule as { components?: WidevineComponents }).components;
  if (!components) {
    console.warn('wavr: no castlabs components API (stock Electron?); Widevine unavailable, Spotify mirror cannot play');
    return;
  }
  try {
    await Promise.race([
      components.whenReady(),
      new Promise((resolve) => setTimeout(resolve, 30_000)),
    ]);
    console.log('wavr: Widevine components ready:', JSON.stringify(components.status()));
  } catch (error) {
    console.warn('wavr: Widevine component install failed; Spotify mirror cannot play protected content', error);
  }
}

app.whenReady().then(async () => {
  await ensureWidevineComponents();
  try {
    migrateLegacyStoreFiles();
    ensureAppFolders();
  } catch (error) {
    console.error('wavr: failed creating app folders', error);
  }
  serveRenderer();
  serveAddonMedia(PAGE_ORIGIN);
  serveDownloadedCovers();
  protocol.handle(LOCAL_SCHEME, (request) => handleLocalAudioRequest(request));
  protocol.handle(THUMB_SCHEME, (request) => handleLocalThumbRequest(request));
  installHeaderRules();
  serveBridge();
  await serveDesktopSettings();
  // wavr Connect: phones running wavr on this network (connect/manager.ts).
  serveConnect(() => mainWindow, fromPage);
  // Software updates from flamex111/wavr-desktop desktop-build prereleases (updates.ts).
  serveUpdates(() => mainWindow, fromPage);
  serveMonochrome(() => mainWindow, fromPage);
  // Built-in Tidal/Qobuz lossless through the broker (lossless.ts).
  serveLossless(() => mainWindow, fromPage);
  // Spotify play-count mirror: hidden muted web player (spotifyPlayMirror.ts).
  serveSpotifyPlayMirror(fromPage);

  // The app's own folder in the user's Music directory, and its JSON config.
  ipcMain.handle('wavr-app:get-root', (event) => (fromPage(event) ? ensureAppFolders() : null));
  ipcMain.handle('wavr-downloads:save', (event, name: unknown, extension: unknown, bytes: unknown) =>
    fromPage(event) ? saveDownload(name, extension, bytes) : null,
  );
  ipcMain.handle('wavr-downloads:save-lyrics', (event, name: unknown, extension: unknown, content: unknown) =>
    fromPage(event) ? saveLyrics(name, extension, content) : null,
  );
  ipcMain.handle('wavr-downloads:read-lyrics', (event, path: unknown) =>
    fromPage(event) ? readLyrics(path) : null,
  );
  ipcMain.handle('wavr-downloads:save-animated-art', (event, name: unknown, extension: unknown, bytes: unknown) =>
    fromPage(event) ? saveAnimatedArt(name, extension, bytes) : null,
  );
  ipcMain.handle('wavr-downloads:find-animated-art', (event, query: unknown) =>
    fromPage(event) ? findAnimatedArt(query) : null,
  );
  ipcMain.handle('wavr-downloads:exists', (event, path: unknown) => (fromPage(event) ? downloadExists(path) : false));
  ipcMain.handle('wavr-downloads:list', (event) => (fromPage(event) ? listDownloads() : []));
  ipcMain.handle('wavr-downloads:remove', (event, path: unknown) => (fromPage(event) ? deleteDownload(path) : false));
  ipcMain.handle('wavr-downloads:reveal', (event, path: unknown) => (fromPage(event) ? revealDownload(path) : false));
  ipcMain.handle('wavr-config:get', (event) => (fromPage(event) ? configGet() : null));
  ipcMain.handle('wavr-config:set', (event, patch: unknown) => {
    if (!fromPage(event)) return null;
    if (patch && typeof patch === 'object' && !Array.isArray(patch)) configSet(patch as Record<string, unknown>);
    return configGet();
  });

  // Dedicated config/playback.json for resuming the last played song and its timestamp.
  ipcMain.handle('wavr-playback:get', (event) => (fromPage(event) ? playbackGet() : null));
  ipcMain.handle('wavr-playback:set', (event, state: unknown) => (fromPage(event) ? playbackSet(state) : null));
  ipcMain.on('wavr-playback:save-now', (event, state: unknown) => {
    if (fromPage(event)) playbackSaveNow(state);
  });

  // Windows taskbar hover controls (Previous / Play-Pause / Next).
  thumbar = setUpThumbar(() => mainWindow);
  ipcMain.on('wavr-playback:thumbar', (event, state: unknown) => {
    if (fromPage(event)) thumbar?.update(state);
  });
  ipcMain.on('wavr-playback:tray', (event, state: unknown) => {
    if (fromPage(event)) updateTrayPlayback(state);
  });
  ipcMain.on('wavr-playback:tray-rpc-result', (event, result: unknown) => {
    if (fromPage(event)) resolveTrayRpc(result);
  });

  // Window full screen, backed by the OS (Windows API) rather than the page's
  // document.fullscreenElement, so it remembers and restores the windowed bounds.
  ipcMain.handle('wavr-window:state', (event) => (!fromPage(event) ? null : {
    maximized: mainWindow?.isMaximized() ?? false,
    fullscreen: mainWindow?.isFullScreen() ?? false,
    minimized: mainWindow?.isMinimized() ?? false,
  }));
  ipcMain.handle('wavr-window:set-fullscreen', (event, on: unknown) => {
    if (!fromPage(event) || !mainWindow) return null;
    mainWindow.setFullScreen(!!on);
    return mainWindow.isFullScreen();
  });

  // Window control IPC for the frameless custom title bar.
  ipcMain.on('window:minimize', (event) => {
    if (fromPage(event)) mainWindow?.minimize();
  });
  ipcMain.on('window:maximize', (event) => {
    if (!fromPage(event) || !mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on('window:close', (event) => {
    if (fromPage(event)) mainWindow?.close();
  });
  // macOS draws its own window buttons (the traffic lights) over the page; the
  // full-screen player has its own chrome there, so it hides them while open.
  ipcMain.on('window:set-buttons-visible', (event, on: unknown) => {
    if (!fromPage(event) || !mainWindow || process.platform !== 'darwin') return;
    mainWindow.setWindowButtonVisibility(!!on);
  });
  ipcMain.on('wavr-desktop:open-external', (event, url: unknown) => {
    if (fromPage(event) && typeof url === 'string') openExternally(url);
  });

  // Native Bit-Perfect audio engine: WASAPI Exclusive, Windows only.
  if (process.platform === 'win32') {
    onExclusiveState((state) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('wavr-exclusive:state', state);
      }
    });
    ipcMain.handle('wavr-exclusive:supported', (event) => (fromPage(event) ? isExclusiveSupported() : false));
    ipcMain.handle('wavr-exclusive:capabilities', (event) => (fromPage(event) ? getExclusiveCapabilities() : null));
    ipcMain.handle('wavr-exclusive:devices', (event) => (fromPage(event) ? listExclusiveDevices() : []));
    ipcMain.handle('wavr-exclusive:state', (event) => (fromPage(event) ? getExclusivePlaybackState() : null));
    ipcMain.handle('wavr-exclusive:start', (event, options: unknown) => {
      if (!fromPage(event) || !options || typeof options !== 'object') return null;
      const opts = options as Record<string, unknown>;
      const desktopCfg = settingsNow();
      return startExclusivePlayback({
        path: typeof opts.path === 'string' ? opts.path : undefined,
        url: typeof opts.url === 'string' ? opts.url : undefined,
        bytes: ArrayBuffer.isView(opts.bytes) ? (opts.bytes as Uint8Array) : undefined,
        deviceId: 'deviceId' in opts ? (opts.deviceId as string | null) : desktopCfg.bitPerfectDeviceId,
        autoExternalOnly: true,
        startSec: typeof opts.startSec === 'number' ? opts.startSec : 0,
        paused: typeof opts.paused === 'boolean' ? opts.paused : false,
      });
    });
    ipcMain.handle('wavr-exclusive:pause', (event) => {
      if (fromPage(event)) pauseExclusivePlayback();
    });
    ipcMain.handle('wavr-exclusive:resume', (event) => {
      if (fromPage(event)) resumeExclusivePlayback();
    });
    ipcMain.handle('wavr-exclusive:seek', (event, sec: unknown) => {
      if (fromPage(event) && typeof sec === 'number') seekExclusivePlayback(sec);
    });
    ipcMain.handle('wavr-exclusive:stop', (event) => (fromPage(event) ? stopExclusivePlayback() : undefined));
  }

  const callback = oauthCallbackIn(process.argv);
  if (callback) void discordOAuth.handleCallback(callback);
  createMainWindow();
  app.on('activate', showMainWindow);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  disposeSpotifyPlayMirror();
  disposeExclusiveSync();
  thumbar?.dispose();
  playbackFlush();
  extensionStorage().flush();
  flushDesktopSettings();
  configFlush();
});

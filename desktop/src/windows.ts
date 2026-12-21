import { app, BrowserWindow, session, shell } from 'electron';

/**
 * The app's built-in browser: sign-in windows for Spotify (wavr's only
 * login, as in the Android app) and Discord. They share the app's session,
 * so the cookies a sign-in leaves behind (Spotify's sp_dc/sp_key) are the
 * ones the bridge reads (browserShim.ts), and they never reach the page.
 * There is no YouTube/Google sign-in window: catalogue and playback are
 * logged-out. Google hosts stay in-app only because Spotify's own
 * "Continue with Google" chain passes through them.
 */

/** Hosts a sign-in opens inside the app; every other link goes to the system browser. */
const IN_APP_HOSTS = [
  /(^|\.)google\.com$/,
  /(^|\.)gstatic\.com$/,
  /^accounts\.spotify\.com$/,
  /^open\.spotify\.com$/,
  /^(www\.)?spotify\.com$/,
  /^(www\.)?discord\.com$/,
  // Spotify's own "Continue with Facebook/Apple" chains.
  /(^|\.)facebook\.com$/,
  /^appleid\.apple\.com$/,
  /^idmsa\.apple\.com$/,
];

export function opensInApp(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && IN_APP_HOSTS.some((host) => host.test(hostname));
  } catch {
    return false;
  }
}

export function openExternally(url: string): void {
  try {
    const { protocol } = new URL(url);
    if (protocol === 'https:' || protocol === 'http:' || protocol === 'mailto:') void shell.openExternal(url);
  } catch {
    // Not a URL: nothing to open.
  }
}

/**
 * When a sign-in has finished: the window lands back on the service with its
 * session cookie set, and closes itself.
 */
const FINISHED: { start: RegExp; landed: RegExp; cookie: { url: string; name: string } }[] = [
  {
    start: /^https:\/\/accounts\.spotify\.com\//,
    landed: /^https:\/\/open\.spotify\.com\//,
    cookie: { url: 'https://open.spotify.com/', name: 'sp_dc' },
  },
];

const windows = new Map<number, BrowserWindow>();

/**
 * Electron's own user agent, read as this module loads: main.ts imports it
 * before giving everything else Chrome's (app.userAgentFallback).
 */
const electronUserAgent = app.userAgentFallback;

/**
 * Google's sign-in says "This browser or app may not be secure" to a window
 * that claims to be Chrome while its client hints and page say Chromium in an
 * app. Electron's own user agent agrees with them, and Google accepts it.
 */
const isGoogle = (url: string) => {
  try {
    return /(^|\.)google\.com$/.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

export function openBrowserWindow(url: string, parent?: BrowserWindow | null): BrowserWindow {
  const win = new BrowserWindow({
    width: 520,
    height: 760,
    title: 'wavr',
    autoHideMenuBar: true,
    ...(parent && !parent.isDestroyed() ? { parent } : {}),
    webPreferences: {
      session: session.defaultSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (electronUserAgent && isGoogle(url)) win.webContents.setUserAgent(electronUserAgent);
  const id = win.webContents.id;
  windows.set(id, win);
  win.on('closed', () => windows.delete(id));

  // Popups inside a sign-in (Google's account chooser, "Continue with…") stay in this window.
  win.webContents.setWindowOpenHandler(({ url: next }) => {
    if (opensInApp(next)) void win.loadURL(next);
    else openExternally(next);
    return { action: 'deny' };
  });

  const finish = FINISHED.find((f) => f.start.test(url));
  if (finish) {
    win.webContents.on('did-navigate', async (_event, landedOn) => {
      if (!finish.landed.test(landedOn)) return;
      const [cookie] = await session.defaultSession.cookies.get(finish.cookie).catch(() => []);
      if (cookie && !win.isDestroyed()) win.close();
    });
  }

  void (async () => {
    // A half-finished earlier attempt leaves stale Spotify cookies behind,
    // and accounts.spotify.com then answers every retry with "Something
    // went wrong". Signed out (no sp_dc), start the login clean.
    if (/^https:\/\/accounts\.spotify\.com\//.test(url)) {
      const ses = session.defaultSession;
      const [signedIn] = await ses.cookies.get({ url: 'https://open.spotify.com/', name: 'sp_dc' }).catch(() => []);
      if (!signedIn) {
        const stale = await ses.cookies.get({ domain: 'spotify.com' }).catch(() => []);
        await Promise.all(stale.map((c) => ses.cookies.remove(`https://${(c.domain ?? 'spotify.com').replace(/^\./, '')}${c.path}`, c.name).catch(() => {})));
        await ses.clearStorageData({ origin: 'https://accounts.spotify.com' }).catch(() => {});
        await ses.clearStorageData({ origin: 'https://open.spotify.com' }).catch(() => {});
      }
    }
    if (!win.isDestroyed()) await win.loadURL(url).catch(() => {});
  })();
  return win;
}

export function browserWindows(): { id: number; url: string }[] {
  return [...windows.entries()]
    .filter(([, win]) => !win.isDestroyed())
    .map(([id, win]) => ({ id, url: win.webContents.getURL() }));
}

export function closeBrowserWindow(id: number): void {
  const win = windows.get(id);
  if (win && !win.isDestroyed()) win.close();
}

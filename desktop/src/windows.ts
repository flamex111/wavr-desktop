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
  // Discord's login captcha: its challenge opens as a popup, and sending
  // that to the system browser strands the sign-in on a blank page that
  // can never finish the challenge.
  /(^|\.)hcaptcha\.com$/,
  /^challenges\.cloudflare\.com$/,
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
 * A plain Chrome user agent: Electron's own with the app and Electron
 * tokens stripped, so the full Chrome version stays and agrees with the
 * client hints Chromium sends. Discord (and its captcha) treat the
 * fallback's truncated `Chrome/<major>.0.0.0`, or an agent naming
 * Electron, as a bot and can answer with a blank challenge page.
 */
const chromeUserAgent = electronUserAgent
  .replace(/ \S+\/[\d.]+(?= Chrome\/)/, '')
  .replace(/ Electron\/[\d.]+/, '');

const hostnameOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

/**
 * Google's sign-in says "This browser or app may not be secure" to a window
 * that claims to be Chrome while its client hints and page say Chromium in an
 * app. Electron's own user agent agrees with them, and Google accepts it.
 */
const isGoogle = (url: string) => /(^|\.)google\.com$/.test(hostnameOf(url));
const isDiscord = (url: string) => /^(www\.)?discord\.com$/.test(hostnameOf(url));

/**
 * The Discord connect flow opens discord.com/app and polls the session
 * token from localStorage (extension/lib/discord.ts). Signed out, /app is
 * the whole web-app shell booting only to bounce to /login — heavy, and
 * when its boot stalls the window sits blank. Go straight to the login
 * page: signed in, Discord redirects back to /app and the token poll
 * closes the window as before.
 */
export function signInUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (isDiscord(url) && /^\/app\/?$/.test(parsed.pathname)) return 'https://discord.com/login';
  } catch {
    // Not a URL: load it as given and let the failure UI report it.
  }
  return url;
}

/** Dark error page shown when a sign-in page cannot load, with a way back. */
function loadErrorPage(url: string, description: string): string {
  const escape = (text: string) =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>wavr</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#1e1f22;color:#f2f3f5;font-family:system-ui,sans-serif;text-align:center">
<main style="padding:24px;max-width:420px">
<h1 style="font-size:20px;margin:0 0 12px">This sign-in page didn't load</h1>
<p style="color:#b5bac1;line-height:1.5;margin:0 0 24px">${escape(description)}<br>Check your connection, then try again.</p>
<a href="${escape(url)}" style="display:inline-block;padding:10px 28px;border-radius:8px;background:#5865f2;color:#fff;text-decoration:none;font-weight:600">Retry</a>
</main></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

export function openBrowserWindow(url: string, parent?: BrowserWindow | null): BrowserWindow {
  const target = signInUrl(url);
  const discord = isDiscord(target);
  const win = new BrowserWindow({
    // Discord's login is a form beside a QR panel; at Spotify's 520px it
    // is squeezed. Both services are dark, so the window is too: with
    // Electron's default white background a slow or failed load reads as
    // a blank white page stuck forever.
    width: discord ? 880 : 520,
    height: 760,
    title: 'wavr',
    backgroundColor: discord ? '#313338' : '#000000',
    show: false,
    autoHideMenuBar: true,
    ...(parent && !parent.isDestroyed() ? { parent } : {}),
    webPreferences: {
      session: session.defaultSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const applyUserAgent = (next: string) => {
    if (win.isDestroyed()) return;
    win.webContents.setUserAgent(isGoogle(next) ? electronUserAgent : chromeUserAgent);
  };
  applyUserAgent(target);
  const id = win.webContents.id;
  windows.set(id, win);

  // Show once something has painted, so the first thing seen is the page
  // (or the dark background), never a white flash. The timer is the
  // backstop for a load that never paints at all.
  const show = () => {
    if (!win.isDestroyed() && !win.isVisible()) win.show();
  };
  win.once('ready-to-show', show);
  const showTimer = setTimeout(show, 2_500);

  // A failed load used to be swallowed (`loadURL(...).catch(() => {})`
  // with no did-fail-load listener), leaving the blank window up with no
  // retry and no explanation. Retry a couple of times, then say so.
  let failures = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  const load = (next: string) => {
    if (win.isDestroyed()) return;
    applyUserAgent(next);
    void win.loadURL(next).catch((error: unknown) => {
      // did-fail-load below owns retrying and the error page.
      console.warn(`wavr: sign-in page failed to load (${next})`, error);
    });
  };
  const failed = (description: string, retryUrl: string) => {
    if (win.isDestroyed()) return;
    failures += 1;
    console.warn(`wavr: sign-in page load failed (${failures}): ${description}`);
    if (failures <= 2) {
      retryTimer = setTimeout(() => load(retryUrl), failures * 1_500);
    } else {
      show();
      void win.loadURL(loadErrorPage(retryUrl, description)).catch(() => {});
    }
  };
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // -3 is ERR_ABORTED: a redirect or a newer navigation superseding
    // this one (discord.com/app → /login is exactly that), not a failure.
    if (!isMainFrame || errorCode === -3 || validatedURL.startsWith('data:')) return;
    failed(errorDescription || `Error ${errorCode}`, /^https:\/\//.test(validatedURL) ? validatedURL : target);
  });
  win.webContents.on('did-finish-load', () => {
    if (!win.webContents.getURL().startsWith('data:')) failures = 0;
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit') failed('The sign-in page crashed.', target);
  });
  // Keep the user agent right across the chain (Spotify → Google → back).
  win.webContents.on('will-navigate', (_event, next) => applyUserAgent(next));

  win.on('closed', () => {
    clearTimeout(showTimer);
    if (retryTimer) clearTimeout(retryTimer);
    windows.delete(id);
  });

  // Popups inside a sign-in (Google's account chooser, "Continue with…",
  // Discord's captcha challenge) stay in this window.
  win.webContents.setWindowOpenHandler(({ url: next }) => {
    if (opensInApp(next)) load(next);
    else openExternally(next);
    return { action: 'deny' };
  });

  const finish = FINISHED.find((f) => f.start.test(target));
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
    if (/^https:\/\/accounts\.spotify\.com\//.test(target)) {
      const ses = session.defaultSession;
      const [signedIn] = await ses.cookies.get({ url: 'https://open.spotify.com/', name: 'sp_dc' }).catch(() => []);
      if (!signedIn) {
        const stale = await ses.cookies.get({ domain: 'spotify.com' }).catch(() => []);
        await Promise.all(stale.map((c) => ses.cookies.remove(`https://${(c.domain ?? 'spotify.com').replace(/^\./, '')}${c.path}`, c.name).catch(() => {})));
        await ses.clearStorageData({ origin: 'https://accounts.spotify.com' }).catch(() => {});
        await ses.clearStorageData({ origin: 'https://open.spotify.com' }).catch(() => {});
      }
    }
    load(target);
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

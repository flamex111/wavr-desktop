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
  /(^|\.)discordapp\.com$/,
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
 * When a sign-in has finished: the window lands back on the service with
 * its session cookies set, and closes itself. Spotify needs BOTH cookies
 * the phone sends (sp_dc + sp_key): closing the moment sp_dc landed could
 * cut the chain before sp_key was set, leaving a half session the mirror
 * and token mint then struggled with. sp_key gets a short grace period;
 * after it the window closes anyway so a login is never stranded open.
 */
const FINISHED: { start: RegExp; landed: RegExp; cookies: { url: string; name: string }[] }[] = [
  {
    start: /^https:\/\/accounts\.spotify\.com\//,
    landed: /^https:\/\/open\.spotify\.com\//,
    cookies: [
      { url: 'https://open.spotify.com/', name: 'sp_dc' },
      { url: 'https://open.spotify.com/', name: 'sp_key' },
    ],
  },
];
const FINISH_COOKIE_GRACE_MS = 5_000;

/** Discord's captcha challenge hosts: these get a real popup window (below). */
export function isCaptchaUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && (/(^|\.)hcaptcha\.com$/.test(hostname) || hostname === 'challenges.cloudflare.com');
  } catch {
    return false;
  }
}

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

/**
 * Dark error page shown when a sign-in page cannot load (or loads blank),
 * with a way back and a way out: Retry reloads in-app, and "Open in
 * system browser" hands the same URL to the user's browser, where the
 * sign-in (and its captcha) is known to work. The external link uses a
 * `wavr-external:` href the window's will-navigate handler intercepts;
 * a plain https link could not be told apart from Retry.
 */
export const EXTERNAL_LINK_PREFIX = 'wavr-external:';

function loadErrorPage(url: string, description: string): string {
  const escape = (text: string) =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>wavr</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#1e1f22;color:#f2f3f5;font-family:system-ui,sans-serif;text-align:center">
<main style="padding:24px;max-width:420px">
<h1 style="font-size:20px;margin:0 0 12px">This sign-in page didn't load</h1>
<p style="color:#b5bac1;line-height:1.5;margin:0 0 24px">${escape(description)}<br>Check your connection, then try again.</p>
<a href="${escape(url)}" style="display:inline-block;padding:10px 28px;border-radius:8px;background:#5865f2;color:#fff;text-decoration:none;font-weight:600">Retry</a>
<a href="${EXTERNAL_LINK_PREFIX}${escape(url)}" style="display:inline-block;padding:10px 28px;margin-left:10px;border-radius:8px;background:#2b2d31;color:#f2f3f5;text-decoration:none;font-weight:600">Open in system browser</a>
</main></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/**
 * Whether a Discord page that finished loading actually painted anything:
 * the login form, the app shell, a captcha frame, or any interactive
 * element at all. A blank-but-loaded page (boot stalled, challenge
 * refused) has none of these, and did-finish-load alone called it fine.
 */
export const DISCORD_CONTENT_SCRIPT = `(function () {
  var captcha = !!document.querySelector('iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare"]');
  var form = !!document.querySelector('input[name="email"], input[type="password"], form');
  var interactive = !!document.querySelector('input, button, a[href], [role="button"]');
  var text = document.body ? (document.body.innerText || '').trim().length : 0;
  return { ready: captcha || form || interactive, captcha: captcha, text: text };
})();`;

export function discordPagePainted(result: unknown): boolean {
  return !!result && typeof result === 'object' && (result as { ready?: unknown }).ready === true;
}

/** How long a loaded Discord page may stay blank before the error page replaces it. */
export const DISCORD_BLANK_TIMEOUT_MS = 9_000;
const DISCORD_BLANK_POLL_MS = 1_000;

function loadingPage(label: string, accent: string): string {
  const safe = label.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="dark"><title>wavr</title><style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;background:radial-gradient(circle at 50% 35%,${accent}22 0%,#0b0d12 58%,#06070a 100%);color:#eef3f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;display:grid;place-items:center;overflow:hidden}
.card{display:flex;flex-direction:column;align-items:center;gap:18px;padding:34px 40px;border-radius:22px;background:rgba(20,24,32,.56);border:1px solid rgba(255,255,255,.12);box-shadow:0 20px 54px rgba(0,0,0,.45),inset 0 .5px 0 rgba(255,255,255,.22);backdrop-filter:blur(18px) saturate(1.5);animation:in .28s cubic-bezier(.22,1,.36,1) both}
.ring{width:38px;height:38px;border-radius:50%;border:2.5px solid rgba(255,255,255,.12);border-top-color:${accent};animation:spin .82s linear infinite}
.title{font-size:15px;font-weight:600;letter-spacing:-.01em;color:rgba(238,243,247,.94)}
.sub{font-size:12.5px;color:rgba(143,165,184,.88);margin-top:-10px}
.bars{display:flex;align-items:flex-end;gap:4px;height:14px}
.bars span{width:3px;border-radius:999px;background:${accent};opacity:.85;animation:bar .9s ease-in-out infinite alternate}
.bars span:nth-child(2){animation-delay:.18s}
.bars span:nth-child(3){animation-delay:.36s}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes bar{from{height:4px;opacity:.45}to{height:14px;opacity:1}}
@keyframes in{from{opacity:0;transform:scale(.95) translateY(8px)}to{opacity:1;transform:scale(1) translateY(0)}}
</style></head><body><div class="card"><div class="ring"></div><div class="title">${safe}</div><div class="sub">Preparing secure sign-in…</div><div class="bars"><span></span><span></span><span></span></div></div></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

export function openBrowserWindow(url: string, parent?: BrowserWindow | null): BrowserWindow {
  const target = signInUrl(url);
  const discord = isDiscord(target);
  const spotify = /^https:\/\/accounts\.spotify\.com\//.test(target);
  const win = new BrowserWindow({
    // Discord's login is a form beside a QR panel; at Spotify's 520px it
    // is squeezed. Show immediately with a dark animated loading card so
    // slow sign-in pages never look stuck or blank.
    width: discord ? 880 : 520,
    height: 760,
    title: 'wavr',
    backgroundColor: discord ? '#313338' : '#090b10',
    show: true,
    autoHideMenuBar: true,
    ...(parent && !parent.isDestroyed() ? { parent } : {}),
    webPreferences: {
      session: session.defaultSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (spotify || discord) {
    void win
      .loadURL(loadingPage(spotify ? 'Connecting to Spotify' : 'Connecting to Discord', spotify ? '#1DB954' : '#5865F2'))
      .catch(() => {});
  }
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
  // Blank-but-loaded Discord page: did-finish-load fired, yet nothing
  // painted (app boot stalled, challenge refused) and the window sat
  // blank with no retry. Poll the DOM for the login form/app/captcha;
  // content stops the watch for good (the user may be typing), and a
  // page still blank at the deadline gets the dark error page with
  // Retry + Open in system browser.
  let blankTimer: ReturnType<typeof setTimeout> | null = null;
  let blankDeadlineMs = 0;
  let blankWatchDone = false;
  let blankReloaded = false;
  const stopBlankWatch = () => {
    if (blankTimer) clearTimeout(blankTimer);
    blankTimer = null;
  };
  const blankPoll = async (): Promise<void> => {
    blankTimer = null;
    if (win.isDestroyed() || blankWatchDone) return;
    const current = win.webContents.getURL();
    if (!isDiscord(current)) return; // Navigated away; a new finish-load re-arms if it returns.
    let painted = false;
    try {
      painted = discordPagePainted(await win.webContents.executeJavaScript(DISCORD_CONTENT_SCRIPT));
    } catch {
      // Mid-navigation: unknown, keep polling until the deadline.
    }
    if (win.isDestroyed() || blankWatchDone) return;
    if (painted) {
      blankWatchDone = true;
      return;
    }
    if (Date.now() >= blankDeadlineMs && !blankReloaded) {
      // One automatic reload first: a stalled boot / stale service worker
      // usually paints on the second load, without the user hunting Retry.
      blankReloaded = true;
      blankDeadlineMs = Date.now() + DISCORD_BLANK_TIMEOUT_MS;
      console.warn(`wavr: Discord page blank after ${DISCORD_BLANK_TIMEOUT_MS / 1000}s; reloading once`);
      load(target);
      blankTimer = setTimeout(() => void blankPoll(), DISCORD_BLANK_POLL_MS);
      return;
    }
    if (Date.now() >= blankDeadlineMs) {
      blankWatchDone = true;
      console.warn(`wavr: Discord page loaded blank (${current}); showing retry/system-browser page`);
      show();
      void win
        .loadURL(
          loadErrorPage(
            target,
            'Discord loaded but stayed blank. This can be its captcha refusing this window.',
          ),
        )
        .catch(() => {});
      return;
    }
    blankTimer = setTimeout(() => void blankPoll(), DISCORD_BLANK_POLL_MS);
  };
  const armBlankWatch = () => {
    if (!discord || blankWatchDone) return;
    stopBlankWatch();
    blankDeadlineMs = Date.now() + DISCORD_BLANK_TIMEOUT_MS;
    blankTimer = setTimeout(() => void blankPoll(), DISCORD_BLANK_POLL_MS);
  };

  win.webContents.on('did-finish-load', () => {
    const current = win.webContents.getURL();
    if (!current.startsWith('data:')) failures = 0;
    // Each Discord navigation earns a fresh watch (login painted, then
    // /app blank, is still a blank page); typing causes no finish-load.
    if (isDiscord(current)) {
      blankWatchDone = false;
      armBlankWatch();
    }
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit') failed('The sign-in page crashed.', target);
  });
  // Keep the user agent right across the chain (Spotify -> Google -> back),
  // and intercept the error page's system-browser link.
  win.webContents.on('will-navigate', (event, next) => {
    if (next.startsWith(EXTERNAL_LINK_PREFIX)) {
      event.preventDefault();
      openExternally(next.slice(EXTERNAL_LINK_PREFIX.length));
      return;
    }
    applyUserAgent(next);
  });

  win.on('closed', () => {
    clearTimeout(showTimer);
    if (retryTimer) clearTimeout(retryTimer);
    stopBlankWatch();
    windows.delete(id);
  });

  // Popups inside a sign-in: Google's account chooser and "Continue
  // with..." chains load in this window, but Discord's captcha challenge
  // must be a REAL popup. Loading it in place ate the login page (its
  // form state and the opener the challenge answers to), so the sign-in
  // could never finish. The popup shares the session, stays dark, and
  // hands focus back to the login window when it closes.
  win.webContents.setWindowOpenHandler(({ url: next }) => {
    const captchaPopup = isCaptchaUrl(next) || (discord && next === 'about:blank');
    if (captchaPopup) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 640,
          title: 'wavr',
          backgroundColor: '#313338',
          autoHideMenuBar: true,
          parent: win,
          webPreferences: {
            session: session.defaultSession,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
          },
        },
      };
    }
    if (opensInApp(next)) load(next);
    else openExternally(next);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (popup) => {
    popup.webContents.setUserAgent(chromeUserAgent);
    popup.webContents.setWindowOpenHandler(({ url: next }) => {
      if (!opensInApp(next)) openExternally(next);
      return { action: 'deny' };
    });
    popup.on('closed', () => {
      if (!win.isDestroyed()) {
        win.show();
        win.focus();
      }
    });
  });

  const finish = FINISHED.find((f) => f.start.test(target));
  if (finish) {
    let finishing = false;
    win.webContents.on('did-navigate', async (_event, landedOn) => {
      if (finishing || !finish.landed.test(landedOn)) return;
      finishing = true;
      const deadline = Date.now() + FINISH_COOKIE_GRACE_MS;
      for (;;) {
        const present = await Promise.all(
          finish.cookies.map((cookie) => session.defaultSession.cookies.get(cookie).catch(() => [])),
        );
        const [first, ...rest] = present;
        if (first && first.length > 0 && rest.every((cookies) => cookies.length > 0)) break;
        if (!first || first.length === 0) {
          finishing = false; // Not signed in yet; a later navigation re-checks.
          return;
        }
        if (Date.now() >= deadline || win.isDestroyed()) {
          console.warn('wavr: Spotify sign-in landed with sp_dc but sp_key never arrived; closing anyway');
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      if (!win.isDestroyed()) win.close();
    });
  }

  void (async () => {
    // A half-finished earlier attempt leaves stale Spotify cookies behind,
    // and accounts.spotify.com then answers every retry with "Something
    // went wrong". Signed out (no sp_dc) or half signed in (sp_dc without
    // the sp_key the phone also sends), start the login clean; a complete
    // session is left alone.
    if (/^https:\/\/accounts\.spotify\.com\//.test(target)) {
      const ses = session.defaultSession;
      const [spDc] = await ses.cookies.get({ url: 'https://open.spotify.com/', name: 'sp_dc' }).catch(() => []);
      const [spKey] = await ses.cookies.get({ url: 'https://open.spotify.com/', name: 'sp_key' }).catch(() => []);
      if (!spDc || !spKey) {
        const stale = await ses.cookies.get({ domain: 'spotify.com' }).catch(() => []);
        await Promise.all(stale.map((c) => ses.cookies.remove(`https://${(c.domain ?? 'spotify.com').replace(/^\./, '')}${c.path}`, c.name).catch(() => {})));
        await ses.clearStorageData({ origin: 'https://accounts.spotify.com' }).catch(() => {});
        await ses.clearStorageData({ origin: 'https://open.spotify.com' }).catch(() => {});
      }
    }
    if (discord) {
      // A stale Discord service worker/cache from a half-finished attempt
      // served a blank shell forever. Clear cache + SW only; cookies and
      // localStorage (the session token poll) stay.
      await session.defaultSession
        .clearStorageData({ origin: 'https://discord.com', storages: ['cachestorage', 'serviceworkers'] })
        .catch(() => {});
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

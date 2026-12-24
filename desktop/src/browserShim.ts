import { app, BrowserWindow, session as electronSession, webContents, type Cookie as ElectronCookie, type Session } from 'electron';
import { join } from 'node:path';
import { OWN_REQUEST_HEADER, updateRules } from './dnr';
import { FileStorage } from './storage';

/**
 * The `browser` global the extension's lib code (extension/lib) is
 * written against, backed by Electron. Only what those modules call is here.
 * It is imported before them (main.ts), so the global exists when they load.
 *
 * - cookies: the app's own session, which its sign-in windows share.
 * - declarativeNetRequest: dnr.ts, over webRequest.
 * - storage.local: a JSON file in the user data folder.
 * - tabs and scripting: the app's sign-in windows (windows.ts).
 * - permissions: always granted. A desktop app has no per-host prompt.
 */


/** How the shim reaches the app's windows; main.ts provides it once the app is ready. */
export interface TabsHost {
  open(url: string): Promise<number>;
  list(): { id: number; url: string }[];
  close(id: number): void;
  /** Extension pages (`wavr-extension://…`) the desktop app serves itself. */
  openExtensionPage(path: string): Promise<void>;
}

let tabsHost: TabsHost | null = null;
export function setTabsHost(host: TabsHost): void {
  tabsHost = host;
}

function host(): TabsHost {
  if (!tabsHost) throw new Error('The app is still starting.');
  return tabsHost;
}

export const EXTENSION_ORIGIN = 'wavr-extension://app';

function appSession(): Session {
  return electronSession.defaultSession;
}

// ---- fetch: Chromium's network stack, the app's cookies ------------------------

const nativeFetch = globalThis.fetch.bind(globalThis);

/**
 * The lib code's `fetch`, made through the app's session so its cookies and
 * the header rules apply. OWN_REQUEST_HEADER marks it as the extension's own
 * request (`tabIds: [-1]`); dnr.ts removes it before it leaves.
 *
 * Electron's Chromium-backed `appSession().fetch` can reject cross-origin
 * PUT/POST calls carrying explicit `Origin`/`Referer` headers (notably
 * `spclient.wg.spotify.com`) with `net::ERR_FAILED` before leaving the
 * machine. Fall back to Node's native `fetch` (without the internal marker
 * header) for that case so the Spotify Connect mirror can reach spclient.
 */
async function sessionFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set(OWN_REQUEST_HEADER, '1');
  try {
    const response = await appSession().fetch(input instanceof Request ? input : url, { ...init, headers });
    // Electron leaves Response.url unset; the lib code reports it back to the page.
    if (!response.url) Object.defineProperty(response, 'url', { value: url });
    return response;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('net::ERR_FAILED') && /^https:\/\/spclient\.wg\.spotify\.com\//i.test(url)) {
      const cleanHeaders = new Headers(headers);
      cleanHeaders.delete(OWN_REQUEST_HEADER);
      const response = await nativeFetch(url, { ...init, headers: cleanHeaders });
      if (!response.url) Object.defineProperty(response, 'url', { value: url });
      return response;
    }
    throw error;
  }
}


// ---- Spotify token harvest (mobile SpotifyToken.kt, copied) ----------------
// Mobile does not sign /api/token itself: a forged TOTP token is refused
// downstream. It loads open.spotify.com for real in an offscreen WebView
// and hooks fetch/XHR before the bundle runs, reading the token the page
// mints for itself. Same here: hidden window, same session cookies, hook
// injected on navigation, payload polled out. Anonymous payloads ignored.
const TOKEN_HOOK = `(function(){if(window.__wavrTokenHook)return;window.__wavrTokenHook=true;
var report=function(b){try{var j=JSON.parse(b);if(j&&j.accessToken&&!j.isAnonymous)window.__wavrTokenPayload=b;}catch(e){}};
var isToken=function(u){try{return String(u).indexOf('/api/token')!==-1;}catch(e){return false;}};
var origFetch=window.fetch;
if(origFetch){window.fetch=function(input,init){var url=(input&&input.url)?input.url:input;var r=origFetch.apply(this,arguments);
if(isToken(url)){try{r.then(function(res){res.clone().text().then(report).catch(function(){});}).catch(function(){});}catch(e){}}return r;};}
var origOpen=XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open=function(m,u){this.__wavrUrl=u;return origOpen.apply(this,arguments);};
var origSend=XMLHttpRequest.prototype.send;
XMLHttpRequest.prototype.send=function(){var x=this;try{x.addEventListener('load',function(){if(isToken(x.__wavrUrl))report(x.responseText);});}catch(e){}return origSend.apply(this,arguments);};
})();`;
let harvesting: Promise<string | null> | null = null;
export function harvestSpotifyToken(): Promise<string | null> {
  harvesting ??= (async () => {
    const win = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { session: appSession(), sandbox: true } });
    try {
      // Player caches its token in web storage and skips a fresh mint;
      // clear storage (not cookies) so every harvest forces a real one.
      await appSession().clearStorageData({ origin: 'https://open.spotify.com', storages: ['localstorage', 'indexdb', 'cachestorage', 'serviceworkers'] }).catch(() => undefined);
      const inject = () => { void win.webContents.executeJavaScript(TOKEN_HOOK).catch(() => undefined); };
      win.webContents.on('did-start-navigation', inject);
      win.webContents.on('dom-ready', inject);
      await win.loadURL('https://open.spotify.com/').catch(() => undefined);
      inject();
      const deadline = Date.now() + 20_000;
      let reloaded = false;
      while (Date.now() < deadline) {
        const payload = await win.webContents.executeJavaScript('window.__wavrTokenPayload || null').catch(() => null) as string | null;
        if (payload) return payload;
        if (!reloaded && Date.now() > deadline - 14_000) { reloaded = true; await win.webContents.reload(); inject(); }
        await new Promise((r) => setTimeout(r, 400));
      }
      return null;
    } finally {
      if (!win.isDestroyed()) win.destroy();
    }
  })().finally(() => (harvesting = null));
  return harvesting;
}

// ---- cookies -----------------------------------------------------------------

function toCookie(cookie: ElectronCookie): Browser.cookies.Cookie {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain ?? '',
    hostOnly: cookie.hostOnly ?? false,
    path: cookie.path ?? '/',
    secure: cookie.secure ?? false,
    httpOnly: cookie.httpOnly ?? false,
    sameSite: (cookie.sameSite === 'no_restriction' ? 'no_restriction' : cookie.sameSite ?? 'unspecified') as Browser.cookies.SameSiteStatus,
    session: cookie.session ?? true,
    expirationDate: cookie.expirationDate,
    storeId: '0',
  } as Browser.cookies.Cookie;
}

type CookieListener = (info: { cookie: Browser.cookies.Cookie; removed: boolean; cause: string }) => void;
const cookieListeners = new Set<CookieListener>();
let watchingCookies = false;

function watchCookies(): void {
  if (watchingCookies) return;
  watchingCookies = true;
  appSession().cookies.on('changed', (_event, cookie, cause, removed) => {
    for (const listener of cookieListeners) listener({ cookie: toCookie(cookie), removed, cause });
  });
}

// ---- storage -----------------------------------------------------------------

let storage: FileStorage | null = null;
export function extensionStorage(): FileStorage {
  storage ??= new FileStorage(join(app.getPath('userData'), 'wavr-extension.json'));
  return storage;
}

// ---- match patterns (tabs.query) ---------------------------------------------

function patternMatches(pattern: string, url: string): boolean {
  const regex = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\/]/g, '\\$&').replace(/\*/g, '.*')}$`);
  return regex.test(url);
}

// ---- the global ----------------------------------------------------------------

function osName(): 'win' | 'mac' | 'linux' {
  return process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux';
}

const shim = {
  runtime: {
    id: 'wavr-desktop',
    getURL: (path: string) => `${EXTENSION_ORIGIN}${path.startsWith('/') ? '' : '/'}${path}`,
    getManifest: () => ({ version: __BRIDGE_VERSION__, manifest_version: 3, name: 'wavr' }),
    getPlatformInfo: async () => ({ os: osName(), arch: process.arch === 'arm64' ? 'arm64' : 'x86-64' }),
  },
  cookies: {
    async get({ url, name }: { url: string; name: string }) {
      const [cookie] = await appSession().cookies.get({ url, name });
      return cookie ? toCookie(cookie) : null;
    },
    async getAll(filter: { url?: string; name?: string; domain?: string }) {
      return (await appSession().cookies.get(filter)).map(toCookie);
    },
    async remove({ url, name }: { url: string; name: string }) {
      await appSession().cookies.remove(url, name);
      return { url, name, storeId: '0' };
    },
    onChanged: {
      addListener(listener: CookieListener) {
        watchCookies();
        cookieListeners.add(listener);
      },
      removeListener(listener: CookieListener) {
        cookieListeners.delete(listener);
      },
    },
  },
  declarativeNetRequest: {
    async updateDynamicRules(options: { removeRuleIds?: number[]; addRules?: Browser.declarativeNetRequest.Rule[] }) {
      updateRules('dynamic', options);
    },
    async updateSessionRules(options: { removeRuleIds?: number[]; addRules?: Browser.declarativeNetRequest.Rule[] }) {
      updateRules('session', options);
    },
  },
  storage: {
    local: {
      get: (keys?: string | string[] | Record<string, unknown> | null) => extensionStorage().get(keys),
      set: (items: Record<string, unknown>) => extensionStorage().set(items),
      remove: (keys: string | string[]) => extensionStorage().remove(keys),
      clear: () => extensionStorage().clear(),
    },
    onChanged: {
      addListener(listener: (changes: Record<string, unknown>, area: string) => void) {
        extensionStorage().onChanged(listener);
      },
    },
  },
  permissions: {
    contains: async () => true,
    request: async () => true,
  },
  tabs: {
    async create({ url }: { url: string; active?: boolean }) {
      if (url.startsWith(EXTENSION_ORIGIN)) {
        await host().openExtensionPage(url.slice(EXTENSION_ORIGIN.length));
        return { id: undefined, url };
      }
      return { id: await host().open(url), url };
    },
    async query({ url }: { url?: string | string[] }) {
      const patterns = url === undefined ? null : Array.isArray(url) ? url : [url];
      return host()
        .list()
        .filter((tab) => !patterns || patterns.some((p) => patternMatches(p, tab.url)));
    },
    async remove(ids: number | number[]) {
      for (const id of Array.isArray(ids) ? ids : [ids]) host().close(id);
    },
  },
  scripting: {
    async executeScript({
      target,
      func,
      args = [],
    }: {
      target: { tabId: number };
      func: (...args: unknown[]) => unknown;
      args?: unknown[];
      world?: string;
    }) {
      const contents = webContents.fromId(target.tabId);
      if (!contents || contents.isDestroyed()) throw new Error(`No window ${target.tabId}`);
      const source = `(${func.toString()})(...${JSON.stringify(args)})`;
      return [{ frameId: 0, result: await contents.executeJavaScript(source, true) }];
    },
  },
};

/** The lib code reads the browser's user agent (Spotify's and Discord's client descriptions). */
export function chromeUserAgent(): string {
  const platform =
    process.platform === 'win32'
      ? 'Windows NT 10.0; Win64; x64'
      : process.platform === 'darwin'
        ? 'Macintosh; Intel Mac OS X 10_15_7'
        : 'X11; Linux x86_64';
  const major = process.versions.chrome.split('.')[0];
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

const globals = globalThis as Record<string, unknown>;
globals.__wavrHarvestSpotifyToken = harvestSpotifyToken;
globals.browser = shim;
globals.chrome = shim;
globals.fetch = sessionFetch;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { userAgent: chromeUserAgent(), language: 'en-US', languages: ['en-US', 'en'], platform: process.platform },
});

import { describe, expect, it, vi } from 'vitest';

const ELECTRON_UA = vi.hoisted(
  () =>
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) wavr/1.10.0 Chrome/156.0.8078.109 Electron/45.5.0 Safari/537.36',
);
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.109 Safari/537.36';
type Handler = (...args: never[]) => void;

// Hoisted: the electron mock factory below may only reference hoisted values.
const { MockWindow } = vi.hoisted(() => {
  let nextId = 1;
  class MockWindow {
    options: Record<string, unknown>;
    userAgent: string | null = null;
    loads: string[] = [];
    visible = false;
    handlers = new Map<string, Handler>();
    windowOpenHandler: ((details: { url: string }) => { action: string }) | null = null;
    pagePainted = true;
    focused = false;
    webContents = {
      id: nextId++,
      setUserAgent: (userAgent: string) => (this.userAgent = userAgent),
      setWindowOpenHandler: (handler: (details: { url: string }) => { action: string }) =>
        (this.windowOpenHandler = handler),
      on: (event: string, handler: Handler) => this.handlers.set(event, handler),
      getURL: () => this.loads[this.loads.length - 1] ?? '',
      executeJavaScript: async () => ({ ready: this.pagePainted, captcha: false, text: this.pagePainted ? 100 : 0 }),
    };
    constructor(options: Record<string, unknown>) {
      this.options = options;
    }
    on(event: string, handler: Handler) {
      this.handlers.set(event, handler);
    }
    once(event: string, handler: Handler) {
      this.handlers.set(event, handler);
    }
    isDestroyed() {
      return false;
    }
    isVisible() {
      return this.visible;
    }
    show() {
      this.visible = true;
    }
    focus() {
      this.focused = true;
    }
    close() {}
    loadURL(url: string) {
      this.loads.push(url);
      return Promise.resolve();
    }
  }
  return { MockWindow };
});

vi.mock('electron', () => ({
  BrowserWindow: MockWindow,
  app: { userAgentFallback: ELECTRON_UA },
  session: { defaultSession: { cookies: { get: async () => [], remove: async () => {} }, clearStorageData: async () => {} } },
  shell: { openExternal: async () => {} },
}));
const { discordPagePainted, isCaptchaUrl, openBrowserWindow, opensInApp, signInUrl } = await import('./windows');
const open = (url: string) => openBrowserWindow(url) as unknown as InstanceType<typeof MockWindow>;
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('openBrowserWindow', () => {
  it("gives Google's sign-in Electron's own user agent", () => {
    expect(open('https://accounts.google.com/ServiceLogin?continue=https://music.youtube.com/').userAgent).toBe(ELECTRON_UA);
  });

  it('gives other sign-ins a plain Chrome user agent, no app or Electron token', () => {
    expect(open('https://accounts.spotify.com/login').userAgent).toBe(CHROME_UA);
    expect(open('https://discord.com/login').userAgent).toBe(CHROME_UA);
  });

  it('opens Discord dark and wide, straight on the login page', async () => {
    const win = open('https://discord.com/app');
    expect(win.options.backgroundColor).toBe('#313338');
    expect(win.options.width).toBe(880);
    expect(win.options.show).toBe(false);
    await flush();
    expect(win.loads).toEqual(['https://discord.com/login']);
    win.handlers.get('closed')?.();
  });

  it('keeps Spotify dark at its old size', () => {
    const win = open('https://accounts.spotify.com/login');
    expect(win.options.backgroundColor).toBe('#000000');
    expect(win.options.width).toBe(520);
    win.handlers.get('closed')?.();
  });

  it('retries a failed load, then shows a dark error page with a retry link', async () => {
    const win = open('https://discord.com/app');
    await flush();
    const fail = win.handlers.get('did-fail-load') as (
      event: unknown,
      code: number,
      description: string,
      url: string,
      isMainFrame: boolean,
    ) => void;
    // A redirect aborting the first load is not a failure.
    fail(null, -3, 'ERR_ABORTED', 'https://discord.com/app', true);
    expect(win.loads).toEqual(['https://discord.com/login']);
    vi.useFakeTimers();
    fail(null, -105, 'ERR_NAME_NOT_RESOLVED', 'https://discord.com/login', true);
    fail(null, -105, 'ERR_NAME_NOT_RESOLVED', 'https://discord.com/login', true);
    fail(null, -105, 'ERR_NAME_NOT_RESOLVED', 'https://discord.com/login', true);
    const errorPage = win.loads[win.loads.length - 1] ?? '';
    expect(errorPage.startsWith('data:text/html')).toBe(true);
    expect(decodeURIComponent(errorPage)).toContain('ERR_NAME_NOT_RESOLVED');
    expect(decodeURIComponent(errorPage)).toContain('href="https://discord.com/login"');
    expect(win.visible).toBe(true);
    win.handlers.get('closed')?.();
    vi.useRealTimers();
  });
});

describe('signInUrl', () => {
  it('sends only the Discord app shell to the login page', () => {
    expect(signInUrl('https://discord.com/app')).toBe('https://discord.com/login');
    expect(signInUrl('https://discord.com/channels/@me')).toBe('https://discord.com/channels/@me');
    expect(signInUrl('https://open.spotify.com/')).toBe('https://open.spotify.com/');
  });
});

describe('opensInApp', () => {
  it("keeps Spotify's Facebook/Apple login chains in-app", () => {
    expect(opensInApp('https://www.facebook.com/dialog/oauth')).toBe(true);
    expect(opensInApp('https://appleid.apple.com/auth/authorize')).toBe(true);
    expect(opensInApp('https://example.com/')).toBe(false);
  });

  it("keeps Discord's captcha challenge in-app", () => {
    expect(opensInApp('https://newassets.hcaptcha.com/captcha/v1/challenge')).toBe(true);
    expect(opensInApp('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/')).toBe(true);
  });
});

describe('Discord captcha popup and blank page', () => {
  it('allows the captcha challenge as a real popup instead of eating the login page', async () => {
    const win = open('https://discord.com/app');
    await flush();
    expect(win.windowOpenHandler?.({ url: 'https://newassets.hcaptcha.com/captcha/v1/challenge' }).action).toBe('allow');
    expect(win.windowOpenHandler?.({ url: 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/' }).action).toBe(
      'allow',
    );
    // Other in-app popups still load in place; the login page is untouched by the captcha.
    expect(win.windowOpenHandler?.({ url: 'https://discord.com/login' }).action).toBe('deny');
    expect(win.loads).toContain('https://discord.com/login');
    win.handlers.get('closed')?.();
  });

  it('replaces a blank-but-loaded Discord page with retry + system browser', async () => {
    const win = open('https://discord.com/app');
    await flush();
    win.pagePainted = false;
    vi.useFakeTimers();
    win.handlers.get('did-finish-load')?.();
    await vi.advanceTimersByTimeAsync(21_000);
    const errorPage = win.loads[win.loads.length - 1] ?? '';
    expect(errorPage.startsWith('data:text/html')).toBe(true);
    expect(decodeURIComponent(errorPage)).toContain('stayed blank');
    expect(decodeURIComponent(errorPage)).toContain('Open in system browser');
    expect(decodeURIComponent(errorPage)).toContain('wavr-external:https://discord.com/login');
    win.handlers.get('closed')?.();
    vi.useRealTimers();
  });

  it('leaves a painted Discord page alone', async () => {
    const win = open('https://discord.com/app');
    await flush();
    win.pagePainted = true;
    vi.useFakeTimers();
    win.handlers.get('did-finish-load')?.();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(win.loads).toEqual(['https://discord.com/login']);
    win.handlers.get('closed')?.();
    vi.useRealTimers();
  });

  it('classifies captcha urls and painted results', () => {
    expect(isCaptchaUrl('https://hcaptcha.com/x')).toBe(true);
    expect(isCaptchaUrl('https://discord.com/login')).toBe(false);
    expect(discordPagePainted({ ready: true })).toBe(true);
    expect(discordPagePainted({ ready: false, text: 0 })).toBe(false);
    expect(discordPagePainted(null)).toBe(false);
  });
});

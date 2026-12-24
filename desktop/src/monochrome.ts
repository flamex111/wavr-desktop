import { BrowserWindow, ipcMain, net, type BrowserWindow as BW } from 'electron';

/**
 * Monochrome lossless (tracks.monochrome.st), as the phone's
 * MonochromeProvider: search is ungated, the FLAC stream needs a playback
 * session minted from the Turnstile check on monochrome.st/challenge.
 * Here that check runs in a hidden window; the session is cached until
 * shortly before it expires. Search/stream run in the main process (no
 * CORS), and the stream is probed for the `fLaC` magic before the page
 * is handed the URL.
 */
const SERVER = 'https://tracks.monochrome.st';
const SESSION_URL = 'https://apiv2.monochrome.st/session';
let session: string | null = null;
let sessionExpiresSec = 0;
let minting: Promise<string | null> | null = null;
let lastMintFailure = 0;

async function challengeToken(): Promise<string | null> {
  const win = new BrowserWindow({
    width: 520,
    height: 460,
    title: 'wavr — Verify Monochrome',
    backgroundColor: '#0b0d12',
    autoHideMenuBar: true,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  try {
    // Let the user complete the Turnstile check directly in a visible window
    // instead of trapping it inside a hidden window where it can never finish.
    let loadFailed = false;
    win.webContents.on('did-fail-load', (_event, errorCode, _description, _url, isMainFrame) => {
      if (isMainFrame && errorCode !== -3) loadFailed = true;
    });
    void win.loadURL('https://monochrome.st/challenge').catch(() => { loadFailed = true; });
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline && !win.isDestroyed() && !loadFailed) {
      const token = await win.webContents.executeJavaScript(
        `document.querySelector('input[name="cf-turnstile-response"]')?.value || ''`, true,
      ).catch(() => '');
      if (typeof token === 'string' && token) return token;
      await new Promise((r) => setTimeout(r, 250));
    }
    return null;
  } catch {
    return null;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

function mintSession(): Promise<string | null> {
  minting ??= (async () => {
    try {
      const token = await challengeToken();
      if (!token) { lastMintFailure = Date.now(); return null; }
      const res = await net.fetch(SESSION_URL, { signal: AbortSignal.timeout(10_000),
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (!res.ok) { lastMintFailure = Date.now(); return null; }
      const root = (await res.json()) as { session?: string; expires?: number };
      if (!root.session) { lastMintFailure = Date.now(); return null; }
      const now = Math.floor(Date.now() / 1000);
      session = root.session;
      sessionExpiresSec = typeof root.expires === 'number' && root.expires > now ? root.expires : now + 40 * 60;
      return session;
    } catch {
      lastMintFailure = Date.now();
      return null;
    } finally {
      minting = null;
    }
  })();
  return minting;
}

async function ensureSession(force = false): Promise<string | null> {
  const now = Math.floor(Date.now() / 1000);
  if (!force && session && sessionExpiresSec - 60 > now) {
    // Renew in the background once the session is in its last five
    // minutes, so no track ever waits on a mint at the buzzer.
    if (sessionExpiresSec - 300 <= now && Date.now() - lastMintFailure >= 15_000) void mintSession();
    return session;
  }
  // A failed mint backs off briefly, not for a minute: Turnstile hiccups
  // clear in seconds, and a long backoff read as Monochrome simply never
  // playing lossless. The search prewarm keeps this off the track's path.
  if (!force && Date.now() - lastMintFailure < 15_000) return null;
  return mintSession();
}

export function serveMonochrome(window: () => BW | null, fromPage: (e: { sender: Electron.WebContents; senderFrame?: Electron.WebFrameMain | null }) => boolean): void {
  // Prewarm at startup, in parallel with everything else loading: the
  // first track should find a session already minted, not mint one.
  void ensureSession();
  ipcMain.handle('wavr-monochrome:search', async (event, query: unknown) => {
    if (!fromPage(event) || typeof query !== 'string' || !query.trim()) return [];
    void ensureSession(); // prewarm while searching
    try {
      const res = await net.fetch(`${SERVER}/search/tracks?q=${encodeURIComponent(query)}&limit=15`, { signal: AbortSignal.timeout(8_000),
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return [];
      const root = (await res.json()) as { tracks?: unknown[] };
      return Array.isArray(root.tracks) ? root.tracks : [];
    } catch {
      return [];
    }
  });
  ipcMain.handle('wavr-monochrome:stream', async (event, trackId: unknown) => {
    if (!fromPage(event) || typeof trackId !== 'string' || !trackId) return null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const s = await ensureSession(attempt === 1);
      if (!s) return null;
      const url = `${SERVER}/track/${encodeURIComponent(trackId)}?s=${encodeURIComponent(s)}`;
      try {
        const probe = await net.fetch(url, { headers: { Range: 'bytes=0-41' }, signal: AbortSignal.timeout(10_000) });
        if (probe.status === 401 && attempt === 0) { session = null; sessionExpiresSec = 0; continue; }
        // Bounded read: if the server ignores Range, don't download the
        // whole FLAC just to check 4 magic bytes.
        const reader = probe.body?.getReader();
        let bytes = new Uint8Array(0);
        if (reader) {
          const first = await reader.read();
          bytes = first.value ?? new Uint8Array(0);
          await reader.cancel().catch(() => {});
        } else {
          bytes = new Uint8Array(await probe.arrayBuffer());
        }
        const magic = String.fromCharCode(...bytes.slice(0, 4));
        if (probe.ok && magic === 'fLaC') return url;
        return null;
      } catch {
        if (attempt === 1) return null;
      }
    }
    return null;
  });
  void window;
}

import { BrowserWindow, ipcMain, net, type BrowserWindow as BW } from 'electron';

/**
 * Monochrome lossless (tracks.monochrome.st), as the phone's
 * MonochromeProvider: search is ungated, the FLAC stream needs a playback
 * session minted from the Turnstile check on monochrome.st/challenge.
 * The check runs in a visible window, but ONLY on demand — when a stream
 * is actually asked for. Prewarming it at startup/search popped a verify
 * window the user never asked for; closing it failed the mint silently
 * and Monochrome simply never resolved. Every failure now carries its
 * reason back to the renderer (and the log) instead of an empty answer.
 * Search/stream run in the main process (no CORS), and the stream is
 * probed for the `fLaC` magic before the page is handed the URL.
 */
const SERVER = 'https://tracks.monochrome.st';
const SESSION_URL = 'https://apiv2.monochrome.st/session';
let session: string | null = null;
let sessionExpiresSec = 0;
let minting: Promise<string | null> | null = null;
let lastMintFailure = 0;
/** Why the last mint/search/stream failed, in words the Copy log can show. */
let lastError: string | null = null;
const log = (message: string) => console.log(`wavr: monochrome ${message}`);

async function challengeToken(explicit = false): Promise<string | null> {
  const win = new BrowserWindow({
    width: 520,
    height: 460,
    title: 'wavr — Verify Monochrome',
    backgroundColor: '#0b0d12',
    autoHideMenuBar: true,
    // Never pop up mid-playback: the Turnstile check first runs hidden
    // (it usually passes on its own). Only an explicit Verify click in
    // Settings > Addons shows the window and takes focus.
    show: false,
    skipTaskbar: true,
    focusable: explicit,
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
    const deadline = Date.now() + (explicit ? 60_000 : 8_000);
    if (explicit) { win.show(); win.focus(); }
    while (Date.now() < deadline && !win.isDestroyed() && !loadFailed) {
      const token = await win.webContents.executeJavaScript(
        `document.querySelector('input[name="cf-turnstile-response"]')?.value || ''`, true,
      ).catch(() => '');
      if (typeof token === 'string' && token) return token;
      await new Promise((r) => setTimeout(r, 250));
    }
    lastError = loadFailed
      ? 'Monochrome verification page failed to load'
      : win.isDestroyed()
        ? 'Monochrome verification window was closed before the check finished; play the song again to retry'
        : explicit
          ? 'Monochrome verification timed out (60s) without completing'
          : 'Monochrome needs a one-time verify: Settings > Addons > Monochrome > Verify (no window was opened during playback)';
    log(lastError);
    return null;
  } catch (error) {
    lastError = `Monochrome verification failed: ${error instanceof Error ? error.message : String(error)}`;
    log(lastError);
    return null;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

function mintSession(explicit = false): Promise<string | null> {
  minting ??= (async () => {
    try {
      const token = await challengeToken(explicit);
      if (!token) { lastMintFailure = Date.now(); return null; }
      log('verification passed; minting the playback session');
      const res = await net.fetch(SESSION_URL, { signal: AbortSignal.timeout(10_000),
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (!res.ok) {
        lastMintFailure = Date.now();
        lastError = `Monochrome session mint refused (HTTP ${res.status})`;
        log(lastError);
        return null;
      }
      const root = (await res.json()) as { session?: string; expires?: number };
      if (!root.session) {
        lastMintFailure = Date.now();
        lastError = 'Monochrome session mint answered without a session';
        log(lastError);
        return null;
      }
      lastError = null;
      log('playback session minted');
      const now = Math.floor(Date.now() / 1000);
      session = root.session;
      sessionExpiresSec = typeof root.expires === 'number' && root.expires > now ? root.expires : now + 40 * 60;
      return session;
    } catch (error) {
      lastMintFailure = Date.now();
      lastError = `Monochrome session mint failed: ${error instanceof Error ? error.message : String(error)}`;
      log(lastError);
      return null;
    } finally {
      minting = null;
    }
  })();
  return minting;
}

async function ensureSession(force = false, explicit = false): Promise<string | null> {
  const now = Math.floor(Date.now() / 1000);
  if (!force && session && sessionExpiresSec - 60 > now) return session;
  // No background renewal either: it popped the verification window
  // mid-song. An expired session re-mints on the next stream ask.
  // A failed mint backs off briefly, not for a minute: Turnstile hiccups
  // clear in seconds, and a long backoff read as Monochrome simply never
  // playing lossless.
  if (!force && Date.now() - lastMintFailure < 15_000) {
    log(`session mint backing off after a failure (${lastError ?? 'unknown'}); retrying on the next play`);
    return null;
  }
  return mintSession(explicit);
}

export function serveMonochrome(window: () => BW | null, fromPage: (e: { sender: Electron.WebContents; senderFrame?: Electron.WebFrameMain | null }) => boolean): void {
  // No startup/search prewarm: minting needs the visible verification
  // window, and popping it before the user plays anything (or while Auto
  // merely races every source) is the trap that made Monochrome look
  // broken. The session mints on the first stream ask and is then cached.
  ipcMain.handle('wavr-monochrome:search', async (event, query: unknown) => {
    if (!fromPage(event) || typeof query !== 'string' || !query.trim()) return [];
    let res: Response;
    try {
      res = await net.fetch(`${SERVER}/search/tracks?q=${encodeURIComponent(query)}&limit=15`, { signal: AbortSignal.timeout(8_000),
        headers: { Accept: 'application/json' },
      });
    } catch (error) {
      throw new Error(`Monochrome search failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!res.ok) throw new Error(`Monochrome search refused (HTTP ${res.status}) for '${query}'`);
    const root = (await res.json().catch(() => null)) as { tracks?: unknown[] } | null;
    if (!root || !Array.isArray(root.tracks)) throw new Error('Monochrome search answered in an unexpected shape');
    log(`search '${query}' -> ${root.tracks.length} tracks`);
    return root.tracks;
  });
  // Explicit user action only: Settings > Addons > Monochrome > Verify.
  ipcMain.handle('wavr-monochrome:verify', async (event) => {
    if (!fromPage(event)) return { ok: false, error: 'not from the app page' };
    const s = await ensureSession(true, true);
    return s ? { ok: true } : { ok: false, error: lastError ?? 'Monochrome verification did not complete' };
  });
  ipcMain.handle('wavr-monochrome:stream', async (event, trackId: unknown) => {
    if (!fromPage(event) || typeof trackId !== 'string' || !trackId) return null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const s = await ensureSession(attempt === 1);
      if (!s) throw new Error(lastError ?? 'Monochrome session unavailable');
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
        if (probe.ok && magic === 'fLaC') {
          log(`stream ${trackId} resolved (FLAC)`);
          return url;
        }
        throw new Error(
          probe.ok
            ? `Monochrome stream for ${trackId} was not FLAC (starts '${magic}')`
            : `Monochrome stream for ${trackId} refused (HTTP ${probe.status})`,
        );
      } catch (error) {
        // A definitive refusal (HTTP status / not FLAC) is not retried:
        // retrying would clear the session and pop the verify window again.
        if (error instanceof Error && error.message.startsWith('Monochrome stream')) throw error;
        if (attempt === 1) {
          throw error instanceof Error ? error : new Error(`Monochrome stream failed: ${String(error)}`);
        }
        log(`stream attempt failed (${error instanceof Error ? error.message : String(error)}); retrying with a fresh session`);
        session = null;
        sessionExpiresSec = 0;
      }
    }
    throw new Error(lastError ?? 'Monochrome stream unavailable');
  });
  void window;
}

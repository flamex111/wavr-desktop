import { app, BrowserWindow, ipcMain, net, type BrowserWindow as BW } from 'electron';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Monochrome lossless (tracks.monochrome.st), as the phone's
 * MonochromeProvider: search is ungated, the FLAC stream needs a playback
 * session minted from the Turnstile check on monochrome.st/challenge.
 * The check runs hidden first and never opens a window during playback.
 * Only an explicit Verify click in Settings > Addons opens a visible window.
 * Verified sessions persist across restarts like phone MonochromeProvider.
 */
const SERVER = 'https://tracks.monochrome.st';
const SESSION_URL = 'https://apiv2.monochrome.st/session';
let session: string | null = null;
let sessionExpiresSec = 0;
let sessionLoaded = false;
let minting: Promise<string | null> | null = null;
let mintingExplicit = false;
let lastMintFailure = 0;
/** Why the last mint/search/stream failed, in words the Copy log can show. */
let lastError: string | null = null;
const log = (message: string) => console.log(`wavr: monochrome ${message}`);

function sessionFile(): string {
  return join(app.getPath('userData'), 'monochrome-session.json');
}

function loadPersistedSession(): void {
  if (sessionLoaded) return;
  sessionLoaded = true;
  try {
    const file = sessionFile();
    if (!existsSync(file)) return;
    const data = JSON.parse(readFileSync(file, 'utf8')) as { session?: string; expires?: number };
    const now = Math.floor(Date.now() / 1000);
    if (typeof data.session === 'string' && data.session && typeof data.expires === 'number' && data.expires - 60 > now) {
      session = data.session;
      sessionExpiresSec = data.expires;
      log('restored persisted playback session');
    }
  } catch {
    // Corrupt/unreadable session file; ignore and re-mint silently.
  }
}

function savePersistedSession(s: string | null, expires: number): void {
  try {
    const file = sessionFile();
    if (!s) {
      if (existsSync(file)) unlinkSync(file);
      return;
    }
    writeFileSync(file, JSON.stringify({ session: s, expires }), 'utf8');
  } catch {
    // Non-fatal: keep the session in memory.
  }
}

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
    win.on('page-title-updated', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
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

async function mintSession(explicit = false): Promise<string | null> {
  // Never trap an explicit user Verify click behind an in-flight hidden 8s mint.
  if (minting && explicit && !mintingExplicit) {
    await minting.catch(() => null);
    if (session && sessionExpiresSec - 60 > Math.floor(Date.now() / 1000)) return session;
  }
  if (!minting) {
    mintingExplicit = explicit;
    minting = (async () => {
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
        savePersistedSession(session, sessionExpiresSec);
        return session;
      } catch (error) {
        lastMintFailure = Date.now();
        lastError = `Monochrome session mint failed: ${error instanceof Error ? error.message : String(error)}`;
        log(lastError);
        return null;
      } finally {
        minting = null;
        mintingExplicit = false;
      }
    })();
  }
  return minting;
}

async function ensureSession(force = false, explicit = false): Promise<string | null> {
  loadPersistedSession();
  const now = Math.floor(Date.now() / 1000);
  if (!force && session && sessionExpiresSec - 60 > now) return session;
  // A failed silent mint backs off for 60s (matching phone MonochromeProvider)
  // so Turnstile doesn't repeatedly spin hidden windows in the background.
  if (!force && !explicit && Date.now() - lastMintFailure < 60_000) {
    log(`session mint backing off after a failure (${lastError ?? 'unknown'}); retrying on the next play`);
    return null;
  }
  return mintSession(explicit);
}

export function serveMonochrome(window: () => BW | null, fromPage: (e: { sender: Electron.WebContents; senderFrame?: Electron.WebFrameMain | null }) => boolean): void {
  loadPersistedSession();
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
    let forceRefresh = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      const s = await ensureSession(forceRefresh);
      forceRefresh = false;
      if (!s) throw new Error(lastError ?? 'Monochrome session unavailable');
      const url = `${SERVER}/track/${encodeURIComponent(trackId)}?s=${encodeURIComponent(s)}`;
      try {
        const probe = await net.fetch(url, { headers: { Range: 'bytes=0-41' }, signal: AbortSignal.timeout(10_000) });
        if (probe.status === 401 && attempt === 0) {
          session = null;
          sessionExpiresSec = 0;
          savePersistedSession(null, 0);
          forceRefresh = true;
          continue;
        }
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
        // Never wipe a valid session on transient network/timeout errors;
        // only an explicit HTTP 401 above drops the session.
        if (attempt === 1 || (error instanceof Error && error.message.startsWith('Monochrome stream'))) {
          throw error instanceof Error ? error : new Error(`Monochrome stream failed: ${String(error)}`);
        }
        log(`stream attempt failed (${error instanceof Error ? error.message : String(error)}); retrying once with same session`);
      }
    }
    throw new Error(lastError ?? 'Monochrome stream unavailable');
  });
  void window;
}

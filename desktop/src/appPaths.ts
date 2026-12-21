import { app } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Dev builds (launched with --dev) get their own folder, so they never clobber a release install's data. */
export const DEV = process.argv.includes('--dev');

/** The app's own folder in the user's Music directory. */
export function appRoot(): string {
  return join(app.getPath('music'), DEV ? 'wavr-Dev' : 'wavr');
}

/** The subfolders created inside it on first run. */
export const APP_SUBFOLDERS = ['cache', 'config', 'thumbnails', 'songs', 'lyrics'] as const;

/** Creates the app folder and its subfolders. Returns the root path. */
export function ensureAppFolders(): string {
  const root = appRoot();
  mkdirSync(root, { recursive: true });
  for (const name of APP_SUBFOLDERS) mkdirSync(join(root, name), { recursive: true });
  return root;
}

/** One-time rename migration for pre-rebrand userData store files. */
export function migrateLegacyStoreFiles(): void {
  for (const name of ['addons', 'connect', 'desktop', 'extension']) {
    const from = join(app.getPath('userData'), `bitchord-${name}.json`);
    const to = join(app.getPath('userData'), `wavr-${name}.json`);
    try {
      if (existsSync(from) && !existsSync(to)) renameSync(from, to);
    } catch { /* a fresh store is created on first use */ }
  }
}

/** Writes [content] atomically via a sibling temp file, cleaning up the temp file on failure. */
export function writeFileAtomic(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, content);
    renameSync(temp, file);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Ignore cleanup failure when the folder itself is blocked.
    }
    throw error;
  }
}

function configPaths(fileName: string): string[] {
  const primary = join(appRoot(), 'config', fileName);
  const fallback = join(app.getPath('userData'), 'config', fileName);
  // Only wavr's own Music/wavr/config (plus the userData fallback): never
  // another app's config folder, which made settings fight when both ran.
  return [...new Set([primary, fallback])];
}

/** Reads [fileName] from `Music/wavr/config` or the `userData/config` fallback, picking the newer copy. */
export function readConfigJson(fileName: string): unknown {
  let newest: { mtimeMs: number; value: unknown } | undefined;
  for (const file of configPaths(fileName)) {
    try {
      const value = JSON.parse(readFileSync(file, 'utf8'));
      const mtimeMs = statSync(file).mtimeMs;
      if (!newest || mtimeMs > newest.mtimeMs) newest = { mtimeMs, value };
    } catch {
      // Missing, unreadable, or corrupt — check the next location.
    }
  }
  return newest?.value;
}

/**
 * Writes [data] as JSON to `Music/wavr/config/[fileName]`, falling back to
 * `userData/config/[fileName]` when the Music folder is blocked (e.g. Windows
 * Controlled Folder Access). Logs instead of throwing into timer callbacks.
 */
export function writeConfigJson(fileName: string, data: unknown): void {
  const payload = JSON.stringify(data, null, 2);
  let lastError: unknown;
  for (const file of configPaths(fileName)) {
    try {
      writeFileAtomic(file, payload);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  console.error(`wavr: failed saving ${fileName}`, lastError);
}
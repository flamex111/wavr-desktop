// Starts the app Vite dev server, builds desktop's main/preload bundles, and
// launches Electron with --dev so `npm start` runs the full desktop app in dev
// mode with a single command.
//
// The --dev window loads whatever answers on port 5173 with the full desktop
// bridge, so this never trusts a server it didn't start: if the port is taken,
// it stops. Set WAVR_REUSE_DEV_SERVER=1 to use a Vite you started yourself.

import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEV_URL = 'http://localhost:5173';
const desktopDir = fileURLToPath(new URL('..', import.meta.url));
const appDir = fileURLToPath(new URL('../../app/', import.meta.url));

const reuse = process.env.WAVR_REUSE_DEV_SERVER === '1';

let viteServer = null;
if (!reuse) {
  const vitePath = createRequire(`${appDir}package.json`).resolve('vite');
  const { createServer } = await import(pathToFileURL(vitePath).href);
  viteServer = await createServer({
    root: appDir,
    configFile: `${appDir}vite.config.ts`,
    server: { port: Number(new URL(DEV_URL).port), strictPort: true },
  });
  try {
    await viteServer.listen();
  } catch (error) {
    await viteServer.close().catch(() => {});
    console.error(
      `${DEV_URL} is already in use. Stop whatever is serving it, or set WAVR_REUSE_DEV_SERVER=1 to use your own Vite server.`,
    );
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
  viteServer.printUrls();
}

const build = spawnSync(process.execPath, ['scripts/build.mjs'], { cwd: desktopDir, stdio: 'inherit' });
if (build.status !== 0) {
  await viteServer?.close();
  process.exit(build.status ?? 1);
}

const rawElectronBin = createRequire(`${desktopDir}package.json`)('electron');
let electronBin = rawElectronBin;
if (process.platform === 'win32') {
  const wavrBin = join(dirname(rawElectronBin), 'wavr.exe');
  try {
    const srcStat = statSync(rawElectronBin);
    const dstStat = existsSync(wavrBin) ? statSync(wavrBin) : null;
    if (!dstStat || dstStat.size !== srcStat.size) {
      copyFileSync(rawElectronBin, wavrBin);
      // Optional: patch PE version/product metadata & icon when rcedit is available locally.
      try {
        const iconPath = join(desktopDir, 'build', 'icon.ico');
        const rcedit = createRequire(`${desktopDir}package.json`)('rcedit');
        if (typeof rcedit === 'function') {
          await rcedit(wavrBin, {
            'version-string': {
              ProductName: 'wavr',
              FileDescription: 'wavr',
              InternalName: 'wavr',
              OriginalFilename: 'wavr.exe',
            },
            ...(existsSync(iconPath) ? { icon: iconPath } : {}),
          });
        }
      } catch {
        // Fallback: wavr.exe name still replaces electron.exe everywhere.
      }
    }
    electronBin = wavrBin;
  } catch {
    // Keep default electron binary if copy fails (e.g., locked file).
  }
}
const electron = spawn(electronBin, ['.', '--dev'], { cwd: desktopDir, stdio: 'inherit' });

const shutdown = async (code = 0) => {
  if (!electron.killed && electron.exitCode === null) electron.kill();
  await viteServer?.close();
  process.exit(code);
};

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
electron.on('error', (err) => {
  console.error(err);
  void shutdown(1);
});
electron.on('exit', (code) => {
  void viteServer?.close().finally(() => process.exit(code ?? 0));
});

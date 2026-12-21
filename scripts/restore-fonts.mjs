// SF Pro weights beyond regular/bold live in-repo as base64 (snapshot push
// carries UTF-8 only, same as assets/wavr-logo.jpg.b64). Decode any missing
// .woff2 before Vite resolves the @font-face urls in global.css.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const fonts = join(dirname(fileURLToPath(import.meta.url)), '..', 'app', 'src', 'assets', 'fonts');
for (const weight of ['medium', 'semibold', 'heavy']) {
  const target = join(fonts, `sf-pro-display-${weight}.woff2`);
  const source = `${target}.b64`;
  if (!existsSync(target) && existsSync(source)) {
    writeFileSync(target, Buffer.from(readFileSync(source, 'utf8').replace(/\s/g, ''), 'base64'));
  }
}

// Copies the browser build of the hospital app (apps/hospital-app/dist-web, built first by turbo because
// @lumio/hospital-app is a dependency) into public/app, where the website serves it at /app.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const from = fileURLToPath(new URL('../../hospital-app/dist-web', import.meta.url));
const to = fileURLToPath(new URL('../public/app', import.meta.url));

if (!existsSync(`${from}/index.html`)) {
  console.error(`Missing ${from}/index.html. Build the hospital app first (pnpm turbo run build --filter=@lumio/web...).`);
  process.exit(1);
}
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true });

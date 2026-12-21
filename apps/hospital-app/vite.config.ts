import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

// Two builds of the same app:
//  - default: relative base, loaded from Electron's app:// protocol and Capacitor's WebView (dist/).
//  - `--mode web`: the browser version the website serves at /app/ (dist-web/), which talks to its own
//    website and keeps the staff session in an HttpOnly cookie.
export default defineConfig(({ mode }) => {
  const web = mode === 'web';
  return {
    base: web ? '/app/' : './',
    define: { __APP_VERSION__: JSON.stringify(version), __WEB_APP__: JSON.stringify(web) },
    plugins: [react(), tailwindcss()],
    build: { outDir: web ? 'dist-web' : 'dist', emptyOutDir: true, sourcemap: false },
    server: { port: 5173 },
  };
});

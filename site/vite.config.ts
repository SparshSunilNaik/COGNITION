import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

/**
 * The public showcase (GitHub Pages). Two pages:
 *   /COGNITION/        the product site
 *   /COGNITION/demo/   the interactive demonstration — COGNITION's real web client running against an
 *                      in-page simulated backend (site/src/demo). It never contacts a server.
 * Built separately from the local application; nothing here is served by the local runtime.
 */
const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Content-Security-Policy for the built pages (meta tags: GitHub Pages cannot set headers). Not applied
// in development, where Vite injects inline scripts. connect-src 'self' means neither page can reach
// localhost or any other origin; the demonstration answers its own API calls in the page.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "media-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

export default defineConfig({
  base: '/COGNITION/',
  plugins: [
    react(),
    {
      name: 'cognition-csp',
      apply: 'build',
      transformIndexHtml: (html) => html.replace('<meta charset="utf-8" />', `<meta charset="utf-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
    },
  ],
  server: { host: '127.0.0.1', port: 5180, strictPort: true, fs: { allow: [r('..')] } },
  preview: { host: '127.0.0.1', port: 5181, strictPort: true },
  build: {
    target: 'es2023',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: { input: { main: r('index.html'), demo: r('demo/index.html') } },
  },
});

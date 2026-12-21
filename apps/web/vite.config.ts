import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The API runs on 127.0.0.1:7099 (COGNITION server). In development Vite proxies /api and /auth,
// and the server must be started with COGNITION_DEV_ORIGINS=http://127.0.0.1:5173.
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:7099', changeOrigin: false },
      '/auth': { target: 'http://127.0.0.1:7099', changeOrigin: false },
    },
  },
  build: {
    target: 'es2023',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
});

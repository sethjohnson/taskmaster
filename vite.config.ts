import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { standaloneNoReloadPlugin } from '@seth/pwa-kit/vite';
import path from 'node:path';

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'web'),
  plugins: [react(), standaloneNoReloadPlugin()],
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/web'),
    emptyOutDir: true,
  },
  server: {
    port: 5179,
    proxy: {
      '/api': 'http://127.0.0.1:8787',
    },
  },
});

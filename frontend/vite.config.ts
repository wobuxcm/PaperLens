import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cpSync } from 'node:fs';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [react(), {
    name: 'local-pdfjs-assets',
    buildStart() {
      for (const dir of ['cmaps', 'standard_fonts', 'iccs', 'wasm']) {
        cpSync(resolve('node_modules/pdfjs-dist', dir), resolve('public/pdfjs', dir), { recursive: true });
      }
    },
  }],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8765',
        changeOrigin: true,
      },
      '/data': {
        target: 'http://127.0.0.1:8765',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 550,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');
          if (!normalized.includes('/node_modules/')) {
            return undefined;
          }
          if (normalized.includes('/node_modules/pdfjs-dist/')) {
            return 'pdf-engine';
          }
          if (
            normalized.includes('/node_modules/react/') ||
            normalized.includes('/node_modules/react-dom/') ||
            normalized.includes('/node_modules/scheduler/')
          ) {
            return 'react-runtime';
          }
          if (normalized.includes('/node_modules/lucide-react/')) {
            return 'lucide-icons';
          }
          return undefined;
        },
      },
    },
  },
});

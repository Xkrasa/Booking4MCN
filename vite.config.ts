import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: path.resolve(__dirname, 'client'),
  publicDir: path.resolve(__dirname, 'client/public'),
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'client/src'),
      '@client': path.resolve(__dirname, 'client'),
      '@shared': path.resolve(__dirname, 'shared'),
    },
  },
  build: {
    outDir: path.resolve(__dirname, 'dist/client'),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          const normalized = id.replace(/\\/g, '/');
          if (!normalized.includes('/node_modules/')) return undefined;
          if (normalized.includes('/node_modules/hls.js/')) return 'vendor-hls';
          if (
            /\/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom|@remix-run\/router)\//.test(
              normalized,
            )
          ) {
            return 'vendor-react';
          }
          if (normalized.includes('/node_modules/@tanstack/')) return 'vendor-query';
          if (normalized.includes('/node_modules/@radix-ui/')) return 'vendor-radix';
          if (normalized.includes('/node_modules/lucide-react/')) return 'vendor-icons';
          if (/\/node_modules\/(dayjs|axios)\//.test(normalized)) return 'vendor-utils';
          return undefined;
        },
      },
    },
  },
  server: {
    port: Number(process.env.VITE_PORT || '5173'),
    proxy: {
      '/api': {
        target: `http://localhost:${process.env.SERVER_PORT || '3000'}`,
        changeOrigin: true,
      },

    },
  },
});

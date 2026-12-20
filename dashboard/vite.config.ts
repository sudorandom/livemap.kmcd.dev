import { defineConfig } from 'vite';
import path from 'node:path';

export default defineConfig({
  base: '/',
  resolve: {
    alias: {
      '@gen': path.resolve(__dirname, '../viewer/src/gen'),
    },
    dedupe: ['@bufbuild/protobuf', '@connectrpc/connect', '@connectrpc/connect-web'],
  },
  server: {
    port: 5174,
    proxy: {
      '/coordinator.v1.CoordinatorService': 'http://127.0.0.1:50052',
      '/api': 'http://127.0.0.1:50052',
      '/viewer': 'http://127.0.0.1:50052',
    },
  },
  build: {
    outDir: 'dist',
    assetsDir: 'dash-assets',
    emptyOutDir: true,
    sourcemap: false,
  },
});

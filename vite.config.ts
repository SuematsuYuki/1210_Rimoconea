import { defineConfig } from 'vite';

export default defineConfig({
  root: 'client',
  esbuild: { jsx: 'automatic' },
  build: { outDir: '../dist/client', emptyOutDir: true },
  server: { fs: { deny: ['**/.env*', '**/.git/**', '**/questions/**', '**/server/**', '**/db/**'] } },
});

import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const appDir = fileURLToPath(new URL('.', import.meta.url));
const workspaceRoot = resolve(appDir, '..', '..');

export default defineConfig({
  root: appDir,
  plugins: [react()],
  build: {
    outDir: resolve(workspaceRoot, 'dist', 'web'),
    emptyOutDir: true,
  },
  test: {
    globals: true,
  },
});

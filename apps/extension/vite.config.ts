import react from '@vitejs/plugin-react';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const appDir = fileURLToPath(new URL('.', import.meta.url));
const workspaceRoot = resolve(appDir, '..', '..');
const fromApp = (...paths: string[]) => resolve(appDir, ...paths);
const fromRoot = (...paths: string[]) => resolve(workspaceRoot, ...paths);

function chromeManifestPlugin(): Plugin {
  return {
    name: 'qa-assistant-chrome-manifest',
    async generateBundle() {
      const manifest = await readFile(fromApp('manifest.json'), 'utf8');

      this.emitFile({
        type: 'asset',
        fileName: 'manifest.json',
        source: manifest,
      });
    },
  };
}

function classicContentScriptGuardPlugin(): Plugin {
  return {
    name: 'qa-assistant-classic-content-script-guard',
    generateBundle(_options, bundle) {
      const contentScript = bundle['assets/content-script.js'];

      if (!contentScript || contentScript.type !== 'chunk') return;

      const hasModuleSyntax =
        /^\s*(import|export)\s/m.test(contentScript.code) ||
        /(?:import|export)\s*{/.test(contentScript.code) ||
        /\sfrom\s*["']\.\//.test(contentScript.code);

      if (!hasModuleSyntax) return;

      this.error(
        'assets/content-script.js must be a classic script. Do not add runtime imports to apps/extension/src/content-script/index.ts.',
      );
    },
  };
}

export default defineConfig({
  root: appDir,
  plugins: [react(), chromeManifestPlugin(), classicContentScriptGuardPlugin()],
  build: {
    outDir: fromRoot('dist', 'extension'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        popup: fromApp('popup.html'), // entry HTML 불변; script src → popup/app/Popup.tsx
        report: fromApp('report.html'),
        background: fromApp('src', 'background', 'index.ts'),
        'content-script': fromApp('src', 'content-script', 'index.ts'),
      },
      output: {
        entryFileNames: 'assets/[name].js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
  test: {
    globals: true,
  },
});

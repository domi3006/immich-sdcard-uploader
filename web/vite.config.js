// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relative base path: the app also works behind a reverse proxy under a sub path.
const backend = process.env.SDU_BACKEND || 'http://localhost:3000';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    target: 'es2022',
    sourcemap: false,
    // License texts of all bundled libraries (React …) – shipped with the app
    license: { fileName: 'THIRD-PARTY-LICENSES.md' },
  },
  worker: { format: 'es' },
  server: {
    proxy: { '/app': backend, '/auth': backend, '/healthz': backend },
  },
});

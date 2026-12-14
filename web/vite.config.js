import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relativer Basispfad: die App funktioniert auch hinter einem Reverse-Proxy unter einem Unterpfad.
const backend = process.env.SDU_BACKEND || 'http://localhost:3000';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    target: 'es2022',
    sourcemap: false,
    // Lizenztexte aller mitgelieferten Bibliotheken (React …) – wird mit ausgeliefert
    license: { fileName: 'THIRD-PARTY-LICENSES.md' },
  },
  worker: { format: 'es' },
  server: {
    proxy: { '/app': backend, '/auth': backend, '/healthz': backend },
  },
});

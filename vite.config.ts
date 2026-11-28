import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Budget is on gzip: 3D scene chunk ≤ 250 KB gzipped (≈ 950 KB minified, mostly three.js).
  build: { target: 'es2022', chunkSizeWarningLimit: 1000 },
});

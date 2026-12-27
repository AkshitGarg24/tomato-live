import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // During development, the API runs with "npm run dev".
  server: { proxy: { '/api': 'http://localhost:3000' } },
  // The map library alone is larger than the usual limit.
  worker: { format: 'es' },
  build: { chunkSizeWarningLimit: 2_000 },
});

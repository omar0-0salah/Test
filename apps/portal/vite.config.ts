import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { config } from 'dotenv';
import { fileURLToPath } from 'node:url';

// Read the API's own PORT from its .env so the dev proxy never drifts out of sync with
// whatever port the API actually starts on (see apps/api/.env / .env.example).
config({ path: fileURLToPath(new URL('../api/.env', import.meta.url)) });
const apiPort = process.env.PORT ?? 3001;

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': `http://localhost:${apiPort}`,
    },
  },
});

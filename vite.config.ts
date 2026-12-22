/// <reference types="vitest/config" />
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { createApiHandler } from './server/api.mjs';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Serves the ephemeris cache API (`/api/ephemeris`, `/api/health`, `/api/ephemeris/sync`)
 * straight from the Vite dev and preview servers, so the frontend has the same backend
 * cache in development as it does under `npm run serve`.
 */
function ephemerisApi(): Plugin {
  return {
    name: 'orbital-atlas-ephemeris-api',
    configureServer(server) {
      server.middlewares.use(
        createApiHandler({ rootDir, log: (message: string) => server.config.logger.info(message) })
      );
    },
    configurePreviewServer(server) {
      server.middlewares.use(createApiHandler({ rootDir }));
    },
  };
}

export default defineConfig({
  plugins: [react(), ephemerisApi()],
  server: {
    port: 5183,
    host: '127.0.0.1',
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1600,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    testTimeout: 20_000,
  },
});

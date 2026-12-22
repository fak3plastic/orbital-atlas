/**
 * Orbital Atlas backend: ephemeris cache API + static file server.
 *
 * Mounted two ways:
 *   - as Vite dev middleware (`configureServer` in vite.config.ts)
 *   - as a standalone HTTP server: `node server/api.mjs` (serves dist/ + /api/*)
 *
 * Endpoints
 *   GET  /api/health              → cache status
 *   GET  /api/ephemeris           → full ephemeris bundle (ETag / Cache-Control aware)
 *   GET  /api/ephemeris/meta      → bundle metadata only
 *   POST /api/ephemeris/sync      → force a Horizons refresh, then return the bundle
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleAgeMs, bundleEtag, ensureBundle } from './cache.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

function sendJson(res, status, payload, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
    req.on('error', () => resolve(''));
  });
}

/**
 * Create the `/api/*` middleware. Requests outside `/api` fall through to `next()`.
 * @param {{rootDir?: string, ttlMs?: number, log?: Function}} [options]
 */
export function createApiHandler({ rootDir = ROOT_DIR, ttlMs, log = () => {} } = {}) {
  let lastSyncError = null;

  return async function apiHandler(req, res, next) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/')) {
      if (next) return next();
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }

    try {
      if (url.pathname === '/api/health' && req.method === 'GET') {
        const { bundle, stale, ageMs } = await ensureBundle({ rootDir, ttlMs });
        return sendJson(res, 200, {
          ok: true,
          stale: !!stale,
          lastSyncError,
          generatedAt: bundle.meta.generatedAt,
          ageSeconds: Math.round(ageMs / 1000),
          bodies: bundle.meta.bodyCount,
          samples: bundle.meta.sampleCount,
          window: [bundle.meta.windowStartJd, bundle.meta.windowEndJd],
        });
      }

      if (url.pathname === '/api/ephemeris/meta' && req.method === 'GET') {
        const { bundle, stale, ageMs } = await ensureBundle({ rootDir, ttlMs, log });
        return sendJson(res, 200, { ...bundle.meta, stale: !!stale, ageMs });
      }

      if (url.pathname === '/api/ephemeris' && req.method === 'GET') {
        const sync = url.searchParams.get('sync');
        const { bundle, refreshed, stale } = await ensureBundle({
          rootDir,
          ttlMs,
          force: sync === '1',
          log,
        });
        const etag = bundleEtag(bundle);
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, { ETag: etag, 'Cache-Control': 'public, max-age=300' });
          return res.end();
        }
        return sendJson(res, 200, bundle, {
          ETag: etag,
          'Cache-Control': 'public, max-age=300',
          'X-Ephemeris-Refreshed': String(refreshed),
          'X-Ephemeris-Stale': String(!!stale),
          'X-Ephemeris-Age-Seconds': String(Math.round(bundleAgeMs(bundle) / 1000)),
        });
      }

      if (url.pathname === '/api/ephemeris/sync' && req.method === 'POST') {
        await readBody(req);
        try {
          const { bundle, stale, error } = await ensureBundle({ rootDir, ttlMs, force: true, log });
          lastSyncError = error ?? null;
          return sendJson(res, stale ? 503 : 200, bundle, { 'X-Ephemeris-Stale': String(!!stale) });
        } catch (err) {
          lastSyncError = err.message;
          return sendJson(res, 502, { error: err.message });
        }
      }

      return sendJson(res, 404, { error: `Unknown endpoint ${req.method} ${url.pathname}` });
    } catch (err) {
      lastSyncError = err.message;
      return sendJson(res, 500, { error: err.message });
    }
  };
}

async function serveStatic(distDir, req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  let filePath = path.join(distDir, decodeURIComponent(url.pathname));
  if (!filePath.startsWith(distDir)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  try {
    if ((await stat(filePath)).isDirectory()) filePath = path.join(filePath, 'index.html');
  } catch {
    filePath = path.join(distDir, 'index.html'); // SPA fallback
  }
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error('not a file');
    const ext = path.extname(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[ext] ?? 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    if (req.method === 'HEAD') return res.end();
    createReadStream(filePath).pipe(res);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }
}

/** Start the standalone production server (dist/ + /api/*). */
export async function startServer({ port = Number(process.env.PORT ?? 4173), rootDir = ROOT_DIR } = {}) {
  const distDir = path.join(rootDir, 'dist');
  const api = createApiHandler({ rootDir, log: (m) => console.log(m) });

  // Warm the cache so the first request does not wait on Horizons.
  await ensureBundle({ rootDir, log: (m) => console.log(m) }).catch((err) =>
    console.warn(`ephemeris warmup failed: ${err.message}`)
  );

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname.startsWith('/api/')) return api(req, res);
    return serveStatic(distDir, req, res);
  });

  await new Promise((resolve) => server.listen(port, resolve));
  console.log(`Orbital Atlas server → http://localhost:${port}  (static: ${distDir})`);
  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  startServer().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

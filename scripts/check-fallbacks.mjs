/**
 * Verifies the ephemeris fallback ladder in a real browser against the *static* build:
 *   1. no /api behind a plain static server  → origin 'static-snapshot'
 *   2. data/ephemeris.json blocked as well   → origin 'kepler-fallback'
 *
 *   node scripts/check-fallbacks.mjs
 */
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const BROWSERS = [
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
];
const executablePath = BROWSERS.find((p) => fs.existsSync(p));
if (!executablePath) throw new Error('No Chromium-based browser found');

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    return res.end('{"error":"not found"}');
  }
  const file = path.join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  });
});
await new Promise((resolve) => server.listen(0, resolve));
const port = server.address().port;

const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  defaultViewport: { width: 1024, height: 640 },
});

async function boot(blockEphemeris) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  if (blockEphemeris) {
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (req.url().includes('data/ephemeris.json') || req.url().includes('/api/ephemeris')) req.abort();
      else req.continue();
    });
  }
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__atlas && window.__atlas.scene', { timeout: 60000 });
  const result = await page.evaluate(() => {
    const atlas = window.__atlas;
    const jd = (atlas.clock.current.nowMs + 69184) / 86400000 + 2440587.5;
    return {
      origin: atlas.origin,
      badge: document.querySelector('[data-testid="origin-badge"]')?.textContent,
      bodies: atlas.ephemeris.meta.bodyCount,
      samples: atlas.ephemeris.meta.sampleCount,
      earthSunAu: +atlas.ephemeris.distanceFromSunAu('earth', jd).toFixed(4),
      moonKm: Math.round(atlas.ephemeris.distanceAu('moon', 'earth', jd) * 149597870.7),
      drawCalls: atlas.getStats().drawCalls,
      maps: atlas.getTextureInfo().mapped.length,
    };
  });
  await page.close();
  return { ...result, errors };
}

const staticRun = await boot(false);
const keplerRun = await boot(true);

console.log('static snapshot :', JSON.stringify(staticRun));
console.log('kepler fallback :', JSON.stringify(keplerRun));

const ok =
  staticRun.origin === 'static-snapshot' &&
  staticRun.bodies === 31 &&
  staticRun.samples > 3000 &&
  keplerRun.origin === 'kepler-fallback' &&
  keplerRun.bodies === 31 &&
  keplerRun.samples === 0 &&
  keplerRun.earthSunAu > 0.97 &&
  keplerRun.earthSunAu < 1.03 &&
  keplerRun.moonKm > 356000 &&
  keplerRun.moonKm < 407000 &&
  staticRun.drawCalls > 30 &&
  keplerRun.drawCalls > 30 &&
  staticRun.maps >= 9 &&
  keplerRun.maps >= 9 &&
  !staticRun.errors.length &&
  !keplerRun.errors.length;

await browser.close();
server.close();
console.log(ok ? '\nFALLBACK LADDER OK' : '\nFALLBACK LADDER FAILED');
process.exit(ok ? 0 : 1);

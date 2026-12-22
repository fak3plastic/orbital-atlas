#!/usr/bin/env node
/**
 * Build-time ephemeris pipeline.
 *
 *   node scripts/sync-horizons.mjs [--now=2026-12-22T00:00:00Z] [--concurrency=3]
 *
 * Fetches VECTORS + ELEMENTS from NASA/JPL Horizons for every catalog body and writes:
 *   cache/ephemeris.json         (backend cache)
 *   public/data/ephemeris.json   (static snapshot bundled with the app)
 *   cache/raw/*.json             (raw Horizons responses, reused on re-runs)
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBundle, writeBundle, writeFallbackElements } from '../server/ephemeris.mjs';
import { julianDateTdb, saveBundle } from '../server/cache.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cacheDir = path.join(rootDir, 'cache');

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  })
);

const nowMs = args.now ? Date.parse(args.now) : Date.now();
if (!Number.isFinite(nowMs)) {
  console.error(`Invalid --now value: ${args.now}`);
  process.exit(1);
}
const nowJd = julianDateTdb(nowMs);

console.log(`Orbital Atlas — Horizons ephemeris sync`);
console.log(`  epoch   : ${new Date(nowMs).toISOString()}  (JD ${nowJd.toFixed(4)} TDB)`);
console.log(`  catalog : ${path.join(rootDir, 'shared', 'catalog.json')}`);
console.log(`  cache   : ${cacheDir}`);
console.log('');

const bundle = await buildBundle({
  rootDir,
  cacheDir,
  nowJd,
  concurrency: Number(args.concurrency ?? 3),
  log: (line) => console.log(line),
});

const { bytes, targets } = await writeBundle(rootDir, cacheDir, bundle);
await saveBundle(rootDir, bundle);
targets.push(await writeFallbackElements(rootDir, bundle));

console.log('');
console.log(`  bodies         : ${bundle.meta.bodyCount}`);
console.log(`  state samples  : ${bundle.meta.sampleCount}`);
console.log(`  planet window  : JD ${bundle.meta.windowStartJd.toFixed(2)} → ${bundle.meta.windowEndJd.toFixed(2)}`);
console.log(`  moon window    : JD ${bundle.meta.moonWindowStartJd.toFixed(2)} → ${bundle.meta.moonWindowEndJd.toFixed(2)}`);
console.log(`  bundle size    : ${(bytes / 1024).toFixed(1)} KiB`);
for (const t of targets) console.log(`  wrote          : ${path.relative(rootDir, t)}`);
console.log('\nNext: node scripts/validate-ephemeris.mjs');

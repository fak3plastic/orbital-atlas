#!/usr/bin/env node
/**
 * Downloads the equirectangular planetary surface maps used by the PBR shaders.
 *
 *   node scripts/fetch-textures.mjs [--force]
 *
 * Source: Solar System Scope texture set (CC BY 4.0, https://www.solarsystemscope.com/textures/),
 * built from NASA elevation and imagery data. Files land in public/textures/ and the manifest
 * that the runtime reads is written to src/data/textures.json.
 *
 * Bodies without a map in this set (Pluto, the moons other than the Moon) keep the
 * procedural shader — the material blends maps in per body when present.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(rootDir, 'public', 'textures');
const manifestFile = path.join(rootDir, 'src', 'data', 'textures.json');
const BASE = 'https://www.solarsystemscope.com/textures/download/';
const force = process.argv.includes('--force');

/** role: albedo | night | clouds | ring | sun */
const SOURCES = [
  { body: 'mercury', role: 'albedo', remote: '2k_mercury.jpg', local: 'mercury.jpg' },
  { body: 'venus', role: 'albedo', remote: '2k_venus_atmosphere.jpg', local: 'venus.jpg' },
  { body: 'earth', role: 'albedo', remote: '2k_earth_daymap.jpg', local: 'earth_day.jpg' },
  { body: 'earth', role: 'night', remote: '2k_earth_nightmap.jpg', local: 'earth_night.jpg' },
  { body: 'earth', role: 'clouds', remote: '2k_earth_clouds.jpg', local: 'earth_clouds.jpg' },
  { body: 'mars', role: 'albedo', remote: '2k_mars.jpg', local: 'mars.jpg' },
  { body: 'jupiter', role: 'albedo', remote: '2k_jupiter.jpg', local: 'jupiter.jpg' },
  { body: 'saturn', role: 'albedo', remote: '2k_saturn.jpg', local: 'saturn.jpg' },
  { body: 'saturn', role: 'ring', remote: '2k_saturn_ring_alpha.png', local: 'saturn_ring.png' },
  { body: 'uranus', role: 'albedo', remote: '2k_uranus.jpg', local: 'uranus.jpg' },
  { body: 'neptune', role: 'albedo', remote: '2k_neptune.jpg', local: 'neptune.jpg' },
  { body: 'moon', role: 'albedo', remote: '2k_moon.jpg', local: 'moon.jpg' },
  { body: 'sun', role: 'sun', remote: '2k_sun.jpg', local: 'sun.jpg' },
];

const MIN_BYTES = 8 * 1024;

async function isValidImage(file) {
  try {
    const info = await stat(file);
    if (info.size < MIN_BYTES) return false;
    const head = (await readFile(file)).subarray(0, 4);
    const jpeg = head[0] === 0xff && head[1] === 0xd8;
    const png = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
    return jpeg || png;
  } catch {
    return false;
  }
}

async function download(entry) {
  const target = path.join(outDir, entry.local);
  if (!force && (await isValidImage(target))) {
    return { ...entry, bytes: (await stat(target)).size, cached: true };
  }
  const url = BASE + entry.remote;
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'orbital-atlas/1.0 (texture sync)' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length < MIN_BYTES) throw new Error(`suspiciously small (${buffer.length} B)`);
      await writeFile(target, buffer);
      return { ...entry, bytes: buffer.length, cached: false };
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  throw new Error(`${entry.body}/${entry.role}: ${lastError?.message}`);
}

await mkdir(outDir, { recursive: true });
console.log('Orbital Atlas — planetary surface maps');
console.log(`  source : ${BASE}`);
console.log(`  target : ${outDir}\n`);

const results = [];
for (const entry of SOURCES) {
  const result = await download(entry);
  results.push(result);
  console.log(
    `  ${result.body.padEnd(8)} ${result.role.padEnd(7)} ${result.local.padEnd(18)} ` +
      `${(result.bytes / 1024).toFixed(0).padStart(5)} KiB${result.cached ? '  (cached)' : ''}`
  );
}

const maps = {};
for (const r of results) {
  maps[r.body] ??= {};
  maps[r.body][r.role] = `textures/${r.local}`;
}

const manifest = {
  generatedAt: new Date().toISOString(),
  source: 'Solar System Scope textures (CC BY 4.0) — https://www.solarsystemscope.com/textures/',
  attribution: 'Based on NASA elevation and imagery data. Licensed CC BY 4.0 by Solar System Scope.',
  projection: 'equirectangular, 2K (2048×1024)',
  maps,
};
await writeFile(manifestFile, JSON.stringify(manifest, null, 2) + '\n');

const totalBytes = results.reduce((sum, r) => sum + r.bytes, 0);
console.log(`\n  ${results.length} maps, ${(totalBytes / 1024 / 1024).toFixed(2)} MiB total`);
console.log(`  manifest: ${path.relative(rootDir, manifestFile)}`);

#!/usr/bin/env node
/**
 * Accuracy check for the synced ephemeris bundle.
 *
 * For every catalog body it queries Horizons VECTORS at
 *   - one random epoch *inside* the sampled window  → verifies Hermite interpolation
 *   - one epoch *outside* the window                → quantifies the Kepler fallback error
 * and reports the position error in kilometres against the runtime interpolation code
 * (src/astro/hermite.ts and src/astro/kepler.ts).
 *
 *   node scripts/validate-ephemeris.mjs [--limit=31] [--seed=7]
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseVectors, vectorsParams, horizonsUrl } from '../server/horizons.mjs';
import { sampleState, tableCovers } from '../src/astro/hermite.ts';
import { elementsToState } from '../src/astro/kepler.ts';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  })
);

const AU_KM = 149_597_870.7;
const catalog = JSON.parse(await readFile(path.join(rootDir, 'shared', 'catalog.json'), 'utf8'));
const bundle = JSON.parse(await readFile(path.join(rootDir, 'public', 'data', 'ephemeris.json'), 'utf8'));

// Deterministic PRNG so runs are reproducible.
let seed = Number(args.seed ?? 7);
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};

/** Fetch one Horizons state at a single epoch (10 s window, 1-day step). */
async function horizonsState(body, jd) {
  const params = vectorsParams({ target: body.horizonsId, center: body.center, jd0: jd, stepMinutes: 1440, count: 1 });
  const res = await fetch(horizonsUrl(params));
  const json = await res.json();
  const text = json.result ?? '';
  if (!text.includes('$$SOE')) throw new Error(`Horizons error for ${body.id}: ${text.slice(0, 160)}`);
  const [record] = parseVectors(text);
  return record;
}

const fmt = (x) => (Number.isFinite(x) ? x.toFixed(x < 10 ? 3 : 1).padStart(10) : '       n/a');

const bodies = catalog.bodies.slice(0, Number(args.limit ?? catalog.bodies.length));
const rows = [];
let worstHermite = { km: 0, id: '' };
let worstKepler = { km: 0, id: '' };

console.log(`Validating ${bodies.length} bodies against live Horizons VECTORS states…\n`);
console.log(`  ${'body'.padEnd(10)} ${'hermite km'.padStart(11)} ${'kepler km'.padStart(11)}  window`);

for (const body of bodies) {
  const entry = bundle.bodies[body.id];
  if (!entry) {
    console.log(`${body.id.padEnd(10)} MISSING from bundle`);
    continue;
  }
  const { samples, elements } = entry;
  const spanStart = samples.jd0;
  const spanEnd = samples.jd0 + samples.dt * (samples.count - 1);

  // Inside window: random epoch strictly inside so both bracketing samples exist.
  const jdInside = spanStart + samples.dt * (1 + rand() * Math.max(1, samples.count - 3));
  // Outside window: 45 days past the end.
  const jdOutside = spanEnd + 45;
  const round = (jd) => Math.round(jd * 1e4) / 1e4;

  const [truthInside, truthOutside] = await Promise.all([
    horizonsState(body, round(jdInside)),
    horizonsState(body, round(jdOutside)),
  ]);

  const hermiteState = tableCovers(samples, truthInside.jd)
    ? sampleState(samples, truthInside.jd)
    : elementsToState(elements, truthInside.jd);
  const keplerState = elementsToState(elements, truthOutside.jd);

  const err = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * AU_KM;
  const hermiteErr = err(hermiteState.pos, truthInside.pos);
  const keplerErr = err(keplerState.pos, truthOutside.pos);

  if (hermiteErr > worstHermite.km) worstHermite = { km: hermiteErr, id: body.id };
  if (keplerErr > worstKepler.km) worstKepler = { km: keplerErr, id: body.id };
  rows.push({ id: body.id, hermiteErr, keplerErr });

  console.log(
    `  ${body.id.padEnd(10)} ${fmt(hermiteErr)} ${fmt(keplerErr)}  ` + `${samples.count} states @ ${samples.dt.toFixed(4)} d`
  );
}

console.log(`\nWorst Hermite error (Horizons window)   : ${worstHermite.km.toFixed(3)} km (${worstHermite.id})`);
console.log(`Worst Kepler fallback error (+45 days)  : ${worstKepler.km.toFixed(1)} km (${worstKepler.id})`);

const planets = rows.filter((r) => bundle.bodies[r.id].kind !== 'moon');
const worstPlanet = Math.max(...planets.map((r) => r.hermiteErr));
console.log(`Worst Hermite error, planets/Sun/Pluto  : ${worstPlanet.toFixed(3)} km`);

const failed = rows.filter((r) => r.hermiteErr > 250);
if (failed.length) {
  console.error(`\nFAIL: ${failed.length} bodies exceed the 250 km Hermite tolerance: ${failed.map((f) => f.id).join(', ')}`);
  process.exit(1);
}
console.log('\nOK — every Hermite-interpolated state is within 250 km of Horizons.');

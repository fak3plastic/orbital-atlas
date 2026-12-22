/**
 * Builds the Orbital Atlas ephemeris bundle from NASA/JPL Horizons.
 *
 * Per body the bundle stores:
 *   - `elements` : osculating Keplerian elements from a Horizons ELEMENTS request
 *                  (used for Keplerian fallback propagation outside the sampled window)
 *   - `samples`  : uniform-step state table (position + velocity, AU & AU/day) from a
 *                  Horizons VECTORS request, interpolated at runtime with cubic Hermite
 *
 * Sampling plan:
 *   planets/Sun/Pluto : 520 day window, 2 day step (261 states)
 *   moons             : dt = period / 10, window = ±clamp(12·period, 5, 30) days
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fitMeanElements } from './elements.mjs';
import { fetchElements, fetchVectors } from './horizons.mjs';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, digits) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

/**
 * Sampling plan for one body: half-width of the state table (days) and the step size
 * in whole minutes (Horizons only accepts integer step sizes).
 */
export function samplingPlan(body, periodDays) {
  if (body.kind === 'moon') {
    const period = periodDays || 1;
    const stepMinutes = clamp(Math.round((period * 1440) / 10), 1, 1440);
    return { stepMinutes, half: clamp(12 * period, 5, 30) };
  }
  return { stepMinutes: 2880, half: 260 };
}

export async function loadCatalog(rootDir) {
  return JSON.parse(await readFile(path.join(rootDir, 'shared', 'catalog.json'), 'utf8'));
}

/** Run async jobs with bounded concurrency, preserving order. */
async function pool(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * Fetch Horizons data for every catalog body and assemble the bundle.
 * @param {{rootDir: string, cacheDir: string, nowJd: number, concurrency?: number, log?: Function}} opts
 */
export async function buildBundle({ rootDir, cacheDir, nowJd, concurrency = 3, log = () => {} }) {
  const catalog = await loadCatalog(rootDir);
  const t0 = Date.now();
  let done = 0;
  let networkCalls = 0;

  const bodies = await pool(catalog.bodies, concurrency, async (body) => {
    const epochJd = Math.round(nowJd * 2) / 2; // snap to 00:00 / 12:00 TDB
    const { elements, cached: elCached } = await fetchElements(
      { target: body.horizonsId, center: body.center, jd: epochJd },
      { cacheDir, log }
    );
    if (!elCached) networkCalls++;

    const plan = samplingPlan(body, elements.periodDays);
    const jd0 = Math.round((epochJd - plan.half) * 2) / 2;
    const count = Math.round((2 * plan.half) / (plan.stepMinutes / 1440)) + 1;
    const { records, cached: vecCached } = await fetchVectors(
      { target: body.horizonsId, center: body.center, jd0, stepMinutes: plan.stepMinutes, count },
      { cacheDir, log }
    );
    if (!vecCached) networkCalls++;

    if (records.length !== count) {
      throw new Error(`${body.id}: expected ${count} VECTORS records, received ${records.length}`);
    }
    const dt = (records[records.length - 1].jd - records[0].jd) / (records.length - 1);
    const values = [];
    for (const rec of records) {
      values.push(round(rec.pos[0], 8), round(rec.pos[1], 8), round(rec.pos[2], 8));
      values.push(round(rec.vel[0], 10), round(rec.vel[1], 10), round(rec.vel[2], 10));
    }

    // Osculating elements drift with the epoch; fit mean elements to the state table so the
    // runtime Keplerian fallback stays aligned with the real mean motion.
    const mean = fitMeanElements(records, elements.gm, { epochJd, periodDays: elements.periodDays });
    const fallback = mean ?? { ...elements, fit: null };

    done++;
    log(
      `  [${String(done).padStart(2)}/${catalog.bodies.length}] ${body.name.padEnd(10)} ` +
        `${String(records.length).padStart(4)} states  dt=${dt.toFixed(4)} d  ` +
        `${records[0].jd.toFixed(1)} → ${records[records.length - 1].jd.toFixed(1)}` +
        `${elCached && vecCached ? '  (raw cache)' : ''}`
    );

    return [
      body.id,
      {
        kind: body.kind,
        parent: body.parent,
        frame: body.center === 'ssb' ? 'ssb' : 'parent',
        horizonsId: body.horizonsId,
        gm: elements.gm,
        elements: {
          epochJd: fallback.epochJd,
          a: fallback.a,
          e: fallback.e,
          i: fallback.i,
          om: fallback.om,
          w: fallback.w,
          ma: fallback.ma,
          gm: elements.gm,
          periodDays: fallback.periodDays,
          ...(mean ? { nRate: mean.nRate, wDot: mean.wDot, omDot: mean.omDot } : {}),
        },
        osculating: {
          epochJd: elements.epochJd,
          a: elements.a,
          e: elements.e,
          i: elements.i,
          om: elements.om,
          w: elements.w,
          ma: elements.ma,
          periodDays: elements.periodDays,
        },
        meanFit: fallback.fit ?? null,
        samples: {
          jd0: records[0].jd,
          dt: round(dt, 8),
          count: records.length,
          values,
        },
      },
    ];
  });

  const bodyMap = Object.fromEntries(bodies);
  const span = (b) => [b.samples.jd0, b.samples.jd0 + b.samples.dt * (b.samples.count - 1)];
  const wide = Object.values(bodyMap).filter((b) => b.kind !== 'moon').map(span);
  const narrow = Object.values(bodyMap).filter((b) => b.kind === 'moon').map(span);

  const bundle = {
    meta: {
      version: 1,
      generatedAt: new Date().toISOString(),
      generatedAtJd: round(nowJd, 6),
      source: 'NASA/JPL Horizons API (DE441) — VECTORS + ELEMENTS',
      frame: catalog.frame,
      units: catalog.units,
      center: 'Heliocentric (Sun body centre) for planets and Pluto; parent body centre for moons; Solar System Barycenter for the Sun',
      windowStartJd: round(Math.min(...wide.map((w) => w[0])), 6),
      windowEndJd: round(Math.max(...wide.map((w) => w[1])), 6),
      moonWindowStartJd: round(Math.min(...narrow.map((w) => w[0])), 6),
      moonWindowEndJd: round(Math.max(...narrow.map((w) => w[1])), 6),
      bodyCount: Object.keys(bodyMap).length,
      sampleCount: Object.values(bodyMap).reduce((n, b) => n + b.samples.count, 0),
    },
    bodies: bodyMap,
  };

  log(`Sync complete in ${((Date.now() - t0) / 1000).toFixed(1)} s (${networkCalls} live Horizons requests)`);
  return bundle;
}

/**
 * Write `src/data/elements-fallback.json`: just the osculating elements of every body,
 * bundled into the JS build so the app can still run (Kepler-only) with no network at all.
 */
export async function writeFallbackElements(rootDir, bundle) {
  const bodies = {};
  for (const [id, body] of Object.entries(bundle.bodies)) {
    bodies[id] = { kind: body.kind, parent: body.parent, frame: body.frame, elements: body.elements };
  }
  const file = path.join(rootDir, 'src', 'data', 'elements-fallback.json');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ generatedAt: bundle.meta.generatedAt, bodies }, null, 0));
  return file;
}

/** Persist the bundle to the cache directory and to the static `public/data` snapshot. */
export async function writeBundle(rootDir, cacheDir, bundle) {
  const json = JSON.stringify(bundle);
  const targets = [path.join(cacheDir, 'ephemeris.json'), path.join(rootDir, 'public', 'data', 'ephemeris.json')];
  for (const file of targets) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, json);
  }
  return { bytes: json.length, targets };
}

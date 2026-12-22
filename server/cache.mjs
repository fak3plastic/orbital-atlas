/**
 * Backend cache for the ephemeris bundle.
 *
 * The bundle lives in two places:
 *   cache/ephemeris.json          – authoritative cache owned by the backend
 *   public/data/ephemeris.json    – build-time snapshot shipped with the static app
 *
 * `ensureBundle()` returns a fresh bundle, refreshing from JPL Horizons when the cache is
 * older than the TTL (default 24 h). If Horizons is unreachable the last good bundle is
 * served and flagged `stale` — the client can still propagate Keplerian orbits from the
 * bundled osculating elements for any epoch.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildBundle, writeBundle } from './ephemeris.mjs';

const TDB_MINUS_UTC_DAYS = 69.184 / 86400;

export const DEFAULT_TTL_MS = Number(process.env.EPHEMERIS_TTL_HOURS ?? 24) * 3600 * 1000;

/** Julian Date (TDB) for a Unix epoch in milliseconds. */
export function julianDateTdb(ms) {
  return ms / 86400000 + 2440587.5 + TDB_MINUS_UTC_DAYS;
}

export function cachePaths(rootDir) {
  const cacheDir = path.join(rootDir, 'cache');
  return {
    cacheDir,
    cacheFile: path.join(cacheDir, 'ephemeris.json'),
    staticFile: path.join(rootDir, 'public', 'data', 'ephemeris.json'),
  };
}

/** Read the newest available bundle (backend cache first, then static snapshot). */
export async function readBundle(rootDir) {
  const { cacheFile, staticFile } = cachePaths(rootDir);
  for (const file of [cacheFile, staticFile]) {
    try {
      const bundle = JSON.parse(await readFile(file, 'utf8'));
      if (bundle?.meta && bundle?.bodies) return bundle;
    } catch {
      /* try the next location */
    }
  }
  return null;
}

export function bundleAgeMs(bundle) {
  if (!bundle?.meta?.generatedAt) return Infinity;
  return Math.max(0, Date.now() - new Date(bundle.meta.generatedAt).getTime());
}

export function bundleEtag(bundle) {
  return `"${createHash('sha1').update(`${bundle.meta.generatedAt}:${bundle.meta.sampleCount}`).digest('hex').slice(0, 16)}"`;
}

const inflight = new Map();

/**
 * Guarantee a usable bundle, refreshing from Horizons when stale or `force`d.
 * @param {{rootDir: string, ttlMs?: number, force?: boolean, log?: Function, now?: number}} opts
 */
export function ensureBundle({ rootDir, ttlMs = DEFAULT_TTL_MS, force = false, log = () => {}, now = Date.now() }) {
  const key = `${rootDir}:${force}`;
  if (inflight.has(key)) return inflight.get(key);
  const task = doEnsure({ rootDir, ttlMs, force, log, now }).finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
}

async function doEnsure({ rootDir, ttlMs, force, log, now }) {
  const { cacheDir } = cachePaths(rootDir);
  const current = await readBundle(rootDir);
  const ageMs = bundleAgeMs(current);
  const fresh = !!current && ageMs < ttlMs;

  if (fresh && !force) return { bundle: current, refreshed: false, stale: false, ageMs };

  if (process.env.EPHEMERIS_AUTO_SYNC === '0') {
    if (current) return { bundle: current, refreshed: false, stale: true, ageMs, error: 'auto sync disabled' };
    throw new Error('No ephemeris bundle available and EPHEMERIS_AUTO_SYNC=0');
  }

  try {
    const bundle = await buildBundle({ rootDir, cacheDir, nowJd: julianDateTdb(now), log });
    await writeBundle(rootDir, cacheDir, bundle);
    await saveBundle(rootDir, bundle); // atomic rewrite of cache/ephemeris.json
    return { bundle, refreshed: true, stale: false, ageMs: 0 };
  } catch (err) {
    if (current) {
      log(`Horizons refresh failed (${err.message}); serving cached bundle`);
      return { bundle: current, refreshed: false, stale: true, ageMs, error: err.message };
    }
    throw err;
  }
}

/** Write a bundle atomically (used by the sync CLI). */
export async function saveBundle(rootDir, bundle) {
  const { cacheFile, cacheDir } = cachePaths(rootDir);
  await mkdir(cacheDir, { recursive: true });
  const tmp = `${cacheFile}.tmp`;
  await writeFile(tmp, JSON.stringify(bundle));
  await rename(tmp, cacheFile);
}

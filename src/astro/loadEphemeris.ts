/**
 * Ephemeris loading strategy (best → worst):
 *
 *   1. `GET /api/ephemeris`           backend cache (Vite dev middleware or `npm run serve`)
 *   2. `GET data/ephemeris.json`      static snapshot written by `npm run sync:horizons`
 *   3. bundled elements-fallback.json Kepler-only propagation from Horizons ELEMENTS
 *
 * The chosen origin is surfaced in the UI so it is always clear where positions come from.
 */
import fallbackJson from '../data/elements-fallback.json';
import { Ephemeris, keplerOnlyBundle, type FallbackElementsFile } from './ephemeris';
import { isEphemerisBundle, type EphemerisBundle } from './types';

export type EphemerisOrigin = 'backend-cache' | 'static-snapshot' | 'kepler-fallback';

export interface EphemerisLoadResult {
  ephemeris: Ephemeris;
  bundle: EphemerisBundle;
  origin: EphemerisOrigin;
  /** Wall-clock duration of the load, milliseconds. */
  loadMs: number;
  warnings: string[];
}

async function fetchJson(url: string, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Load the best available ephemeris. Never rejects: if every network source fails the
 * bundled Keplerian elements are used.
 */
export async function loadEphemeris(): Promise<EphemerisLoadResult> {
  const started = performance.now();
  const warnings: string[] = [];

  try {
    const apiPayload = await fetchJson('/api/ephemeris', 4000);
    if (isEphemerisBundle(apiPayload)) {
      return finish(apiPayload, 'backend-cache', started, warnings);
    }
    warnings.push('Backend cache returned an unexpected payload');
  } catch (err) {
    warnings.push(`Backend cache unavailable (${(err as Error).message})`);
  }

  try {
    const staticPayload = await fetchJson(`${import.meta.env.BASE_URL}data/ephemeris.json`, 12000);
    if (isEphemerisBundle(staticPayload)) {
      return finish(staticPayload, 'static-snapshot', started, warnings);
    }
    warnings.push('Static snapshot returned an unexpected payload');
  } catch (err) {
    warnings.push(`Static snapshot unavailable (${(err as Error).message})`);
  }

  const fallback = keplerOnlyBundle(fallbackJson as unknown as FallbackElementsFile);
  warnings.push('Using bundled Horizons elements — positions are Keplerian-propagated');
  return finish(fallback, 'kepler-fallback', started, warnings);
}

function finish(
  bundle: EphemerisBundle,
  origin: EphemerisOrigin,
  started: number,
  warnings: string[]
): EphemerisLoadResult {
  return {
    ephemeris: new Ephemeris(bundle),
    bundle,
    origin,
    loadMs: performance.now() - started,
    warnings,
  };
}

export const ORIGIN_LABEL: Record<EphemerisOrigin, string> = {
  'backend-cache': 'Backend cache · JPL Horizons',
  'static-snapshot': 'Static snapshot · JPL Horizons',
  'kepler-fallback': 'Keplerian fallback · Horizons elements',
};

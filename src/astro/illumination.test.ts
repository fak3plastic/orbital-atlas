import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BODIES } from './catalog';
import { Ephemeris } from './ephemeris';
import { eclipticToScene, primeMeridianScene, subsolarPoint } from './orientation';
import { julianDateTdb } from './time';
import type { EphemerisBundle } from './types';

/**
 * Validates the body-fixed orientation model against the real world: the sub-solar point
 * (where the Sun is overhead) must follow UTC — longitude ≈ 15°·(12 − UTC hours) plus the
 * equation of time, and latitude equal to the solar declination.
 */
const bundle: EphemerisBundle = JSON.parse(
  readFileSync(path.resolve(process.cwd(), 'public/data/ephemeris.json'), 'utf8')
);
const ephemeris = new Ephemeris(bundle);

const earth = BODIES.earth;
const HOUR_MS = 3_600_000;

function subsolarAt(iso: string) {
  const jd = julianDateTdb(Date.parse(iso));
  const helio = ephemeris.relativeState('earth', jd).pos; // ecliptic → scene frame
  return subsolarPoint(eclipticToScene(helio), earth.pole!, earth.w!, jd);
}

/** Smallest signed difference between two angles in degrees. */
function angleDiff(a: number, b: number): number {
  return ((((a - b) % 360) + 540) % 360) - 180;
}

describe('Earth illumination follows UTC', () => {
  it('has the Sun overhead near Greenwich at 12:00 UTC (equation of time only)', () => {
    for (const iso of ['2026-03-20T12:00:00Z', '2026-06-21T12:00:00Z', '2026-09-22T12:00:00Z', '2026-12-21T12:00:00Z']) {
      const { lonDeg } = subsolarAt(iso);
      expect(Math.abs(lonDeg), `${iso}: subsolar longitude ${lonDeg.toFixed(2)}°`).toBeLessThan(4);
    }
  });

  it('puts local noon at the antimeridian at 00:00 UTC', () => {
    for (const iso of ['2026-03-20T00:00:00Z', '2026-06-21T00:00:00Z', '2026-09-22T00:00:00Z']) {
      const { lonDeg } = subsolarAt(iso);
      expect(Math.abs(angleDiff(lonDeg, 180)), `${iso}: ${lonDeg.toFixed(2)}°`).toBeLessThan(4);
    }
  });

  it('moves the sub-solar longitude by 15° per hour of UTC', () => {
    const base = Date.parse('2026-09-22T00:00:00Z');
    let previous = subsolarAt(new Date(base).toISOString()).lonDeg;
    for (let h = 1; h <= 12; h++) {
      const current = subsolarAt(new Date(base + h * HOUR_MS).toISOString()).lonDeg;
      // the sun moves west, so longitude decreases by ~15° per hour (plus the EoT drift)
      expect(angleDiff(previous, current), `hour ${h}`).toBeCloseTo(15, 0);
      previous = current;
    }
  });

  it('reproduces the solar declination at the solstices and equinoxes', () => {
    expect(subsolarAt('2026-06-21T12:00:00Z').latDeg).toBeCloseTo(23.44, 1);
    expect(subsolarAt('2026-12-21T12:00:00Z').latDeg).toBeCloseTo(-23.44, 1);
    expect(Math.abs(subsolarAt('2026-03-20T12:00:00Z').latDeg)).toBeLessThan(1.5);
    expect(Math.abs(subsolarAt('2026-09-22T12:00:00Z').latDeg)).toBeLessThan(1.5);
  });

  it('returns to the same longitude ~4 minutes earlier each successive day (sidereal drift)', () => {
    const jd = julianDateTdb(Date.parse('2026-06-21T12:00:00Z'));
    const meridian = (t: number) => primeMeridianScene(earth.pole!, earth.w!, t);
    const a = meridian(jd);
    const b = meridian(jd + 1);
    const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const turned = (Math.acos(Math.min(1, Math.max(-1, dot))) * 180) / Math.PI;
    expect(turned).toBeCloseTo(360.9856235 - 360, 2); // one sidereal day = 360.9856° in 24 h
  });
});

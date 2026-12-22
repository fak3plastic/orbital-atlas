import { describe, expect, it } from 'vitest';
import {
  eclipticCoords,
  elementsToState,
  meanMotion,
  orbitEllipse,
  solveKepler,
  type OsculatingElements,
} from './kepler';

/** Earth-like circular orbit in the ecliptic plane. */
const circular: OsculatingElements = {
  epochJd: 2460000.5,
  a: 1,
  e: 0,
  i: 0,
  om: 0,
  w: 0,
  ma: 0,
  gm: 2.959122082855911e-4,
  periodDays: 365.256,
};

describe('solveKepler', () => {
  it('satisfies M = E − e·sin E for a wide range of eccentricities and anomalies', () => {
    for (const e of [0, 0.01, 0.2, 0.5, 0.9, 0.99]) {
      for (let k = 0; k < 24; k++) {
        const M = (k / 24) * Math.PI * 2 - Math.PI;
        const wrapped = ((M % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        const E = solveKepler(M, e);
        const residual = E - e * Math.sin(E) - wrapped;
        expect(Math.abs(residual)).toBeLessThan(1e-10);
      }
    }
  });

  it('returns the mean anomaly unchanged for circular orbits', () => {
    expect(solveKepler(1.2345, 0)).toBeCloseTo(1.2345, 12);
  });

  it('handles negative and >2π anomalies', () => {
    const e = 0.3;
    const E1 = solveKepler(-0.7, e);
    const E2 = solveKepler(-0.7 + Math.PI * 4, e);
    expect(E1).toBeCloseTo(E2, 10);
  });

  it('rejects non-elliptic orbits', () => {
    expect(() => solveKepler(0.5, 1)).toThrow(/elliptic/);
  });
});

describe('elementsToState', () => {
  it('places a circular orbit at radius a and the expected longitude', () => {
    const quarter = circular.epochJd + (2 * Math.PI) / meanMotion(circular) / 4;
    const { pos } = elementsToState(circular, quarter);
    expect(Math.hypot(pos[0], pos[1], pos[2])).toBeCloseTo(1, 9);
    expect(Math.atan2(pos[1], pos[0]) * (180 / Math.PI)).toBeCloseTo(90, 6);
  });

  it('gives circular orbital speed v = √(gm/a)', () => {
    const { vel } = elementsToState(circular, circular.epochJd + 33.3);
    const expected = Math.sqrt(circular.gm / circular.a) * 149597870.7 / 86400;
    expect(Math.hypot(vel[0], vel[1], vel[2]) * 149597870.7 / 86400).toBeCloseTo(expected, 6);
  });

  it('starts at periapsis when the mean anomaly is zero', () => {
    const elliptical: OsculatingElements = { ...circular, e: 0.4, ma: 0 };
    const { pos } = elementsToState(elliptical, elliptical.epochJd);
    expect(Math.hypot(pos[0], pos[1], pos[2])).toBeCloseTo(elliptical.a * (1 - elliptical.e), 10);
    expect(pos[2]).toBeCloseTo(0, 12);
  });

  it('conserves energy: speed matches vis-viva at every phase', () => {
    const elliptical: OsculatingElements = { ...circular, e: 0.25, i: 12, om: 40, w: 70, ma: 20 };
    const AU = 149597870.7;
    for (let d = 0; d < 400; d += 17) {
      const { pos, vel } = elementsToState(elliptical, elliptical.epochJd + d);
      const r = Math.hypot(pos[0], pos[1], pos[2]);
      const v = Math.hypot(vel[0], vel[1], vel[2]);
      const visViva = Math.sqrt(elliptical.gm * (2 / r - 1 / elliptical.a)) * AU;
      expect(v * AU).toBeCloseTo(visViva, 6);
    }
  });

  it('honours the inclination: a polar orbit leaves the ecliptic', () => {
    const polar: OsculatingElements = { ...circular, i: 90 };
    const { pos } = elementsToState(polar, polar.epochJd + polar.periodDays / 4);
    expect(Math.abs(pos[2])).toBeCloseTo(1, 6);
  });

  it('tracks secular apsidal precession when rates are present', () => {
    const precessing: OsculatingElements = {
      ...circular,
      e: 0.2,
      ma: 0,
      nRate: 360 / 100,
      wDot: 0.5,
      epochJd: 0,
    };
    // The body next reaches periapsis when M = 0 again: t = 360 / (n − ϖ̇).
    const tPeri = 360 / (precessing.nRate! - precessing.wDot!);
    const { pos } = elementsToState(precessing, tPeri);
    expect(Math.hypot(pos[0], pos[1], pos[2])).toBeCloseTo(precessing.a * (1 - precessing.e), 8);
    // Periapsis itself has drifted east by ϖ̇·t = 58.06°
    const lon = (Math.atan2(pos[1], pos[0]) * 180) / Math.PI;
    expect(lon).toBeCloseTo(precessing.wDot! * tPeri, 4);
  });

  it('reports ecliptic longitude, latitude and distance', () => {
    const { lon, lat, distance } = eclipticCoords([0, 1, 0]);
    expect(lon).toBeCloseTo(90, 10);
    expect(lat).toBeCloseTo(0, 10);
    expect(distance).toBeCloseTo(1, 12);
  });
});

describe('orbitEllipse', () => {
  it('closes the orbit and matches the propagated position on the path', () => {
    const el: OsculatingElements = { ...circular, e: 0.3, i: 5, om: 30, w: 60 };
    const points = orbitEllipse(el, 128);
    expect(points).toHaveLength(128);
    const state = elementsToState(el, el.epochJd);
    const r = Math.hypot(...points[0]);
    expect(r).toBeCloseTo(el.a * (1 - el.e), 10); // starts at periapsis
    const propagated = Math.hypot(...state.pos);
    expect(propagated).toBeCloseTo(r, 10);
  });

  it('returns an empty path for non-elliptic elements', () => {
    expect(orbitEllipse({ ...circular, e: 1.2 })).toHaveLength(0);
  });
});

describe('meanMotion', () => {
  it('derives n from GM when available and from the period otherwise', () => {
    expect(meanMotion(circular)).toBeCloseTo((2 * Math.PI) / 365.256, 6);
    expect(meanMotion({ ...circular, gm: 0 })).toBeCloseTo((2 * Math.PI) / 365.256, 12);
  });
});

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AU_KM, BODY_LIST, BODIES, MOONS, MOONS_BY_PARENT, PLANETS, SOLAR_SYSTEM } from './catalog';
import { Ephemeris, keplerOnlyBundle } from './ephemeris';
import { julianDateTdb } from './time';
import { isEphemerisBundle, type EphemerisBundle } from './types';

const bundlePath = path.resolve(process.cwd(), 'public/data/ephemeris.json');
const bundle: EphemerisBundle = JSON.parse(readFileSync(bundlePath, 'utf8'));
const ephem = new Ephemeris(bundle);

/** The instant the bundle was generated (12:00 TDB inside the sampled windows). */
const epochMs = Date.parse(bundle.meta.generatedAt);
const epochJd = julianDateTdb(epochMs);

describe('catalog', () => {
  it('has unique ids and resolvable parents', () => {
    const ids = BODY_LIST.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const body of BODY_LIST) {
      if (body.kind === 'star') expect(body.parent).toBeNull();
      else expect(BODIES[body.parent ?? '']).toBeDefined();
    }
    expect(SOLAR_SYSTEM.length).toBe(10);
    expect(PLANETS.length).toBe(8);
    expect(MOONS.length).toBe(21);
    expect(MOONS_BY_PARENT.jupiter.map((m) => m.id)).toEqual(['io', 'europa', 'ganymede', 'callisto']);
  });

  it('requests heliocentric vectors for planets and parent-centred vectors for moons', () => {
    for (const planet of PLANETS) expect(planet.center).toBe('10');
    for (const moon of MOONS) expect(moon.center).toBe(BODIES[moon.parent ?? ''].horizonsId);
    expect(BODIES.sun.center).toBe('ssb');
  });
});

describe('ephemeris bundle', () => {
  it('is a valid bundle covering every catalog body', () => {
    expect(isEphemerisBundle(bundle)).toBe(true);
    expect(ephem.missingBodies()).toEqual([]);
    expect(bundle.meta.bodyCount).toBe(BODY_LIST.length);
    expect(bundle.meta.sampleCount).toBeGreaterThan(3000);
  });

  it('stores physically sane mean elements', () => {
    const earth = ephem.elements('earth');
    expect(earth.a).toBeGreaterThan(0.98);
    expect(earth.a).toBeLessThan(1.02);
    expect(earth.e).toBeLessThan(0.03);
    expect(earth.periodDays).toBeGreaterThan(360);
    expect(earth.periodDays).toBeLessThan(370);
    // Mercury must not be confused with its 90-day osculating period
    expect(bundle.bodies.mercury.elements.periodDays).toBeCloseTo(87.97, 1);
    // The Moon orbits Earth at ~384,400 km
    expect(bundle.bodies.moon.elements.a * AU_KM).toBeGreaterThan(350000);
    expect(bundle.bodies.moon.elements.a * AU_KM).toBeLessThan(410000);
    // Io orbits Jupiter inside Callisto, and Uranus' moons are tipped ~98°
    expect(bundle.bodies.io.elements.a).toBeLessThan(bundle.bodies.callisto.elements.a);
    expect(bundle.bodies.titania.elements.i).toBeGreaterThan(90);
  });

  it('reports Horizons as the source inside the window and Kepler outside it', () => {
    expect(ephem.covers('earth', epochJd)).toBe(true);
    expect(ephem.relativeState('earth', epochJd).source).toBe('horizons');
    expect(ephem.relativeState('earth', epochJd + 500).source).toBe('kepler');
    // Moons fall back much sooner because their state tables are fine-grained (±21 d for Io)
    expect(ephem.relativeState('io', epochJd + 15).source).toBe('horizons');
    expect(ephem.relativeState('io', epochJd + 60).source).toBe('kepler');
  });

  it('places Earth and the Moon at their known distances from the Sun and each other', () => {
    const rEarth = ephem.distanceFromSunAu('earth', epochJd);
    expect(rEarth).toBeGreaterThan(0.98);
    expect(rEarth).toBeLessThan(1.02);

    const rMoon = ephem.distanceAu('moon', 'earth', epochJd) * AU_KM;
    expect(rMoon).toBeGreaterThan(356000);
    expect(rMoon).toBeLessThan(407000);
  });

  it('matches known orbital speeds', () => {
    const earthSpeed = ephem.speedKmPerSecond('earth', epochJd);
    expect(earthSpeed).toBeGreaterThan(29.2);
    expect(earthSpeed).toBeLessThan(30.4);
    const mercurySpeed = ephem.speedKmPerSecond('mercury', epochJd);
    expect(mercurySpeed).toBeGreaterThan(38);
    expect(mercurySpeed).toBeLessThan(60);
    const ioSpeed = ephem.speedKmPerSecond('io', epochJd);
    expect(ioSpeed).toBeGreaterThan(16);
    expect(ioSpeed).toBeLessThan(18.5);
  });

  it('keeps the outer planets in the right order and Pluto in resonance space', () => {
    const order = ['mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune'].map((id) =>
      ephem.distanceFromSunAu(id, epochJd)
    );
    for (let i = 1; i < order.length; i++) expect(order[i]).toBeGreaterThan(order[i - 1]);
    expect(order[0]).toBeGreaterThan(0.3);
    expect(order[7]).toBeLessThan(31);
    const pluto = ephem.distanceFromSunAu('pluto', epochJd);
    expect(pluto).toBeGreaterThan(29);
    expect(pluto).toBeLessThan(50);
  });

  it('hands over from the Horizons table to Kepler without a positional jump', () => {
    const handover = ephem.sampleRange('mars')![1];
    const inside = ephem.relativeState('mars', handover - 0.001);
    const outside = ephem.relativeState('mars', handover + 0.001);
    expect(inside.source).toBe('horizons');
    expect(outside.source).toBe('kepler');

    // One step of ~86 s of Mars motion, plus the small Kepler-vs-Horizons offset.
    const gapAu = Math.hypot(
      outside.pos[0] - inside.pos[0],
      outside.pos[1] - inside.pos[1],
      outside.pos[2] - inside.pos[2]
    );
    expect(gapAu).toBeLessThan(0.001);

    // The fallback tracks Mars to better than 0.0005 AU (≈75,000 km) at the boundary:
    const fallbackOffset = ephem.relativeState('mars', handover + 0.5);
    const tableEnd = ephem.relativeState('mars', handover - 0.5);
    const expectedAu = Math.hypot(
      tableEnd.vel[0] * 1,
      tableEnd.vel[1] * 1,
      tableEnd.vel[2] * 1
    );
    const actualAu = Math.hypot(
      fallbackOffset.pos[0] - tableEnd.pos[0],
      fallbackOffset.pos[1] - tableEnd.pos[1],
      fallbackOffset.pos[2] - tableEnd.pos[2]
    );
    expect(Math.abs(actualAu - expectedAu)).toBeLessThan(0.0005);

    // Stepping in 2-day increments across the boundary stays smooth (< 1% speed change).
    const step = (jd: number) => {
      const a = ephem.relativeState('mars', jd - 0.25);
      const b = ephem.relativeState('mars', jd + 0.25);
      return Math.hypot(b.pos[0] - a.pos[0], b.pos[1] - a.pos[1], b.pos[2] - a.pos[2]);
    };
    expect(Math.abs(step(handover) - step(handover - 2)) / step(handover - 2)).toBeLessThan(0.05);
  });

  it('agrees with hourly stepping over a month (no phase jumps)', () => {
    let prev = ephem.relativeState('earth', epochJd).pos;
    let maxStepAu = 0;
    for (let h = 1; h <= 24 * 30; h++) {
      const cur = ephem.relativeState('earth', epochJd + h / 24).pos;
      maxStepAu = Math.max(maxStepAu, Math.hypot(cur[0] - prev[0], cur[1] - prev[1], cur[2] - prev[2]));
      prev = cur;
    }
    // Earth covers ~0.017 AU per day → ~0.0007 AU per hour
    expect(maxStepAu).toBeLessThan(0.0009);
  });

  it('composes moon positions onto the parent body (SSB and heliocentric frames)', () => {
    const earthHelio = ephem.heliocentricState('earth', epochJd).pos;
    const moonHelio = ephem.heliocentricState('moon', epochJd).pos;
    const separationAu = Math.hypot(
      moonHelio[0] - earthHelio[0],
      moonHelio[1] - earthHelio[1],
      moonHelio[2] - earthHelio[2]
    );
    expect(separationAu * AU_KM).toBeGreaterThan(356000);
    expect(separationAu * AU_KM).toBeLessThan(407000);

    const sunSsb = ephem.ssbState('sun', epochJd).pos;
    const earthSsb = ephem.ssbState('earth', epochJd).pos;
    const baryOffset = Math.hypot(sunSsb[0], sunSsb[1], sunSsb[2]);
    expect(baryOffset).toBeLessThan(0.02); // Sun's reflex motion around the SSB
    expect(
      Math.hypot(earthSsb[0] - earthHelio[0], earthSsb[1] - earthHelio[1], earthSsb[2] - earthHelio[2])
    ).toBeCloseTo(baryOffset, 9);
  });

  it('produces closed orbit ellipses with the right semi-major axis', () => {
    for (const id of ['mercury', 'earth', 'jupiter', 'pluto', 'moon', 'titan']) {
      const ellipse = ephem.orbitEllipse(id, 64);
      expect(ellipse).toHaveLength(64);
      const radii = ellipse.map((p) => Math.hypot(p[0], p[1], p[2]));
      const el = ephem.elements(id);
      expect(Math.min(...radii)).toBeCloseTo(el.a * (1 - el.e), 6);
      expect(Math.max(...radii)).toBeCloseTo(el.a * (1 + el.e), 6);
    }
  });

  it('orbits the Moon around Earth: 27.3-day sidereal period, ~5.1° inclination, 357–407k km', () => {
    const start = epochJd - 10;
    const span = 27.32166; // sidereal month
    const steps = 48;
    let prev: [number, number, number] | null = null;
    let swept = 0;
    let maxSinLat = 0;
    let rMin = Infinity;
    let rMax = 0;

    for (let i = 0; i <= steps; i++) {
      const jd = start + (i * span) / steps;
      const r = ephem.relativeState('moon', jd).pos; // Earth-centred, ecliptic frame
      const dist = Math.hypot(r[0], r[1], r[2]);
      rMin = Math.min(rMin, dist);
      rMax = Math.max(rMax, dist);
      maxSinLat = Math.max(maxSinLat, Math.abs(r[2]) / dist);
      if (prev) {
        const cross = [
          prev[1] * r[2] - prev[2] * r[1],
          prev[2] * r[0] - prev[0] * r[2],
          prev[0] * r[1] - prev[1] * r[0],
        ];
        const dot = prev[0] * r[0] + prev[1] * r[1] + prev[2] * r[2];
        swept += Math.atan2(Math.hypot(cross[0], cross[1], cross[2]) * Math.sign(cross[2]), dot);
      }
      prev = [r[0], r[1], r[2]];
    }

    const sweepDeg = (swept * 180) / Math.PI;
    expect(Math.abs(sweepDeg - 360), `swept ${sweepDeg.toFixed(1)}° in one sidereal month`).toBeLessThan(8);
    expect((Math.asin(maxSinLat) * 180) / Math.PI).toBeCloseTo(5.1, 0);
    expect(rMin * AU_KM).toBeGreaterThan(356000);
    expect(rMax * AU_KM).toBeLessThan(407500);
  });

  it('summarises coverage for the current epoch', () => {
    const summary = ephem.coverageSummary(epochJd);
    expect(summary.total).toBe(BODY_LIST.length);
    expect(summary.covered).toBe(BODY_LIST.length);
    expect(summary.kepler).toBe(0);
    const later = ephem.coverageSummary(epochJd + 400);
    expect(later.kepler).toBeGreaterThan(0);
  });
});

describe('kepler-only fallback bundle', () => {
  it('propagates every body from elements alone', () => {
    const fallback = JSON.parse(readFileSync(path.resolve(process.cwd(), 'src/data/elements-fallback.json'), 'utf8'));
    const keplerOnly = new Ephemeris(keplerOnlyBundle(fallback));
    expect(keplerOnly.missingBodies()).toEqual([]);
    expect(keplerOnly.coverageSummary(epochJd).kepler).toBe(BODY_LIST.length);
    const rEarth = keplerOnly.distanceFromSunAu('earth', epochJd);
    expect(rEarth).toBeGreaterThan(0.97);
    expect(rEarth).toBeLessThan(1.03);
    // The fallback must be close to the Horizons-based solution at the epoch
    const diff = keplerOnly.distanceAu('earth', 'sun', epochJd) - ephem.distanceAu('earth', 'sun', epochJd);
    expect(Math.abs(diff)).toBeLessThan(0.01);
  });
});

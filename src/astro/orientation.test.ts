import { describe, expect, it } from 'vitest';
import { OBLIQUITY_DEG, eclipticToScene, poleDirectionScene, sceneToEcliptic, tiltFromEclipticNorth } from './orientation';

describe('ephemeris ↔ scene frame', () => {
  const expectVec = (actual: number[], expected: number[]) => {
    actual.forEach((v, i) => expect(v, `component ${i}`).toBeCloseTo(expected[i], 12));
  };

  it('maps the ecliptic plane onto the scene XZ plane with Y up', () => {
    expectVec(eclipticToScene([1, 0, 0]), [1, 0, 0]);
    expectVec(eclipticToScene([0, 1, 0]), [0, 0, -1]); // ecliptic +Y → −Z
    expectVec(eclipticToScene([0, 0, 1]), [0, 1, 0]); // ecliptic north → up
  });

  it('is a proper rotation (lengths and handedness preserved)', () => {
    const p: [number, number, number] = [0.3, -0.7, 0.2];
    const mapped = eclipticToScene(p);
    expect(Math.hypot(...mapped)).toBeCloseTo(Math.hypot(...p), 12);
    // cross(scene(X), scene(Y)) must equal scene(Z)
    const x = eclipticToScene([1, 0, 0]);
    const y = eclipticToScene([0, 1, 0]);
    const cross = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
    expectVec(cross, eclipticToScene([0, 0, 1]));
  });

  it('round-trips through sceneToEcliptic', () => {
    const p: [number, number, number] = [-0.4, 0.9, -0.05];
    const back = sceneToEcliptic(eclipticToScene(p));
    back.forEach((v, i) => expect(v).toBeCloseTo(p[i], 12));
  });
});

describe('planet pole directions', () => {
  it("puts Earth's axis 23.44° from the ecliptic north, leaning toward ecliptic longitude 90°", () => {
    const axis = poleDirectionScene(0, 90);
    expect(Math.hypot(...axis)).toBeCloseTo(1, 12);
    expect(tiltFromEclipticNorth(axis)).toBeCloseTo(OBLIQUITY_DEG, 6);
    // ecliptic longitude 90° maps to scene −Z
    expect(axis[0]).toBeCloseTo(0, 12);
    expect(axis[2]).toBeCloseTo(-Math.sin((OBLIQUITY_DEG * Math.PI) / 180), 12);
  });

  it('has near-zero tilt for Jupiter and a sideways axis for Uranus', () => {
    expect(tiltFromEclipticNorth(poleDirectionScene(268.05, 64.5))).toBeLessThan(4); // Jupiter ~2.1°
    const saturn = tiltFromEclipticNorth(poleDirectionScene(40.59, 83.54));
    expect(saturn).toBeGreaterThan(24);
    expect(saturn).toBeLessThan(30);
    // Uranus' IAU pole sits 82.3° from the ecliptic north (obliquity 97.77° from the other end)
    const uranus = tiltFromEclipticNorth(poleDirectionScene(257.31, -15.18));
    expect(uranus).toBeGreaterThan(80);
    expect(uranus).toBeLessThan(85);
  });

  it('reproduces each planet obliquity relative to its own orbital plane', () => {
    // Obliquity is measured against the orbital plane, so the angle from ecliptic north
    // differs from it by up to the orbital inclination (Mercury: 7.0° inclination, 0.03° tilt).
    const planets: Record<string, { pole: [number, number]; obliquity: number; inclination: number }> = {
      mercury: { pole: [281.01, 61.45], obliquity: 0.03, inclination: 7.0 },
      venus: { pole: [272.76, 67.16], obliquity: 177.4, inclination: 3.39 },
      mars: { pole: [317.68, 52.89], obliquity: 25.19, inclination: 1.85 },
      neptune: { pole: [299.36, 43.46], obliquity: 28.32, inclination: 1.77 },
      pluto: { pole: [132.99, -6.16], obliquity: 122.53, inclination: 16.98 },
    };
    for (const [id, { pole, obliquity, inclination }] of Object.entries(planets)) {
      const angle = tiltFromEclipticNorth(poleDirectionScene(pole[0], pole[1]));
      // The IAU pole may be either end of the axis (Venus and Pluto differ here), so the
      // measured angle must match the obliquity or its supplement, within the inclination.
      const candidates = [obliquity, 180 - obliquity];
      const best = Math.min(...candidates.map((candidate) => Math.abs(angle - candidate)));
      expect(
        best,
        `${id}: ${angle.toFixed(2)}° from ecliptic north vs obliquity ${obliquity}° (inclination ${inclination}°)`
      ).toBeLessThan(inclination + 0.5);
    }
  });
});

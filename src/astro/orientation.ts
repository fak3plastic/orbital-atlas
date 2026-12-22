/**
 * Frame conversions between the ephemeris and the 3D scene.
 *
 * The JPL Horizons vectors use the **ecliptic J2000** frame: X toward the vernal equinox,
 * Y 90° east along the ecliptic, Z toward the ecliptic north pole — so the ecliptic plane
 * is the XY plane (Earth's heliocentric |z|/r ≈ 2.6 × 10⁻⁵).
 *
 * The scene uses three.js conventions instead: **Y is up** and the ecliptic is the XZ plane
 * (that is where the grid, the camera default and OrbitControls expect it). Converting is
 * therefore a −90° rotation about X:
 *
 *     scene = (x, z, −y)      ecliptic → scene        (right-handed, det = +1)
 *
 * getting this wrong puts the whole solar system in a vertical plane and tips planet axes
 * around the wrong axis, which is why it lives in one tested helper.
 */

export type Vec3Tuple = [number, number, number];

/** Mean obliquity of the ecliptic (J2000), degrees — rotates equatorial poles into the ecliptic. */
export const OBLIQUITY_DEG = 23.4392911;

const DEG = Math.PI / 180;

/** Ecliptic J2000 vector → scene vector (x, z, −y): the ecliptic becomes the XZ plane, Y is up. */
export function eclipticToScene(p: Vec3Tuple): Vec3Tuple {
  return [p[0], p[2], -p[1]];
}

/** Scene vector → ecliptic J2000 (inverse of {@link eclipticToScene}). */
export function sceneToEcliptic(p: Vec3Tuple): Vec3Tuple {
  return [p[0], -p[2], p[1]];
}

/**
 * North-pole direction from its ICRF right ascension / declination (degrees, as published by
 * the IAU WGCCRE for every planet) expressed in the **scene frame** (unit length).
 *
 *   equatorial (ICRF) → rotate about X by +ε → ecliptic → eclipticToScene()
 *
 * Check: Earth's pole is the celestial pole (RA 0°, Dec 90°), which lands at
 * `(0, cos 23.44°, −sin 23.44°)` — 23.44° from +Y, leaning toward ecliptic longitude 90°.
 */
export function poleDirectionScene(raDeg: number, decDeg: number): Vec3Tuple {
  const ra = raDeg * DEG;
  const dec = decDeg * DEG;
  const eps = OBLIQUITY_DEG * DEG;

  const xEq = Math.cos(dec) * Math.cos(ra);
  const yEq = Math.cos(dec) * Math.sin(ra);
  const zEq = Math.sin(dec);

  const xEcl = xEq;
  const yEcl = Math.cos(eps) * yEq + Math.sin(eps) * zEq;
  const zEcl = -Math.sin(eps) * yEq + Math.cos(eps) * zEq;

  return eclipticToScene([xEcl, yEcl, zEcl]);
}

/** Angle in degrees between a scene vector and the ecliptic north pole (+Y). */
export function tiltFromEclipticNorth(direction: Vec3Tuple): number {
  const [x, y, z] = direction;
  const length = Math.hypot(x, y, z) || 1;
  return Math.acos(Math.min(1, Math.max(-1, y / length))) / DEG;
}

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

/** Julian Date of J2000.0 (2000-01-01 12:00 TDB), the epoch of the IAU pole/W models. */
export const J2000_JD = 2451545.0;

/** ICRF equatorial vector → scene frame (rotate by the obliquity, then ecliptic → scene). */
export function icrfToScene(v: Vec3Tuple): Vec3Tuple {
  const eps = OBLIQUITY_DEG * DEG;
  const [x, y, z] = v;
  return eclipticToScene([x, Math.cos(eps) * y + Math.sin(eps) * z, -Math.sin(eps) * y + Math.cos(eps) * z]);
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
  return icrfToScene([Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec)]);
}

/** IAU body-fixed prime-meridian model: W(t) = w0 + rate · (jd − J2000), degrees east of the node. */
export interface PrimeMeridianModel {
  w0: number;
  rate: number;
}

/**
 * Direction of a body's **prime meridian** (planetographic longitude 0) in the scene frame.
 *
 * IAU/WGCCRE body-fixed frame (active-rotation form of Archinal et al. 2018):
 *
 *     m_ICRF = R3(90° + α₀) · R1(90° − δ₀) · R3(W(t)) · x̂_body
 *
 * with α₀/δ₀ the pole RA/Dec and W(t) = w₀ + rate·(jd − J2000) the angle of the prime
 * meridian measured easterly from the ascending node of the body's equator on the ICRF
 * equator. The `R3(90° + α₀)` term matters even for an equatorial pole: for Earth
 * (α₀ = 0, δ₀ = 90) it turns the J2000 value W = 190.147° into a meridian at right
 * ascension ≈ 280.15°, i.e. the Greenwich meridian at the J2000 epoch (GMST 280.46°).
 */
export function primeMeridianScene(
  pole: { ra: number; dec: number },
  model: PrimeMeridianModel,
  jd: number
): Vec3Tuple {
  const W = (model.w0 + model.rate * (jd - J2000_JD)) * DEG;
  const asc = (90 + pole.ra) * DEG; // R3(90° + α₀)
  const dec = (90 - pole.dec) * DEG; // R1(90° − δ₀)

  // body-fixed prime meridian (1, 0, 0) rotated about the body's z-axis by W
  let x = Math.cos(W);
  let y = Math.sin(W);
  let z = 0;

  // R1(dec): rotation about x
  const y1 = y * Math.cos(dec) - z * Math.sin(dec);
  const z1 = y * Math.sin(dec) + z * Math.cos(dec);
  y = y1;
  z = z1;

  // R3(asc): rotation about z
  const x2 = x * Math.cos(asc) - y * Math.sin(asc);
  const y2 = x * Math.sin(asc) + y * Math.cos(asc);

  return icrfToScene([x2, y2, z]);
}

/**
 * Rotation about the mesh's local +Y that puts its longitude-0 meridian on `meridian`.
 *
 * The sphere geometry maps texture u = 0.5 (equirectangular longitude 0°) onto local +X, so
 * with `mesh.rotation.y = α` the meridian points along `cos α · e_x − sin α · e_z`, where
 * `e_x`/`e_z` are the tilt frame's local X/Z axes expressed in the scene frame.
 */
export function meridianSpin(meridian: Vec3Tuple, basisX: Vec3Tuple, basisZ: Vec3Tuple): number {
  const cosA = meridian[0] * basisX[0] + meridian[1] * basisX[1] + meridian[2] * basisX[2];
  const sinA = -(meridian[0] * basisZ[0] + meridian[1] * basisZ[1] + meridian[2] * basisZ[2]);
  return Math.atan2(sinA, cosA);
}

/**
 * Sub-solar point (the location where the Sun is overhead) on a body, from the body's
 * heliocentric position in the scene frame and its IAU orientation model. Longitude is
 * east-positive; latitude equals the Sun's declination for that body.
 */
export function subsolarPoint(
  bodyPositionScene: Vec3Tuple,
  pole: { ra: number; dec: number },
  model: PrimeMeridianModel,
  jd: number
): { lonDeg: number; latDeg: number } {
  const meridian = primeMeridianScene(pole, model, jd);
  const axis = poleDirectionScene(pole.ra, pole.dec);
  // toSun: the Sun sits at the scene origin
  const toSun: Vec3Tuple = [-bodyPositionScene[0], -bodyPositionScene[1], -bodyPositionScene[2]];
  const len = Math.hypot(toSun[0], toSun[1], toSun[2]) || 1;
  const s: Vec3Tuple = [toSun[0] / len, toSun[1] / len, toSun[2] / len];
  const east: Vec3Tuple = [
    axis[1] * meridian[2] - axis[2] * meridian[1],
    axis[2] * meridian[0] - axis[0] * meridian[2],
    axis[0] * meridian[1] - axis[1] * meridian[0],
  ];
  const lon = Math.atan2(east[0] * s[0] + east[1] * s[1] + east[2] * s[2], meridian[0] * s[0] + meridian[1] * s[1] + meridian[2] * s[2]);
  const lat = Math.asin(Math.min(1, Math.max(-1, axis[0] * s[0] + axis[1] * s[1] + axis[2] * s[2])));
  return { lonDeg: lon / DEG, latDeg: lat / DEG };
}

/** Angle in degrees between a scene vector and the ecliptic north pole (+Y). */
export function tiltFromEclipticNorth(direction: Vec3Tuple): number {
  const [x, y, z] = direction;
  const length = Math.hypot(x, y, z) || 1;
  return Math.acos(Math.min(1, Math.max(-1, y / length))) / DEG;
}

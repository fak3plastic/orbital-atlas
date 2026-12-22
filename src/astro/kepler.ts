/**
 * Two-body Keplerian propagation in the ecliptic J2000 frame.
 *
 * Elements come straight from a Horizons ELEMENTS request: semi-major axis `a` (AU),
 * eccentricity `e`, inclination `i`, longitude of ascending node `om`, argument of
 * perihelion `w` and mean anomaly `ma` (all angles in degrees), plus `gm` (AU³/day²).
 */

export interface OsculatingElements {
  /** Epoch of the elements, Julian Date (TDB). */
  epochJd: number;
  a: number;
  e: number;
  i: number;
  om: number;
  w: number;
  ma: number;
  gm: number;
  periodDays: number;
  /**
   * Optional secular rates in degrees/day, produced by the build-time mean-element fit
   * (server/elements.mjs). When present the propagation uses
   *   λ(t) = λ₀ + nRate·Δt,  ϖ(t) = ϖ₀ + (wDot + omDot)·Δt,  Ω(t) = Ω₀ + omDot·Δt
   * which keeps the fallback aligned with the real mean motion and apsidal advance.
   */
  nRate?: number;
  wDot?: number;
  omDot?: number;
}

export type Vec3 = [number, number, number];

const DEG = Math.PI / 180;
const TWO_PI = Math.PI * 2;

/** Wrap an angle into [0, 2π). */
export function wrapTwoPi(angle: number): number {
  const r = angle % TWO_PI;
  return r < 0 ? r + TWO_PI : r;
}

/**
 * Solve Kepler's equation `M = E − e·sin E` for the eccentric anomaly E using Newton's
 * method with a robust starting guess (Danby). Converges to < 1e-13 rad in ≤ 6 iterations
 * for all e < 1.
 */
export function solveKepler(meanAnomaly: number, eccentricity: number, tolerance = 1e-12, maxIterations = 30): number {
  const M = wrapTwoPi(meanAnomaly);
  if (eccentricity === 0) return M;
  if (eccentricity >= 1) throw new Error(`solveKepler: only elliptic orbits are supported (e=${eccentricity})`);

  // Danby's initial guess works well for both small and near-parabolic eccentricities.
  let E = M + 0.85 * eccentricity * Math.sign(Math.sin(M));
  for (let n = 0; n < maxIterations; n++) {
    const sinE = Math.sin(E);
    const cosE = Math.cos(E);
    const f = E - eccentricity * sinE - M;
    const fp = 1 - eccentricity * cosE;
    const fp2 = eccentricity * sinE;
    // Halley step for fast convergence
    const dE = -f / (fp - (f * fp2) / (2 * fp));
    E += dE;
    if (Math.abs(dE) < tolerance) break;
  }
  return E;
}

/** True anomaly for a given eccentric anomaly and eccentricity. */
export function trueAnomaly(eccentricAnomaly: number, eccentricity: number): number {
  const cosE = Math.cos(eccentricAnomaly);
  const sinE = Math.sin(eccentricAnomaly);
  return Math.atan2(Math.sqrt(1 - eccentricity * eccentricity) * sinE, cosE - eccentricity);
}

/** Mean motion (rad/day) of the two-body problem. */
export function meanMotion(el: OsculatingElements): number {
  if (el.gm > 0) return Math.sqrt(el.gm / (el.a * el.a * el.a));
  return TWO_PI / el.periodDays;
}

/** State vector in the perifocal frame for eccentric anomaly `E`. */
function perifocal(el: OsculatingElements, E: number, n: number): { pos: Vec3; vel: Vec3 } {
  const { a, e } = el;
  const cosE = Math.cos(E);
  const sinE = Math.sin(E);
  const sqrt1me2 = Math.sqrt(1 - e * e);
  const r = a * (1 - e * cosE);
  const pos: Vec3 = [a * (cosE - e), a * sqrt1me2 * sinE, 0];
  // v = (n·a² / r) · (−sin E, √(1−e²)·cos E, 0)
  const factor = (n * a * a) / r;
  const vel: Vec3 = [-factor * sinE, factor * sqrt1me2 * cosE, 0];
  return { pos, vel };
}

/** Rotate a perifocal vector into the ecliptic frame using ω, i, Ω (radians). */
function toEcliptic(v: Vec3, w: number, inc: number, om: number): Vec3 {
  const cw = Math.cos(w);
  const sw = Math.sin(w);
  const ci = Math.cos(inc);
  const si = Math.sin(inc);
  const co = Math.cos(om);
  const so = Math.sin(om);
  const [xp, yp, zp] = v;
  return [
    (cw * co - sw * so * ci) * xp + (-sw * co - cw * so * ci) * yp + so * si * zp,
    (cw * so + sw * co * ci) * xp + (-sw * so + cw * co * ci) * yp - co * si * zp,
    sw * si * xp + cw * si * yp + ci * zp,
  ];
}

/**
 * Rotate perifocal position/velocity into the ecliptic frame, accounting for the secular
 * drift of ω and Ω when the element set carries rates.
 */
export function orientationAt(el: OsculatingElements, jd: number): { w: number; inc: number; om: number } {
  const dt = jd - el.epochJd;
  return {
    w: (el.w + (el.wDot ?? 0) * dt) * DEG,
    inc: el.i * DEG,
    om: (el.om + (el.omDot ?? 0) * dt) * DEG,
  };
}

/**
 * Propagate elements to `jd` (TDB) and return the state vector in the ecliptic J2000
 * frame, in AU and AU/day.
 */
export function elementsToState(el: OsculatingElements, jd: number): { pos: Vec3; vel: Vec3 } {
  const dt = jd - el.epochJd;
  const rateSum = (el.wDot ?? 0) + (el.omDot ?? 0);
  const n = el.nRate !== undefined ? el.nRate * DEG : meanMotion(el);
  // Mean anomaly = mean longitude − longitude of perihelion.
  const meanAnomaly = el.ma * DEG + (n - rateSum * DEG) * dt;
  const E = solveKepler(meanAnomaly, el.e);
  const { pos, vel } = perifocal(el, E, n);
  const { w, inc, om } = orientationAt(el, jd);
  return { pos: toEcliptic(pos, w, inc, om), vel: toEcliptic(vel, w, inc, om) };
}

/**
 * Sample the full Keplerian ellipse (one point per eccentric-anomaly step) in the ecliptic
 * frame. Used to draw orbit lines — the ellipse is exact for the two-body problem and
 * closes on itself regardless of epoch.
 */
export function orbitEllipse(el: OsculatingElements, segments = 256): Vec3[] {
  const points: Vec3[] = [];
  if (el.e >= 1 || el.a <= 0) return points;
  const sqrt1me2 = Math.sqrt(1 - el.e * el.e);
  const w = el.w * DEG;
  const inc = el.i * DEG;
  const om = el.om * DEG;
  for (let s = 0; s < segments; s++) {
    const E = (s / segments) * TWO_PI;
    const xp = el.a * (Math.cos(E) - el.e);
    const yp = el.a * sqrt1me2 * Math.sin(E);
    points.push(toEcliptic([xp, yp, 0], w, inc, om));
  }
  return points;
}

/** Heliocentric ecliptic longitude / latitude (degrees) of an ecliptic position vector. */
export function eclipticCoords(pos: Vec3): { lon: number; lat: number; distance: number } {
  const [x, y, z] = pos;
  const r = Math.hypot(x, y, z);
  const lon = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  const lat = (Math.asin(z / r) * 180) / Math.PI;
  return { lon, lat, distance: r };
}

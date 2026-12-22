/**
 * Build-time orbital element utilities.
 *
 * Horizons ELEMENTS are *osculating*: for Mercury the osculating semi-major axis swings
 * between ~0.37 and ~0.47 AU, so two-body propagation from a single epoch drifts by
 * millions of kilometres within weeks. To give the runtime a fallback that stays honest
 * outside the sampled VECTORS window, we convert every sampled state into elements and
 * fit a mean motion (least squares on the unwrapped mean anomaly), then rebuild a
 * self-consistent element set around that fit.
 */
const DEG = 180 / Math.PI;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const wrap180 = (deg) => ((((deg + 180) % 360) + 360) % 360) - 180;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v) => Math.hypot(v[0], v[1], v[2]);
const wrap360 = (deg) => ((deg % 360) + 360) % 360;

/**
 * Convert a cartesian state (ecliptic J2000, AU & AU/day) into osculating Keplerian
 * elements with angles in degrees. `gm` in AU³/day².
 */
export function stateToElements(pos, vel, gm) {
  const r = norm(pos);
  const v2 = dot(vel, vel);
  const h = cross(pos, vel);
  const hMag = norm(h);
  const energy = v2 / 2 - gm / r;
  const a = -gm / (2 * energy);
  const rHat = [pos[0] / r, pos[1] / r, pos[2] / r];
  const vxh = cross(vel, h);
  const eVec = [vxh[0] / gm - rHat[0], vxh[1] / gm - rHat[1], vxh[2] / gm - rHat[2]];
  const e = norm(eVec);
  const inc = Math.acos(clamp(h[2] / hMag, -1, 1));

  const nVec = [-h[1], h[0], 0];
  const nMag = norm(nVec);
  const hHat = [h[0] / hMag, h[1] / hMag, h[2] / hMag];
  const nHat = nMag > 1e-12 ? [nVec[0] / nMag, nVec[1] / nMag, 0] : null;

  const om = nHat ? wrap360(Math.atan2(nHat[1], nHat[0]) * DEG) : 0;

  let w = 0;
  if (e > 1e-10) {
    if (nHat) {
      const cosW = clamp(dot(nHat, eVec) / e, -1, 1);
      const sinW = dot(cross(nHat, eVec), hHat) / e;
      w = wrap360(Math.atan2(sinW, cosW) * DEG);
    } else {
      w = wrap360(Math.atan2(eVec[1], eVec[0]) * DEG);
    }
  }

  let nu;
  if (e > 1e-10) {
    const eHat = [eVec[0] / e, eVec[1] / e, eVec[2] / e];
    nu = Math.atan2(dot(cross(eHat, rHat), hHat), dot(eHat, rHat));
  } else if (nHat) {
    nu = Math.atan2(dot(cross(nHat, rHat), hHat), dot(nHat, rHat));
  } else {
    nu = Math.atan2(rHat[1], rHat[0]);
  }

  const E = Math.atan2(Math.sqrt(1 - e * e) * Math.sin(nu), e + Math.cos(nu));
  const M = E - e * Math.sin(E);
  return { a, e, i: inc * DEG, om, w, ma: wrap360(M * DEG), hHat };
}

/** Least-squares fit of `y = y0 + slope * (x − x0)`. */
export function linearFit(xs, ys, x0) {
  const n = xs.length;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const x = xs[i] - x0;
    sx += x;
    sy += ys[i];
    sxx += x * x;
    sxy += x * ys[i];
  }
  const denom = n * sxx - sx * sx;
  const slope = denom !== 0 ? (n * sxy - sx * sy) / denom : 0;
  const intercept = (sy - slope * sx) / n;
  let rms = 0;
  for (let i = 0; i < n; i++) {
    const residual = ys[i] - (intercept + slope * (xs[i] - x0));
    rms += residual * residual;
  }
  return { slope, intercept, rms: Math.sqrt(rms / n) };
}

/** Unwrap an angle series (degrees) around an expected per-sample step. */
function unwrapDegrees(values, expectedStep) {
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    out.push(out[i - 1] + diff + 360 * Math.round((expectedStep - diff) / 360));
  }
  return out;
}

/**
 * Fit mean elements (with secular rates) to a sampled state table.
 *
 *   mean longitude  λ(t) = λ₀ + n̄·Δt                → mean motion, phase at epoch
 *   eccentricity    e(t) = (k, h) fit linearly       → e, ϖ = ω + Ω and apsidal precession ϖ̇
 *   inclination     ĥ(t) fitted linearly then normalized → i, Ω and nodal precession Ω̇
 *
 * Propagation then uses M(t) = λ(t) − ϖ(t), ω(t) = ϖ(t) − Ω(t) with the fitted rates, so
 * the fallback tracks the real mean motion and apsidal advance instead of the osculating
 * snapshot at a single epoch.
 *
 * `records` are expected in the frame the elements describe (heliocentric for planets,
 * parent-centric for moons, barycentric for the Sun).
 */
export function fitMeanElements(records, gm, { epochJd, periodDays }) {
  if (!(gm > 0) || records.length < 3) return null;
  const samples = records.map((rec) => ({ jd: rec.jd, els: stateToElements(rec.pos, rec.vel, gm) }));
  const xs = samples.map((s) => s.jd);
  const dtStep = samples[1].jd - samples[0].jd;
  const expectedStep = (360 / (periodDays || 1)) * dtStep;
  const span = xs[xs.length - 1] - xs[0];

  // --- mean longitude ---------------------------------------------------------
  const lambda = samples.map((s) => wrap360(s.els.ma + s.els.w + s.els.om));
  const lambdaFit = linearFit(xs, unwrapDegrees(lambda, expectedStep), epochJd);
  if (!Number.isFinite(lambdaFit.slope) || Math.abs(lambdaFit.slope) < 1e-6) return null;
  const orbitsCovered = Math.abs(lambdaFit.slope * span) / 360;
  // When the table covers less than ~40% of an orbit (Jupiter outward, the Sun), periodic
  // terms bias the fit far more than the osculating snapshot does. Signal "no fit" so the
  // caller keeps the exact Horizons osculating elements for those bodies.
  if (orbitsCovered < 0.4) return null;
  const nRate = Math.abs(lambdaFit.slope);

  // --- eccentricity vector (k = e·cosϖ, h = e·sinϖ) ---------------------------
  const kFit = linearFit(
    xs,
    samples.map((s) => s.els.e * Math.cos(((s.els.w + s.els.om) * Math.PI) / 180)),
    epochJd
  );
  const hFit = linearFit(
    xs,
    samples.map((s) => s.els.e * Math.sin(((s.els.w + s.els.om) * Math.PI) / 180)),
    epochJd
  );
  const k0 = kFit.intercept;
  const h0 = hFit.intercept;
  const e = Math.min(0.95, Math.hypot(k0, h0));
  const e2 = k0 * k0 + h0 * h0;
  const varpi0 = Math.atan2(h0, k0) * DEG;
  const varpiDot = e2 > 1e-10 ? ((k0 * hFit.slope - h0 * kFit.slope) / e2) * DEG : 0;

  // --- inclination / node from the mean angular momentum direction -----------
  const hxFit = linearFit(xs, samples.map((s) => s.els.hHat[0]), epochJd);
  const hyFit = linearFit(xs, samples.map((s) => s.els.hHat[1]), epochJd);
  const hzFit = linearFit(xs, samples.map((s) => s.els.hHat[2]), epochJd);

  const orientationAt = (days) => {
    const hx = hxFit.intercept + hxFit.slope * days;
    const hy = hyFit.intercept + hyFit.slope * days;
    const hz = hzFit.intercept + hzFit.slope * days;
    const mag = Math.hypot(hx, hy, hz) || 1;
    const inc = Math.acos(clamp(hz / mag, -1, 1)) * DEG;
    const om = wrap360(Math.atan2(hx, -hy) * DEG);
    return { inc, om };
  };
  const o0 = orientationAt(0);
  const o1 = orientationAt(1);
  const omDot = wrap180(o1.om - o0.om);
  const om0 = o0.om;

  const w0 = wrap360(varpi0 - om0);
  const ma0 = wrap360(lambdaFit.intercept - varpi0);

  return {
    epochJd,
    a: Math.cbrt(gm / Math.pow(nRate / DEG, 2)),
    e,
    i: o0.inc,
    om: om0,
    w: w0,
    ma: ma0,
    gm,
    periodDays: 360 / nRate,
    nRate,
    wDot: varpiDot - omDot,
    omDot,
    fit: {
      mode: 'least-squares',
      nDegPerDay: nRate,
      varpiDotDegPerDay: varpiDot,
      omDotDegPerDay: omDot,
      longitudeRmsDeg: lambdaFit.rms,
      samples: samples.length,
      orbitsCovered,
    },
  };
}

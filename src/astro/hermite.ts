/**
 * Cubic Hermite interpolation of a uniform-step state table (position + velocity).
 *
 * The table stores 6 numbers per sample: x, y, z (AU) and vx, vy, vz (AU/day) — the
 * geometric state Horizons returns for VEC_TABLE=2. Interpolating with both endpoints'
 * positions *and* velocities gives O(h⁴) accuracy, which is why a 2-day step is ample for
 * planets and period/10 is ample for moons.
 */
import type { Vec3 } from './kepler';

export interface SampleTable {
  jd0: number;
  dt: number;
  count: number;
  /** Flat [x, y, z, vx, vy, vz] × count. */
  values: number[];
}

export interface StateVector {
  pos: Vec3;
  vel: Vec3;
}

/** Does the table cover this epoch? */
export function tableCovers(table: SampleTable | undefined, jd: number): boolean {
  if (!table || table.count < 2 || !(table.dt > 0)) return false;
  const last = table.jd0 + table.dt * (table.count - 1);
  return jd >= table.jd0 && jd <= last;
}

/** First / last Julian Date covered by a table. */
export function tableSpan(table: SampleTable): [number, number] {
  return [table.jd0, table.jd0 + table.dt * (table.count - 1)];
}

function sampleAt(table: SampleTable, index: number): StateVector {
  const base = index * 6;
  const v = table.values;
  return {
    pos: [v[base], v[base + 1], v[base + 2]],
    vel: [v[base + 3], v[base + 4], v[base + 5]],
  };
}

/** Basis functions and their time derivatives for Hermite interpolation on [0, 1]. */
function hermiteBasis(s: number) {
  const s2 = s * s;
  const s3 = s2 * s;
  return {
    h00: 2 * s3 - 3 * s2 + 1,
    h10: s3 - 2 * s2 + s,
    h01: -2 * s3 + 3 * s2,
    h11: s3 - s2,
    dh00: 6 * s2 - 6 * s,
    dh10: 3 * s2 - 4 * s + 1,
    dh01: -6 * s2 + 6 * s,
    dh11: 3 * s2 - 2 * s,
  };
}

/**
 * Evaluate the state at `jd` using cubic Hermite interpolation. Epochs outside the table
 * are clamped to the nearest endpoint (callers check {@link tableCovers} first).
 */
export function sampleState(table: SampleTable, jd: number): StateVector {
  const raw = (jd - table.jd0) / table.dt;
  const index = Math.min(table.count - 2, Math.max(0, Math.floor(raw)));
  const s = Math.min(1, Math.max(0, raw - index));
  const a = sampleAt(table, index);
  const b = sampleAt(table, index + 1);
  const h = table.dt;
  const { h00, h10, h01, h11, dh00, dh10, dh01, dh11 } = hermiteBasis(s);

  const pos: Vec3 = [0, 0, 0];
  const vel: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    pos[k] = h00 * a.pos[k] + h10 * h * a.vel[k] + h01 * b.pos[k] + h11 * h * b.vel[k];
    vel[k] = (dh00 * a.pos[k] + dh01 * b.pos[k]) / h + dh10 * a.vel[k] + dh11 * b.vel[k];
  }
  return { pos, vel };
}

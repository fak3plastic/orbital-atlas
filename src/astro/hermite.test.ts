import { describe, expect, it } from 'vitest';
import { sampleState, tableCovers, tableSpan, type SampleTable } from './hermite';

/** Build a table from an analytic position function, storing exact velocities. */
function tableFrom(fn: (t: number) => number[], dFn: (t: number) => number[], jd0: number, dt: number, count: number): SampleTable {
  const values: number[] = [];
  for (let i = 0; i < count; i++) {
    const t = jd0 + i * dt;
    const p = fn(t);
    const v = dFn(t);
    values.push(p[0], p[1], p[2], v[0], v[1], v[2]);
  }
  return { jd0, dt, count, values };
}

describe('cubic Hermite state interpolation', () => {
  it('reproduces the stored positions and velocities exactly at the sample nodes', () => {
    const table = tableFrom(
      (t) => [Math.cos(t), Math.sin(t), 0.1 * t],
      (t) => [-Math.sin(t), Math.cos(t), 0.1],
      100,
      0.5,
      21
    );
    for (let i = 0; i < table.count; i++) {
      const state = sampleState(table, 100 + i * 0.5);
      const base = i * 6;
      expect(state.pos[0]).toBeCloseTo(table.values[base], 12);
      expect(state.pos[1]).toBeCloseTo(table.values[base + 1], 12);
      expect(state.vel[0]).toBeCloseTo(table.values[base + 3], 12);
      expect(state.vel[1]).toBeCloseTo(table.values[base + 4], 12);
    }
  });

  it('interpolates a cubic trajectory exactly (Hermite is exact for degree ≤ 3)', () => {
    const f = (t: number) => [2 * t ** 3 - t ** 2 + 3 * t - 1, -(t ** 3) + 0.5 * t ** 2, 0.25 * t ** 3];
    const df = (t: number) => [6 * t ** 2 - 2 * t + 3, -3 * t ** 2 + t, 0.75 * t ** 2];
    const table = tableFrom(f, df, 0, 1, 9);
    for (const t of [0.13, 0.5, 1.77, 3.999, 6.25, 7.9]) {
      const state = sampleState(table, t);
      const exact = f(t);
      expect(state.pos[0]).toBeCloseTo(exact[0], 9);
      expect(state.pos[1]).toBeCloseTo(exact[1], 9);
      expect(state.pos[2]).toBeCloseTo(exact[2], 9);
      const dv = df(t);
      expect(state.vel[0]).toBeCloseTo(dv[0], 8);
      expect(state.vel[1]).toBeCloseTo(dv[1], 8);
      expect(state.vel[2]).toBeCloseTo(dv[2], 8);
    }
  });

  it('keeps circular motion accurate to < 1e-3 rad at 20 samples per orbit', () => {
    const table = tableFrom((t) => [Math.cos(t), Math.sin(t), 0], (t) => [-Math.sin(t), Math.cos(t), 0], 0, (2 * Math.PI) / 20, 41);
    let maxError = 0;
    for (let t = 0.05; t < 40 * 0.31; t += 0.037) {
      const { pos } = sampleState(table, t);
      maxError = Math.max(maxError, Math.hypot(pos[0] - Math.cos(t), pos[1] - Math.sin(t)));
    }
    expect(maxError).toBeLessThan(1e-4);
  });

  it('clamps to the first/last interval for out-of-range epochs', () => {
    const table = tableFrom((t) => [t, 0, 0], () => [1, 0, 0], 0, 1, 5);
    expect(sampleState(table, -10).pos[0]).toBeCloseTo(0, 10);
    expect(sampleState(table, 100).pos[0]).toBeCloseTo(4, 10);
  });

  it('reports coverage including both endpoints only', () => {
    const table = tableFrom((t) => [t, 0, 0], () => [1, 0, 0], 10, 2, 4);
    expect(tableCovers(table, 10)).toBe(true);
    expect(tableCovers(table, 16)).toBe(true);
    expect(tableCovers(table, 9.999)).toBe(false);
    expect(tableCovers(table, 16.001)).toBe(false);
    expect(tableCovers(undefined, 10)).toBe(false);
    expect(tableCovers({ jd0: 0, dt: 0, count: 0, values: [] }, 0)).toBe(false);
    expect(tableSpan(table)).toEqual([10, 16]);
  });
});

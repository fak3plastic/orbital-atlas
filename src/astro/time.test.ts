import { describe, expect, it } from 'vitest';
import {
  JD_UNIX_EPOCH,
  MS_PER_DAY,
  TDB_MINUS_UTC_MS,
  formatDuration,
  formatUtc,
  isoUtc,
  jdTdbToMs,
  julianDateTdb,
} from './time';

describe('time', () => {
  it('maps the Unix epoch to the standard Julian Date plus the TT−UTC offset', () => {
    const jd = julianDateTdb(0);
    expect(jd).toBeCloseTo(JD_UNIX_EPOCH + TDB_MINUS_UTC_MS / MS_PER_DAY, 12);
    expect(jd).toBeCloseTo(2440587.5008, 4);
  });

  it('round-trips UTC → JD → UTC to sub-0.1 ms precision', () => {
    // A double holds ~4.7e-10 day at JD 2.46e6 ≈ 0.04 ms, so 0.1 ms is the float limit.
    const samples = [0, Date.UTC(2000, 0, 1, 12), Date.UTC(2026, 11, 22, 19, 37, 42, 250), Date.UTC(2050, 5, 30)];
    for (const ms of samples) {
      expect(Math.abs(jdTdbToMs(julianDateTdb(ms)) - ms)).toBeLessThan(0.1);
    }
  });

  it('advances the Julian Date by 1.0 per 86,400,000 ms', () => {
    const a = julianDateTdb(Date.UTC(2026, 0, 1));
    const b = julianDateTdb(Date.UTC(2026, 0, 2));
    expect(b - a).toBeCloseTo(1, 10);
  });

  it('formats timestamps in UTC', () => {
    expect(isoUtc(Date.UTC(2026, 11, 22, 19, 37, 42, 999))).toBe('2026-12-22T19:37:42Z');
    expect(formatUtc(Date.UTC(2026, 0, 5, 3, 4, 5))).toBe('2026-01-05 03:04:05 UTC');
  });

  it('formats durations across minutes, hours, days and years', () => {
    expect(formatDuration(1 / 1440)).toBe('1.0 min');
    expect(formatDuration(0.5)).toBe('12.00 h');
    expect(formatDuration(27.32)).toBe('27.32 d');
    expect(formatDuration(4332.9)).toBe('11.86 yr');
  });
});

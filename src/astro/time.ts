/**
 * Time helpers. Everything in Orbital Atlas is referenced to UTC on the outside and to
 * Julian Date (TDB, the independent variable of the JPL ephemerides) on the inside.
 */

export const MS_PER_DAY = 86_400_000;
export const SECONDS_PER_DAY = 86_400;
/** JD of the Unix epoch (1970-01-01T00:00:00Z). */
export const JD_UNIX_EPOCH = 2440587.5;

/**
 * TT − UTC has been 69.184 s since the 2017 leap second (37 s TAI−UTC + 32.184 s TT−TAI);
 * TDB − TT stays within ±2 ms, so this offset is accurate to milliseconds for any
 * timestamp near the present era.
 */
export const TDB_MINUS_UTC_MS = 69_184;

/** Julian Date (TDB) for a UTC instant given as Unix milliseconds. */
export function julianDateTdb(ms: number): number {
  return (ms + TDB_MINUS_UTC_MS) / MS_PER_DAY + JD_UNIX_EPOCH;
}

/** Inverse of {@link julianDateTdb}: JD (TDB) → UTC Unix milliseconds. */
export function jdTdbToMs(jd: number): number {
  return (jd - JD_UNIX_EPOCH) * MS_PER_DAY - TDB_MINUS_UTC_MS;
}

const pad = (n: number, width = 2) => String(Math.trunc(n)).padStart(width, '0');

/** ISO-8601 UTC string without milliseconds, e.g. `2026-12-22T18:44:31Z`. */
export function isoUtc(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** `YYYY-MM-DD HH:MM:SS UTC` — the readout shown above the time scrubber. */
export function formatUtc(ms: number): string {
  const d = new Date(ms);
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`
  );
}

/** Compact duration for orbital periods, sampling steps and light-times. */
export function formatDuration(days: number): string {
  const abs = Math.abs(days);
  if (abs < 1 / 24) return `${(abs * 1440).toFixed(1)} min`;
  if (abs < 1) return `${(abs * 24).toFixed(2)} h`;
  if (abs < 400) return `${abs.toFixed(2)} d`;
  return `${(abs / 365.25).toFixed(2)} yr`;
}

/** Format a number with a fixed precision and thousands separators. */
export function formatNumber(value: number, digits = 2): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

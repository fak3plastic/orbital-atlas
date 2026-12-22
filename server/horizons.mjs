/**
 * Minimal NASA/JPL Horizons API client (https://ssd-api.jpl.nasa.gov/doc/horizons.html).
 *
 * Only the two ephemeris types Orbital Atlas needs are implemented:
 *   - VECTORS  : geometric cartesian state (position + velocity) in the ecliptic J2000 frame
 *   - ELEMENTS : osculating Keplerian elements (+ Keplerian GM of the target system)
 *
 * Every response is persisted under cache/raw/<hash>.json so repeat syncs are free and
 * the pipeline can run offline once primed.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const API = 'https://ssd.jpl.nasa.gov/api/horizons.api';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** CENTER code understood by Horizons: '500@0' is the Solar System Barycenter. */
export function centerCode(center) {
  return center === 'ssb' || center === 0 || center === '0' ? '500@0' : `500@${center}`;
}

/** Horizons wants Julian dates prefixed with "JD", e.g. 'JD2461397.50000000'. */
const jdArg = (jd) => `'JD${jd.toFixed(8)}'`;

/**
 * Horizons only accepts integer step sizes, so steps are given in whole minutes and
 * rendered as `Nd` when they are whole days (e.g. 2880 → '2d', 46 → '46m').
 */
export function stepArg(stepMinutes) {
  return stepMinutes % 1440 === 0 ? `${stepMinutes / 1440}d` : `${stepMinutes}m`;
}

/** Build the query string for a VECTORS request spanning `count` samples of `stepMinutes`. */
export function vectorsParams({ target, center, jd0, stepMinutes, count }) {
  const dt = stepMinutes / 1440;
  return {
    format: 'json',
    COMMAND: `'${target}'`,
    OBJ_DATA: "'NO'",
    MAKE_EPHEM: "'YES'",
    EPHEM_TYPE: "'VECTORS'",
    CENTER: `'${centerCode(center)}'`,
    START_TIME: jdArg(jd0),
    // Horizons requires stop > start, so a single-state request uses a 10 s window.
    STOP_TIME: jdArg(count <= 1 ? jd0 + 10 / 86400 : jd0 + dt * (count - 1)),
    STEP_SIZE: `'${stepArg(stepMinutes)}'`,
    OUT_UNITS: "'AU-D'",
    REF_PLANE: "'ECLIPTIC'",
    REF_SYSTEM: "'ICRF'",
    VEC_TABLE: "'2'",
  };
}

/**
 * Single-epoch ELEMENTS request. Horizons rejects zero-length windows, so the window
 * is [jd, jd + 10 s] with a 1-day step, which yields exactly one record.
 */
export function elementsParams({ target, center, jd }) {
  return {
    format: 'json',
    COMMAND: `'${target}'`,
    OBJ_DATA: "'NO'",
    MAKE_EPHEM: "'YES'",
    EPHEM_TYPE: "'ELEMENTS'",
    CENTER: `'${centerCode(center)}'`,
    START_TIME: jdArg(jd),
    STOP_TIME: jdArg(jd + 10 / 86400),
    STEP_SIZE: "'1d'",
    OUT_UNITS: "'AU-D'",
    REF_PLANE: "'ECLIPTIC'",
    REF_SYSTEM: "'ICRF'",
  };
}

export function horizonsUrl(params) {
  const qs = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
  return `${API}?${qs}`;
}

/**
 * Perform a Horizons request with disk caching, retry/backoff and error surfacing.
 * @returns {Promise<{text: string, cached: boolean}>}
 */
export async function horizonsRequest(params, { cacheDir, retries = 5, log = () => {} } = {}) {
  const url = horizonsUrl(params);
  const hash = createHash('sha1').update(url).digest('hex').slice(0, 20);
  const file = path.join(cacheDir, 'raw', `${hash}.json`);

  try {
    const cached = JSON.parse(await readFile(file, 'utf8'));
    if (typeof cached.result === 'string' && cached.result.includes('$$SOE')) {
      return { text: cached.result, cached: true };
    }
  } catch {
    /* cache miss */
  }

  let lastError = null;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'orbital-atlas/1.0 (ephemeris sync)' } });
      if (!res.ok) throw new Error(`Horizons HTTP ${res.status}`);
      const json = await res.json();
      const text = typeof json.result === 'string' ? json.result : JSON.stringify(json);
      if (!text.includes('$$SOE')) throw new Error(`Horizons error: ${text.slice(0, 240)}`);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify({ url, fetchedAt: new Date().toISOString(), result: text }));
      return { text, cached: false };
    } catch (err) {
      lastError = err;
      const delay = 1500 * (attempt + 1) + Math.random() * 400;
      log(`  ! ${err.message} — retrying in ${Math.round(delay)} ms (${attempt + 1}/${retries})`);
      await sleep(delay);
    }
  }
  throw new Error(`Horizons request failed after ${retries} attempts: ${lastError?.message}`);
}

/** Slice the payload between the $$SOE / $$EOE markers. */
function ephemBlock(text) {
  const start = text.indexOf('$$SOE');
  const end = text.indexOf('$$EOE');
  if (start < 0 || end < 0) throw new Error('Horizons payload is missing $$SOE/$$EOE markers');
  return text.slice(start + 5, end).trim();
}

/**
 * Parse a VECTORS payload (VEC_TABLE=2) into state records.
 * Sample payload rows:
 *   2461396.500000000 = A.D. 2026-Dec-22 00:00:00.0000 TDB
 *    X = 3.364769028923541E-03 Y = 9.788080150384733E-01 Z = 1.999701558105529E-05
 *    VX=-1.747160655558956E-02 VY= 7.062037774074714E-06 VZ= 1.053441427854613E-07
 * @returns {{jd: number, pos: number[], vel: number[]}[]}
 */
export function parseVectors(text) {
  const out = [];
  for (const raw of ephemBlock(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const header = line.match(/^(\d+\.\d+)\s*=/);
    if (header) {
      out.push({ jd: Number(header[1]), pos: [NaN, NaN, NaN], vel: [NaN, NaN, NaN] });
      continue;
    }
    if (!out.length) continue;
    const rec = out[out.length - 1];
    const pos = line.match(/X\s*=\s*(-?[\d.E+-]+)\s+Y\s*=\s*(-?[\d.E+-]+)\s+Z\s*=\s*(-?[\d.E+-]+)/);
    if (pos) {
      rec.pos = [Number(pos[1]), Number(pos[2]), Number(pos[3])];
      continue;
    }
    const vel = line.match(/VX\s*=\s*(-?[\d.E+-]+)\s+VY\s*=\s*(-?[\d.E+-]+)\s+VZ\s*=\s*(-?[\d.E+-]+)/);
    if (vel) rec.vel = [Number(vel[1]), Number(vel[2]), Number(vel[3])];
  }
  if (!out.length) throw new Error('No state records parsed from Horizons VECTORS payload');
  for (const rec of out) {
    if (rec.pos.some((n) => !Number.isFinite(n)) || rec.vel.some((n) => !Number.isFinite(n))) {
      throw new Error(`Incomplete state record at JD ${rec.jd}`);
    }
  }
  return out;
}

const FIELD_ALIASES = {
  e: ['EC'],
  qr: ['QR'],
  i: ['IN'],
  om: ['OM'],
  w: ['W'],
  tp: ['Tp'],
  n: ['N'],
  ma: ['MA'],
  ta: ['TA'],
  a: ['A'],
  ad: ['AD'],
  periodDays: ['PR'],
};

function pickField(block, aliases) {
  for (const name of aliases) {
    const m = block.match(new RegExp(`(?:^|[\\s,])${name}\\s*=\\s*(-?[\\d.]+(?:[Ee][+-]?\\d+)?)`));
    if (m) return Number(m[1]);
  }
  return NaN;
}

/**
 * Parse a single-epoch ELEMENTS payload (labelled layout, see elementsParams).
 * Angles are degrees, distances AU, `periodDays` in days, `gm` in AU^3/day^2.
 */
export function parseElements(text) {
  const block = ephemBlock(text);
  const epochMatch = block.match(/^\s*(\d+\.\d+)\s*=/);
  const el = { epochJd: epochMatch ? Number(epochMatch[1]) : NaN };
  for (const [key, aliases] of Object.entries(FIELD_ALIASES)) el[key] = pickField(block, aliases);
  const gmMatch = text.match(/Keplerian GM\s*:\s*([\d.E+-]+)\s*au\^3\/d\^2/i);
  el.gm = gmMatch ? Number(gmMatch[1]) : NaN;
  for (const key of ['a', 'e', 'i', 'om', 'w', 'ma', 'periodDays']) {
    if (!Number.isFinite(el[key])) throw new Error(`ELEMENTS payload missing "${key}": ${text.slice(0, 200)}…`);
  }
  return el;
}

/** VECTORS request → parsed state records. */
export async function fetchVectors(spec, opts) {
  const { text, cached } = await horizonsRequest(vectorsParams(spec), opts);
  return { records: parseVectors(text), cached };
}

/** ELEMENTS request → parsed osculating elements (epoch defaults to the requested JD). */
export async function fetchElements(spec, opts) {
  const { text, cached } = await horizonsRequest(elementsParams(spec), opts);
  const elements = parseElements(text);
  if (!Number.isFinite(elements.epochJd)) elements.epochJd = spec.jd;
  return { elements, cached };
}

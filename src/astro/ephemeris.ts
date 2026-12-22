/**
 * Runtime ephemeris: mixes the two data sources stored in the bundle.
 *
 *   inside the Horizons VECTORS window  → cubic Hermite interpolation of the state table
 *   outside it (or if the bundle has no samples) → two-body Kepler propagation from the
 *                                          Horizons osculating ELEMENTS
 *
 * Every result reports which source produced it so the UI can show the live provenance.
 */
import { AU_KM, BODY_LIST, BODIES } from './catalog';
import { sampleState, tableCovers, tableSpan, type SampleTable } from './hermite';
import { elementsToState, orbitEllipse, type OsculatingElements, type Vec3 } from './kepler';
import type { BundleBody, BundleMeta, EphemerisBundle } from './types';

export type PropagationSource = 'horizons' | 'kepler';

export interface BodyState {
  /** AU in the ecliptic J2000 frame */
  pos: Vec3;
  /** AU/day */
  vel: Vec3;
  source: PropagationSource;
  frame: 'ssb' | 'parent';
}

const ZERO: Vec3 = [0, 0, 0];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

export class Ephemeris {
  readonly meta: BundleMeta;
  private readonly bodies: Record<string, BundleBody>;
  private readonly elementsCache = new Map<string, OsculatingElements>();

  constructor(bundle: EphemerisBundle) {
    this.meta = bundle.meta;
    this.bodies = bundle.bodies;
  }

  has(id: string): boolean {
    return !!this.bodies[id];
  }

  body(id: string): BundleBody {
    const body = this.bodies[id];
    if (!body) throw new Error(`Ephemeris has no data for body "${id}"`);
    return body;
  }

  elements(id: string): OsculatingElements {
    const cached = this.elementsCache.get(id);
    if (cached) return cached;
    const el = this.body(id).elements;
    this.elementsCache.set(id, el);
    return el;
  }

  /** Julian Date range covered by a body's Horizons state table. */
  sampleRange(id: string): [number, number] | null {
    const table = this.bodies[id]?.samples;
    if (!table || table.count < 2) return null;
    return tableSpan(table);
  }

  /** True when the Horizons VECTORS table covers this epoch (no Kepler fallback needed). */
  covers(id: string, jd: number): boolean {
    return tableCovers(this.bodies[id]?.samples, jd);
  }

  /** Position in the body's own reference frame (SSB, or the parent centre for moons). */
  relativeState(id: string, jd: number): BodyState {
    const body = this.bodies[id];
    if (!body) throw new Error(`Ephemeris has no data for body "${id}"`);
    return this.propagate(id, body, jd);
  }

  private propagate(id: string, body: BundleBody, jd: number): BodyState {
    if (tableCovers(body.samples, jd)) {
      const state = sampleState(body.samples, jd);
      return { pos: state.pos, vel: state.vel, source: 'horizons', frame: body.frame };
    }
    if (body.kind === 'star') {
      return { pos: ZERO, vel: ZERO, source: 'kepler', frame: 'ssb' };
    }
    const state = elementsToState(this.elements(id), jd);
    return { pos: state.pos, vel: state.vel, source: 'kepler', frame: body.frame };
  }

  /** State accumulated up the parent chain to the Solar System Barycenter. */
  ssbState(id: string, jd: number): BodyState {
    const body = this.body(id);
    const own = this.propagate(id, body, jd);
    if (body.frame === 'ssb' || !body.parent) return own;
    const parent = this.ssbState(body.parent, jd);
    return { pos: add(parent.pos, own.pos), vel: add(parent.vel, own.vel), source: own.source, frame: 'ssb' };
  }

  /** Position and velocity relative to the Sun's centre. */
  heliocentricState(id: string, jd: number): BodyState {
    const own = this.ssbState(id, jd);
    if (id === 'sun') return { pos: ZERO, vel: ZERO, source: own.source, frame: 'ssb' };
    const sun = this.ssbState('sun', jd);
    return { pos: sub(own.pos, sun.pos), vel: sub(own.vel, sun.vel), source: own.source, frame: 'ssb' };
  }

  /** Distance from the Sun in AU. */
  distanceFromSunAu(id: string, jd: number): number {
    const { pos } = this.heliocentricState(id, jd);
    return Math.hypot(pos[0], pos[1], pos[2]);
  }

  /** Distance between two bodies in AU. */
  distanceAu(a: string, b: string, jd: number): number {
    const pa = this.ssbState(a, jd).pos;
    const pb = this.ssbState(b, jd).pos;
    return Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
  }

  /** Orbital speed in km/s from the stored state vector. */
  speedKmPerSecond(id: string, jd: number): number {
    const { vel } = this.heliocentricState(id, jd);
    return (Math.hypot(vel[0], vel[1], vel[2]) * AU_KM) / 86400;
  }

  /** Keplerian ellipse of a body in its own frame (used for orbit lines). */
  orbitEllipse(id: string, segments = 192): Vec3[] {
    return orbitEllipse(this.elements(id), segments);
  }

  /** Catalog bodies that have no bundle entry (should be empty for a full sync). */
  missingBodies(): string[] {
    return BODY_LIST.filter((b) => !this.bodies[b.id]).map((b) => b.id);
  }

  /** Aggregate view of the bundle's coverage, for the header badge. */
  coverageSummary(jd: number): { covered: number; kepler: number; total: number } {
    const ids = BODY_LIST.filter((b) => this.has(b.id)).map((b) => b.id);
    const covered = ids.filter((id) => this.covers(id, jd)).length;
    return { covered, kepler: ids.length - covered, total: ids.length };
  }
}

export interface FallbackElementsFile {
  generatedAt: string;
  bodies: Record<
    string,
    { kind: BundleBody['kind']; parent: string | null; frame: BundleBody['frame']; elements: OsculatingElements }
  >;
}

/**
 * Build a Kepler-only bundle from `src/data/elements-fallback.json` — the last-resort
 * offline mode (no state tables, every body propagated from its Horizons osculating
 * elements).
 */
export function keplerOnlyBundle(fallback: FallbackElementsFile): EphemerisBundle {
  const bodies: Record<string, BundleBody> = {};
  for (const body of BODY_LIST) {
    const src = fallback.bodies[body.id];
    if (!src) continue;
    bodies[body.id] = {
      kind: src.kind,
      parent: src.parent,
      frame: src.frame,
      horizonsId: BODIES[body.id].horizonsId,
      gm: src.elements.gm,
      elements: src.elements,
      samples: { jd0: 0, dt: 0, count: 0, values: [] } satisfies SampleTable,
    };
  }
  const targets = Object.values(bodies).map((b) => b.elements.epochJd);
  const epoch = targets.length ? targets[0] : 0;
  const minEpoch = targets.length ? Math.min(...targets) : epoch;
  const maxEpoch = targets.length ? Math.max(...targets) : epoch;
  return {
    meta: {
      version: 1,
      generatedAt: fallback.generatedAt,
      generatedAtJd: epoch,
      source: 'Keplerian fallback — Horizons osculating elements (no state tables)',
      frame: 'Ecliptic of J2000.0 (ICRF axes), Solar System Barycenter',
      units: { distance: 'AU', time: 'day (TDB)' },
      center: 'Solar System Barycenter (0); moons relative to their parent body centre',
      windowStartJd: minEpoch,
      windowEndJd: maxEpoch,
      moonWindowStartJd: minEpoch,
      moonWindowEndJd: maxEpoch,
      bodyCount: Object.keys(bodies).length,
      sampleCount: 0,
    },
    bodies,
  };
}

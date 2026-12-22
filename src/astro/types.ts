/** Shape of `public/data/ephemeris.json`, produced by `npm run sync:horizons`. */
import type { BodyKind } from './catalog';
import type { SampleTable } from './hermite';
import type { OsculatingElements } from './kepler';

export interface BundleBody {
  kind: BodyKind;
  parent: string | null;
  /** 'ssb' for Sun/planets/Pluto, 'parent' for moons (relative to the parent's body centre). */
  frame: 'ssb' | 'parent';
  horizonsId: string;
  /** GM of the target system in AU³/day², from the Horizons ELEMENTS header. */
  gm: number;
  elements: OsculatingElements;
  samples: SampleTable;
}

export interface BundleMeta {
  version: number;
  generatedAt: string;
  generatedAtJd: number;
  source: string;
  frame: string;
  units: { distance: string; time: string };
  center: string;
  windowStartJd: number;
  windowEndJd: number;
  moonWindowStartJd: number;
  moonWindowEndJd: number;
  bodyCount: number;
  sampleCount: number;
}

export interface EphemerisBundle {
  meta: BundleMeta;
  bodies: Record<string, BundleBody>;
}

export function isEphemerisBundle(value: unknown): value is EphemerisBundle {
  if (!value || typeof value !== 'object') return false;
  const b = value as Partial<EphemerisBundle>;
  return !!b.meta && !!b.bodies && typeof b.bodies === 'object' && typeof b.meta.generatedAt === 'string';
}

/**
 * Typed view over shared/catalog.json — the single source of truth for every body that
 * the ephemeris pipeline syncs and the scene renders.
 */
import catalogJson from '../../shared/catalog.json';

export type BodyKind = 'star' | 'planet' | 'dwarf' | 'moon';

export interface BodyInfo {
  id: string;
  name: string;
  /** Horizons COMMAND id, e.g. '399' for Earth, '501' for Io. */
  horizonsId: string;
  kind: BodyKind;
  parent: string | null;
  /** Horizons CENTER: 'ssb' or the parent body's id. */
  center: string;
  radiusKm: number;
  /** Sidereal rotation period in hours; negative means retrograde. */
  rotationHours: number;
  axialTiltDeg: number;
  color: string;
  description: string;
  /** IAU north-pole direction (ICRF right ascension / declination, J2000, degrees). */
  pole?: { ra: number; dec: number };
  /** IAU prime-meridian model: W(t) = w0 + rate · (jd − J2000), degrees east of the node. */
  w?: { w0: number; rate: number };
}

export const AU_KM = 149_597_870.7;
/** Earth radius in km — used for the visual scale factor of rendered spheres. */
export const EARTH_RADIUS_KM = 6371.0;

export const BODY_LIST: BodyInfo[] = catalogJson.bodies as BodyInfo[];
export const BODIES: Record<string, BodyInfo> = Object.fromEntries(BODY_LIST.map((b) => [b.id, b]));

/** Sun + planets + Pluto, in heliocentric distance order. */
export const SOLAR_SYSTEM: BodyInfo[] = BODY_LIST.filter((b) => b.kind !== 'moon');
export const PLANETS: BodyInfo[] = BODY_LIST.filter((b) => b.kind === 'planet');
export const MOONS: BodyInfo[] = BODY_LIST.filter((b) => b.kind === 'moon');

export const MOONS_BY_PARENT: Record<string, BodyInfo[]> = MOONS.reduce<Record<string, BodyInfo[]>>((acc, moon) => {
  const key = moon.parent ?? 'unknown';
  (acc[key] ??= []).push(moon);
  return acc;
}, {});

/** Bodies that orbit the Sun directly (planets, Pluto) — used for orbit lines and labels. */
export const HELIOCENTRIC_BODIES: BodyInfo[] = SOLAR_SYSTEM.filter((b) => b.kind !== 'star');

export function childrenOf(id: string): BodyInfo[] {
  return MOONS_BY_PARENT[id] ?? [];
}

export function parentOf(id: string): BodyInfo | undefined {
  const parent = BODIES[id]?.parent;
  return parent ? BODIES[parent] : undefined;
}

/** Mean radius expressed in AU (real, unscaled). */
export function radiusAu(body: BodyInfo): number {
  return body.radiusKm / AU_KM;
}

/**
 * Scene scaling. Positions are always true-to-ephemeris (1 scene unit = 1 AU); only the
 * *rendered* sizes of bodies and the spacing of moon systems are exaggerated, because at
 * true scale planets are smaller than a pixel.
 *
 *   planets  : radius × PLANET_RADIUS_SCALE (≈240×) — keeps planet-to-planet ratios real
 *   Sun      : fixed visual radius so Mercury's orbit is not swallowed
 *   moons    : radius from the real moon/planet ratio (clamped), orbit radius log-mapped
 *              into [MOON_ORBIT_MIN, MOON_ORBIT_MAX] × the parent's visual radius
 */
import type { Ephemeris } from '../astro/ephemeris';
import { BODIES, BODY_LIST, childrenOf, radiusAu, type BodyInfo } from '../astro/catalog';

export const SUN_VISUAL_RADIUS_AU = 0.12;
export const PLANET_RADIUS_SCALE = 240;
/** Innermost moon orbit clears Saturn's A ring (2.28 planet radii) with margin. */
export const MOON_ORBIT_MIN_RADII = 2.6;
export const MOON_ORBIT_MAX_RADII = 5.4;
export const MOON_RADIUS_MIN_RATIO = 0.03;
export const MOON_RADIUS_MAX_RATIO = 0.28;

export interface SceneScales {
  /** Visual radius in AU for every body. */
  visualRadius: Record<string, number>;
  /** Multiplier applied to a moon's parent-relative position vector. */
  moonOrbitScale: Record<string, number>;
}

function baseVisualRadius(body: BodyInfo, scales: SceneScales): number {
  if (body.kind === 'star') return SUN_VISUAL_RADIUS_AU;
  if (body.kind === 'moon') {
    const parent = BODIES[body.parent ?? ''];
    const parentRadius = scales.visualRadius[parent.id] ?? baseVisualRadius(parent, scales);
    const ratio = body.radiusKm / parent.radiusKm;
    return Math.min(
      parentRadius * MOON_RADIUS_MAX_RATIO,
      Math.max(parentRadius * MOON_RADIUS_MIN_RATIO, parentRadius * ratio)
    );
  }
  return radiusAu(body) * PLANET_RADIUS_SCALE;
}

export function computeSceneScales(ephemeris: Ephemeris): SceneScales {
  const visualRadius: Record<string, number> = {};
  const moonOrbitScale: Record<string, number> = {};

  for (const body of BODY_LIST) {
    visualRadius[body.id] = baseVisualRadius(body, { visualRadius, moonOrbitScale });
  }

  for (const parent of BODY_LIST) {
    const moons = childrenOf(parent.id);
    if (!moons.length) continue;
    const parentRadius = visualRadius[parent.id];
    const semiMajors = moons.map((moon) => ephemeris.elements(moon.id).a);
    const minA = Math.min(...semiMajors);
    const maxA = Math.max(...semiMajors);
    const logSpan = maxA > minA ? Math.log(maxA / minA) : 1;
    moons.forEach((moon, index) => {
      const a = semiMajors[index];
      const t = maxA > minA ? Math.log(a / minA) / logSpan : 0.5;
      const visualOrbit = parentRadius * (MOON_ORBIT_MIN_RADII + (MOON_ORBIT_MAX_RADII - MOON_ORBIT_MIN_RADII) * t);
      moonOrbitScale[moon.id] = visualOrbit / a;
    });
  }

  return { visualRadius, moonOrbitScale };
}

/** Convert an AU value to a human-friendly kilometre string. */
export function auToKm(au: number): number {
  return au * 149_597_870.7;
}

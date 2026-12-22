import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PLANETS } from '../astro/catalog';
import manifest from './textures.json';

/**
 * Integrity checks for the planetary surface maps: every map named in the manifest must be
 * present in public/textures/, be a real JPEG/PNG, and every planet must have an albedo map
 * (the procedural shader is only a fallback for bodies without one).
 */
const publicDir = path.resolve(process.cwd(), 'public');

interface Manifest {
  source: string;
  attribution: string;
  projection: string;
  maps: Record<string, Record<string, string>>;
}

const data = manifest as Manifest;

function headBytes(file: string): number[] {
  return [...readFileSync(file).subarray(0, 4)];
}

describe('texture manifest', () => {
  it('declares a source and attribution', () => {
    expect(data.source).toMatch(/Solar System Scope/);
    expect(data.attribution).toMatch(/CC BY 4\.0/);
    expect(data.projection).toMatch(/equirectangular/);
  });

  it('covers all 8 planets with an albedo (colour) map', () => {
    for (const planet of PLANETS) {
      expect(data.maps[planet.id]?.albedo, `${planet.id} albedo map`).toBeTruthy();
    }
    // Earth's supporting layers, Saturn's ring strip and the Moon
    expect(data.maps.earth.night).toBeTruthy();
    expect(data.maps.earth.clouds).toBeTruthy();
    expect(data.maps.saturn.ring).toBeTruthy();
    expect(data.maps.moon?.albedo).toBeTruthy();
    expect(data.maps.sun?.sun).toBeTruthy();
  });

  it('points every manifest entry at a real JPEG/PNG file in public/textures', () => {
    const entries = Object.entries(data.maps).flatMap(([body, roles]) =>
      Object.entries(roles).map(([role, relPath]) => ({ body, role, relPath }))
    );
    expect(entries.length).toBeGreaterThanOrEqual(13);
    for (const { body, role, relPath } of entries) {
      const file = path.join(publicDir, relPath);
      expect(relPath.startsWith('textures/'), `${body}:${role} path`).toBe(true);
      const info = statSync(file); // throws if the file is missing
      expect(info.size, `${body}:${role} size`).toBeGreaterThan(8 * 1024);
      const [b0, b1, b2, b3] = headBytes(file);
      const jpeg = b0 === 0xff && b1 === 0xd8;
      const png = b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47;
      expect(jpeg || png, `${body}:${role} must be a JPEG or PNG`).toBe(true);
    }
  });

  it('keeps only known map roles', () => {
    const roles = new Set(['albedo', 'night', 'clouds', 'ring', 'sun']);
    for (const [body, map] of Object.entries(data.maps)) {
      for (const role of Object.keys(map)) expect(roles.has(role), `${body}:${role}`).toBe(true);
    }
  });
});

import type { PlanetLook } from './materials/planetMaterial';

/**
 * Look-dev presets for every catalog body, keyed by body id. Colours are sRGB hex values
 * converted to linear by the shader; the numbers were tuned for the ACES tonemap in
 * shaders/common.glsl.ts.
 */
export const PLANET_LOOKS: Record<string, PlanetLook> = {
  mercury: {
    surface: 'rocky', albedoA: '#7d7772', albedoB: '#b3ada5', albedoC: '#514b47',
    roughness: 0.95, noiseScale: 4.4, contrast: 0.45, bump: 0.34, seed: 1.3,
  },
  venus: {
    surface: 'gas', albedoA: '#c9a25c', albedoB: '#f0dcae', albedoC: '#f6e8c8',
    roughness: 0.86, noiseScale: 2.1, bands: 2.2, turbulence: 0.9, contrast: 0.85, bump: 0.02, seed: 2.1,
    atmosphere: { color: '#f2d79a', strength: 0.55, power: 2.2 },
  },
  earth: {
    surface: 'terrestrial', albedoA: '#2f6a33', albedoB: '#b09462', albedoC: '#8aa06a',
    roughness: 0.6, noiseScale: 1.65, turbulence: 0.72, bump: 0.05, seed: 3.7,
    atmosphere: { color: '#6fb0ff', strength: 0.95, power: 2.3 },
    nightColor: '#ffb45a', nightStrength: 0.5,
  },
  moon: {
    surface: 'rocky', albedoA: '#84817d', albedoB: '#c0bcb6', albedoC: '#55524f',
    roughness: 0.96, noiseScale: 3.1, contrast: 0.42, bump: 0.3, seed: 4.2,
  },
  mars: {
    surface: 'rocky', albedoA: '#9c4622', albedoB: '#cf7d4c', albedoC: '#592c1a',
    roughness: 0.92, noiseScale: 2.9, contrast: 0.44, bump: 0.28, poleIce: 0.2, seed: 5.6,
    atmosphere: { color: '#e0a070', strength: 0.3, power: 3.0 },
  },
  phobos: {
    surface: 'rocky', albedoA: '#655c53', albedoB: '#8b8176', albedoC: '#3f3833',
    roughness: 0.97, noiseScale: 5.0, contrast: 0.5, bump: 0.42, seed: 6.4,
  },
  deimos: {
    surface: 'rocky', albedoA: '#72685e', albedoB: '#968c81', albedoC: '#4a433d',
    roughness: 0.97, noiseScale: 5.2, contrast: 0.5, bump: 0.38, seed: 7.1,
  },
  jupiter: {
    surface: 'gas', albedoA: '#b08256', albedoB: '#e8d5b3', albedoC: '#c89164',
    roughness: 0.62, noiseScale: 1.9, bands: 6.5, turbulence: 0.5, contrast: 1.05, bump: 0.0, seed: 11.4,
    spot: { latDeg: -22, lonDeg: 42, radius: 0.36, strength: 0.95, color: '#b94d35' },
    atmosphere: { color: '#e8c79a', strength: 0.35, power: 2.6 },
  },
  io: {
    surface: 'rocky', albedoA: '#ddbf3c', albedoB: '#c48f2a', albedoC: '#6b441c',
    roughness: 0.8, noiseScale: 3.3, contrast: 0.52, bump: 0.24, seed: 12.7,
  },
  europa: {
    surface: 'icy', albedoA: '#d6e0e8', albedoB: '#b3c6d6', albedoC: '#a2634a',
    roughness: 0.4, noiseScale: 2.6, bump: 0.12, seed: 13.2,
  },
  ganymede: {
    surface: 'icy', albedoA: '#8b8174', albedoB: '#b4a999', albedoC: '#554d44',
    roughness: 0.76, noiseScale: 2.8, bump: 0.2, seed: 14.5,
  },
  callisto: {
    surface: 'rocky', albedoA: '#4a423a', albedoB: '#6b5f54', albedoC: '#a89b8c',
    roughness: 0.95, noiseScale: 4.1, contrast: 0.42, bump: 0.34, seed: 15.8,
  },
  saturn: {
    surface: 'gas', albedoA: '#d8b982', albedoB: '#f5e8c8', albedoC: '#e2c78e',
    roughness: 0.7, noiseScale: 1.7, bands: 5.2, turbulence: 0.55, contrast: 1.1, bump: 0.0, seed: 21.3,
    ring: { inner: 1.24, outer: 2.28, opacity: 0.95 },
    atmosphere: { color: '#ecd6a2', strength: 0.3, power: 2.6 },
  },
  mimas: {
    surface: 'icy', albedoA: '#b0b0ad', albedoB: '#d2d2ce', albedoC: '#868684',
    roughness: 0.82, noiseScale: 3.2, bump: 0.3, seed: 22.4,
  },
  enceladus: {
    surface: 'icy', albedoA: '#e4f1f6', albedoB: '#cbe1ec', albedoC: '#9dc0d4',
    roughness: 0.36, noiseScale: 2.7, bump: 0.16, seed: 23.6,
  },
  tethys: {
    surface: 'icy', albedoA: '#ccd2d6', albedoB: '#e2e7e9', albedoC: '#98a1a6',
    roughness: 0.6, noiseScale: 3.0, bump: 0.2, seed: 24.2,
  },
  dione: {
    surface: 'icy', albedoA: '#c0bdb7', albedoB: '#dad7d1', albedoC: '#98938e',
    roughness: 0.62, noiseScale: 3.1, bump: 0.22, seed: 25.7,
  },
  rhea: {
    surface: 'icy', albedoA: '#b2afa9', albedoB: '#cdcac4', albedoC: '#8a8681',
    roughness: 0.68, noiseScale: 3.0, bump: 0.24, seed: 26.1,
  },
  titan: {
    surface: 'gas', albedoA: '#c48c3f', albedoB: '#e6b264', albedoC: '#efcd96',
    roughness: 0.82, noiseScale: 1.8, bands: 1.6, turbulence: 0.7, contrast: 0.8, bump: 0.0, seed: 27.5,
    atmosphere: { color: '#f0a84c', strength: 0.75, power: 2.1 },
  },
  iapetus: {
    surface: 'rocky', albedoA: '#6a5f55', albedoB: '#877c70', albedoC: '#d6d0c6',
    roughness: 0.95, noiseScale: 3.5, contrast: 0.5, bump: 0.3, seed: 28.3,
  },
  uranus: {
    surface: 'ice', albedoA: '#86c8d1', albedoB: '#b4e0e5', albedoC: '#d2eef1',
    roughness: 0.78, noiseScale: 1.6, bands: 3.2, turbulence: 0.3, contrast: 0.8, bump: 0.0, seed: 31.2,
    atmosphere: { color: '#9fe0e8', strength: 0.55, power: 2.5 },
  },
  miranda: {
    surface: 'icy', albedoA: '#b4b8bc', albedoB: '#ced2d4', albedoC: '#8b9094',
    roughness: 0.8, noiseScale: 3.4, bump: 0.3, seed: 32.6,
  },
  ariel: {
    surface: 'icy', albedoA: '#c2c4c4', albedoB: '#d8dada', albedoC: '#9b9e9e',
    roughness: 0.66, noiseScale: 3.0, bump: 0.2, seed: 33.4,
  },
  umbriel: {
    surface: 'icy', albedoA: '#8c8d8f', albedoB: '#a4a6a8', albedoC: '#6c6e70',
    roughness: 0.9, noiseScale: 3.1, bump: 0.26, seed: 34.8,
  },
  titania: {
    surface: 'icy', albedoA: '#b2aca4', albedoB: '#c9c2b8', albedoC: '#878179',
    roughness: 0.76, noiseScale: 3.0, bump: 0.24, seed: 35.1,
  },
  oberon: {
    surface: 'icy', albedoA: '#989087', albedoB: '#b1a99f', albedoC: '#736b64',
    roughness: 0.86, noiseScale: 3.2, bump: 0.28, seed: 36.5,
  },
  neptune: {
    surface: 'ice', albedoA: '#3a63d6', albedoB: '#6a97e6', albedoC: '#a6c4f4',
    roughness: 0.76, noiseScale: 1.6, bands: 3.8, turbulence: 0.4, contrast: 0.8, bump: 0.0, seed: 41.7,
    spot: { latDeg: -20, lonDeg: 130, radius: 0.3, strength: 0.6, color: '#233a86' },
    atmosphere: { color: '#6f9bff', strength: 0.6, power: 2.4 },
  },
  triton: {
    surface: 'icy', albedoA: '#cec0b8', albedoB: '#e4d8d0', albedoC: '#a48e86',
    roughness: 0.58, noiseScale: 2.8, bump: 0.18, seed: 42.9,
  },
  pluto: {
    surface: 'rocky', albedoA: '#a8927e', albedoB: '#d6c3ad', albedoC: '#6b5748',
    roughness: 0.9, noiseScale: 3.0, contrast: 0.44, bump: 0.2, poleIce: 0.1, seed: 51.3,
  },
  charon: {
    surface: 'rocky', albedoA: '#8b8682', albedoB: '#aca6a1', albedoC: '#66615d',
    roughness: 0.95, noiseScale: 3.2, contrast: 0.42, bump: 0.26, seed: 52.7,
  },
};

export function lookFor(id: string): PlanetLook | undefined {
  return PLANET_LOOKS[id];
}

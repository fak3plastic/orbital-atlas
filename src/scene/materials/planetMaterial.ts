import * as THREE from 'three';
import { NOISE_GLSL, TONEMAP_GLSL } from '../shaders/common.glsl';
import type { BodyMaps } from '../textures';

/**
 * Cook-Torrance PBR planetary surface shader.
 *
 *  - GGX/Trowbridge-Reitz NDF, Smith-GGX geometry term, Schlick Fresnel
 *  - procedural albedo / roughness / bump from 3D simplex noise in *object space*
 *    (no UV seam, and the pattern rotates with the body)
 *  - surface presets: rocky, gas giant, ice giant, terrestrial (oceans + clouds + city
 *    lights), icy moon
 *  - ring shadow projected onto the surface and atmospheric limb scattering
 *
 * Lighting is evaluated in the mesh's local space: `uSunPosLocal` / `uCamPosLocal` are the
 * sun and camera positions transformed into object coordinates by the scene each frame.
 */

export type SurfaceKind = 'rocky' | 'gas' | 'ice' | 'terrestrial' | 'icy';

const SURFACE_INDEX: Record<SurfaceKind, number> = {
  rocky: 0,
  gas: 1,
  ice: 2,
  terrestrial: 3,
  icy: 4,
};

export interface PlanetLook {
  surface: SurfaceKind;
  /** Base / secondary / accent albedo (hex, interpreted as sRGB). */
  albedoA: string;
  albedoB: string;
  albedoC?: string;
  roughness: number;
  /** Sun-facing specular reflectance at normal incidence. */
  f0?: number;
  noiseScale?: number;
  contrast?: number;
  /** Number of latitude bands for gas/ice giants (0 = none). */
  bands?: number;
  turbulence?: number;
  bump?: number;
  poleIce?: number;
  spot?: { latDeg: number; lonDeg: number; radius: number; strength: number; color: string };
  atmosphere?: { color: string; strength: number; power: number };
  nightColor?: string;
  nightStrength?: number;
  /** Cloud opacity when a cloud map is bound (terrestrial bodies). */
  cloudAmount?: number;
  /** Ring annulus in planet radii (also drives the ring shadow on the surface). */
  ring?: { inner: number; outer: number; opacity: number };
  seed?: number;
}

const VERTEX_SHADER = /* glsl */ `
varying vec3 vObjPos;
varying vec3 vObjNormal;
varying vec2 vUv;

void main() {
  vObjPos = position;
  vObjNormal = normal;
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAGMENT_HEAD = /* glsl */ `
precision highp float;

uniform vec3 uSunPosLocal;
uniform vec3 uCamPosLocal;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform float uExposure;
uniform float uTime;
uniform float uSurface;
uniform vec3 uAlbedoA;
uniform vec3 uAlbedoB;
uniform vec3 uAlbedoC;
uniform float uNoiseScale;
uniform float uRoughness;
uniform float uContrast;
uniform float uBands;
uniform float uTurbulence;
uniform float uBump;
uniform float uPoleIce;
uniform float uF0;
uniform float uSeed;
uniform vec4 uSpot;
uniform vec3 uSpotColor;
uniform vec3 uAtmoColor;
uniform float uAtmoStrength;
uniform float uAtmoPower;
uniform vec3 uNightColor;
uniform float uNightStrength;
uniform vec4 uRing;
uniform sampler2D uAlbedoMap;
uniform sampler2D uNightMap;
uniform sampler2D uCloudMap;
uniform float uUseAlbedo;
uniform float uUseNight;
uniform float uUseClouds;
uniform float uCloudAmount;

varying vec3 vObjPos;
varying vec3 vObjNormal;
varying vec2 vUv;

${NOISE_GLSL}
${TONEMAP_GLSL}

vec3 spotDirection(vec4 spot) {
  return vec3(cos(spot.x) * cos(spot.y), sin(spot.x), cos(spot.x) * sin(spot.y));
}
`;

const FRAGMENT_SURFACE = /* glsl */ `
void main() {
  vec3 p = normalize(vObjPos);
  vec3 N = normalize(vObjNormal);
  float lat = asin(clamp(p.y, -1.0, 1.0));

  vec3 albedo = uAlbedoA;
  float roughness = uRoughness;
  float nightMask = 0.0;
  float waterMask = 0.0;
  float cloudCover = 0.0;
  float bumpMask = 1.0;

  if (uUseAlbedo > 0.5) {
    // ---------- real equirectangular surface map (2K, sRGB decoded by the sampler) ----------
    vec3 mapAlbedo = texture2D(uAlbedoMap, vUv).rgb;
    albedo = mapAlbedo;

    if (uSurface > 2.5 && uSurface < 3.5) {
      // terrestrial: water is the blue-dominant pixels; clouds come from the cloud map
      waterMask = clamp((mapAlbedo.b - mapAlbedo.r) * 3.4, 0.0, 1.0);
      float rawClouds = uUseClouds > 0.5 ? texture2D(uCloudMap, vUv + vec2(uTime * 0.01, 0.0)).r : 0.0;
      cloudCover = smoothstep(0.02, 0.72, rawClouds) * uCloudAmount;
      albedo = mix(albedo, vec3(0.82, 0.86, 0.90), cloudCover);
      roughness = mix(mix(0.86, 0.15, waterMask), 0.92, cloudCover);
      nightMask = 1.0 - cloudCover;
      bumpMask = 1.0 - waterMask; // oceans are smoother than land
    } else if (uSurface > 0.5 && uSurface < 2.5) {
      // gas / ice giants: map + faint zonal streak detail for close-ups
      float streak = fbm(vec3(p.x * uNoiseScale * 3.0, lat * uNoiseScale * 9.0, p.z * uNoiseScale * 3.0) + uSeed);
      albedo *= 0.955 + 0.09 * streak;
    } else {
      // rocky / icy bodies: map + subtle procedural grain
      float grain = fbm(p * uNoiseScale * 4.0 + uSeed);
      albedo *= 0.93 + 0.14 * grain;
    }
  } else if (uSurface > 0.5 && uSurface < 2.5) {
    // ---------- gas & ice giants: turbulent latitude bands + storm spot ----------
    float warp = fbm(vec3(p.x * uNoiseScale, p.y * uNoiseScale * 0.3, p.z * uNoiseScale) + uSeed);
    float swirl = fbm(p * uNoiseScale * 1.8 + uSeed + 21.0);
    float lon = atan(p.z, p.x);
    float bandCoord = lat * uBands + (warp * 0.5 + swirl * 0.22) * uTurbulence;
    bandCoord += 0.2 * sin(lon * 2.0 + warp * 2.5 + uSeed) + sin(lat * 5.0) * 0.1;
    float band = sin(bandCoord * 6.28318);
    float fineBand = sin(bandCoord * 6.28318 * 2.7 + 1.3) * 0.32;
    albedo = mix(uAlbedoA, uAlbedoB, smoothstep(-uContrast, uContrast, band + fineBand));
    // Zonal streaks: noise stretched along lines of latitude breaks up the symmetry
    float streak = fbm(vec3(p.x * uNoiseScale * 2.4, lat * uNoiseScale * 5.5, p.z * uNoiseScale * 2.4) + uSeed + 31.0);
    albedo *= 0.9 + 0.2 * streak;
    float fine = fbm(p * uNoiseScale * 3.3 + uSeed + 9.0);
    albedo = mix(albedo, uAlbedoC, smoothstep(0.25, 0.85, fine) * 0.22);
    float spotDist = acos(clamp(dot(p, spotDirection(uSpot)), -1.0, 1.0));
    float spotMask = (1.0 - smoothstep(uSpot.z * 0.35, uSpot.z, spotDist)) * uSpot.w;
    albedo = mix(albedo, uSpotColor, spotMask * (0.7 + 0.3 * swirl));
    if (uSurface > 1.5) {
      // ice giants: softer, high-altitude haze
      albedo = mix(albedo, uAlbedoB, 0.18 * smoothstep(0.2, 0.9, swirl));
    }
  } else if (uSurface > 2.5 && uSurface < 3.5) {
    // ---------- terrestrial: oceans, continents, ice caps, clouds, night lights ----------
    float continent = fbm(p * uNoiseScale + uSeed) + 0.35 * fbm(p * uNoiseScale * 0.55 + 3.0);
    float isLand = smoothstep(0.02, 0.11, continent);
    vec3 ocean = mix(vec3(0.003, 0.014, 0.055), vec3(0.008, 0.06, 0.16), smoothstep(-0.35, 0.05, continent));
    float biome = fbm(p * uNoiseScale * 2.2 + 17.0) * 0.5 + 0.5;
    float arid = smoothstep(0.42, 0.75, biome + 0.22 * cos(lat * 1.8) + 0.1 * abs(sin(lat * 3.0)));
    albedo = mix(ocean, mix(uAlbedoA, uAlbedoB, arid), isLand);
    float ice = smoothstep(1.05, 1.25, abs(lat));
    albedo = mix(albedo, vec3(0.75, 0.82, 0.88), ice);
    float clouds = smoothstep(0.1, 0.55, fbm(p * uNoiseScale * 1.9 + uSeed + vec3(uTime * 0.004, 0.0, 0.0)));
    clouds *= uTurbulence;
    albedo = mix(albedo, vec3(0.78, 0.82, 0.86), clouds);
    roughness = mix(mix(0.18, 0.88, isLand), 0.92, clouds);
    // City lights cluster into populated regions instead of covering every coastline.
    float settlements = smoothstep(0.55, 0.95, fbm(p * 9.0 + 4.0) * 0.5 + 0.5);
    nightMask = isLand * (1.0 - clouds) * (1.0 - ice) * settlements;
  } else if (uSurface > 3.5) {
    // ---------- icy moons: bright ice with fracture networks ----------
    float iceBase = fbm(p * uNoiseScale + uSeed) * 0.5 + 0.5;
    float cracks = ridged(p * uNoiseScale * 2.4 + 5.0);
    albedo = mix(uAlbedoA, uAlbedoB, smoothstep(0.28, 0.78, iceBase));
    albedo = mix(albedo, uAlbedoC, smoothstep(0.5, 0.88, cracks) * 0.4);
  } else {
    // ---------- rocky bodies: regolith mottling + crater-like ridges + polar caps ----------
    float mottled = fbm(p * uNoiseScale + uSeed);
    float craters = ridged(p * uNoiseScale * 2.3 + 11.0);
    albedo = mix(uAlbedoA, uAlbedoB, smoothstep(-uContrast, uContrast, mottled));
    albedo = mix(albedo, uAlbedoC, smoothstep(0.35, 0.9, craters) * 0.45);
    float cap = smoothstep(1.0 - uPoleIce, 1.0 - uPoleIce * 0.55, abs(lat));
    albedo = mix(albedo, vec3(0.82, 0.84, 0.86), cap * step(0.001, uPoleIce));
  }

  // ---- bump-mapped normal from finite differences of the procedural height field
  // (masked by bumpMask so mapped oceans stay flat and glossy)
  float h0 = fbm3(p * uNoiseScale + uSeed);
  vec3 up = abs(p.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 t1 = normalize(cross(p, up));
  vec3 t2 = cross(p, t1);
  float eps = 0.04;
  float h1 = fbm3(normalize(p + t1 * eps) * uNoiseScale + uSeed);
  float h2 = fbm3(normalize(p + t2 * eps) * uNoiseScale + uSeed);
  N = normalize(N - (uBump * bumpMask) * ((h1 - h0) * t1 + (h2 - h0) * t2));
`;

const FRAGMENT_LIGHTING = /* glsl */ `
  // ---- ring shadow cast on the surface (ring plane is the local XZ plane) ----
  float sunVis = 1.0;
  if (uRing.w > 0.5) {
    vec3 Ls = normalize(uSunPosLocal - vObjPos);
    if (abs(Ls.y) > 1e-4) {
      float t = -vObjPos.y / Ls.y;
      if (t > 0.0) {
        float r = length((vObjPos + Ls * t).xz);
        float inRing = smoothstep(uRing.x, uRing.x + 0.03, r) * (1.0 - smoothstep(uRing.y - 0.03, uRing.y, r));
        float bands = 0.6 + 0.4 * sin(r * 46.0) * sin(r * 17.0 + 1.3);
        float gapCentre = mix(uRing.x, uRing.y, 0.72);
        float gap = 0.12 + 0.88 * smoothstep(0.0, 0.07, abs(r - gapCentre));
        sunVis = 1.0 - 0.85 * uRing.z * inRing * bands * gap;
      }
    }
  }

  // ---- Cook-Torrance direct lighting ----
  vec3 L = normalize(uSunPosLocal - vObjPos);
  vec3 V = normalize(uCamPosLocal - vObjPos);
  vec3 H = normalize(L + V);
  float NdotL = max(dot(N, L), 0.0);
  float NdotV = max(dot(N, V), 1e-3);
  float NdotH = max(dot(N, H), 0.0);
  float VdotH = max(dot(V, H), 0.0);

  float alpha = roughness * roughness;
  float alpha2 = alpha * alpha;
  float denom = NdotH * NdotH * (alpha2 - 1.0) + 1.0;
  float D = alpha2 / (3.14159265 * denom * denom);
  float k = (roughness + 1.0) * (roughness + 1.0) / 8.0;
  float G = (NdotL / (NdotL * (1.0 - k) + k)) * (NdotV / (NdotV * (1.0 - k) + k));
  vec3 F0 = vec3(uF0);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - VdotH, 5.0);
  vec3 specular = (D * G * F) / (4.0 * NdotL * NdotV + 1e-3);
  vec3 diffuse = albedo * (1.0 - F);
  vec3 color = (diffuse + specular) * uSunColor * uSunIntensity * NdotL * sunVis;
  // gas and ice giants show soft limb darkening instead of a hard silhouette
  if (uSurface > 0.5 && uSurface < 2.5) {
    color *= mix(0.7, 1.0, pow(NdotV, 0.45));
  }

  // faint ambient so the night side never goes fully black
  color += albedo * 0.03 * (0.65 + 0.35 * N.y);
  // night-side emission (city lights) — from the night map when present, else procedural
  float nightSide = smoothstep(0.12, -0.15, dot(N, L));
  vec3 nightEmission = uNightColor * nightMask;
  if (uUseNight > 0.5) nightEmission = texture2D(uNightMap, vUv).rgb * (1.0 - cloudCover * 0.9);
  color += nightEmission * uNightStrength * nightSide;
  // atmospheric limb scattering
  float rim = pow(1.0 - NdotV, uAtmoPower) * smoothstep(-0.25, 0.45, dot(N, L));
  color += uAtmoColor * rim * uAtmoStrength;

  gl_FragColor = vec4(encodeOutput(color, uExposure), 1.0);
}
`;

const FRAGMENT_SHADER = [FRAGMENT_HEAD, FRAGMENT_SURFACE, FRAGMENT_LIGHTING].join('\n');

const srgb = (hex: string | undefined, fallback: string) => new THREE.Color(hex ?? fallback).convertSRGBToLinear();

export interface PlanetUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uSunPosLocal: THREE.IUniform<THREE.Vector3>;
  uCamPosLocal: THREE.IUniform<THREE.Vector3>;
  uTime: THREE.IUniform<number>;
}

/** 1×1 white texture bound to map samplers until (or unless) a real map is supplied. */
const PLACEHOLDER_TEXTURE = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
PLACEHOLDER_TEXTURE.needsUpdate = true;

/**
 * Build the PBR surface material for one body. Mesh radius is expected to be 1 (unit sphere).
 * When `maps` contains a real equirectangular surface map the shader samples it instead of
 * synthesising the albedo; roughness, bump, night lights and clouds are derived from the
 * maps as well (see FRAGMENT_SURFACE).
 */
export function createPlanetMaterial(look: PlanetLook, maps?: BodyMaps): THREE.ShaderMaterial {
  const ring = look.ring;
  const spot = look.spot;
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uSunPosLocal: { value: new THREE.Vector3(1e3, 0, 0) },
      uCamPosLocal: { value: new THREE.Vector3(0, 0, 3) },
      uSunColor: { value: new THREE.Color(1.0, 0.96, 0.9) },
      uSunIntensity: { value: Math.PI },
      uExposure: { value: 1.0 },
      uTime: { value: 0 },
      uSurface: { value: SURFACE_INDEX[look.surface] },
      uAlbedoA: { value: srgb(look.albedoA, '#808080') },
      uAlbedoB: { value: srgb(look.albedoB, '#a0a0a0') },
      uAlbedoC: { value: srgb(look.albedoC, look.albedoB) },
      uNoiseScale: { value: look.noiseScale ?? 3.0 },
      uRoughness: { value: look.roughness },
      uContrast: { value: look.contrast ?? 0.35 },
      uBands: { value: look.bands ?? 0 },
      uTurbulence: { value: look.turbulence ?? 0 },
      uBump: { value: look.bump ?? 0.1 },
      uPoleIce: { value: look.poleIce ?? 0 },
      uF0: { value: look.f0 ?? 0.035 },
      uSeed: { value: look.seed ?? 0 },
      uSpot: {
        value: new THREE.Vector4(
          spot ? (spot.latDeg * Math.PI) / 180 : 0,
          spot ? (spot.lonDeg * Math.PI) / 180 : 0,
          spot ? spot.radius : 0.2,
          spot ? spot.strength : 0
        ),
      },
      uSpotColor: { value: srgb(spot?.color, '#b3532f') },
      uAtmoColor: { value: srgb(look.atmosphere?.color, '#7fb4ff') },
      uAtmoStrength: { value: look.atmosphere?.strength ?? 0 },
      uAtmoPower: { value: look.atmosphere?.power ?? 2.5 },
      uNightColor: { value: srgb(look.nightColor, '#ffb45a') },
      uNightStrength: { value: look.nightStrength ?? 0 },
      uRing: {
        value: new THREE.Vector4(ring ? ring.inner : 1.2, ring ? ring.outer : 2.3, ring ? ring.opacity : 0, ring ? 1 : 0),
      },
      uAlbedoMap: { value: maps?.albedo ?? PLACEHOLDER_TEXTURE },
      uNightMap: { value: maps?.night ?? PLACEHOLDER_TEXTURE },
      uCloudMap: { value: maps?.clouds ?? PLACEHOLDER_TEXTURE },
      uUseAlbedo: { value: maps?.albedo ? 1 : 0 },
      uUseNight: { value: maps?.night ? 1 : 0 },
      uUseClouds: { value: maps?.clouds ? 1 : 0 },
      uCloudAmount: { value: look.cloudAmount ?? 0.9 },
    },
  });
  return material;
}

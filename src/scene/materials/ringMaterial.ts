import * as THREE from 'three';
import { NOISE_GLSL, TONEMAP_GLSL } from '../shaders/common.glsl';

/**
 * Saturn's rings: an optically-thin annulus with procedural radial banding, named gaps
 * (Maxwell, Cassini, Encke), view-angle scattering and the planet's shadow cast across the
 * ring plane. The geometry is a unit-radius disc in the local XZ plane, so the fragment
 * shader works in planet-local coordinates (planet radius = 1) exactly like the planet
 * surface shader.
 */
export interface RingLook {
  inner: number;
  outer: number;
  opacity: number;
  tintA: string;
  tintB: string;
}

const VERTEX_SHADER = /* glsl */ `
varying vec3 vObjPos;

void main() {
  vObjPos = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform vec3 uSunPosLocal;
uniform vec3 uCamPosLocal;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform float uExposure;
uniform vec3 uTintA;
uniform vec3 uTintB;
uniform vec4 uRing; // inner, outer, opacity, seed
uniform sampler2D uRingMap;
uniform float uUseRingMap;

varying vec3 vObjPos;

${NOISE_GLSL}
${TONEMAP_GLSL}

float bandGap(float x, float centre, float halfWidth, float depth) {
  return 1.0 - depth * (1.0 - smoothstep(halfWidth * 0.45, halfWidth, abs(x - centre)));
}

void main() {
  float r = length(vObjPos.xz);
  float rn = (r - uRing.x) / (uRing.y - uRing.x); // 0 at inner edge, 1 at outer edge

  // Radial structure: broad bands + fine ringlets + a little micro breakup
  float broad = 0.5 + 0.5 * sin(r * 150.0 + fbm(vec3(r * 28.0, uRing.w, 0.0)) * 4.0);
  float fine = 0.5 + 0.5 * snoise(vec3(r * 420.0, uRing.w, 3.0));
  float micro = 0.5 + 0.5 * snoise(vec3(r * 1400.0, 0.0, 7.0));
  // Radial optical-depth envelope: faint C ring, dense B ring, thinner A ring
  float envelope = 0.3 + 0.7 * smoothstep(0.14, 0.3, rn) * (1.0 - 0.5 * smoothstep(0.76, 0.86, rn));
  float density = (broad * 0.58 + fine * 0.3 + micro * 0.12) * envelope;
  density = clamp(density * 1.35, 0.0, 1.0);

  // Gaps: Maxwell (rn≈0.2), a faint inner division, Cassini (rn≈0.72), Encke (rn≈0.93)
  float gaps = bandGap(rn, 0.20, 0.020, 0.75);
  gaps *= bandGap(rn, 0.46, 0.030, 0.35);
  gaps *= bandGap(rn, 0.72, 0.055, 0.94);
  gaps *= bandGap(rn, 0.93, 0.014, 0.82);

  // Soft inner/outer edges of the procedural profile
  float edge = smoothstep(0.0, 0.06, rn) * (1.0 - smoothstep(0.88, 1.0, rn));

  float alpha;
  vec3 base;
  if (uUseRingMap > 0.5) {
    // Radial alpha strip (x: inner → outer edge, y: constant): real ring optical depth
    vec4 strip = texture2D(uRingMap, vec2(clamp(rn, 0.0, 1.0), 0.5));
    alpha = clamp(strip.a * (0.88 + 0.24 * micro) * uRing.z, 0.0, 1.0);
    // The strip is a neutral grey ramp — warm it towards the ring's observed beige tint
    base = strip.rgb * vec3(1.14, 1.0, 0.82) * 1.12;
  } else {
    alpha = clamp(density * gaps * edge * uRing.z, 0.0, 1.0);
    base = mix(uTintA, uTintB, smoothstep(0.32, 0.8, density)) * (0.75 + 0.35 * density);
  }

  // Lighting: the ring is a flat annulus with normal +Y in planet-local space
  vec3 p = vec3(vObjPos.x, 0.0, vObjPos.z);
  vec3 L = normalize(uSunPosLocal - p);
  vec3 V = normalize(uCamPosLocal - p);
  float ndl = abs(L.y);

  // Planet's shadow: does the ray from this ring point towards the sun hit the unit sphere?
  float tca = -dot(p, L);
  float sunVis = 1.0;
  if (tca > 0.0) {
    float d2 = max(dot(p, p) - tca * tca, 0.0);
    sunVis = smoothstep(0.94, 1.04, sqrt(d2));
  }

  // Forward-scattering boost when the rings are seen at a shallow angle to the sun
  float scatter = 0.62 + 0.38 * pow(1.0 - abs(dot(vec3(0.0, 1.0, 0.0), V)), 1.6);
  vec3 color = base * uSunColor * uSunIntensity * (0.3 + 0.7 * ndl) * sunVis * scatter;
  color += base * 0.015;

  if (alpha < 0.004) discard;
  gl_FragColor = vec4(encodeOutput(color, uExposure), alpha);
}
`;

const srgb = (hex: string) => new THREE.Color(hex).convertSRGBToLinear();
const PLACEHOLDER_RING = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
PLACEHOLDER_RING.needsUpdate = true;

export function createRingMaterial(look: RingLook, ringMap?: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    uniforms: {
      uSunPosLocal: { value: new THREE.Vector3(1e3, 0, 0) },
      uCamPosLocal: { value: new THREE.Vector3(0, 0, 3) },
      uSunColor: { value: new THREE.Color(1.0, 0.96, 0.9) },
      uSunIntensity: { value: Math.PI },
      uExposure: { value: 1.0 },
      uTintA: { value: srgb(look.tintA) },
      uTintB: { value: srgb(look.tintB) },
      uRing: { value: new THREE.Vector4(look.inner, look.outer, look.opacity, 4.0) },
      uRingMap: { value: ringMap ?? PLACEHOLDER_RING },
      uUseRingMap: { value: ringMap ? 1 : 0 },
    },
  });
}

/** Unit-scale ring geometry lying in the XZ plane (planet radius = 1). */
export function createRingGeometry(inner: number, outer: number, segments = 256): THREE.RingGeometry {
  const geometry = new THREE.RingGeometry(inner, outer, segments, 6);
  geometry.rotateX(-Math.PI / 2);
  return geometry;
}

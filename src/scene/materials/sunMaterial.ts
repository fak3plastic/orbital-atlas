import * as THREE from 'three';
import { NOISE_GLSL, TONEMAP_GLSL } from '../shaders/common.glsl';

/**
 * Emissive photosphere shader for the Sun: animated granulation + ridged convection cells,
 * limb darkening and a bright chromosphere rim. No lighting is applied — the Sun is the
 * light source for every other body in the scene.
 */
const VERTEX_SHADER = /* glsl */ `
varying vec3 vObjPos;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;

void main() {
  vObjPos = position;
  vUv = uv;
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform vec3 uColorHot;
uniform vec3 uColorCool;
uniform float uTime;
uniform float uExposure;
uniform sampler2D uMap;
uniform float uUseMap;

varying vec3 vObjPos;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;

${NOISE_GLSL}
${TONEMAP_GLSL}

void main() {
  vec3 p = normalize(vObjPos);
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  float mu = clamp(dot(N, V), 0.0, 1.0);

  float cells = ridged(p * 8.0 + vec3(0.0, uTime * 0.04, 0.0));
  float granulation = fbm(p * 24.0 + vec3(uTime * 0.11, uTime * 0.07, 0.0));
  float limb = pow(mu, 0.55); // Eddington-style limb darkening

  vec3 color = mix(uColorCool, uColorHot, clamp(limb * 0.72 + cells * 0.38, 0.0, 1.0));
  color *= 1.75 * (0.5 + 0.5 * limb) * (0.82 + 0.34 * granulation + 0.22 * cells);
  // optional photosphere map (sunspots / granulation) modulates the procedural emission
  if (uUseMap > 0.5) {
    float texLum = dot(texture2D(uMap, vUv).rgb, vec3(0.299, 0.587, 0.114));
    color *= 0.62 + 0.72 * texLum;
  }
  color += uColorHot * pow(1.0 - mu, 3.0) * 1.15; // chromosphere glow at the limb

  gl_FragColor = vec4(encodeOutput(color, uExposure), 1.0);
}
`;

const PLACEHOLDER_SUN = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
PLACEHOLDER_SUN.needsUpdate = true;

export function createSunMaterial(sunMap?: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uColorHot: { value: new THREE.Color('#fff4d6').convertSRGBToLinear() },
      uColorCool: { value: new THREE.Color('#ff9d3c').convertSRGBToLinear() },
      uTime: { value: 0 },
      uExposure: { value: 1.0 },
      uMap: { value: sunMap ?? PLACEHOLDER_SUN },
      uUseMap: { value: sunMap ? 1 : 0 },
    },
  });
}

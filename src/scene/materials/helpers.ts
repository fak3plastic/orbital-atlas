import * as THREE from 'three';

/** Soft additive halo sprite texture drawn with a canvas radial gradient. */
export function createGlowTexture(innerColor: string, midColor: string): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0.0, innerColor);
  gradient.addColorStop(0.18, midColor);
  gradient.addColorStop(0.55, 'rgba(255, 170, 70, 0.08)');
  gradient.addColorStop(1.0, 'rgba(255, 140, 40, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** Additive corona sprite placed at the Sun's centre (depth-tested against the photosphere). */
export function createSunGlow(scale: number): THREE.Sprite {
  const material = new THREE.SpriteMaterial({
    map: createGlowTexture('rgba(255, 246, 220, 0.95)', 'rgba(255, 205, 110, 0.55)'),
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.setScalar(scale);
  return sprite;
}

/** Base radius of the star sphere in camera-local units (the scene rescales it to track the far plane). */
export const STARFIELD_BASE_RADIUS = 50;

/**
 * Background starfield: points on a sphere attached to the camera so they never parallax.
 * A third of the stars are concentrated along a tilted great circle to suggest the Milky Way.
 *
 * The points are depth-tested (but write no depth) so any body drawn in front of them
 * occludes them; the scene keeps the sphere just inside the far plane, which makes it
 * farther away than everything else that is visible.
 */
export function createStarfield(count = 4200, radius = STARFIELD_BASE_RADIUS): THREE.Points {
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const color = new THREE.Color();

  const randomDirection = () => {
    const u = Math.random() * 2 - 1;
    const theta = Math.random() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    return [s * Math.cos(theta), u, s * Math.sin(theta)];
  };

  const tilt = 1.05; // galactic-like plane inclined to the ecliptic
  for (let i = 0; i < count; i++) {
    let dir: number[];
    if (i % 3 === 0) {
      const theta = Math.random() * Math.PI * 2;
      const spread = (Math.random() + Math.random() - 1) * 0.16;
      const x = Math.cos(theta);
      const z = Math.sin(theta);
      const y = spread;
      dir = [x, y * Math.cos(tilt) - z * Math.sin(tilt), z * Math.cos(tilt) + y * Math.sin(tilt)];
    } else {
      dir = randomDirection();
    }
    const r = radius * (0.92 + Math.random() * 0.08);
    positions[i * 3] = dir[0] * r;
    positions[i * 3 + 1] = dir[1] * r;
    positions[i * 3 + 2] = dir[2] * r;

    // Stellar colour temperature: mostly white, some blue-white, some warm.
    const temperature = Math.random();
    const hue = temperature < 0.2 ? 0.58 : temperature > 0.85 ? 0.09 : 0.12;
    color.setHSL(hue, temperature < 0.2 || temperature > 0.85 ? 0.55 : 0.15, 0.62 + Math.random() * 0.3);
    const brightness = 0.35 + Math.random() * 0.65;
    colors[i * 3] = color.r * brightness;
    colors[i * 3 + 1] = color.g * brightness;
    colors[i * 3 + 2] = color.b * brightness;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const material = new THREE.PointsMaterial({
    size: 1.65,
    sizeAttenuation: false,
    vertexColors: true,
    transparent: true,
    opacity: 0.95,
    depthTest: true,
    depthWrite: false,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = -1000;
  return points;
}

/** Material for fading motion trails: per-vertex `aFade` (0 = tail, 1 = head). */
export function createTrailMaterial(color: string, opacity = 0.85): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uColor: { value: new THREE.Color(color).convertSRGBToLinear() },
      uOpacity: { value: opacity },
    },
    vertexShader: /* glsl */ `
      attribute float aFade;
      varying float vFade;
      void main() {
        vFade = aFade;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vFade;
      void main() {
        float a = pow(clamp(vFade, 0.0, 1.0), 1.7) * uOpacity;
        gl_FragColor = vec4(uColor * a, a);
      }
    `,
  });
}

/** Thin faint line material for Keplerian orbit ellipses. */
export function createOrbitMaterial(color: string, opacity = 0.32): THREE.LineBasicMaterial {
  return new THREE.LineBasicMaterial({
    color: new THREE.Color(color),
    transparent: true,
    opacity,
    depthWrite: false,
  });
}

/** Luminous ring-and-spoke line material for the ecliptic grid. */
export function createGridMaterial(opacity = 0.22): THREE.LineBasicMaterial {
  return new THREE.LineBasicMaterial({
    color: new THREE.Color('#4f9dc7'),
    transparent: true,
    opacity,
    depthWrite: false,
  });
}

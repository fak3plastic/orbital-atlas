import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { BODIES, BODY_LIST, type BodyInfo } from '../astro/catalog';
import type { Ephemeris } from '../astro/ephemeris';
import { eclipticToScene, meridianSpin, poleDirectionScene, primeMeridianScene } from '../astro/orientation';
import { MAX_FPS, shouldRenderFrame } from './framePacing';
import { julianDateTdb } from '../astro/time';
import {
  createGridMaterial,
  createOrbitMaterial,
  createStarfield,
  createSunGlow,
  createTrailMaterial,
  STARFIELD_BASE_RADIUS,
} from './materials/helpers';
import { createPlanetMaterial, type PlanetLook } from './materials/planetMaterial';
import { createRingGeometry, createRingMaterial } from './materials/ringMaterial';
import { createSunMaterial } from './materials/sunMaterial';
import { lookFor } from './planetLooks';
import { computeSceneScales, type SceneScales } from './scale';
import type { TextureSet } from './textures';

export interface SceneToggles {
  grid: boolean;
  orbitPaths: boolean;
  trails: boolean;
  labels: boolean;
  moons: boolean;
}

export interface SolarSystemSceneOptions {
  container: HTMLElement;
  ephemeris: Ephemeris;
  /** Mutable clock read every frame (`{ nowMs, playing }` is updated by the React loop). */
  clock: { nowMs: number; playing?: boolean };
  /** Preloaded planetary surface maps (bodies without a map fall back to the procedural shader). */
  textures?: TextureSet | null;
  onSelect?: (id: string | null) => void;
  toggles?: Partial<SceneToggles>;
}

interface Trail {
  line: THREE.Line;
  geometry: THREE.BufferGeometry;
  positions: Float32Array;
  fades: Float32Array;
}

interface BodyNode {
  info: BodyInfo;
  anchor: THREE.Group;
  tilt: THREE.Group;
  mesh: THREE.Mesh;
  material?: THREE.ShaderMaterial;
  ring?: THREE.Mesh;
  ringMaterial?: THREE.ShaderMaterial;
  orbitLine?: THREE.Line;
  trail?: Trail;
  label: HTMLDivElement;
  pick: THREE.Mesh;
  visualRadius: number;
  orbitScale: number;
  trailSpanDays: number;
  trailSamples: number;
  /** Signed sidereal rotation period (hours) used for the spin — moons follow the parent's sense. */
  spinHours: number;
  /** Tilt-frame local X / Z axes expressed in the scene frame (for the meridian phase). */
  tiltX: [number, number, number];
  tiltZ: [number, number, number];
  /** True when the body has an IAU pole + prime-meridian model (Sun, planets, Pluto). */
  usesMeridian: boolean;
}

const GRID_RADII = [1, 2, 5, 10, 20, 30, 40, 50];
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Spin-axis direction (scene frame, unit length) for a body. Planets use their IAU pole
 * (RA/Dec → ecliptic → scene); tidally locked moons inherit their parent's pole because
 * their spin axis is (within a few degrees) the parent's axis.
 */
function poleDirection(id: string): [number, number, number] | null {
  const info = BODIES[id];
  if (!info) return null;
  if (info.pole) return poleDirectionScene(info.pole.ra, info.pole.dec);
  if (info.parent) return poleDirection(id === info.parent ? id : info.parent);
  return null;
}

/**
 * Signed rotation period in hours. Moons are tidally locked, so their spin sense follows
 * the parent's (Uranus spins retrograde and so do its moons around Uranus's IAU pole).
 */
function spinHoursFor(info: BodyInfo): number {
  if (info.kind === 'moon' && info.parent) {
    const parent = BODIES[info.parent];
    if (parent) return Math.sign(parent.rotationHours) * Math.abs(info.rotationHours);
  }
  return info.rotationHours;
}
/** Default overview vantage point (AU): close enough to read the inner planets. */
const INITIAL_CAMERA_POSITION = new THREE.Vector3(0, 5.5, 9.5);
const PICK_MATERIAL = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
const FALLBACK_LOOK: PlanetLook = { surface: 'rocky', albedoA: '#8a8580', albedoB: '#b5b0aa', roughness: 0.9 };

/**
 * Imperative Three.js scene. Every body owns an `anchor` group placed in true heliocentric
 * (planets) or parent-relative (moons) coordinates; a visual `tilt` group holds the axial
 * tilt, the spinning surface mesh and — for Saturn — the ring disc. Moon anchors are
 * children of their planet's anchor, so one position update carries the whole system.
 */
export class SolarSystemScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly ephemeris: Ephemeris;

  private readonly container: HTMLElement;
  private readonly clock: { nowMs: number; playing?: boolean };
  private readonly textures: TextureSet | null;
  private readonly onSelect?: (id: string | null) => void;
  private readonly scales: SceneScales;
  private readonly nodes = new Map<string, BodyNode>();
  private readonly pickables: THREE.Object3D[] = [];
  private readonly labelLayer: HTMLDivElement;
  private readonly grid: THREE.Group;
  private readonly orbitRoot: THREE.Group;
  private readonly trailRoot: THREE.Group;
  private readonly sunMaterial: THREE.ShaderMaterial;
  private readonly starfield: THREE.Points;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly resizeObserver: ResizeObserver;
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpC = new THREE.Vector3();

  private toggles: SceneToggles = { grid: true, orbitPaths: true, trails: true, labels: true, moons: true };
  /** Active focus follow; `until` is a wall-clock deadline (seconds) for the camera glide. */
  private focus: { id: string; until: number; desiredDistance: number; desiredDirection: THREE.Vector3 } | null = null;
  private elapsed = 0;
  private lastFrame = performance.now();
  /** Timestamp of the last rendered frame (frame-rate cap). */
  private lastRenderAt = Number.NEGATIVE_INFINITY;
  /** Simulation instant (Julian Date) processed by the last update. */
  private lastJd = Number.NaN;
  /** Set when something other than time or the camera changes; cleared on the next render. */
  private needsRender = true;
  private readonly lastCameraPosition = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly lastCameraQuaternion = new THREE.Quaternion(0, 0, 0, 0);
  private readonly lastTarget = new THREE.Vector3(Infinity, Infinity, Infinity);
  private raf = 0;
  private frameCount = 0;
  private totalFrames = 0;
  private fps = 0;
  private fpsClock = performance.now();
  private disposed = false;
  private pointerDown = { x: 0, y: 0 };

  constructor(options: SolarSystemSceneOptions) {
    this.container = options.container;
    this.ephemeris = options.ephemeris;
    this.clock = options.clock;
    this.textures = options.textures ?? null;
    this.onSelect = options.onSelect;
    this.toggles = { ...this.toggles, ...(options.toggles ?? {}) };
    this.scales = computeSceneScales(options.ephemeris);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setClearColor(0x03050c, 1);
    this.renderer.domElement.className = 'atlas-canvas';
    this.container.appendChild(this.renderer.domElement);

    this.labelLayer = document.createElement('div');
    this.labelLayer.className = 'atlas-labels';
    this.container.appendChild(this.labelLayer);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.002, 400);
    this.camera.position.copy(INITIAL_CAMERA_POSITION);
    this.scene.add(this.camera);
    this.starfield = createStarfield();
    this.camera.add(this.starfield);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.rotateSpeed = 0.55;
    this.controls.zoomSpeed = 0.9;
    this.controls.panSpeed = 0.6;
    this.controls.minDistance = 0.0004;
    this.controls.maxDistance = 150;
    this.controls.screenSpacePanning = true;

    this.orbitRoot = new THREE.Group();
    this.trailRoot = new THREE.Group();
    this.scene.add(this.orbitRoot, this.trailRoot);

    this.grid = this.createGrid();
    this.scene.add(this.grid);

    this.sunMaterial = createSunMaterial(this.textures?.maps.sun?.sun);
    this.buildBodies();
    this.setToggles(this.toggles);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);
    this.resize();

    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.addEventListener('pointerup', this.handlePointerUp);
    this.raf = requestAnimationFrame(this.loop);
  }

  /** Ecliptic reference grid: AU rings plus longitude spokes every 30°. */
  private createGrid(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'ecliptic-grid';
    const segmentCount = 256;
    for (const radius of GRID_RADII) {
      const points: number[] = [];
      for (let i = 0; i <= segmentCount; i++) {
        const angle = (i / segmentCount) * Math.PI * 2;
        points.push(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
      const material = radius === 1 ? createGridMaterial(0.34) : createGridMaterial(0.16);
      const ring = new THREE.Line(geometry, material);
      ring.frustumCulled = false;
      group.add(ring);
    }

    const spokePoints: number[] = [];
    const outer = GRID_RADII[GRID_RADII.length - 1];
    for (let k = 0; k < 12; k++) {
      const angle = (k / 12) * Math.PI * 2;
      const cx = Math.cos(angle);
      const sz = Math.sin(angle);
      spokePoints.push(cx * 0.35, 0, sz * 0.35, cx * outer, 0, sz * outer);
      // tick marks at 1 AU intervals along each spoke
      for (let r = 1; r <= 5; r++) {
        const tangential = 0.06 * (r === 1 ? 1.6 : 1);
        spokePoints.push(cx * r - sz * tangential, 0, sz * r + cx * tangential);
        spokePoints.push(cx * r + sz * tangential, 0, sz * r - cx * tangential);
      }
    }
    const spokeGeometry = new THREE.BufferGeometry();
    spokeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(spokePoints, 3));
    const spokes = new THREE.LineSegments(spokeGeometry, createGridMaterial(0.14));
    spokes.frustumCulled = false;
    group.add(spokes);
    return group;
  }

  private buildBodies(): void {
    const sphere = new THREE.SphereGeometry(1, 64, 44);

    for (const info of BODY_LIST) {
      const isMoon = info.kind === 'moon';
      const anchor = new THREE.Group();
      anchor.name = `anchor:${info.id}`;
      const parentNode = isMoon && info.parent ? this.nodes.get(info.parent) : undefined;
      (parentNode ? parentNode.anchor : this.scene).add(anchor);

      const tilt = new THREE.Group();
      const pole = poleDirection(info.id);
      if (pole) {
        // Orient the group so its local +Y (the spin axis) points at the body's real pole.
        tilt.quaternion.setFromUnitVectors(UP, new THREE.Vector3(pole[0], pole[1], pole[2]).normalize());
      } else {
        tilt.rotation.x = -THREE.MathUtils.degToRad(info.axialTiltDeg);
      }
      // Tilt-frame axes in scene coordinates, used to phase the spin from the primemeridian.
      const tiltBasisX = new THREE.Vector3(1, 0, 0).applyQuaternion(tilt.quaternion);
      const tiltBasisZ = new THREE.Vector3(0, 0, 1).applyQuaternion(tilt.quaternion);
      anchor.add(tilt);

      const visualRadius = this.scales.visualRadius[info.id] ?? 0.001;
      const maps = this.textures?.maps[info.id];
      let material: THREE.ShaderMaterial;
      if (info.kind === 'star') {
        material = this.sunMaterial;
      } else {
        material = createPlanetMaterial(lookFor(info.id) ?? FALLBACK_LOOK, maps);
      }

      const mesh = new THREE.Mesh(sphere, material);
      mesh.name = info.id;
      mesh.scale.setScalar(visualRadius);
      tilt.add(mesh);

      let ring: THREE.Mesh | undefined;
      let ringMaterial: THREE.ShaderMaterial | undefined;
      const look = lookFor(info.id);
      if (look?.ring) {
        ringMaterial = createRingMaterial(
          {
            inner: look.ring.inner,
            outer: look.ring.outer,
            opacity: look.ring.opacity,
            tintA: '#6d5c48',
            tintB: '#e8d5aa',
          },
          maps?.ring
        );
        ring = new THREE.Mesh(createRingGeometry(look.ring.inner, look.ring.outer), ringMaterial);
        ring.scale.setScalar(visualRadius);
        ring.renderOrder = 2;
        tilt.add(ring);
      }

      if (info.kind === 'star') {
        anchor.add(createSunGlow(visualRadius * 4.2));
        anchor.add(createSunGlow(visualRadius * 1.6));
      }

      // Invisible pick sphere so small bodies stay clickable
      const pick = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), PICK_MATERIAL);
      pick.scale.setScalar(Math.max(visualRadius * 1.8, isMoon ? 0.0011 : 0.006));
      pick.userData.bodyId = info.id;
      anchor.add(pick);
      this.pickables.push(pick);

      const label = document.createElement('div');
      label.className = 'atlas-label';
      label.textContent = info.name;
      label.style.setProperty('--label-accent', info.color);
      this.labelLayer.appendChild(label);

      const periodDays = info.kind === 'star' ? 0 : Math.max(0.05, this.ephemeris.elements(info.id).periodDays);
      const trailSamples = isMoon ? 36 : 56;
      const trailSpanDays = isMoon ? periodDays * 0.5 : Math.min(periodDays * 0.3, 150);

      const node: BodyNode = {
        info,
        anchor,
        tilt,
        mesh,
        material: info.kind === 'star' ? undefined : material,
        ring,
        ringMaterial,
        label,
        pick,
        visualRadius,
        orbitScale: this.scales.moonOrbitScale[info.id] ?? 1,
        trailSpanDays,
        trailSamples,
        spinHours: spinHoursFor(info),
        tiltX: [tiltBasisX.x, tiltBasisX.y, tiltBasisX.z],
        tiltZ: [tiltBasisZ.x, tiltBasisZ.y, tiltBasisZ.z],
        usesMeridian: !!(info.pole && info.w),
      };
      this.nodes.set(info.id, node);
    }

    this.buildOrbitLines();
    this.buildTrails();
  }

  /** Keplerian orbit ellipses from the Horizons elements (true shape, time-independent). */
  private buildOrbitLines(): void {
    for (const info of BODY_LIST) {
      if (info.kind === 'star') continue;
      const node = this.nodes.get(info.id)!;
      const isMoon = info.kind === 'moon';
      const ellipse = this.ephemeris.orbitEllipse(info.id, isMoon ? 128 : 320);
      const scale = isMoon ? node.orbitScale : 1;
      const positions = new Float32Array(ellipse.length * 3);
      ellipse.forEach((p, i) => {
        const [x, y, z] = eclipticToScene(p);
        positions[i * 3] = x * scale;
        positions[i * 3 + 1] = y * scale;
        positions[i * 3 + 2] = z * scale;
      });
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const line = new THREE.Line(geometry, createOrbitMaterial(info.color, isMoon ? 0.4 : 0.28));
      line.frustumCulled = false;
      if (isMoon && info.parent) this.nodes.get(info.parent)!.anchor.add(line);
      else this.orbitRoot.add(line);
      node.orbitLine = line;
    }
  }

  /** Fading motion trails: recent true positions sampled from the ephemeris. */
  private buildTrails(): void {
    for (const info of BODY_LIST) {
      if (info.kind === 'star') continue;
      const node = this.nodes.get(info.id)!;
      const samples = node.trailSamples;
      const positions = new Float32Array(samples * 3);
      const fades = new Float32Array(samples);
      for (let i = 0; i < samples; i++) fades[i] = i / (samples - 1);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('aFade', new THREE.BufferAttribute(fades, 1));
      const line = new THREE.Line(geometry, createTrailMaterial(info.color, info.kind === 'moon' ? 0.75 : 0.9));
      line.frustumCulled = false;
      line.renderOrder = 3;
      this.trailRoot.add(line);
      node.trail = { line, geometry, positions, fades };
    }
  }

  /** World position of a body at an arbitrary epoch (used for motion trails). */
  private worldPositionAt(id: string, jd: number, target: THREE.Vector3): THREE.Vector3 {
    const info = BODIES[id];
    if (!info || info.kind === 'star') return target.set(0, 0, 0);
    const state = this.ephemeris.relativeState(id, jd);
    if (info.kind === 'moon' && info.parent) {
      this.worldPositionAt(info.parent, jd, target);
      const scale = this.scales.moonOrbitScale[id] ?? 1;
      return target.addScaledVector(this.scenePosition(this.tmpC, state.pos), scale);
    }
    return this.scenePosition(target, state.pos);
  }

  /**
   * Render-on-demand loop.
   *
   * Ticks are gated to MAX_FPS and the scene is only redrawn when something actually
   * changed: a new simulation instant, a camera/view change (OrbitControls input, damping,
   * focus glide), or an explicit {@link invalidate}. While the simulation is paused and the
   * user is idle, the loop does no GPU work at all — the canvas keeps its last frame.
   */
  private loop = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);

    const now = performance.now();
    // FPS bookkeeping runs on wall-clock windows, independent of whether a frame is drawn.
    if (now - this.fpsClock > 500) {
      this.fps = (this.frameCount * 1000) / (now - this.fpsClock);
      this.frameCount = 0;
      this.fpsClock = now;
    }

    // Frame-rate cap: render at most MAX_FPS (30) whatever the simulation speed.
    if (!shouldRenderFrame(now, this.lastRenderAt, MAX_FPS)) return;

    const dtReal = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;

    const playing = this.clock.playing !== false;
    const jd = julianDateTdb(this.clock.nowMs);
    const timeChanged = jd !== this.lastJd;
    // The Sun's granulation runs on wall-clock time, but only while the simulation plays.
    if (playing) this.elapsed += dtReal;

    // Expensive per-instant work only when the simulated instant actually moved.
    if (timeChanged) {
      this.updateBodies(jd);
      // Refresh world matrices before anything reads a body's world position (moons are nested).
      this.scene.updateMatrixWorld(true);
      this.updateTrails(jd);
      this.lastJd = jd;
    }

    // Camera input and damping must be processed every tick so interaction works while idle.
    this.updateFocus(dtReal);
    this.controls.update();
    const viewChanged = this.viewChanged();
    const gliding = this.focus !== null && performance.now() / 1000 < this.focus.until;

    if (!timeChanged && !viewChanged && !gliding && !this.needsRender) return;
    this.needsRender = false;
    this.lastRenderAt = now;

    this.updateCameraClipping();
    // Keep the star sphere just inside the far plane: farther than every visible body, and
    // never clipped, so the depth test lets bodies occlude it.
    this.starfield.scale.setScalar((this.camera.far * 0.9) / STARFIELD_BASE_RADIUS);
    this.updateUniforms(jd);
    this.renderer.render(this.scene, this.camera);
    this.updateLabels();

    this.frameCount++;
    this.totalFrames++;
  };

  /** Request a redraw on the next tick (for changes that move neither the camera nor the clock). */
  invalidate(): void {
    this.needsRender = true;
  }

  /**
   * Has the camera (or its target) moved since the last rendered frame? Uses an epsilon
   * relative to the camera distance so the exponentially decaying focus follow settles to
   * a stop instead of rendering sub-pixel steps forever.
   */
  private viewChanged(): boolean {
    const position = this.camera.position;
    const quaternion = this.camera.quaternion;
    const target = this.controls.target;
    const scale = Math.max(1e-4, position.distanceTo(target));
    const eps2 = (scale * 1e-5) ** 2;
    const moved =
      position.distanceToSquared(this.lastCameraPosition) > eps2 ||
      target.distanceToSquared(this.lastTarget) > eps2 ||
      1 - Math.abs(quaternion.dot(this.lastCameraQuaternion)) > 1e-12;
    if (moved) {
      this.lastCameraPosition.copy(position);
      this.lastCameraQuaternion.copy(quaternion);
      this.lastTarget.copy(target);
    }
    return moved;
  }

  /** Ecliptic position (AU) → scene coordinates: XZ is the ecliptic plane, +Y is ecliptic north. */
  private scenePosition(target: THREE.Vector3, pos: readonly number[], scale = 1): THREE.Vector3 {
    const [x, y, z] = eclipticToScene([pos[0], pos[1], pos[2]]);
    return target.set(x * scale, y * scale, z * scale);
  }

  /** Place every body at its ephemeris position and advance its spin. */
  private updateBodies(jd: number): void {
    for (const info of BODY_LIST) {
      const node = this.nodes.get(info.id)!;
      if (info.kind === 'star') {
        node.anchor.position.set(0, 0, 0);
      } else if (info.kind === 'moon' && info.parent) {
        // Moon anchors are children of their parent's anchor, so the local position is just
        // the parent-relative offset (in scene coordinates) times the orbit scale. Adding
        // the parent's own position here would double-transform the moon away from its orbit.
        const state = this.ephemeris.relativeState(info.id, jd);
        this.scenePosition(node.anchor.position, state.pos, node.orbitScale);
      } else {
        const state = this.ephemeris.relativeState(info.id, jd);
        this.scenePosition(node.anchor.position, state.pos);
      }

      if (node.usesMeridian && info.pole && info.w) {
        // Phase the spin from the IAU prime meridian: the longitude-0 meridian of the surface
        // map is placed on its true inertial direction for this instant, so the day/night
        // terminator lands where it does in reality at this UTC time.
        const meridian = primeMeridianScene(info.pole, info.w, jd);
        node.mesh.rotation.y = meridianSpin(meridian, node.tiltX, node.tiltZ);
      } else {
        const rotationDays = node.spinHours / 24;
        const turns = jd / rotationDays;
        node.mesh.rotation.y = (turns - Math.floor(turns)) * Math.PI * 2;
      }
    }
  }

  /** Re-sample each body's trailing path from the ephemeris. */
  private updateTrails(jd: number): void {
    for (const node of this.nodes.values()) {
      const trail = node.trail;
      if (!trail) continue;
      if (!this.toggles.trails) continue;
      const samples = node.trailSamples;
      const step = node.trailSpanDays / (samples - 1);
      for (let i = 0; i < samples; i++) {
        const t = jd - (samples - 1 - i) * step;
        this.worldPositionAt(node.info.id, t, this.tmpB);
        trail.positions[i * 3] = this.tmpB.x;
        trail.positions[i * 3 + 1] = this.tmpB.y;
        trail.positions[i * 3 + 2] = this.tmpB.z;
      }
      (trail.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  /**
   * Smoothly follow the focused body and glide the camera to a close vantage point.
   * Easing is exponential in elapsed wall-clock time so the glide feels identical at
   * 30 fps, 120 fps or software-rendered 2 fps.
   */
  private updateFocus(dtReal: number): void {
    if (!this.focus) return;
    const node = this.nodes.get(this.focus.id);
    if (!node) return;
    // World position: for moons the anchor sits in the parent's local frame.
    const target = node.anchor.getWorldPosition(this.tmpC);
    const followAlpha = 1 - Math.exp(-dtReal * 9);
    this.controls.target.lerp(target, followAlpha);
    this.controls.minDistance = Math.max(node.visualRadius * 1.25, 0.00018);

    if (performance.now() / 1000 < this.focus.until) {
      const desired = this.tmpB.copy(target).addScaledVector(this.focus.desiredDirection, this.focus.desiredDistance);
      this.camera.position.lerp(desired, 1 - Math.exp(-dtReal * 4.2));
    }
  }

  /** Keep the near/far planes proportionate to the viewing distance. */
  private updateCameraClipping(): void {
    const distance = this.camera.position.distanceTo(this.controls.target);
    const near = THREE.MathUtils.clamp(distance * 0.004, 1e-5, 0.5);
    const far = Math.max(60, distance * 45);
    const nearChanged = Math.abs(this.camera.near - near) / near > 0.05;
    if (nearChanged || this.camera.far !== far) {
      this.camera.near = near;
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Push sun/camera positions (mesh-local) and time into every shader. */
  private updateUniforms(jd: number): void {
    const sunWorld = this.tmpA.set(0, 0, 0);
    const simDays = jd - this.ephemeris.meta.generatedAtJd;

    for (const node of this.nodes.values()) {
      if (!node.material) continue;
      const uniforms = node.material.uniforms;
      if (node.info.kind === 'star') {
        uniforms.uTime.value = this.elapsed;
        continue;
      }
      node.mesh.worldToLocal(this.tmpB.copy(sunWorld));
      (uniforms.uSunPosLocal.value as THREE.Vector3).copy(this.tmpB);
      node.mesh.worldToLocal(this.tmpB.copy(this.camera.position));
      (uniforms.uCamPosLocal.value as THREE.Vector3).copy(this.tmpB);
      uniforms.uTime.value = simDays;

      if (node.ringMaterial && node.ring) {
        const ringUniforms = node.ringMaterial.uniforms;
        node.ring.worldToLocal(this.tmpB.copy(sunWorld));
        (ringUniforms.uSunPosLocal.value as THREE.Vector3).copy(this.tmpB);
        node.ring.worldToLocal(this.tmpB.copy(this.camera.position));
        (ringUniforms.uCamPosLocal.value as THREE.Vector3).copy(this.tmpB);
      }
    }
  }

  /** Project every body anchor to screen space and move its DOM label. */
  private updateLabels(): void {
    if (!this.toggles.labels) return;
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    const cameraDistance = this.camera.position.length();

    for (const node of this.nodes.values()) {
      const label = node.label;
      // In close-up (a body is focused) only label the focus target and its moons.
      if (this.focus && node.info.id !== this.focus.id && node.info.parent !== this.focus.id) {
        label.style.display = 'none';
        continue;
      }
      if (node.info.kind === 'moon') {
        const parentNode = node.info.parent ? this.nodes.get(node.info.parent) : undefined;
        const parentDistance = parentNode
          ? this.camera.position.distanceTo(parentNode.anchor.getWorldPosition(this.tmpB))
          : Infinity;
        const nearParent = parentDistance < Math.max(0.45, (parentNode?.visualRadius ?? 0.01) * 220);
        if (!this.toggles.moons || !nearParent) {
          label.style.display = 'none';
          continue;
        }
      }
      node.anchor.getWorldPosition(this.tmpA).project(this.camera);
      const visible = this.tmpA.z > -1 && this.tmpA.z < 1;
      if (!visible) {
        label.style.display = 'none';
        continue;
      }
      const x = (this.tmpA.x * 0.5 + 0.5) * width;
      const y = (-this.tmpA.y * 0.5 + 0.5) * height;
      const onScreen = x > -80 && x < width + 80 && y > -40 && y < height + 40;
      label.style.display = onScreen ? 'block' : 'none';
      if (onScreen) {
        label.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -170%)`;
        label.style.opacity = cameraDistance > 120 ? '0.72' : '1';
      }
    }
  }

  /** Apply visibility toggles (ecliptic grid, orbit paths, trails, labels, moons). */
  setToggles(partial: Partial<SceneToggles>): void {
    this.toggles = { ...this.toggles, ...partial };
    this.grid.visible = this.toggles.grid;
    this.labelLayer.style.display = this.toggles.labels ? 'block' : 'none';
    for (const node of this.nodes.values()) {
      const isMoon = node.info.kind === 'moon';
      if (isMoon) node.anchor.visible = this.toggles.moons;
      if (node.orbitLine) node.orbitLine.visible = this.toggles.orbitPaths && (!isMoon || this.toggles.moons);
      if (node.trail) node.trail.line.visible = this.toggles.trails && (!isMoon || this.toggles.moons);
    }
    this.invalidate();
  }

  getToggles(): SceneToggles {
    return { ...this.toggles };
  }

  /**
   * Fly the camera to a body and keep following it. The glide settles 40° off the
   * sub-solar azimuth at a shallow (~15°) angle above the ecliptic: the globe is then
   * three-quarter lit (never a crescent) and gas bands / Saturn's rings are seen from
   * the side rather than straight down the rotation axis.
   */
  focusBody(id: string): void {
    const node = this.nodes.get(id);
    if (!node) return;
    const isStar = node.info.kind === 'star';
    const desiredDistance = Math.max(node.visualRadius * (isStar ? 11 : 6.4), 0.0022);
    const offset = node.anchor.getWorldPosition(this.tmpA);
    const horizontal = Math.hypot(offset.x, offset.z);
    // Body → Sun points at the origin; fall back to a fixed azimuth for the Sun itself.
    const sunAzimuth = horizontal > 1e-9 ? Math.atan2(-offset.z, -offset.x) : 0.9;
    const azimuth = sunAzimuth + (40 * Math.PI) / 180;
    const elevation = 0.26;
    const desiredDirection = new THREE.Vector3(
      Math.cos(azimuth) * Math.cos(elevation),
      Math.sin(elevation),
      Math.sin(azimuth) * Math.cos(elevation)
    );
    this.focus = { id, until: performance.now() / 1000 + 1.7, desiredDistance, desiredDirection };
    this.controls.minDistance = Math.max(node.visualRadius * 1.25, 0.00018);
    this.invalidate();
  }

  clearFocus(): void {
    this.focus = null;
    this.controls.minDistance = 0.0004;
    this.invalidate();
  }

  /** Reset the view to the full system. */
  resetView(): void {
    this.clearFocus();
    this.controls.target.set(0, 0, 0);
    this.camera.position.copy(INITIAL_CAMERA_POSITION);
    this.invalidate();
  }

  /** Screen position of a body in CSS pixels (used by the smoke test). */
  screenPositionOf(id: string): { x: number; y: number; visible: boolean } | null {
    const node = this.nodes.get(id);
    if (!node) return null;
    node.anchor.getWorldPosition(this.tmpA).project(this.camera);
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    return {
      x: (this.tmpA.x * 0.5 + 0.5) * width,
      y: (-this.tmpA.y * 0.5 + 0.5) * height,
      visible: this.tmpA.z > -1 && this.tmpA.z < 1,
    };
  }

  /** Visit every rendered body with its world position and visual radius. */
  forEachBodyWorld(fn: (id: string, position: THREE.Vector3, visualRadius: number) => void): void {
    for (const node of this.nodes.values()) {
      fn(node.info.id, node.anchor.getWorldPosition(new THREE.Vector3()), node.visualRadius);
    }
  }

  /** World-space spin axis of a body (unit length) — eclipse/pole orientation for tests and UI. */
  bodyAxis(id: string): { x: number; y: number; z: number } | null {
    const node = this.nodes.get(id);
    if (!node) return null;
    const axis = new THREE.Vector3(0, 1, 0).transformDirection(node.mesh.matrixWorld);
    return { x: axis.x, y: axis.y, z: axis.z };
  }

  /** Starfield render state (depth test + current sphere radius vs the far plane). */
  getStarfieldInfo(): { depthTest: boolean; depthWrite: boolean; radius: number; far: number; transparent: boolean } {
    const material = this.starfield.material as THREE.PointsMaterial;
    return {
      depthTest: material.depthTest,
      depthWrite: material.depthWrite,
      radius: this.starfield.scale.x * STARFIELD_BASE_RADIUS,
      far: this.camera.far,
      transparent: material.transparent,
    };
  }

  /**
   * Sub-solar longitude (east-positive degrees) of a body, measured from the mesh that is
   * actually rendered — an end-to-end check of the day/night terminator against UTC.
   */
  getSubsolarLongitude(id: string): number | null {
    const node = this.nodes.get(id);
    if (!node) return null;
    const meridian = new THREE.Vector3(1, 0, 0).transformDirection(node.mesh.matrixWorld);
    const pole = new THREE.Vector3(0, 1, 0).transformDirection(node.mesh.matrixWorld);
    const toSun = node.anchor.getWorldPosition(new THREE.Vector3()).negate().normalize();
    const east = new THREE.Vector3().crossVectors(pole, meridian);
    return THREE.MathUtils.radToDeg(Math.atan2(toSun.dot(east), toSun.dot(meridian)));
  }

  getStats(): {
    fps: number;
    fpsCap: number;
    drawCalls: number;
    triangles: number;
    bodies: number;
    framesRendered: number;
  } {
    return {
      fps: Math.round(this.fps),
      fpsCap: MAX_FPS,
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      bodies: this.nodes.size,
      framesRendered: this.totalFrames,
    };
  }

  /** Which bodies ended up with real maps bound — used by the UI and the smoke test. */
  getTextureInfo(): { loaded: number; expected: number; failed: string[]; mapped: string[]; rings: string[]; sun: boolean } {
    const mapped: string[] = [];
    const rings: string[] = [];
    for (const node of this.nodes.values()) {
      const uniforms = node.material?.uniforms;
      if (uniforms && Number(uniforms.uUseAlbedo?.value) > 0.5) mapped.push(node.info.id);
      if (node.ringMaterial && Number(node.ringMaterial.uniforms.uUseRingMap?.value) > 0.5) rings.push(node.info.id);
    }
    return {
      loaded: this.textures?.loaded ?? 0,
      expected: this.textures?.expected ?? 0,
      failed: this.textures?.failed ?? [],
      mapped,
      rings,
      sun: Number(this.sunMaterial.uniforms.uUseMap.value) > 0.5,
    };
  }

  private handlePointerDown = (event: PointerEvent): void => {
    this.pointerDown = { x: event.clientX, y: event.clientY };
  };

  private handlePointerUp = (event: PointerEvent): void => {
    const moved = Math.hypot(event.clientX - this.pointerDown.x, event.clientY - this.pointerDown.y);
    if (moved > 5) return; // drag, not a click
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.pickables, false);
    const hit = hits[0];
    const id = hit ? (hit.object.userData.bodyId as string) : null;
    this.onSelect?.(id);
  };

  private resize(): void {
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.removeEventListener('pointerup', this.handlePointerUp);
    this.controls.dispose();
    this.scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(material)) material.forEach((m) => m.dispose());
      else material?.dispose();
    });
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labelLayer.remove();
  }
}


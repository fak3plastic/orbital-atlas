/**
 * Headless smoke test: boots the app against the Vite dev server (which mounts the
 * `/api/ephemeris` backend cache), drives it through `window.__atlas`, verifies the
 * ephemeris pipeline, the scene, the scrubber, the layer toggles and the telemetry
 * readouts, and captures screenshots.
 *
 *   node scripts/smoke.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const BROWSERS = [
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];
const executablePath = BROWSERS.find((p) => fs.existsSync(p));
if (!executablePath) {
  console.error('No Chromium-based browser found for the smoke test.');
  process.exit(1);
}

const server = await createServer({
  root,
  logLevel: 'error',
  server: { port: 5199, strictPort: false, host: '127.0.0.1' },
});
await server.listen();
const url = server.resolvedUrls.local[0];

const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  args: [
    '--no-sandbox',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--window-size=1440,900',
  ],
  defaultViewport: { width: 1440, height: 900 },
});

const page = await browser.newPage();
const consoleErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => consoleErrors.push('PAGEERROR: ' + err.message));

await page.goto(url, { waitUntil: 'load', timeout: 60000 });
await page.waitForFunction('window.__atlas && window.__atlas.scene', { timeout: 60000 });
await new Promise((r) => setTimeout(r, 1200)); // let frames render and the camera settle

const report = await page.evaluate(async () => {
  const atlas = window.__atlas;
  const scene = atlas.scene;
  const ephemeris = atlas.ephemeris;
  const out = { steps: {}, info: {} };
  const failed = [];
  const check = (name, cond, extra = '') => {
    out.steps[name] = cond ? 'ok' : `FAIL ${extra}`;
    if (!cond) failed.push(name);
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  /** Poll until `predicate()` is true (software WebGL can render at a few fps). */
  const waitFor = async (predicate, timeoutMs = 8000) => {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      if (await predicate()) return true;
      await sleep(120);
    }
    return false;
  };
  /** UTC milliseconds → Julian Date (TDB), the unit the ephemeris expects. */
  const jdOf = (ms) => (ms + 69184) / 86400000 + 2440587.5;
  const jdNow = jdOf(atlas.clock.current.nowMs);

  // ---------- data pipeline ----------
  out.info.origin = atlas.origin;
  out.info.bodies = ephemeris.meta.bodyCount;
  out.info.samples = ephemeris.meta.sampleCount;
  check('ephemeris served from backend cache', atlas.origin === 'backend-cache', `origin=${atlas.origin}`);
  check(
    'bundle covers 31 bodies with > 3000 state vectors',
    ephemeris.meta.bodyCount === 31 && ephemeris.meta.sampleCount > 3000
  );

  const earthSunAu = ephemeris.distanceFromSunAu('earth', jdNow);
  const moonEarthKm = ephemeris.distanceAu('moon', 'earth', jdNow) * 149597870.7;
  out.info.earthSunAu = +earthSunAu.toFixed(5);
  out.info.moonEarthKm = Math.round(moonEarthKm);
  check('Earth is 0.98–1.02 AU from the Sun', earthSunAu > 0.98 && earthSunAu < 1.02, earthSunAu.toFixed(4));
  check('Moon is 356,000–407,000 km from Earth', moonEarthKm > 356000 && moonEarthKm < 407000);

  // ---------- scene ----------
  const stats = scene.getStats();
  out.info.stats = stats;
  check('scene built all 31 bodies', stats.bodies === 31, `bodies=${stats.bodies}`);
  check('renderer draws the scene', stats.drawCalls > 30, `calls=${stats.drawCalls}`);

  // Sample the framebuffer right after a render to prove pixels are being shaded.
  scene.renderer.render(scene.scene, scene.camera);
  const gl = scene.renderer.getContext();
  const w = gl.drawingBufferWidth;
  const h = gl.drawingBufferHeight;
  const px = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  let lit = 0;
  let sum = 0;
  for (let i = 0; i < px.length; i += 4) {
    const v = px[i] + px[i + 1] + px[i + 2];
    sum += v;
    if (v > 45) lit++;
  }
  const litFraction = lit / (px.length / 4);
  out.info.litFraction = +litFraction.toFixed(4);
  out.info.meanBrightness = +(sum / (px.length / 4) / 3).toFixed(2);
  check('framebuffer has lit pixels (shaders compiled & drawing)', litFraction > 0.005, `lit=${litFraction}`);

  // Scene anchors must agree with the ephemeris after the ecliptic → scene mapping
  // (scene = (x, z, −y): the ecliptic is the XZ plane and +Y is ecliptic north).
  let maxMismatch = 0;
  let worstBody = '';
  let sunAtOrigin = false;
  let maxEclipticLatitude = 0;
  scene.forEachBodyWorld((id, position) => {
    const info = ephemeris.body(id);
    if (!info || info.kind === 'moon') return;
    if (info.kind === 'star') {
      sunAtOrigin = position.length() < 1e-9;
      return;
    }
    const expected = ephemeris.relativeState(id, jdNow).pos;
    const mapped = [expected[0], expected[2], -expected[1]];
    const mismatch = Math.hypot(position.x - mapped[0], position.y - mapped[1], position.z - mapped[2]);
    if (mismatch > maxMismatch) {
      maxMismatch = mismatch;
      worstBody = id;
    }
    if (id !== 'pluto') {
      const r = Math.hypot(position.x, position.y, position.z);
      maxEclipticLatitude = Math.max(maxEclipticLatitude, Math.abs(position.y) / r);
    }
  });
  out.info.maxPositionMismatchAu = maxMismatch;
  out.info.worstBody = worstBody;
  out.info.maxEclipticSine = +maxEclipticLatitude.toFixed(5);
  check('Sun is pinned to the heliocentric origin', sunAtOrigin);
  check('scene anchors match the ephemeris (mapped to Y-up)', maxMismatch < 1e-6, `mismatch=${maxMismatch} (${worstBody})`);
  // Mercury's 7° inclination is the largest among the eight planets → sin(7°) ≈ 0.122
  check('planets orbit in the horizontal ecliptic (XZ) plane', maxEclipticLatitude < 0.13, `max |sin b| = ${maxEclipticLatitude}`);

  // Spin axes come from IAU pole directions (RA/Dec) mapped into the same frame.
  const axisOf = (id) => scene.bodyAxis(id);
  const tiltOf = (id) => {
    const a = axisOf(id);
    return (Math.acos(Math.min(1, a.y / Math.hypot(a.x, a.y, a.z))) * 180) / Math.PI;
  };
  const earthAxis = axisOf('earth');
  out.info.axes = {
    earth: earthAxis,
    earthTiltDeg: +tiltOf('earth').toFixed(3),
    jupiterTiltDeg: +tiltOf('jupiter').toFixed(3),
    saturnTiltDeg: +tiltOf('saturn').toFixed(3),
    uranusTiltDeg: +tiltOf('uranus').toFixed(3),
  };
  check(
    "Earth's axis is tilted 23.44° from ecliptic north",
    Math.abs(tiltOf('earth') - 23.44) < 0.15 && earthAxis.z < -0.35 && Math.abs(earthAxis.x) < 0.02,
    JSON.stringify(out.info.axes.earth)
  );
  check(
    'giant-planet axes follow their IAU poles',
    tiltOf('jupiter') < 4 && Math.abs(tiltOf('saturn') - 28) < 2.5 && Math.abs(tiltOf('uranus') - 82.3) < 3,
    `J=${tiltOf('jupiter').toFixed(1)} S=${tiltOf('saturn').toFixed(1)} U=${tiltOf('uranus').toFixed(1)}`
  );

  // ---------- BUG 1: starfield occlusion ----------
  const star = scene.getStarfieldInfo();
  out.info.starfield = { ...star, radius: +star.radius.toFixed(2), far: +star.far.toFixed(2) };
  check('starfield material is depth-tested', star.depthTest === true && star.depthWrite === false, JSON.stringify(star));
  check(
    'star sphere sits just inside the far plane (behind every visible body)',
    star.radius < star.far && star.radius > star.far * 0.7,
    `radius=${star.radius.toFixed(2)} far=${star.far.toFixed(2)}`
  );

  // Pixel test: focus Earth (opaque disc, no additive glow), render with and without the star
  // layer and compare pixels that fall inside the planet's disc. Any difference there is a star
  // showing through a body.
  atlas.select('earth');
  await waitFor(() => scene.camera.position.distanceTo(scene.controls.target) < 0.12, 12000);
  await sleep(350);
  const glc = scene.renderer.getContext();
  const fw = glc.drawingBufferWidth;
  const fh = glc.drawingBufferHeight;
  const grab = () => {
    scene.renderer.render(scene.scene, scene.camera);
    const px = new Uint8Array(fw * fh * 4);
    glc.readPixels(0, 0, fw, fh, glc.RGBA, glc.UNSIGNED_BYTE, px);
    return px;
  };
  let earthRadiusAu = 0;
  scene.forEachBodyWorld((id, _p, vr) => {
    if (id === 'earth') earthRadiusAu = vr;
  });
  const camDist = scene.camera.position.distanceTo(scene.controls.target);
  const fovHalf = (scene.camera.fov * Math.PI) / 360;
  const discRadiusPx = (earthRadiusAu * (fh / 2)) / (camDist * Math.tan(fovHalf));
  const screen = scene.screenPositionOf('earth');
  const dpr = fw / scene.renderer.domElement.clientWidth;
  const discCx = screen.x * dpr;
  const discCy = fh - screen.y * dpr; // readPixels rows are bottom-up

  const withStars = grab();
  scene.starfield.visible = false;
  const withoutStars = grab();
  scene.starfield.visible = true;

  let starsOnDisc = 0;
  let starsOnSpace = 0;
  const maxR2 = (discRadiusPx * 0.55) ** 2;
  for (let y = 0; y < fh; y++) {
    for (let x = 0; x < fw; x++) {
      const i = (y * fw + x) * 4;
      const d = Math.max(
        Math.abs(withStars[i] - withoutStars[i]),
        Math.abs(withStars[i + 1] - withoutStars[i + 1]),
        Math.abs(withStars[i + 2] - withoutStars[i + 2])
      );
      if (d <= 12) continue;
      const insideDisc = (x - discCx) ** 2 + (y - discCy) ** 2 < maxR2;
      if (insideDisc) starsOnDisc++;
      else starsOnSpace++;
    }
  }
  out.info.starPixels = { onEarthDisc: starsOnDisc, elsewhere: starsOnSpace, discRadiusPx: +discRadiusPx.toFixed(1) };
  check('stars are occluded by Earth (zero star pixels inside its disc)', starsOnDisc === 0, `pixels=${starsOnDisc}`);
  check('stars still render against empty space', starsOnSpace > 100, `pixels=${starsOnSpace}`);

  // ---------- BUG 2: Earth illumination follows UTC ----------
  const savedMs = atlas.clock.current.nowMs;
  const savedPlaying = atlas.clock.current.playing;
  atlas.clock.current.playing = false; // deterministic checks: no clock drift between frames
  const wrap = (deg) => ((((deg % 360) + 540) % 360) - 180);
  const subsolarAt = async (iso) => {
    const before = scene.getSubsolarLongitude('earth');
    atlas.setTime(Date.parse(iso));
    // wait for the render loop to pick up the new instant
    await waitFor(() => scene.getSubsolarLongitude('earth') !== before, 8000);
    await sleep(80);
    return scene.getSubsolarLongitude('earth');
  };
  const juneNoon = await subsolarAt('2026-06-21T12:00:00Z');
  const juneThreeUtc = await subsolarAt('2026-06-21T03:00:00Z');
  const decMidnight = await subsolarAt('2026-12-22T00:00:00Z');
  out.info.subsolar = {
    juneNoonLon: +juneNoon.toFixed(2),
    juneThreeUtcLon: +juneThreeUtc.toFixed(2),
    decMidnightLon: +decMidnight.toFixed(2),
  };
  check('Sun is over Greenwich (longitude ~0°) at 12:00 UTC', Math.abs(wrap(juneNoon)) < 2.5, `subsolar lon ${juneNoon.toFixed(2)}°`);
  check(
    'subsolar longitude tracks UTC by 15°/hour (03:00 → ~135°E)',
    Math.abs(wrap(juneThreeUtc - juneNoon) - 9 * 15) < 1.5,
    `03:00 UTC → ${juneThreeUtc.toFixed(2)}°`
  );
  check(
    'local noon is at the antimeridian at 00:00 UTC',
    Math.abs(wrap(decMidnight - 180)) < 2.5,
    `subsolar lon ${decMidnight.toFixed(2)}°`
  );

  // ---------- BUG 3: the Moon orbits Earth ----------
  const readWorld = () => {
    const p = {};
    scene.forEachBodyWorld((id, v) => {
      p[id] = [v.x, v.y, v.z];
    });
    return p;
  };
  const relOf = (p, child, parent) => [
    p[child][0] - p[parent][0],
    p[child][1] - p[parent][1],
    p[child][2] - p[parent][2],
  ];
  const moonIds = Object.entries(atlas.bundle.bodies)
    .filter(([, b]) => b.kind === 'moon')
    .map(([id]) => id);

  // Sample one sidereal month (27.32 d) in 24 steps, waiting for each rendered frame to
  // match the ephemeris direction for that instant.
  const monthStart = Date.parse('2026-12-22T00:00:00Z');
  const monthMs = 27.32166 * 86400000;
  const steps = 24;
  const samples = [];
  let worstMoonDirection = 0;
  for (let i = 0; i <= steps; i++) {
    const ms = monthStart + (i * monthMs) / steps;
    atlas.setTime(ms);
    const jd = jdOf(ms);
    const expected = {};
    for (const id of moonIds) {
      const info = ephemeris.body(id);
      const rel = ephemeris.relativeState(id, jd).pos;
      expected[id] = [rel[0], rel[2], -rel[1]]; // ecliptic → scene
    }
    await waitFor(() => {
      const p = readWorld();
      return moonIds.every((id) => {
        const info = ephemeris.body(id);
        const v = relOf(p, id, info.parent);
        const e = expected[id];
        const vLen = Math.hypot(...v);
        const eLen = Math.hypot(...e);
        return (v[0] * e[0] + v[1] * e[1] + v[2] * e[2]) / (vLen * eLen) > 0.99999;
      });
    }, 8000);
    const p = readWorld();
    for (const id of moonIds) {
      const info = ephemeris.body(id);
      const v = relOf(p, id, info.parent);
      const e = expected[id];
      const vLen = Math.hypot(...v);
      const eLen = Math.hypot(...e);
      const dot = (v[0] * e[0] + v[1] * e[1] + v[2] * e[2]) / (vLen * eLen);
      worstMoonDirection = Math.max(worstMoonDirection, 1 - dot);
    }
    samples.push({ moon: relOf(p, 'moon', 'earth'), io: relOf(p, 'io', 'jupiter') });
  }
  const radii = samples.map((s) => Math.hypot(...s.moon));
  const maxSinLat = Math.max(...samples.map((s) => Math.abs(s.moon[1]) / Math.hypot(...s.moon)));
  let swept = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1].moon;
    const b = samples[i].moon;
    const cross = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    swept += Math.atan2(Math.hypot(...cross) * Math.sign(cross[1]), dot);
  }
  const sweepDeg = (swept * 180) / Math.PI;
  const ioRadii = samples.map((s) => Math.hypot(...s.io));
  out.info.moonOrbit = {
    radiusAu: [+Math.min(...radii).toFixed(5), +Math.max(...radii).toFixed(5)],
    sweepDegPerSiderealMonth: +sweepDeg.toFixed(1),
    maxSinLatitude: +maxSinLat.toFixed(4),
    inclinationDeg: +((Math.asin(maxSinLat) * 180) / Math.PI).toFixed(2),
    ioJupiterRadiusAu: [+Math.min(...ioRadii).toFixed(5), +Math.max(...ioRadii).toFixed(5)],
    worstMoonDirectionError: worstMoonDirection,
  };
  check(
    'Moon orbits Earth at ~4 Earth radii in the scene (0.03–0.05 AU)',
    Math.min(...radii) > 0.03 && Math.max(...radii) < 0.05,
    `radius ${Math.min(...radii).toFixed(4)}–${Math.max(...radii).toFixed(4)} AU`
  );
  check(
    'Moon orbit is closed: one sidereal month sweeps ~360°',
    Math.abs(sweepDeg - 360) < 8,
    `swept ${sweepDeg.toFixed(1)}° in 27.32 d`
  );
  check(
    'Moon orbit is inclined ~5.1° to the ecliptic',
    Math.abs((Math.asin(maxSinLat) * 180) / Math.PI - 5.1) < 0.6,
    `max |y|/r = ${maxSinLat.toFixed(4)} (${((Math.asin(maxSinLat) * 180) / Math.PI).toFixed(2)}°)`
  );
  check(
    'every moon sits on its parent-relative ephemeris vector',
    worstMoonDirection < 1e-4,
    `worst 1-dot = ${worstMoonDirection.toExponential(2)}`
  );
  check(
    'Io orbits Jupiter (not the Sun) at its compressed orbit radius',
    Math.min(...ioRadii) > 0.25 && Math.max(...ioRadii) < 0.33,
    `radius ${Math.min(...ioRadii).toFixed(4)}–${Math.max(...ioRadii).toFixed(4)} AU`
  );

  // The Moon is lit by the Sun: the shader's sun direction (mesh-local uniform rotated back
  // to world) must equal the true world direction from the Moon to the origin.
  const moonMesh = scene.scene.getObjectByName('moon');
  const moonQuat = moonMesh.getWorldQuaternion(moonMesh.quaternion.clone());
  const sunLocal = moonMesh.material.uniforms.uSunPosLocal.value.clone().normalize();
  const sunWorld = sunLocal.applyQuaternion(moonQuat);
  const moonWorld = readWorld().moon;
  const trueToSun = sunWorld.clone().set(-moonWorld[0], -moonWorld[1], -moonWorld[2]).normalize();
  const lightDot = sunWorld.dot(trueToSun);
  out.info.moonLightDot = +lightDot.toFixed(6);
  check('Moon is lit from the true direction of the Sun (phase follows position)', lightDot > 0.999999, `dot=${lightDot}`);

  atlas.clock.current.playing = savedPlaying;
  atlas.setTime(savedMs);
  atlas.overview();

  // ---------- frame-rate cap: 30 fps for every simulation speed ----------
  const speedPresets = [1 / 86400, 1 / 1440, 1 / 24, 1, 7, 30, 365.25];
  const caps = [];
  for (const rate of speedPresets) {
    atlas.clock.current.rateDaysPerSecond = rate;
    await sleep(120);
    caps.push(scene.getStats().fpsCap);
  }
  out.info.fpsCaps = caps;
  check('every speed setting reports a 30 fps cap', caps.every((cap) => cap === 30), JSON.stringify(caps));

  const measureFps = async (ms) => {
    const before = scene.getStats().framesRendered;
    const started = performance.now();
    await sleep(ms);
    const frames = scene.getStats().framesRendered - before;
    return frames / ((performance.now() - started) / 1000);
  };
  // real time
  atlas.clock.current.rateDaysPerSecond = 1 / 86400;
  await sleep(250);
  const realtimeFps = await measureFps(1500);
  // fastest setting: still capped (no full-refresh mode any more)
  atlas.clock.current.rateDaysPerSecond = 365.25;
  await sleep(250);
  const fastFps = await measureFps(1500);
  atlas.clock.current.rateDaysPerSecond = 1 / 86400;
  await sleep(200);
  out.info.fpsPacing = {
    realTimeFps: +realtimeFps.toFixed(2),
    oneYearPerSecondFps: +fastFps.toFixed(2),
    cap: 30,
  };
  check('real-time rendering stays within the 30 fps cap', realtimeFps <= 30.5, `${realtimeFps.toFixed(2)} fps`);
  check('1 year/s rendering stays within the 30 fps cap', fastFps <= 30.5, `${fastFps.toFixed(2)} fps`);

  // ---------- renderer idles while the simulation is paused ----------
  const frameDelta = async (ms) => {
    const before = scene.getStats().framesRendered;
    await sleep(ms);
    return scene.getStats().framesRendered - before;
  };
  atlas.overview();
  await sleep(900);
  atlas.clock.current.playing = false;
  await sleep(900); // let the settle frame(s) finish
  const pausedIdleFrames = await frameDelta(1500);
  // a layer toggle must still redraw the scene while paused (invalidate path)
  const beforeToggle = scene.getStats().framesRendered;
  document.querySelector('[data-testid="toggle-grid"]').click();
  await sleep(700);
  const toggleFrames = scene.getStats().framesRendered - beforeToggle;
  document.querySelector('[data-testid="toggle-grid"]').click();
  await sleep(500);
  const idleAfterToggle = await frameDelta(900);
  // camera interaction wakes the renderer while paused
  atlas.select('mars');
  await sleep(400);
  const wakeFrames = await frameDelta(1100);
  // resuming playback resumes rendering
  atlas.overview();
  await sleep(1200);
  atlas.clock.current.playing = true;
  const resumedFrames = await frameDelta(1200);
  atlas.setTime(savedMs);
  atlas.overview();
  await sleep(300);
  out.info.pausedRendering = {
    idleFramesIn1500ms: pausedIdleFrames,
    toggleFrames,
    idleAfterToggle,
    wakeFrames,
    resumedFrames,
  };
  check('paused + idle renderer draws no frames', pausedIdleFrames === 0, `frames=${pausedIdleFrames}`);
  check('layer toggle redraws while paused', toggleFrames > 0, `frames=${toggleFrames}`);
  check('renderer idles again after the toggle', idleAfterToggle <= 1, `frames=${idleAfterToggle}`);
  check('camera focus wakes the renderer while paused', wakeFrames > 0, `frames=${wakeFrames}`);
  check('rendering resumes when playback resumes', resumedFrames > 0, `frames=${resumedFrames}`);

  // ---------- surface maps ----------
  const texInfo = atlas.getTextureInfo();
  out.info.textures = {
    loaded: texInfo.loaded,
    expected: texInfo.expected,
    mapped: texInfo.mapped,
    rings: texInfo.rings,
    sun: texInfo.sun,
    failed: texInfo.failed,
  };
  const requiredMaps = ['mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'moon'];
  const missingMaps = requiredMaps.filter((id) => !texInfo.mapped.includes(id));
  check('all 8 planets + Moon render with real surface maps', missingMaps.length === 0, `missing=${missingMaps.join(',')}`);
  check('every texture in the manifest loaded', texInfo.loaded === texInfo.expected && texInfo.failed.length === 0, `${texInfo.loaded}/${texInfo.expected} ${texInfo.failed.join(',')}`);
  check('Saturn ring alpha strip and Sun photosphere map are bound', texInfo.rings.includes('saturn') && texInfo.sun === true);
  check('header reports the surface map count', /surface maps/.test(document.querySelector('[data-testid="map-count"]')?.textContent ?? ''));

  return { steps: out.steps, info: out.info, failed };
});

const phase2 = await page.evaluate(async () => {
  const atlas = window.__atlas;
  const scene = atlas.scene;
  const ephemeris = atlas.ephemeris;
  const steps = {};
  const info = {};
  const failed = [];
  const check = (name, cond, extra = '') => {
    steps[name] = cond ? 'ok' : `FAIL ${extra}`;
    if (!cond) failed.push(name);
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const msOfJd = (jd) => (jd - 2440587.5) * 86400000 - 69184;
  const utcText = () => document.querySelector('[data-testid="utc-readout"]')?.textContent ?? '';
  /** Poll until `predicate()` is true (software WebGL can render at ~1 fps). */
  const waitFor = async (predicate, timeoutMs = 8000) => {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      if (await predicate()) return true;
      await sleep(120);
    }
    return false;
  };

  // ---------- scrubber ----------
  const readoutBefore = utcText();
  atlas.setTime(atlas.clock.current.nowMs + 30 * 86400000);
  const movedOk = await waitFor(() => utcText() !== readoutBefore);
  const readoutAfter = utcText();
  info.readout = [readoutBefore, readoutAfter];
  check('scrubber moves the simulation clock', movedOk && /UTC$/.test(readoutAfter), readoutAfter);

  const inside = ephemeris.coverageSummary(ephemeris.meta.generatedAtJd);
  const outside = ephemeris.coverageSummary(ephemeris.meta.windowEndJd + 60);
  info.coverage = { inside, outside };
  check('all bodies use Horizons inside the window', inside.covered === 31 && inside.kepler === 0);
  check('Keplerian fallback engages beyond the window', outside.kepler === 31, `kepler=${outside.kepler}`);

  // The range input drives the clock too (native setter so React's value tracker sees it)
  const slider = document.querySelector('[data-testid="time-slider"]');
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  nativeSetter.call(slider, String(Math.round(Number(slider.max) * 0.25)));
  slider.dispatchEvent(new Event('input', { bubbles: true }));
  const sliderOk = await waitFor(() => utcText() !== readoutAfter);
  info.sliderReadout = utcText();
  check('range slider scrubs the clock', sliderOk, info.sliderReadout);

  // ---------- toggles ----------
  document.querySelector('[data-testid="toggle-grid"]').click();
  await sleep(140);
  check('ecliptic grid toggles off', atlas.getToggles().grid === false && scene.getToggles().grid === false);
  document.querySelector('[data-testid="toggle-trails"]').click();
  await sleep(140);
  check('motion trails toggle off', scene.getToggles().trails === false);
  document.querySelector('[data-testid="toggle-grid"]').click();
  document.querySelector('[data-testid="toggle-trails"]').click();
  await sleep(140);
  check('layer toggles restore', scene.getToggles().grid === true && scene.getToggles().trails === true);

  // ---------- selection, focus, provenance ----------
  atlas.setTime(Date.parse(ephemeris.meta.generatedAt));
  atlas.overview();
  await sleep(300);
  atlas.select('saturn');
  const focused = await waitFor(() => scene.camera.position.distanceTo(scene.controls.target) < 0.9, 12000);
  const camDist = scene.camera.position.distanceTo(scene.controls.target);
  const saturnScreen = scene.screenPositionOf('saturn');
  info.saturnCamDistanceAu = +camDist.toFixed(4);
  info.saturnOnScreen = saturnScreen;
  check('selecting Saturn glides the camera onto it', focused, `distance=${camDist.toFixed(4)} AU`);
  check('Saturn is on screen after focusing', !!saturnScreen && saturnScreen.visible);
  await waitFor(() => /Saturn/.test(document.querySelector('.info-card')?.textContent ?? ''), 4000);
  check('telemetry card shows Saturn', /Saturn/.test(document.querySelector('.info-card')?.textContent ?? ''));
  const badgeText = () => document.querySelector('[data-testid="source-badge"]')?.textContent ?? '';
  info.sourceInside = badgeText();
  check('telemetry badge reports Horizons provenance', /Horizons VECTORS/.test(info.sourceInside));

  // Moon focus exercises the nested (parent-relative) anchor world transform.
  atlas.select('moon');
  const moonFocused = await waitFor(() => {
    const moonPos = scene.screenPositionOf('moon');
    return scene.camera.position.distanceTo(scene.controls.target) < 0.06 && !!moonPos && moonPos.visible;
  }, 12000);
  const moonScreen = scene.screenPositionOf('moon');
  info.moonFocus = {
    camDistanceAu: +scene.camera.position.distanceTo(scene.controls.target).toFixed(5),
    screen: moonScreen,
  };
  check(
    'selecting the Moon focuses on the Moon (not the Sun)',
    moonFocused && Math.abs((moonScreen?.x ?? 0) - 720) < 420 && Math.abs((moonScreen?.y ?? 0) - 450) < 320,
    JSON.stringify(info.moonFocus)
  );
  atlas.select('saturn');
  await waitFor(() => scene.camera.position.distanceTo(scene.controls.target) < 0.9, 12000);

  atlas.setTime(msOfJd(ephemeris.meta.windowEndJd + 20));
  const flipped = await waitFor(() => /Keplerian fallback/.test(badgeText()), 8000);
  info.sourceOutside = badgeText();
  check('telemetry badge flips to Keplerian fallback outside the window', flipped, info.sourceOutside);

  // ---------- play / pause ----------
  atlas.setTime(Date.parse(ephemeris.meta.generatedAt));
  const t0 = atlas.clock.current.nowMs;
  const advanced = await waitFor(() => atlas.clock.current.nowMs > t0 + 50, 6000);
  check('clock advances while playing', advanced, `${t0} → ${atlas.clock.current.nowMs}`);
  document.querySelector('.icon-button').click();
  await sleep(700); // allow an in-flight frame to finish
  const t2 = atlas.clock.current.nowMs;
  await sleep(700);
  const t3 = atlas.clock.current.nowMs;
  check('clock pauses with the play button', Math.abs(t3 - t2) < 5, `${t2} → ${t3}`);
  document.querySelector('.icon-button').click();

  return { steps, info, failed };
});

// ---------- screenshots ----------
const shots = [];
const shoot = async (name, setup, settleMs = 2200) => {
  await page.evaluate(setup);
  await new Promise((r) => setTimeout(r, settleMs));
  const file = path.join(__dirname, `smoke-${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
};

await shoot(
  'overview',
  () => {
    const atlas = window.__atlas;
    atlas.overview();
    atlas.setTime(Date.parse(atlas.bundle.meta.generatedAt));
  },
  1800
);
await shoot('saturn', () => window.__atlas.select('saturn'));
await shoot('earth', () => window.__atlas.select('earth'));
await shoot('jupiter', () => window.__atlas.select('jupiter'));
await shoot('mars', () => window.__atlas.select('mars'), 1900);
await shoot('venus', () => window.__atlas.select('venus'), 1900);
await shoot('mercury', () => window.__atlas.select('mercury'), 1900);
await shoot('neptune', () => window.__atlas.select('neptune'), 1900);
await shoot('uranus', () => window.__atlas.select('uranus'), 1900);
await shoot('moon', () => window.__atlas.select('moon'), 1900);

await browser.close();
await server.close();

const steps = { ...phase2.steps, ...report.steps };
const failed = [...report.failed, ...phase2.failed];
const info = { ...report.info, ...phase2.info };

console.log('\n=== Orbital Atlas smoke test ===');
for (const [name, res] of Object.entries(steps)) {
  console.log(`  ${res === 'ok' ? 'PASS' : 'FAIL'}  ${name}${res === 'ok' ? '' : ' — ' + res}`);
}
console.log('\ninfo:', JSON.stringify(info, null, 2));
if (consoleErrors.length) {
  console.log(`\nConsole errors (${consoleErrors.length}):`);
  for (const e of consoleErrors.slice(0, 12)) console.log('  ! ' + e);
}
console.log('\nscreenshots:');
for (const s of shots) console.log('  ' + s);
console.log(failed.length ? `\nFAILED (${failed.length}): ${failed.join(', ')}` : '\nALL CHECKS PASSED');
process.exit(failed.length || consoleErrors.length ? 1 : 0);

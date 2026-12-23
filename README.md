# Orbital Atlas

A real-time 3D solar system built with **React + TypeScript + Three.js**, driven by **NASA/JPL Horizons**
ephemerides (DE441). Positions of the Sun, the eight planets, Pluto and 21 major moons are computed for the
current UTC timestamp — and for any other instant you scrub to — from a cached bundle of Horizons
`VECTORS` state tables, with **Keplerian fallback propagation** from Horizons `ELEMENTS` outside the
synced window.

![overview](docs/overview.png)

| Saturn — real ring alpha strip, gaps, shadows | Earth — day map, clouds, city lights |
| --- | --- |
| ![Saturn](docs/saturn.png) | ![Earth](docs/earth.png) |
| **Mars** — real albedo map, three-quarter lighting | **Moon** — real map, focused from the Sun's side |
| ![Mars](docs/mars.png) | ![Moon](docs/moon.png) |

## What's in the box

| Area | Highlights |
| --- | --- |
| **Ephemeris pipeline** | `scripts/sync-horizons.mjs` pulls `ELEMENTS` + `VECTORS` for 31 bodies, fits drift-free mean elements, and writes a compact bundle (`public/data/ephemeris.json`, 456 KiB, 5,938 state vectors) |
| **Backend cache** | `server/api.mjs` serves `/api/ephemeris` (+ `/api/health`, `/api/ephemeris/sync`) with ETag/TTL caching; the same middleware is mounted in the Vite dev server |
| **Runtime propagation** | Cubic **Hermite** interpolation of position *and* velocity inside the Horizons window; two-body **Kepler** propagation (with secular apsidal/nodal rates) outside it. Every query reports which source it used |
| **Surface maps** | Real equirectangular maps for **all 8 planets** + the Moon + the Sun + Saturn's ring alpha strip: Mercury, Venus, Earth (day / night / clouds), Mars, Jupiter, Saturn (+ rings), Uranus, Neptune (`scripts/fetch-textures.mjs`, 13 maps, 6.1 MiB) |
| **Rendering** | Custom GLSL **Cook-Torrance PBR** (GGX NDF, Smith geometry, Schlick Fresnel) over the real maps: ocean gloss derived from the day map, bump, clouds, night-side city lights, atmospheric limb scattering. Bodies without a map (Pluto, most moons) fall back to the procedural 3D-noise surface shader |
| **Saturn's rings** | Separate shader: **alpha transparency** driven by the real radial optical-depth strip (C/B/A rings, Cassini + Encke gaps), forward scattering, planet shadow on the ring and ring shadow projected onto the planet |
| **Scene layers** | Ecliptic grid (AU rings + 30° spokes + ticks), Keplerian orbit paths, fading motion trails sampled from the ephemeris, DOM labels, moon systems — all toggleable |
| **Time control** | Date/time scrubber (1-minute resolution) with play/pause, speed presets from real time to 1 yr/s, date picker, ±1 day, "Now", and a coverage band showing where Horizons interpolation applies |
| **Frame pacing** | Renderer capped at **30 fps for every simulation speed** (real time through 1 year/s) and **idles completely while paused** (render-on-demand: 0 frames/s when nothing changes) |
| **Telemetry** | Distance from Sun/Earth, light time, orbital speed, ecliptic longitude/latitude, mean elements, rotation, provenance badge, map credit |

## Quick start

```bash
npm install
npm run dev
```

`npm run dev` starts Vite with the `/api/ephemeris` middleware on http://127.0.0.1:5183.

The ephemeris bundle (`public/data/ephemeris.json`) and the 2K surface maps (`public/textures/`) are
already committed. To refresh them from upstream:

```bash
npm run sync:horizons
npm run fetch:textures
```

Production build (static `dist/` + the cache API server on http://localhost:4173):

```bash
npm run build
npm run serve
```

Other scripts:

| Command | Purpose |
| --- | --- |
| `npm test` | 59 Vitest unit tests: time, Kepler solver, Hermite interpolation, real bundle, texture manifest, orientation + UTC illumination, lunar orbit, frame pacing |
| `npm run validate:ephemeris` | Queries Horizons again and reports the interpolation / fallback error in km for every body |
| `npm run smoke` | Headless (Edge/Chrome) end-to-end test: 52 checks + screenshots |
| `npm run check:fallbacks` | Browser check of the static-snapshot and Kepler-only fallback paths |
| `npm run typecheck` | `tsc -b` over app + node configs |

## Data pipeline

```
shared/catalog.json ──► scripts/sync-horizons.mjs ──► cache/raw/*.json      (raw Horizons responses)
                              │                        cache/ephemeris.json  (backend cache)
                              │                        public/data/ephemeris.json (static snapshot)
                              └──────────────────────► src/data/elements-fallback.json (Kepler-only mode)

scripts/fetch-textures.mjs ──► public/textures/*.jpg|png   (2K equirectangular maps)
                              └─► src/data/textures.json   (manifest: body → role → file)
```

**Targets** — `shared/catalog.json` is the single source of truth: 31 bodies with their Horizons ids,
parent body and `CENTER` code (`500@0` SSB for the Sun, `500@10` Sun-centred for planets, `500@<parent>`
for moons), plus physical constants used for rendering (radius, sidereal rotation, axial tilt, colour).

**Sampling** (`server/ephemeris.mjs`):

* planets / Sun / Pluto — 520-day window, 2-day step → 261 states each
* moons — `dt = period / 10` (whole minutes) over `±clamp(12·period, 5, 30)` days → 61–314 states each
* Horizons only accepts integer step sizes and `JD`-prefixed dates; both quirks are handled in
  `server/horizons.mjs`

**Mean elements** (`server/elements.mjs`) — Horizons `ELEMENTS` are *osculating*, so Mercury's
osculating period (90.15 d) differs from its true 87.97 d by 2.5 %. Propagating that snapshot drifts by
35 million km within 45 days. The pipeline therefore converts every sampled state into elements and
least-squares fits:

* mean longitude `λ(t) = λ₀ + n̄·t` → drift-free mean motion and phase
* eccentricity vector `(e·cosϖ, e·sinϖ)` → mean `e`, `ϖ` and apsidal precession `ϖ̇`
* angular-momentum direction → `i`, `Ω` and nodal precession `Ω̇`

Bodies whose table covers less than 40 % of an orbit (Jupiter outward, the Sun) keep their exact
osculating elements instead, because short-arc fits are biased by periodic terms.

### Accuracy (`npm run validate:ephemeris`)

Every body is compared against a **fresh** Horizons `VECTORS` state: one random epoch inside the window
(Hermite) and one 45 days beyond it (Kepler fallback).

| body | Hermite error | Kepler fallback (+45 d past window) |
| --- | --- | --- |
| Mercury | 16 km | 480 km |
| Earth | 0.9 km | 19,351 km |
| Mars | 0.6 km | 38,566 km |
| Jupiter | 29 km | 11,576 km |
| Saturn | 1.3 km | 44,925 km |
| Neptune | 1.0 km | 68,837 km |
| Pluto | 0.4 km | 671,288 km |
| Moon | 0.9 km | 15,370 km |
| Io | 154 km | 116 km |
| Titan | 1.4 km | 43 km |
| Triton | 123 km | 11 km |

Worst Hermite error overall: **154 km** (Io — 0.04 % of its orbit radius). The Keplerian fallback keeps
outer-planet positions within ~0.0005 AU even 300 days past the synced window.

## Runtime architecture

```
src/
  astro/            pure ephemeris layer (no three.js, unit-tested)
    time.ts         UTC ↔ Julian Date (TDB), formatting
    kepler.ts       Kepler solver, elements → state, orbit ellipses, ecliptic coords
    hermite.ts      cubic Hermite interpolation of the state tables
    ephemeris.ts    Ephemeris: Hermite-inside / Kepler-outside, parent-chain composition
    loadEphemeris.ts  backend cache → static snapshot → bundled-elements fallback
    catalog.ts      typed view of shared/catalog.json
  scene/            three.js layer (imperative, one class)
    SolarSystemScene.ts  scene graph, loop, picking, labels, toggles, camera focus
    textures.ts          loads the 2K surface maps listed in src/data/textures.json
    planetLooks.ts       per-body look-dev presets (procedural fallback + material params)
    scale.ts             visual scale rules (positions true, sizes exaggerated)
    materials/           planetMaterial (PBR + maps), ringMaterial, sunMaterial, helpers
    shaders/common.glsl.ts  simplex noise, fBm, ACES + sRGB output transform
  components/       Viewport, TimeScrubber, TogglePanel, BodyPicker, InfoCard
  hooks/useSimClock.ts   rAF clock mirrored to React at ~11 Hz
public/
  data/ephemeris.json   Horizons bundle (static snapshot)
  textures/*.jpg|png    2K equirectangular surface maps + Saturn ring strip
server/
  horizons.mjs      Horizons client + parsers (raw response disk cache)
  elements.mjs      state → elements, mean-element least-squares fit
  ephemeris.mjs     bundle builder
  cache.mjs         TTL cache, ETag, ensure/save
  api.mjs           /api/* middleware + standalone static server
```

**Frames & propagation.** The Sun's state table is barycentric; planets are heliocentric (Horizons
`CENTER='500@10'`); moons are relative to their parent's body centre. `Ephemeris.ssbState()` composes
the parent chain, `heliocentricState()` subtracts the Sun, and every call returns `source:
'horizons' | 'kepler'` so the UI can show live provenance (see the telemetry card).

**Ecliptic ↔ scene frame.** Horizons vectors are ecliptic J2000 with **Z = ecliptic north** (the ecliptic
is the XY plane; Earth's heliocentric |z|/r ≈ 2.6 × 10⁻⁵). The scene is three.js Y-up, so
`src/astro/orientation.ts` maps every position and orbit ellipse with `scene = (x, z, −y)` — a proper
rotation that puts the ecliptic in the XZ plane (where the grid, camera and OrbitControls expect it).
`shared/catalog.json` carries the **IAU pole RA/Dec** of the Sun and all planets; the same module converts
them to scene directions so each body's tilt group is oriented to its real spin axis (Earth → 23.44° from
ecliptic north leaning toward ecliptic longitude 90°, Jupiter 2.1°, Saturn 28.0°, Uranus 82.3°).
Tidally locked moons inherit their parent's pole and rotation sense.

**Time-correct rotation (day/night terminator).** A sidereal spin with an arbitrary zero point would
leave the surface map at a random longitude, so the lit hemisphere would not match the clock. The catalog
also stores the IAU prime-meridian model `W(t) = w₀ + rate·(jd − J2000)`, and each mesh's spin is solved
from the WGCCRE body-fixed frame (`m = R3(90°+α₀)·R1(90°−δ₀)·R3(W)·x̂`) so the longitude-0 meridian of
the 2K map points at its true inertial direction. With the Sun at the origin, the terminator then falls
where it really is: at 12:00 UTC the subsolar longitude is ~0° (Greenwich, ± the equation of time) and
moves 15° per hour — verified by `src/astro/illumination.test.ts` and the smoke test.
The starfield is depth-tested with its sphere kept just inside the far plane, so bodies occlude stars
rather than stars drawing over them.

**Fallback ladder.** `loadEphemeris()` tries `GET /api/ephemeris` (backend cache, 4 s timeout), then
`data/ephemeris.json` (static snapshot bundled by Vite), then `src/data/elements-fallback.json`
(Kepler-only, no network at all — every body propagated from Horizons elements).

### Backend API

| Route | Behaviour |
| --- | --- |
| `GET /api/ephemeris` | Full bundle. `ETag`, `Cache-Control: max-age=300`, `X-Ephemeris-{Refreshed,Stale,Age-Seconds}` headers. `?sync=1` forces a refresh |
| `GET /api/ephemeris/meta` | Meta block + staleness |
| `POST /api/ephemeris/sync` | Force a Horizons refresh; `503` if only a stale bundle is available |
| `GET /api/health` | Cache status, age, body/sample counts, last sync error |

Cache policy: `EPHEMERIS_TTL_HOURS` (default 24). `EPHEMERIS_AUTO_SYNC=0` serves the last bundle without
touching the network. Raw Horizons responses are cached in `cache/raw/` keyed by request URL, so
re-running `npm run sync:horizons` is instant and works offline.

## Rendering notes

### Surface maps (`scripts/fetch-textures.mjs`, `src/scene/textures.ts`)

`npm run fetch:textures` downloads the 2K (2048×1024) equirectangular map set into `public/textures/` and
writes `src/data/textures.json`; `loadTextures()` loads every file once at boot (before the scene is built,
so the first frame already shows the maps). Any body without a map keeps the procedural shader.

| Body | Maps | How the shader uses them |
| --- | --- | --- |
| Mercury, Venus, Mars, Jupiter, Saturn, Uranus, Neptune, Moon | `albedo` | base colour (sRGB → linear by the sampler) + subtle procedural grain / zonal streaks |
| Earth | `albedo`, `clouds`, `night` | land/ocean albedo; **ocean mask derived from the day map** (`b − r`) drives roughness 0.15 vs 0.86 and flattens the bump; cloud map blended on top (`uv.x` drifts slowly with sim time) and attenuates night lights; night map adds city-light emission on the dark side |
| Saturn | `albedo`, `ring` | globe map; the 2048×125 ring strip (inner → outer, alpha = optical depth, with C/B/A rings and the Cassini + Encke gaps) replaces the procedural ring profile |
| Sun | `sun` | photosphere luminance modulates the animated granulation emission (sunspots survive) |

Bodies **without** a map in this set — Pluto and the moons other than the Moon — still render with the
procedural shader, and the telemetry card says which path a body uses.

### PBR planetary shader (`scene/materials/planetMaterial.ts`)

* Vertex → fragment passes the object-space position/normal **and the `uv`** (used for map sampling);
  lighting is computed in the mesh's local frame (sun and camera positions are transformed into object
  space once per frame).
* **BRDF**: GGX/Trowbridge-Reitz NDF, Smith-GGX geometry term, Schlick Fresnel, Lambert diffuse, energy
  conservation via `(1 − F)`, one directional sun light (intensity π, so albedo 1 × N·L = 1 → 1.0 linear).
* **Mapped path** (`uUseAlbedo = 1`): `albedo = texture2D(uAlbedoMap, uv).rgb` plus type-specific
  post-processing (terrestrial water/cloud/night masks, granular detail for rock and ice, streak detail for
  gas giants).
* **Procedural path** (no map) from 3D simplex noise in object space (no UV seams, pattern rotates with the
  body):
  * `rocky` — regolith fBm + ridged crater field + optional polar caps (Pluto and most moons)
  * `gas` / `ice` — turbulent latitude bands with longitude waviness, zonal streaks, storm spot, limb darkening
  * `terrestrial` — continental fBm mask, depth-graded ocean, ice caps, drifting clouds, clustered city lights
  * `icy` — bright ice fBm with ridged fracture networks (Europa, Enceladus, the Saturnian/Uranian moons)
* Bump from finite differences of a 3-octave fBm height field on the tangent plane (masked off over mapped
  oceans).
* **Ring shadow on the planet**: the fragment traces its ray towards the sun in local space and tests where
  it crosses the ring plane (local `y = 0`), attenuating light with the same annulus + gap structure the
  ring shader draws.
* Output goes through an ACES filmic curve + sRGB encode in GLSL, because three.js only applies its colour
  space pass to built-in materials (`renderer.toneMapping = NoToneMapping`).
* **Focus camera**: selecting a body glides to 6.4 visual radii, 40° off the sub-solar azimuth and ~15°
  above the ecliptic, so globes are three-quarter lit (never a crescent) and bands/rings read side-on.


### Ring shader (`scene/materials/ringMaterial.ts`)

Ring geometry lies in the local XZ plane at 1.24–2.28 planet radii. The fragment shader derives the radius
from the local position (no UVs). With the ring strip bound it samples `vec2(rn, 0.5)` (rn = 0 at the inner
edge) and uses `strip.a` as optical depth and `strip.rgb` (warmed slightly toward beige) as colour, with a
micro-noise modulation; without it, the procedural profile takes over: broad fBm-warped banding, fine
ringlets, a radial optical-depth envelope and four gaps — Maxwell (0.20), inner division (0.46), **Cassini
(0.72)** and **Encke (0.93)**. Alpha is `density × opacity` with normal blending and `depthWrite: false`.
The planet's shadow is a soft ray–sphere test in local space (`tca = −p·L`, penumbra via
`smoothstep(0.94, 1.04, √d²)`), and the rings get a forward-scattering boost at shallow viewing angles.

### Frame pacing (`scene/framePacing.ts`)

The render loop is capped at **30 fps for every simulation speed** — real time, 1 min/s … 1 year/s all
draw at most 30 frames per second. `shouldRenderFrame(now, lastRenderAt, MAX_FPS)` skips rAF ticks that
arrive before `1000 / 30 − 0.5 ms`; `elapsed`, camera easing and animations advance from the last
*rendered* frame, so motion timing is unchanged. The simulation clock keeps its own animation-frame loop,
so time advances at the selected rate regardless of the render cadence. `getStats()` reports `fpsCap: 30`
and `framesRendered`; unit tests simulate 60 Hz and 120 Hz loops (90 renders in 3 s, i.e. every second /
fourth tick).

**Render on demand.** The loop only submits a frame when something actually changed:

* the simulated instant moved (`jd !== lastJd`) — the only path that also recomputes body positions and
  re-samples the motion trails,
* the camera or its target moved (OrbitControls input/damping, focus glide) — checked against a snapshot
  with an epsilon relative to the camera distance so the exponential focus follow settles to a stop,
* `invalidate()` was called (layer toggles, resize, focus/reset view),
* a focus glide is still running.

While the simulation is **paused and the user is idle the renderer draws nothing at all** (0 frames/s, GPU
idle; the canvas keeps its last frame), and the clock hook no longer republishes state when nothing changed,
so the React tree stops re-rendering too. Smoke checks measure 0 frames in a 1.5 s paused window, a redraw
on layer toggle, a wake-up on camera focus, and resumption on play.

### Scale

Positions are **true to the ephemeris** (1 scene unit = 1 AU). Sizes are exaggerated so bodies are visible:
planets use a uniform 240× radius factor (planet-to-planet ratios stay real), the Sun has a fixed 0.12 AU
visual radius, and moon systems are compressed — each moon's radius follows the real moon/planet ratio
(clamped to 3–28 % of the parent) and its orbit radius is log-mapped into 2.6–5.4 parent radii, so
Saturn's inner moons clear the A ring. Moon anchors are children of their parent's anchor, so a moon's
local position is only its scaled, parent-relative ephemeris vector (Earth's Moon therefore traces a
closed 27.32-day orbit at ~4 Earth radii, inclined 5.1° to the ecliptic, and is lit by the Sun from the
true direction — its phase follows where it is in that orbit). Lunar distances, rotation periods and
axial tilts use real values.

## Testing

* **Unit tests** (`src/astro/*.test.ts` + `src/data` + `src/scene`, 59 tests): JD round-trips to 0.1 ms, Kepler residual < 1e-10 for
  e ≤ 0.99, vis-viva energy conservation, apsidal-precession tracking, Hermite exactness on cubics and
  tangents at nodes, and ephemeris sanity against the real bundle (Earth 0.98–1.02 AU, Moon 356–407 k km,
  speeds, ordering, smooth Horizons→Kepler hand-over, moon composition, closed orbit ellipses, Kepler-only
  bundle).
* **Texture tests** (`src/data/textures.test.ts`, 4 tests): manifest declares source/attribution, all 8
  planets + Moon have an albedo map, Earth has night + clouds, Saturn has the ring strip, and every entry
  is a real JPEG/PNG file of the expected size in `public/textures/`.
* **Validator** (`scripts/validate-ephemeris.mjs`): live Horizons ground truth in km (table above).
* **Smoke test** (`scripts/smoke.mjs`, 52 checks): boots Vite + the API middleware in headless
  Edge/Chrome, reads pixels back from the framebuffer, verifies every manifest texture loaded and that all
  8 planets + Moon have a surface map bound, checks provenance badges, scrubber (slider + buttons), layer
  toggles, planet and moon camera focus, pause behaviour, and writes `scripts/smoke-*.png`.
* **Fallback ladder check** (`npm run check:fallbacks`): serves the static `dist/` without any API and
  asserts the app loads from the static snapshot, then blocks `data/ephemeris.json` too and asserts it
  still renders 31 bodies from the bundled Keplerian elements.

## Controls

* Drag to orbit, wheel to zoom, right-drag to pan.
* Click a body (or use the list) to select and follow it; **Overview** / `Esc` returns to the full system.
* `Space` play/pause · `←`/`→` step one day.
* Scrub past the green band on the timeline to watch the provenance badges flip to Keplerian fallback.

## Attribution

Ephemerides: NASA/JPL SSD Horizons API (DE441). Simplex noise: Ashima Arts / Ian McEwan (MIT).

Surface maps: [Solar System Scope](https://www.solarsystemscope.com/textures/) textures, licensed
**CC BY 4.0**, based on NASA elevation and imagery data (2K equirectangular set: Mercury, Venus, Earth
day/night/clouds, Mars, Jupiter, Saturn + ring alpha, Uranus, Neptune, Moon, Sun). The map credit is shown
in the telemetry card and in the header status strip.

## License

The source code in this repository is released under the **MIT License** — see [LICENSE](LICENSE).

Two bundled data sets keep their own upstream terms and are **not** covered by the MIT grant:

* `public/textures/` — surface maps from [Solar System Scope](https://www.solarsystemscope.com/textures/),
  licensed **CC BY 4.0** (attribution required; credit is shown in the app header and telemetry card).
* `public/data/ephemeris.json`, `src/data/elements-fallback.json` — derived from NASA/JPL Horizons
  (DE441) data, which is in the public domain.




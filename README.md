# Orbital Atlas

A real-time 3D solar system built with **React + TypeScript + Three.js**, driven by **NASA/JPL Horizons**
ephemerides (DE441). Positions of the Sun, the eight planets, Pluto and 21 major moons are computed for the
current UTC timestamp — and for any other instant you scrub to — from a cached bundle of Horizons
`VECTORS` state tables, with **Keplerian fallback propagation** from Horizons `ELEMENTS` outside the
synced window.

![overview](docs/overview.png)

| Saturn — ring transparency, gaps, planet shadow | Earth — oceans, clouds, night lights |
| --- | --- |
| ![Saturn](docs/saturn.png) | ![Earth](docs/earth.png) |

## What's in the box

| Area | Highlights |
| --- | --- |
| **Ephemeris pipeline** | `scripts/sync-horizons.mjs` pulls `ELEMENTS` + `VECTORS` for 31 bodies, fits drift-free mean elements, and writes a compact bundle (`public/data/ephemeris.json`, 456 KiB, 5,938 state vectors) |
| **Backend cache** | `server/api.mjs` serves `/api/ephemeris` (+ `/api/health`, `/api/ephemeris/sync`) with ETag/TTL caching; the same middleware is mounted in the Vite dev server |
| **Runtime propagation** | Cubic **Hermite** interpolation of position *and* velocity inside the Horizons window; two-body **Kepler** propagation (with secular apsidal/nodal rates) outside it. Every query reports which source it used |
| **Rendering** | Custom GLSL **Cook-Torrance PBR** planetary surfaces (GGX NDF, Smith geometry, Schlick Fresnel, procedural 3D-noise albedo/bump/roughness, gas bands, Earth oceans/clouds/city lights, atmospheric limb scattering) |
| **Saturn's rings** | Separate shader: radial optical-depth bands, Maxwell/Cassini/Encke gaps, forward scattering, **alpha transparency**, planet shadow on the ring and ring shadow projected onto the planet |
| **Scene layers** | Ecliptic grid (AU rings + 30° spokes + ticks), Keplerian orbit paths, fading motion trails sampled from the ephemeris, DOM labels, moon systems — all toggleable |
| **Time control** | Date/time scrubber (1-minute resolution) with play/pause, speed presets from real time to 1 yr/s, date picker, ±1 day, "Now", and a coverage band showing where Horizons interpolation applies |
| **Telemetry** | Distance from Sun/Earth, light time, orbital speed, ecliptic longitude/latitude, mean elements, rotation, provenance badge |

## Quick start

```bash
npm install
npm run sync:horizons     # fetch/refresh the ephemeris bundle (already committed)
npm run dev               # Vite dev server + /api/ephemeris middleware → http://127.0.0.1:5183
# or
npm run build && npm run serve   # static dist/ + API cache server on :4173
```

Other scripts:

| Command | Purpose |
| --- | --- |
| `npm test` | 38 Vitest unit tests for time, Kepler solver, Hermite interpolation and the real bundle |
| `npm run validate:ephemeris` | Queries Horizons again and reports the interpolation / fallback error in km for every body |
| `npm run smoke` | Headless (Edge/Chrome) end-to-end test: 23 checks + screenshots |
| `npm run check:fallbacks` | Browser check of the static-snapshot and Kepler-only fallback paths |
| `npm run typecheck` | `tsc -b` over app + node configs |

## Data pipeline

```
shared/catalog.json ──► scripts/sync-horizons.mjs ──► cache/raw/*.json      (raw Horizons responses)
                              │                        cache/ephemeris.json  (backend cache)
                              │                        public/data/ephemeris.json (static snapshot)
                              └──────────────────────► src/data/elements-fallback.json (Kepler-only mode)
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
    planetLooks.ts       per-body look-dev presets
    scale.ts             visual scale rules (positions true, sizes exaggerated)
    materials/           planetMaterial (PBR), ringMaterial, sunMaterial, helpers
    shaders/common.glsl.ts  simplex noise, fBm, ACES + sRGB output transform
  components/       Viewport, TimeScrubber, TogglePanel, BodyPicker, InfoCard
  hooks/useSimClock.ts   rAF clock mirrored to React at ~11 Hz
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

### PBR planetary shader (`scene/materials/planetMaterial.ts`)

* Vertex → fragment passes the object-space position/normal; lighting is computed in the mesh's local
  frame (sun and camera positions are transformed into object space once per frame).
* **BRDF**: GGX/Trowbridge-Reitz NDF, Smith-GGX geometry term, Schlick Fresnel, Lambert diffuse, energy
  conservation via `(1 − F)`, one directional sun light (intensity π, so albedo 1 × N·L = 1 → 1.0 linear).
* **Procedural surface** from 3D simplex noise in object space (no UV seams, pattern rotates with the body):
  * `rocky` — regolith fBm + ridged crater field + optional polar caps (Mars, Pluto)
  * `gas` / `ice` — turbulent latitude bands with longitude waviness, zonal streaks, storm spot
    (Jupiter's Great Red Spot, Neptune's dark spot), limb darkening
  * `terrestrial` — continental fBm mask, depth-graded ocean with low roughness (glossy), arid biome mask,
    ice caps, drifting clouds, night-side city lights clustered by a second noise field
  * `icy` — bright ice fBm with ridged fracture networks (Europa, Enceladus, the Saturnian/Uranian moons)
* Bump from finite differences of a 3-octave fBm height field on the tangent plane.
* **Ring shadow on the planet**: the fragment traces its ray towards the sun in local space and tests where
  it crosses the ring plane (local `y = 0`), attenuating light with the same annulus + gap structure the
  ring shader draws.
* Output goes through an ACES filmic curve + sRGB encode in GLSL, because three.js only applies its colour
  space pass to built-in materials (`renderer.toneMapping = NoToneMapping`).

### Ring shader (`scene/materials/ringMaterial.ts`)

Ring geometry lies in the local XZ plane at 1.24–2.28 planet radii. The fragment shader derives the radius
from the local position (no UVs) and builds: broad fBm-warped banding, fine ringlets, micro break-up, a
radial optical-depth envelope (faint C ring, dense B ring, thinner A ring) and four gaps — Maxwell
(rn 0.20), an inner division (0.46), **Cassini (0.72)** and **Encke (0.93)**. Alpha is
`density × gaps × edge fade × opacity` with normal blending and `depthWrite: false`. The planet's shadow is
a soft ray–sphere test in local space (`tca = −p·L`, penumbra via `smoothstep(0.94, 1.04, √d²)`), and the
rings get a forward-scattering boost at shallow viewing angles.

### Scale

Positions are **true to the ephemeris** (1 scene unit = 1 AU). Sizes are exaggerated so bodies are visible:
planets use a uniform 240× radius factor (planet-to-planet ratios stay real), the Sun has a fixed 0.12 AU
visual radius, and moon systems are compressed — each moon's radius follows the real moon/planet ratio
(clamped to 3–28 % of the parent) and its orbit radius is log-mapped into 2.6–5.4 parent radii, so
Saturn's inner moons clear the A ring. Lunar distances, rotation periods and axial tilts use real values.

## Testing

* **Unit tests** (`src/astro/*.test.ts`, 38 tests): JD round-trips to 0.1 ms, Kepler residual < 1e-10 for
  e ≤ 0.99, vis-viva energy conservation, apsidal-precession tracking, Hermite exactness on cubics and
  tangents at nodes, and ephemeris sanity against the real bundle (Earth 0.98–1.02 AU, Moon 356–407 k km,
  speeds, ordering, smooth Horizons→Kepler hand-over, moon composition, closed orbit ellipses, Kepler-only
  bundle).
* **Validator** (`scripts/validate-ephemeris.mjs`): live Horizons ground truth in km (table above).
* **Smoke test** (`scripts/smoke.mjs`): boots Vite + the API middleware in headless Edge/Chrome, reads
  pixels back from the framebuffer, checks provenance badges, scrubber (slider + buttons), layer toggles,
  camera focus and pause behaviour, and writes `scripts/smoke-*.png`.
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



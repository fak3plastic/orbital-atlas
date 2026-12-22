import { AU_KM, BODIES } from '../astro/catalog';
import type { Ephemeris } from '../astro/ephemeris';
import { eclipticCoords } from '../astro/kepler';
import { formatDuration, formatNumber, julianDateTdb } from '../astro/time';

interface InfoCardProps {
  ephemeris: Ephemeris;
  bodyId: string | null;
  nowMs: number;
  /** True when a real equirectangular surface map is bound to this body. */
  hasSurfaceMap?: boolean;
}

const LIGHT_SPEED_KM_S = 299_792.458;

/** Live telemetry for the selected body at the current simulation time. */
export function InfoCard({ ephemeris, bodyId, nowMs, hasSurfaceMap = false }: InfoCardProps) {
  if (!bodyId || !BODIES[bodyId]) {
    return (
      <section className="info-card glass" aria-label="Body details">
        <h3>Telemetry</h3>
        <p className="hint">
          Select a body on the canvas or in the list to inspect its Horizons-propagated position, distance, speed and
          data provenance.
        </p>
      </section>
    );
  }

  const body = BODIES[bodyId];
  const jd = julianDateTdb(nowMs);
  const relative = ephemeris.relativeState(bodyId, jd);
  const helio = ephemeris.heliocentricState(bodyId, jd);
  const elements = ephemeris.elements(bodyId);
  const range = ephemeris.sampleRange(bodyId);
  const covered = ephemeris.covers(bodyId, jd);
  const isStar = body.kind === 'star';

  const sunPosition = ephemeris.ssbState('sun', jd);
  const barycentricAu = Math.hypot(sunPosition.pos[0], sunPosition.pos[1], sunPosition.pos[2]);
  const sunDistanceAu = isStar ? barycentricAu : Math.hypot(helio.pos[0], helio.pos[1], helio.pos[2]);
  const earthDistanceAu = ephemeris.distanceAu(bodyId, 'earth', jd);
  const speedKmS = isStar
    ? (Math.hypot(sunPosition.vel[0], sunPosition.vel[1], sunPosition.vel[2]) * AU_KM) / 86400
    : ephemeris.speedKmPerSecond(bodyId, jd);
  const lightSeconds = (earthDistanceAu * AU_KM) / LIGHT_SPEED_KM_S;
  const coords = eclipticCoords(helio.pos);
  const rotationHours = body.rotationHours;

  return (
    <section className="info-card glass" aria-label="Body details">
      <header className="info-head">
        <span className="info-swatch" style={{ background: body.color }} />
        <div>
          <h3>{body.name}</h3>
          <p className="info-sub">
            {body.kind === 'moon' ? `Moon of ${BODIES[body.parent ?? '']?.name ?? '—'}` : body.kind} · Horizons id{' '}
            {body.horizonsId}
          </p>
        </div>
      </header>

      <p className="info-description">{body.description}</p>

      <dl className="info-grid">
        <div>
          <dt>{isStar ? 'Distance from SSB' : 'Distance from Sun'}</dt>
          <dd>
            {formatNumber(sunDistanceAu, 4)} AU
            <small>{formatNumber((sunDistanceAu * AU_KM) / 1e6, 2)} M km</small>
          </dd>
        </div>
        <div>
          <dt>Distance from Earth</dt>
          <dd>
            {bodyId === 'earth' ? (
              <>
                —<small>you are here</small>
              </>
            ) : (
              <>
                {formatNumber(earthDistanceAu, 4)} AU
                <small>light time {formatDuration(lightSeconds / 86_400)}</small>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>Orbital speed</dt>
          <dd>
            {formatNumber(speedKmS, 3)} km/s
            <small>{isStar ? 'barycentric motion' : 'heliocentric'}</small>
          </dd>
        </div>
        <div>
          <dt>Ecliptic longitude / latitude</dt>
          <dd>
            {formatNumber(coords.lon, 2)}° / {formatNumber(coords.lat, 2)}°
          </dd>
        </div>
        <div>
          <dt>Semi-major axis</dt>
          <dd>
            {formatNumber(elements.a, 5)} AU
            <small>
              e = {formatNumber(elements.e, 4)} · i = {formatNumber(elements.i, 2)}°
            </small>
          </dd>
        </div>
        <div>
          <dt>Orbital period</dt>
          <dd>{formatDuration(elements.periodDays)}</dd>
        </div>
        <div>
          <dt>Rotation</dt>
          <dd>
            {formatNumber(Math.abs(rotationHours), 2)} h {rotationHours < 0 ? '(retrograde)' : ''}
            <small>axial tilt {formatNumber(body.axialTiltDeg, 2)}°</small>
          </dd>
        </div>
        <div>
          <dt>Mean radius</dt>
          <dd>{formatNumber(body.radiusKm, 1)} km</dd>
        </div>
      </dl>

      <footer className="info-source">
        <span className={`source-badge ${covered ? 'horizons' : 'kepler'}`} data-testid="source-badge">
          {covered ? 'Horizons VECTORS · cubic Hermite' : 'Keplerian fallback · Horizons elements'}
        </span>
        <span className="source-detail">
          {covered
            ? `state table ${range ? `${range[0].toFixed(1)} → ${range[1].toFixed(1)} JD` : ''}`
            : `mean elements fit at JD ${elements.epochJd.toFixed(2)}`}
        </span>
        <span className="source-detail">
          frame: {relative.frame === 'ssb' ? 'barycentric' : `relative to ${body.parent ?? 'parent'}`}
        </span>
        <span className="source-detail" data-testid="map-source">
          {hasSurfaceMap
            ? 'surface map: 2K equirectangular · Solar System Scope / NASA (CC BY 4.0)'
            : 'surface: procedural shader (no map in the 2K set)'}
        </span>
      </footer>
    </section>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadEphemeris, ORIGIN_LABEL, type EphemerisLoadResult } from './astro/loadEphemeris';
import { MS_PER_DAY, jdTdbToMs, julianDateTdb } from './astro/time';
import { BodyPicker } from './components/BodyPicker';
import { InfoCard } from './components/InfoCard';
import { TimeScrubber } from './components/TimeScrubber';
import { TogglePanel } from './components/TogglePanel';
import { Viewport, type FocusRequest, type ViewportStats } from './components/Viewport';
import { useSimClock } from './hooks/useSimClock';
import type { SceneToggles, SolarSystemScene } from './scene/SolarSystemScene';

/** Boot screen until the ephemeris bundle (backend cache or static snapshot) is ready. */
export default function App() {
  const [result, setResult] = useState<EphemerisLoadResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadEphemeris()
      .then((loaded) => {
        if (cancelled) return;
        for (const warning of loaded.warnings) console.info(`[ephemeris] ${warning}`);
        setResult(loaded);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) {
    return (
      <div className="boot-screen error">
        <h1>Orbital Atlas could not start</h1>
        <p>{error}</p>
      </div>
    );
  }
  if (!result) {
    return (
      <div className="boot-screen">
        <div className="boot-orbit" aria-hidden="true" />
        <h1>Orbital Atlas</h1>
        <p>Loading JPL Horizons ephemerides…</p>
      </div>
    );
  }
  return <Atlas result={result} />;
}

interface AtlasProps {
  result: EphemerisLoadResult;
}

function Atlas({ result }: AtlasProps) {
  const { ephemeris, bundle, origin } = result;
  const meta = bundle.meta;

  const clock = useSimClock(Date.now());
  const clockRef = clock.ref;
  const [toggles, setToggles] = useState<SceneToggles>({
    grid: true,
    orbitPaths: true,
    trails: true,
    labels: true,
    moons: true,
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [stats, setStats] = useState<ViewportStats | null>(null);
  const [scene, setScene] = useState<SolarSystemScene | null>(null);
  const focusNonce = useRef(0);

  // Scrub range: the Horizons window plus 45 days on each side so the Keplerian fallback
  // can be explored interactively.
  const horizonsStartMs = jdTdbToMs(meta.windowStartJd);
  const horizonsEndMs = jdTdbToMs(meta.windowEndJd);
  const rangeStartMs = horizonsStartMs - 45 * MS_PER_DAY;
  const rangeEndMs = horizonsEndMs + 45 * MS_PER_DAY;

  const coverage = useMemo(
    () => ephemeris.coverageSummary(julianDateTdb(clock.nowMs)),
    [ephemeris, clock.nowMs]
  );

  const handleSelect = useCallback((id: string | null) => setSelectedId(id), []);

  const handlePick = useCallback((id: string) => {
    setSelectedId(id);
    focusNonce.current += 1;
    setFocusRequest({ id, nonce: focusNonce.current });
  }, []);

  const handleOverview = useCallback(() => {
    setSelectedId(null);
    focusNonce.current += 1;
    setFocusRequest({ id: 'sun', nonce: focusNonce.current, reset: true });
  }, []);

  const handleScrub = useCallback((ms: number) => clock.setNowMs(ms), [clock]);
  const handleNudge = useCallback(
    (days: number) => clock.setNowMs(clockRef.current.nowMs + days * MS_PER_DAY),
    [clock, clockRef]
  );
  const handleJumpToNow = useCallback(() => clock.setNowMs(Date.now()), [clock]);

  // Keyboard shortcuts: space = play/pause, ←/→ = ±1 day, Esc = overview.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return;
      if (event.code === 'Space') {
        event.preventDefault();
        clock.togglePlaying();
      } else if (event.code === 'ArrowLeft') {
        handleNudge(-1);
      } else if (event.code === 'ArrowRight') {
        handleNudge(1);
      } else if (event.code === 'Escape') {
        handleOverview();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clock, handleNudge, handleOverview]);

  // Debug / automation surface used by scripts/smoke.mjs.
  useEffect(() => {
    if (!scene) return;
    const api = {
      scene,
      ephemeris,
      bundle,
      origin,
      clock: clockRef,
      getStats: () => scene.getStats(),
      getToggles: () => scene.getToggles(),
      setTime: (ms: number) => clock.setNowMs(ms),
      select: (id: string) => handlePick(id),
      overview: () => handleOverview(),
      setToggles: (partial: Partial<SceneToggles>) => setToggles((prev) => ({ ...prev, ...partial })),
    };
    (window as unknown as { __atlas?: typeof api }).__atlas = api;
    return () => {
      delete (window as unknown as { __atlas?: typeof api }).__atlas;
    };
  }, [scene, ephemeris, bundle, origin, clockRef, clock, handlePick, handleOverview]);

  return (
    <div className="app">
      <Viewport
        ephemeris={ephemeris}
        clockRef={clockRef}
        toggles={toggles}
        focusRequest={focusRequest}
        onSelect={handleSelect}
        onReady={setScene}
        onStats={setStats}
      />

      <header className="topbar glass">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <div>
            <h1>Orbital Atlas</h1>
            <p>Real-time solar system · NASA/JPL Horizons (DE441)</p>
          </div>
        </div>
        <div className="status-strip">
          <span className={`status-badge ${origin}`} data-testid="origin-badge">
            {ORIGIN_LABEL[origin]}
          </span>
          <span className="status-detail">
            synced {new Date(meta.generatedAt).toISOString().replace('T', ' ').slice(0, 16)} UTC
          </span>
          <span className="status-detail">
            {meta.bodyCount} bodies · {meta.sampleCount.toLocaleString('en-US')} state vectors
          </span>
          {stats && (
            <span className="status-detail" data-testid="fps">
              {stats.fps} fps · {stats.drawCalls} draws
            </span>
          )}
        </div>
      </header>

      <aside className="left-rail">
        <BodyPicker selectedId={selectedId} onSelect={handlePick} onOverview={handleOverview} />
        <TogglePanel toggles={toggles} onChange={setToggles} />
      </aside>

      <aside className="right-rail">
        <InfoCard ephemeris={ephemeris} bodyId={selectedId} nowMs={clock.nowMs} />
      </aside>

      <footer className="bottom-rail">
        <TimeScrubber
          nowMs={clock.nowMs}
          playing={clock.playing}
          rateDaysPerSecond={clock.rateDaysPerSecond}
          rangeStartMs={rangeStartMs}
          rangeEndMs={rangeEndMs}
          horizonsStartMs={horizonsStartMs}
          horizonsEndMs={horizonsEndMs}
          coverage={coverage}
          onScrub={handleScrub}
          onTogglePlay={clock.togglePlaying}
          onRateChange={clock.setRateDaysPerSecond}
          onJumpToNow={handleJumpToNow}
          onNudge={handleNudge}
        />
      </footer>
    </div>
  );
}

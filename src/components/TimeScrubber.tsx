import { useMemo } from 'react';
import { julianDateTdb, formatUtc, isoUtc } from '../astro/time';
import { RATE_PRESETS } from '../hooks/useSimClock';

export interface TimeScrubberProps {
  nowMs: number;
  playing: boolean;
  rateDaysPerSecond: number;
  rangeStartMs: number;
  rangeEndMs: number;
  horizonsStartMs: number;
  horizonsEndMs: number;
  coverage: { covered: number; kepler: number; total: number };
  onScrub(ms: number): void;
  onTogglePlay(): void;
  onRateChange(rate: number): void;
  onJumpToNow(): void;
  onNudge(days: number): void;
}

/** Date/time scrubber: play/pause, speed presets, 1-minute-resolution slider, coverage band. */
export function TimeScrubber(props: TimeScrubberProps) {
  const {
    nowMs,
    playing,
    rateDaysPerSecond,
    rangeStartMs,
    rangeEndMs,
    horizonsStartMs,
    horizonsEndMs,
    coverage,
    onScrub,
    onTogglePlay,
    onRateChange,
    onJumpToNow,
    onNudge,
  } = props;

  const minuteSpan = Math.max(1, Math.round((rangeEndMs - rangeStartMs) / 60_000));
  const sliderValue = Math.min(minuteSpan, Math.max(0, Math.round((nowMs - rangeStartMs) / 60_000)));
  const percent = (ms: number) => {
    const p = ((ms - rangeStartMs) / (rangeEndMs - rangeStartMs)) * 100;
    return Math.min(100, Math.max(0, p));
  };

  const rateValue = useMemo(() => {
    const match = RATE_PRESETS.find((preset) => Math.abs(preset.rate - rateDaysPerSecond) < 1e-9);
    return match ? String(match.rate) : 'custom';
  }, [rateDaysPerSecond]);

  const dateValue = isoUtc(nowMs).slice(0, 10);

  return (
    <section className="time-scrubber glass" aria-label="Date and time scrubber">
      <div className="time-row">
        <button
          type="button"
          className="icon-button"
          onClick={onTogglePlay}
          title={playing ? 'Pause simulation' : 'Play simulation'}
          aria-label={playing ? 'Pause' : 'Play'}
        >
          {playing ? '❚❚' : '▶'}
        </button>

        <div className="time-readout">
          <span className="time-utc" data-testid="utc-readout">
            {formatUtc(nowMs)}
          </span>
          <span className="time-jd">JD {julianDateTdb(nowMs).toFixed(5)} TDB</span>
        </div>

        <div className="time-actions">
          <button type="button" className="ghost-button" onClick={() => onNudge(-1)} title="Back one day">
            −1 d
          </button>
          <button type="button" className="ghost-button" onClick={() => onNudge(1)} title="Forward one day">
            +1 d
          </button>
          <input
            type="date"
            className="date-input"
            value={dateValue}
            onChange={(event) => {
              if (!event.target.value) return;
              const parsed = Date.parse(`${event.target.value}T${isoUtc(nowMs).slice(11, 19)}Z`);
              if (Number.isFinite(parsed)) onScrub(parsed);
            }}
            aria-label="Jump to date (UTC)"
          />
          <button type="button" className="ghost-button accent" onClick={onJumpToNow} title="Jump to the current UTC time">
            Now
          </button>
          <select
            className="speed-select"
            value={rateValue}
            onChange={(event) => onRateChange(Number(event.target.value))}
            aria-label="Simulation speed"
          >
            {RATE_PRESETS.map((preset) => (
              <option key={preset.label} value={preset.rate}>
                {preset.label}
              </option>
            ))}
            {rateValue === 'custom' && <option value="custom">custom</option>}
          </select>
        </div>
      </div>

      <div className="slider-wrap">
        <div className="slider-bands" aria-hidden="true">
          <div
            className="band horizons"
            style={{
              left: `${percent(horizonsStartMs)}%`,
              width: `${Math.max(0, percent(horizonsEndMs) - percent(horizonsStartMs))}%`,
            }}
            title="JPL Horizons VECTORS interpolation window"
          />
        </div>
        <input
          type="range"
          className="time-slider"
          min={0}
          max={minuteSpan}
          step={1}
          value={sliderValue}
          onChange={(event) => onScrub(rangeStartMs + Number(event.target.value) * 60_000)}
          aria-label="Simulation time"
          data-testid="time-slider"
        />
      </div>

      <div className="slider-legend">
        <span>{formatUtc(rangeStartMs).slice(0, 10)}</span>
        <span className="legend-middle">
          <i className="swatch horizons" /> Horizons VECTORS window
          <i className="swatch kepler" /> Keplerian fallback
        </span>
        <span>{formatUtc(rangeEndMs).slice(0, 10)}</span>
      </div>

      <div className="coverage-line">
        <span className="coverage-pill horizons">{coverage.covered} bodies · Horizons Hermite</span>
        <span className="coverage-pill kepler">{coverage.kepler} bodies · Keplerian fallback</span>
      </div>
    </section>
  );
}

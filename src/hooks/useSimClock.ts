import { useCallback, useEffect, useRef, useState } from 'react';
import { MS_PER_DAY } from '../astro/time';

export interface SimClockState {
  nowMs: number;
  playing: boolean;
  /** Simulation days advanced per real second. */
  rateDaysPerSecond: number;
}

export interface MutableClock {
  nowMs: number;
  playing: boolean;
  rateDaysPerSecond: number;
}

export interface SimClock extends SimClockState {
  /** Mutable ref read by the Three.js render loop every frame (no React re-render). */
  ref: { current: MutableClock };
  setNowMs(ms: number): void;
  setPlaying(playing: boolean): void;
  setRateDaysPerSecond(rate: number): void;
  togglePlaying(): void;
}

export const RATE_PRESETS: { label: string; rate: number }[] = [
  { label: 'Real time', rate: 1 / 86_400 },
  { label: '1 min / s', rate: 1 / 1440 },
  { label: '1 hour / s', rate: 1 / 24 },
  { label: '1 day / s', rate: 1 },
  { label: '1 week / s', rate: 7 },
  { label: '1 month / s', rate: 30 },
  { label: '1 year / s', rate: 365.25 },
];

/**
 * Simulation clock. The authoritative value lives in a mutable ref (advanced inside a
 * requestAnimationFrame loop) so the renderer never waits on React; `nowMs` in the returned
 * state is mirrored at ~11 Hz purely to refresh the readouts.
 */
export function useSimClock(initialMs: number, initialRate = 1 / 86_400): SimClock {
  // Only the *first* value seeds the clock: subsequent renders must never reset it
  // (scrubbing and pausing both trigger re-renders).
  const seed = useRef(initialMs);
  const ref = useRef<MutableClock>({ nowMs: seed.current, playing: true, rateDaysPerSecond: initialRate });
  const [state, setState] = useState<SimClockState>({
    nowMs: seed.current,
    playing: true,
    rateDaysPerSecond: initialRate,
  });

  useEffect(() => {
    let raf = 0;
    let lastReal = performance.now();
    let lastUi = 0;
    // Mirror to React only when a value actually changed, so a paused clock stops
    // re-rendering the UI (it would otherwise publish a fresh state object 11 times a second).
    let published: SimClockState = { nowMs: ref.current.nowMs, playing: ref.current.playing, rateDaysPerSecond: ref.current.rateDaysPerSecond };

    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      const dtReal = Math.min(0.25, (t - lastReal) / 1000);
      lastReal = t;
      const clock = ref.current;
      if (clock.playing) clock.nowMs += dtReal * clock.rateDaysPerSecond * MS_PER_DAY;
      if (t - lastUi > 90) {
        lastUi = t;
        const next: SimClockState = {
          nowMs: clock.nowMs,
          playing: clock.playing,
          rateDaysPerSecond: clock.rateDaysPerSecond,
        };
        const changed =
          Math.abs(next.nowMs - published.nowMs) > 1e-6 ||
          next.playing !== published.playing ||
          next.rateDaysPerSecond !== published.rateDaysPerSecond;
        if (changed) {
          published = next;
          setState(next);
        }
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const setNowMs = useCallback((ms: number) => {
    ref.current.nowMs = ms;
    setState((prev) => ({ ...prev, nowMs: ms }));
  }, []);

  const setPlaying = useCallback((playing: boolean) => {
    ref.current.playing = playing;
    setState((prev) => ({ ...prev, playing }));
  }, []);

  const setRateDaysPerSecond = useCallback((rate: number) => {
    ref.current.rateDaysPerSecond = rate;
    setState((prev) => ({ ...prev, rateDaysPerSecond: rate }));
  }, []);

  const togglePlaying = useCallback(() => setPlaying(!ref.current.playing), [setPlaying]);

  return { ref, ...state, setNowMs, setPlaying, setRateDaysPerSecond, togglePlaying };
}

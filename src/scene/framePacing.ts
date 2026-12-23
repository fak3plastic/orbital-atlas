/**
 * Frame-rate cap.
 *
 * The renderer never draws more than 30 frames per second, whatever simulation speed is
 * selected. The simulation clock advances on its own animation-frame loop, so a 30 Hz
 * render cadence keeps motion smooth (and lands cleanly on 60/120 Hz displays) without
 * spending GPU time on frames nobody can see.
 */
export const MAX_FPS = 30;

/** Tolerance (ms) so a tick landing exactly on the interval is not lost to float rounding. */
const FRAME_TOLERANCE_MS = 0.5;

/** Milliseconds between rendered frames for a cap (`0` when the cap is disabled). */
export function frameIntervalMs(maxFps: number = MAX_FPS): number {
  return Number.isFinite(maxFps) && maxFps > 0 ? 1000 / maxFps : 0;
}

/** True when the frame limiter allows a render at `nowMs`. */
export function shouldRenderFrame(nowMs: number, lastRenderMs: number, maxFps: number = MAX_FPS): boolean {
  const interval = frameIntervalMs(maxFps);
  if (interval <= 0) return true;
  return nowMs - lastRenderMs >= interval - FRAME_TOLERANCE_MS;
}

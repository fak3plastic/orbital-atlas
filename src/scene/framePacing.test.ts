import { describe, expect, it } from 'vitest';
import { MAX_FPS, frameIntervalMs, shouldRenderFrame } from './framePacing';

describe('frame-rate cap', () => {
  it('is 30 fps', () => {
    expect(MAX_FPS).toBe(30);
    expect(frameIntervalMs()).toBeCloseTo(1000 / 30, 10);
    expect(frameIntervalMs(0)).toBe(0); // cap disabled
  });

  it('renders the first frame and then only once per interval', () => {
    expect(shouldRenderFrame(0, Number.NEGATIVE_INFINITY)).toBe(true);
    expect(shouldRenderFrame(32, 0)).toBe(false); // 32 ms after the last render
    expect(shouldRenderFrame(33, 0)).toBe(true);
    expect(shouldRenderFrame(65, 33)).toBe(false);
    expect(shouldRenderFrame(67, 33)).toBe(true);
    expect(shouldRenderFrame(100, 33)).toBe(true); // late tick still renders
  });

  it('never throttles when the cap is disabled', () => {
    for (const t of [0, 1, 16.7, 17, 1000]) {
      expect(shouldRenderFrame(t, t - 1, 0)).toBe(true);
    }
  });

  it('caps a 60 Hz display at 30 fps (every second tick)', () => {
    let lastRender = Number.NEGATIVE_INFINITY;
    let renders = 0;
    for (let tick = 0; tick < 3 * 60; tick++) {
      const t = (tick * 1000) / 60;
      if (shouldRenderFrame(t, lastRender)) {
        lastRender = t;
        renders++;
      }
    }
    expect(renders).toBe(90); // 30 fps for 3 s
  });

  it('caps a 120 Hz display at 30 fps (every fourth tick)', () => {
    let lastRender = Number.NEGATIVE_INFINITY;
    let renders = 0;
    for (let tick = 0; tick < 3 * 120; tick++) {
      const t = (tick * 1000) / 120;
      if (shouldRenderFrame(t, lastRender)) {
        lastRender = t;
        renders++;
      }
    }
    expect(renders).toBe(90);
  });
});

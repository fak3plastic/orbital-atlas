import { useEffect, useRef } from 'react';
import type { Ephemeris } from '../astro/ephemeris';
import { SolarSystemScene, type SceneToggles } from '../scene/SolarSystemScene';
import type { TextureSet } from '../scene/textures';
import type { MutableClock } from '../hooks/useSimClock';

export interface ViewportStats {
  fps: number;
  drawCalls: number;
  triangles: number;
}

export interface FocusRequest {
  id: string;
  nonce: number;
  reset?: boolean;
}

interface ViewportProps {
  ephemeris: Ephemeris;
  textures: TextureSet | null;
  clockRef: { current: MutableClock };
  toggles: SceneToggles;
  focusRequest: FocusRequest | null;
  onSelect: (id: string | null) => void;
  onReady: (scene: SolarSystemScene) => void;
  onStats?: (stats: ViewportStats) => void;
}

/**
 * Hosts the Three.js canvas. The scene is created once per ephemeris and never re-created
 * for React state changes — toggles, focus requests and selection are pushed into it through
 * effects, so state updates never tear down WebGL resources.
 */
export function Viewport({ ephemeris, textures, clockRef, toggles, focusRequest, onSelect, onReady, onStats }: ViewportProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<SolarSystemScene | null>(null);
  const onSelectRef = useRef(onSelect);
  const onReadyRef = useRef(onReady);
  const onStatsRef = useRef(onStats);
  onSelectRef.current = onSelect;
  onReadyRef.current = onReady;
  onStatsRef.current = onStats;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const scene = new SolarSystemScene({
      container,
      ephemeris,
      textures,
      clock: clockRef.current,
      onSelect: (id) => onSelectRef.current(id),
    });
    sceneRef.current = scene;
    onReadyRef.current(scene);
    return () => {
      scene.dispose();
      sceneRef.current = null;
    };
    // The scene is rebuilt only when a new ephemeris/texture set arrives; callbacks are read via refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ephemeris, textures]);

  useEffect(() => {
    sceneRef.current?.setToggles(toggles);
  }, [toggles]);

  useEffect(() => {
    if (!focusRequest) return;
    if (focusRequest.reset) sceneRef.current?.resetView();
    else sceneRef.current?.focusBody(focusRequest.id);
  }, [focusRequest]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const scene = sceneRef.current;
      if (scene && onStatsRef.current) onStatsRef.current(scene.getStats());
    }, 600);
    return () => window.clearInterval(timer);
  }, []);

  return <div className="atlas-viewport" ref={containerRef} aria-label="3D solar system view" />;
}

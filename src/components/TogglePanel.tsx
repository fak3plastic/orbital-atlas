import type { SceneToggles } from '../scene/SolarSystemScene';

interface TogglePanelProps {
  toggles: SceneToggles;
  onChange(next: SceneToggles): void;
}

const ITEMS: { key: keyof SceneToggles; label: string; hint: string }[] = [
  { key: 'grid', label: 'Ecliptic grid', hint: 'AU rings and 30° longitude spokes' },
  { key: 'orbitPaths', label: 'Orbit paths', hint: 'Keplerian ellipses from Horizons elements' },
  { key: 'trails', label: 'Motion trails', hint: 'Trailing path sampled from the ephemeris' },
  { key: 'labels', label: 'Labels', hint: 'Body names projected onto the canvas' },
  { key: 'moons', label: 'Moons', hint: 'Show satellite systems' },
];

/** Visibility switches for the scene layers. */
export function TogglePanel({ toggles, onChange }: TogglePanelProps) {
  return (
    <section className="toggle-panel glass" aria-label="Scene layers">
      <h3>Layers</h3>
      <ul>
        {ITEMS.map((item) => (
          <li key={item.key}>
            <label title={item.hint}>
              <input
                type="checkbox"
                checked={toggles[item.key]}
                onChange={(event) => onChange({ ...toggles, [item.key]: event.target.checked })}
                data-testid={`toggle-${item.key}`}
              />
              <span className="switch" aria-hidden="true" />
              <span className="toggle-label">{item.label}</span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}

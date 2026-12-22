import { SOLAR_SYSTEM, childrenOf } from '../astro/catalog';

interface BodyPickerProps {
  selectedId: string | null;
  onSelect(id: string): void;
  onOverview(): void;
}

/** Hierarchical body list: Sun, planets/dwarf planets and their moons. */
export function BodyPicker({ selectedId, onSelect, onOverview }: BodyPickerProps) {
  return (
    <section className="body-picker glass" aria-label="Bodies">
      <div className="panel-head">
        <h3>Bodies</h3>
        <button type="button" className="ghost-button" onClick={onOverview}>
          Overview
        </button>
      </div>
      <ul className="picker-list">
        {SOLAR_SYSTEM.map((body) => {
          const moons = childrenOf(body.id);
          return (
            <li key={body.id}>
              <button
                type="button"
                className={`body-button${selectedId === body.id ? ' selected' : ''}`}
                onClick={() => onSelect(body.id)}
                data-testid={`body-${body.id}`}
              >
                <i className="dot" style={{ background: body.color }} />
                <span>{body.name}</span>
                {moons.length > 0 && <em>{moons.length}</em>}
              </button>
              {moons.length > 0 && (
                <ul className="moon-list">
                  {moons.map((moon) => (
                    <li key={moon.id}>
                      <button
                        type="button"
                        className={`body-button moon${selectedId === moon.id ? ' selected' : ''}`}
                        onClick={() => onSelect(moon.id)}
                        data-testid={`body-${moon.id}`}
                      >
                        <i className="dot" style={{ background: moon.color }} />
                        <span>{moon.name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

import { pulseSummary, type PulseCell, type PulseKey } from "../lib/pulse.ts";

interface PulseProps {
  cells: readonly PulseCell[];
  filter: PulseKey | null;
  onFilter: (key: PulseKey | null) => void;
}

export function Pulse({ cells, filter, onFilter }: PulseProps) {
  return (
    <div
      className="ctf-pulse"
      role="group"
      aria-label={`Chats by state: ${pulseSummary(cells)}`}
      data-pulse-filter={filter ?? undefined}
    >
      <div className="ctf-pulse-bar" aria-hidden>
        {cells.map((cell) =>
          cell.count === 0 ? null : (
            <span
              key={cell.key}
              className="ctf-pulse-segment"
              data-pulse={cell.key}
              data-dim={filter !== null && filter !== cell.key ? "" : undefined}
              style={{ flexGrow: cell.share }}
            />
          ),
        )}
      </div>
      <div className="ctf-pulse-cells">
        {cells.map((cell) => {
          const pressed = filter === cell.key;

          return (
            <button
              key={cell.key}
              type="button"
              className="ctf-pulse-cell"
              data-pulse={cell.key}
              data-empty={cell.count === 0 ? "" : undefined}
              aria-pressed={pressed}
              aria-label={`${cell.label}, ${cell.count}${pressed ? ", showing only these" : ""}`}
              title={pressed ? "Show every section" : `Show only ${cell.label}`}
              disabled={cell.count === 0 && !pressed}
              onClick={() => onFilter(pressed ? null : cell.key)}
            >
              <span className="ctf-pulse-count">{cell.count}</span>
              <span className="ctf-pulse-label">{cell.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

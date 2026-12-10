import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { pulseSummary, type PulseCell, type PulseKey } from "../lib/pulse.ts";

const PULSE_ICON: Readonly<Record<PulseKey, string>> = {
  need: "AlertCircle",
  run: "Loading",
  done: "CircleCheck",
  wait: "CircleDashed",
};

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
      <div className="ctf-pulse-cells">
        {cells.map((cell) => {
          const pressed = filter === cell.key;
          const needOnly = cell.count - cell.failedCount;

          const title = pressed
            ? "Show every section"
            : cell.key === "need" && cell.failedCount > 0
              ? needOnly > 0
                ? `Show only Needs you and Failed (${needOnly} needs you, ${cell.failedCount} failed)`
                : `Show only Failed (${cell.failedCount} failed)`
              : `Show only ${cell.label}`;

          return (
            <button
              key={cell.key}
              type="button"
              className="ctf-pulse-cell"
              data-pulse={cell.key}
              data-empty={cell.count === 0 ? "" : undefined}
              data-failed-only={
                cell.key === "need" && cell.failedCount > 0 && cell.count === cell.failedCount
                  ? ""
                  : undefined
              }
              aria-pressed={pressed}
              aria-label={`${cell.label}, ${cell.count}${pressed ? ", showing only these" : ""}`}
              title={title}
              disabled={cell.count === 0 && !pressed}
              onClick={() => onFilter(pressed ? null : cell.key)}
            >
              <span className="ctf-pulse-top">
                <Icon
                  name={PULSE_ICON[cell.key]}
                  className="ctf-pulse-icon size-3 shrink-0"
                  aria-hidden
                />
                <span className="ctf-pulse-count">{cell.count}</span>
              </span>
              <span className="ctf-pulse-label">{cell.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

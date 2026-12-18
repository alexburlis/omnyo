import { useMemo } from "react";
import {
  experimental_Icon as Icon,
  experimental_ProjectIcon as ProjectIcon,
} from "@omnyo/plugin-sdk/app";
import { Popover, PopoverAnchor, PopoverContent } from "@omnyo/shared-ui/popover";
import type { InboxCommand, RunningProgress } from "../lib/inbox.ts";
import type { PeekModel } from "../lib/peek.ts";
import { RowAge } from "./row-rail.tsx";

const SEGMENT_MAX = 12;

const RING_RADIUS = 7;

const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

interface PeekRingProps {
  progress: RunningProgress | null;
  done: boolean;
}

export function PeekRing({ progress, done }: PeekRingProps) {
  const share = done ? 1 : progress === null ? 0 : progress.done / progress.total;

  return (
    <svg
      className="ctf-peek-ring"
      viewBox="0 0 18 18"
      data-done={done ? "" : undefined}
      aria-hidden
    >
      <circle className="ctf-peek-ring-track" cx="9" cy="9" r={RING_RADIUS} />
      {share === 0 ? null : (
        <circle
          className="ctf-peek-ring-fill"
          cx="9"
          cy="9"
          r={RING_RADIUS}
          strokeDasharray={`${share * RING_LENGTH} ${RING_LENGTH}`}
          transform="rotate(-90 9 9)"
        />
      )}
      {done ? <path className="ctf-peek-ring-check" d="M5.8 9.3 8 11.4l4.2-4.7" /> : null}
    </svg>
  );
}

function PeekProgress({ progress }: { progress: RunningProgress }) {
  const label = `${progress.done} of ${progress.total} steps done`;

  return (
    <div
      className="ctf-peek-progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={progress.total}
      aria-valuenow={progress.done}
    >
      {progress.total <= SEGMENT_MAX ? (
        <span className="ctf-peek-segments" aria-hidden>
          {Array.from({ length: progress.total }, (_, index) => (
            <span key={index} data-done={index < progress.done ? "" : undefined} />
          ))}
        </span>
      ) : (
        <span className="ctf-peek-bar" aria-hidden>
          <span style={{ transform: `scaleX(${progress.done / progress.total})` }} />
        </span>
      )}
      <span className="ctf-peek-progress-label" aria-hidden>
        {label}
      </span>
    </div>
  );
}

interface PeekPanelProps {
  open: boolean;
  anchor: HTMLElement;
  title: string;
  projectId: string | null;
  model: PeekModel | null;
  at: number | null;
  busy: boolean;
  onAction: (command: InboxCommand) => void;
  onDismiss: () => void;
  onEnter: () => void;
  onLeave: () => void;
}

interface PeekProps extends Omit<PeekPanelProps, "anchor"> {
  anchor: HTMLElement | null;
}

export function Peek({ anchor, ...panel }: PeekProps) {
  return anchor === null ? null : <PeekPanel anchor={anchor} {...panel} />;
}

function PeekPanel({
  open,
  anchor,
  title,
  projectId,
  model,
  at,
  busy,
  onAction,
  onDismiss,
  onEnter,
  onLeave,
}: PeekPanelProps) {
  const virtual = useMemo(() => ({ current: anchor }), [anchor]);

  return (
    <Popover
      open={open && model !== null}
      onOpenChange={(next) => {
        if (!next) onDismiss();
      }}
    >
      <PopoverAnchor virtualRef={virtual} />
      {model === null ? null : (
        <PopoverContent
          side="right"
          align="start"
          sideOffset={10}
          collisionPadding={8}
          className="ctf-peek w-[300px] p-3"
          mobileTitle={title}
          mobileClassName="ctf-peek-sheet"
          data-peek=""
          aria-modal="false"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onPointerEnter={onEnter}
          onPointerLeave={onLeave}
        >
          <header className="ctf-peek-head">
            {projectId === null ? null : (
              <ProjectIcon projectId={projectId} className="ctf-peek-project" />
            )}
            <div className="ctf-peek-heading">
              <p className="ctf-peek-title">{title}</p>
              <p className="ctf-peek-meta">
                <span className="ctf-peek-state">{model.state}</span>
                {model.meta.map((part) => (
                  <span key={part}>{part}</span>
                ))}
                {at === null ? null : <RowAge at={at} verb="Last activity" />}
              </p>
            </div>
          </header>
          {model.lines.length === 0 ? null : (
            <dl className="ctf-peek-lines">
              {model.lines.map((line) => (
                <div key={`${line.label ?? ""}:${line.text}`} className="ctf-peek-line">
                  {line.label === null ? null : <dt>{line.label}</dt>}
                  <dd>{line.text}</dd>
                </div>
              ))}
            </dl>
          )}
          {model.progress === null ? null : <PeekProgress progress={model.progress} />}
          <footer className="ctf-peek-actions">
            {model.actions.map((action, index) => (
              <button
                key={action.command}
                type="button"
                className="ctf-button"
                data-primary={index === 0 ? "" : undefined}
                data-ghost={index === 0 ? undefined : ""}
                data-peek-action={action.command}
                disabled={busy && action.command !== "open" && action.command !== "reply"}
                onClick={() => onAction(action.command)}
              >
                <Icon name={action.icon} aria-hidden className="size-3.5" />
                {action.label}
              </button>
            ))}
          </footer>
        </PopoverContent>
      )}
    </Popover>
  );
}

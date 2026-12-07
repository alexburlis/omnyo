import { useEffect, useId, useRef, useState } from "react";
import { experimental_copyToClipboard } from "@omnyo/plugin-sdk/app";
import { isContainerContextMenuTarget } from "@omnyo/shared-ui/context-menu";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";
import type { Action, Run, State } from "./contract";
import { isRunBusy } from "./app-state";
import type { Snapshot } from "./state";

export type Glyph = "running" | "command" | "link" | "done" | "failed";

function ActionGlyph({ kind }: { kind: Glyph }) {
  return (
    <svg className={`pa-glyph pa-glyph-${kind}`} viewBox="0 0 16 16" aria-hidden="true">
      {kind === "command" ? <path d="M5 3.5v9l7-4.5z" /> : null}
      {kind === "link" ? <path d="M5 11l6-6M6.5 5H11v4.5" /> : null}
      {kind === "running" ? <path d="M8 2.75a5.25 5.25 0 1 1-5.25 5.25" /> : null}
      {kind === "done" ? <path d="M3.5 8.5l3 3 6-7" /> : null}
      {kind === "failed" ? <path d="M8 3.5v5.5M8 12v.25" /> : null}
    </svg>
  );
}

/** Formats a duration as m:ss, or h:mm:ss from one hour. */
export function formatElapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = String(seconds % 60).padStart(2, "0");

  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

function ActionStatus({ id, run, elapsed }: { id: string; run: Run; elapsed: string | null }) {
  const progress = run.activity?.progress ?? null;
  const text = run.activity?.text ?? (run.status === "stopping" ? "Force quitting" : "Running");

  const meta = [
    progress ? `Step ${progress.current} of ${progress.total}` : null,
    elapsed ? `${elapsed} elapsed` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <span className={`pa-meter${progress ? "" : " pa-meter-indeterminate"}`} aria-hidden="true">
        <span
          className="pa-meter-fill"
          style={
            progress
              ? { width: `${Math.round((progress.current / progress.total) * 100)}%` }
              : undefined
          }
        />
      </span>
      <span id={id} className="pa-status">
        <span className="pa-status-text" role="status">
          {text}
        </span>
        {meta ? <span className="pa-status-meta">{meta}</span> : null}
      </span>
    </>
  );
}

/** The hover card for a status check: any recent failure, plus its check text. */
function CheckStatus({ id, state, failure }: { id: string; state: State; failure: string | null }) {
  return (
    <span id={id} className="pa-status">
      {failure ? <span className="pa-status-error">{failure}</span> : null}
      <span className={failure ? "pa-status-meta" : "pa-status-text"}>{state.text}</span>
    </span>
  );
}

function FailurePopover({
  title,
  message,
  retryLabel,
  onRetry,
  onDismiss,
  onClose,
}: {
  title: string;
  message: string;
  retryLabel: string;
  onRetry: () => void;
  onDismiss: (() => void) | null;
  onClose: () => void;
}) {
  return (
    <div className="pa-error-popover" role="alert">
      <div className="pa-error-header">
        <span className="pa-error-heading">
          <ActionGlyph kind="failed" />
          <span className="pa-error-title">{title}</span>
        </span>
        <button
          type="button"
          className="pa-error-close"
          aria-label={`Close ${title}`}
          onClick={onClose}
        >
          <svg className="pa-glyph" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
          </svg>
        </button>
      </div>
      <p className="pa-error-message">{message}</p>
      <div className="pa-error-actions">
        <button type="button" className="pa-error-button pa-error-retry" onClick={onRetry}>
          {retryLabel}
        </button>
        {onDismiss ? (
          <button type="button" className="pa-error-button pa-error-dismiss" onClick={onDismiss}>
            Dismiss
          </button>
        ) : null}
      </div>
    </div>
  );
}

export interface ProjectActionsBarViewProps {
  compact: boolean;
  snapshot: Snapshot;
  loadError: string | null;
  starting: ReadonlyMap<string, string>;
  actionErrors: ReadonlyMap<string, string>;
  dismissedRunFailures: ReadonlyMap<string, string>;
  openErrorActionId: string | null;
  confirming: string | null;
  flashing: ReadonlySet<string>;
  now: number;
  onExecute: (action: Action) => void;
  onForceQuit: (action: Action) => void;
  onArmStop: (actionId: string) => void;
  onDismissStop: () => void;
  onOpenError: (actionId: string) => void;
  onCloseError: () => void;
  onDismissError: (actionId: string, runFailureDetail: string | null) => void;
  onRefresh: () => void;
}

export function ProjectActionsBarView({
  compact,
  snapshot,
  loadError,
  starting,
  actionErrors,
  dismissedRunFailures,
  openErrorActionId,
  confirming,
  flashing,
  now,
  onExecute,
  onForceQuit,
  onArmStop,
  onDismissStop,
  onOpenError,
  onCloseError,
  onDismissError,
  onRefresh,
}: ProjectActionsBarViewProps) {
  const statusIds = useId();
  const barRef = useRef<HTMLDivElement>(null);
  const [loadPopoverOpen, setLoadPopoverOpen] = useState(false);

  const elapsedFor = (run: Run | undefined) =>
    isRunBusy(run) && run?.startedAt ? formatElapsed(now - run.startedAt) : null;

  useEffect(() => {
    if (!loadError) setLoadPopoverOpen(false);
  }, [loadError]);

  useEffect(() => {
    if (typeof document === "undefined") return;

    if (openErrorActionId === null && !loadPopoverOpen) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      onCloseError();
      setLoadPopoverOpen(false);
    };

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;

      if (barRef.current && target instanceof Node && barRef.current.contains(target)) return;
      onCloseError();
      setLoadPopoverOpen(false);
    };

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);

    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [openErrorActionId, loadPopoverOpen, onCloseError]);

  function failureFor(actionId: string, run: Run | undefined, running: boolean): string | null {
    if (running) return null;
    const explicit = actionErrors.get(actionId);

    if (explicit !== undefined) return explicit;

    if (run?.status === "failed" && dismissedRunFailures.get(actionId) !== run.detail) {
      return run.detail || "Action failed.";
    }

    return null;
  }

  function renderAction(action: Action, inOverflow: boolean) {
    const state = snapshot.runs.find((run) => run.id === action.id);
    const status = state?.status;
    const stopping = status === "stopping";
    const running = status === "running" || stopping || starting.has(action.id);
    const canStop = action.kind === "command" && status === "running";
    const done = flashing.has(action.id) && !running;
    const failureMessage = failureFor(action.id, state, running);
    const failed = failureMessage !== null;
    const errorPopoverOpen = !inOverflow && failed && openErrorActionId === action.id;
    const elapsed = elapsedFor(state);
    const statusId = `${statusIds}-${action.id}`;
    // While the action runs, its own status replaces the check's.
    const checked = running ? undefined : snapshot.states.find((item) => item.id === action.id);

    const glyph: Glyph = running
      ? "running"
      : done
        ? "done"
        : failed
          ? "failed"
          : action.kind === "command"
            ? "command"
            : "link";

    if (confirming === action.id && canStop)
      return (
        <div
          key={action.id}
          className="pa-group pa-confirm"
          role="group"
          aria-label={`Force quit ${action.label}?`}
          onKeyDown={(event) => {
            if (event.key === "Escape") onDismissStop();
          }}
        >
          <span className="pa-confirm-text">Quit {action.label}?</span>
          <button
            type="button"
            className="pa-button pa-danger"
            autoFocus
            onClick={() => onForceQuit(action)}
          >
            Force quit
          </button>
          <button type="button" className="pa-button" onClick={onDismissStop}>
            Cancel
          </button>
        </div>
      );

    return (
      <ResourceContextMenu
        key={action.id}
        label={action.label}
        items={[
          {
            label: failed ? "Retry" : action.kind === "url" ? "Open" : "Run",
            icon: action.kind === "url" ? "ExternalLink" : "Zap",
            disabled: running,
            onSelect: () => onExecute(action),
          },
          ...(canStop
            ? [
                {
                  label: `Force quit ${action.label}`,
                  icon: "X" as const,
                  tone: "destructive" as const,
                  onSelect: () => onArmStop(action.id),
                },
              ]
            : []),
          { kind: "separator" },
          ...(action.kind === "url"
            ? [
                {
                  label: "Copy URL",
                  icon: "Copy" as const,
                  onSelect: () => void experimental_copyToClipboard({ text: action.url }),
                },
              ]
            : [
                {
                  label: "Copy command",
                  icon: "Copy" as const,
                  onSelect: () =>
                    void experimental_copyToClipboard({ text: action.argv.join(" ") }),
                },
              ]),
          {
            label: "Refresh actions",
            icon: "RotateCcw",
            onSelect: onRefresh,
          },
        ]}
        shouldOpen={(event) => isContainerContextMenuTarget(event.target, ".pa-stop")}
      >
        <div
          className={`pa-group${running ? " pa-running" : ""}${done ? " pa-done" : ""}${failed ? " pa-failed" : ""}`}
        >
          <button
            type="button"
            className="pa-button"
            disabled={running}
            aria-busy={running}
            aria-expanded={!inOverflow && failed ? errorPopoverOpen : undefined}
            aria-describedby={
              (state && isRunBusy(state)) || checked || (failed && !inOverflow)
                ? statusId
                : undefined
            }
            title={running || checked || failed ? undefined : (state?.detail ?? action.label)}
            onClick={() => {
              setLoadPopoverOpen(false);

              if (!inOverflow && failed) {
                if (errorPopoverOpen) onCloseError();
                else onOpenError(action.id);

                return;
              }

              onExecute(action);
            }}
          >
            <ActionGlyph kind={glyph} />
            <span className="pa-label">{stopping ? `Quitting ${action.label}` : action.label}</span>
            {checked ? (
              <span className={`pa-dot pa-dot-${checked.tone}`} aria-hidden="true" />
            ) : null}
            {elapsed ? <span className="pa-elapsed">{elapsed}</span> : null}
          </button>
          {canStop ? (
            <button
              type="button"
              className="pa-button pa-stop"
              aria-label={`Force quit ${action.label}`}
              title={`Force quit ${action.label}`}
              onClick={() => onArmStop(action.id)}
            >
              <svg className="pa-glyph" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
              </svg>
            </button>
          ) : null}
          {state && isRunBusy(state) ? (
            <ActionStatus id={statusId} run={state} elapsed={elapsed} />
          ) : null}
          {!errorPopoverOpen && checked ? (
            <CheckStatus id={statusId} state={checked} failure={failureMessage} />
          ) : null}
          {!errorPopoverOpen && !inOverflow && !checked && failed ? (
            <span id={statusId} className="pa-status pa-status-failed">
              <span className="pa-status-error">{failureMessage}</span>
            </span>
          ) : null}
          {errorPopoverOpen && failureMessage ? (
            <FailurePopover
              title={`${action.label} failed`}
              message={failureMessage}
              retryLabel="Retry"
              onRetry={() => onExecute(action)}
              onDismiss={() =>
                onDismissError(action.id, state?.status === "failed" ? state.detail : null)
              }
              onClose={onCloseError}
            />
          ) : null}
          {inOverflow && failed && failureMessage ? (
            <div className="pa-inline-error" role="alert">
              <span className="pa-inline-error-text">{failureMessage}</span>
              <button
                type="button"
                className="pa-inline-dismiss"
                onClick={() =>
                  onDismissError(action.id, state?.status === "failed" ? state.detail : null)
                }
              >
                Dismiss
              </button>
            </div>
          ) : null}
        </div>
      </ResourceContextMenu>
    );
  }

  if (!snapshot.actions.length) {
    if (!loadError) return null;

    return (
      <div ref={barRef} className="pa-bar" aria-label="Project actions">
        <div className="pa-group pa-failed">
          <button
            type="button"
            className="pa-button"
            aria-expanded={loadPopoverOpen}
            aria-label="Project actions failed to load"
            onClick={() => setLoadPopoverOpen((open) => !open)}
          >
            <ActionGlyph kind="failed" />
            <span className="pa-label">Actions</span>
          </button>
          {loadPopoverOpen ? (
            <FailurePopover
              title="Project actions failed to load"
              message={loadError}
              retryLabel="Retry"
              onRetry={() => {
                setLoadPopoverOpen(false);
                onRefresh();
              }}
              onDismiss={null}
              onClose={() => setLoadPopoverOpen(false)}
            />
          ) : (
            <span className="pa-status pa-status-failed">
              <span className="pa-status-error">{loadError}</span>
            </span>
          )}
        </div>
      </div>
    );
  }

  const visible = compact ? [] : snapshot.actions.slice(0, 2);
  const overflow = compact ? snapshot.actions : snapshot.actions.slice(2);

  const overflowBusy = overflow.some(
    (action) =>
      isRunBusy(snapshot.runs.find((run) => run.id === action.id)) || starting.has(action.id),
  );

  const overflowFailed = overflow.some((action) => {
    const run = snapshot.runs.find((item) => item.id === action.id);
    const running = isRunBusy(run) || starting.has(action.id);

    return failureFor(action.id, run, running) !== null;
  });

  const overflowAttention = overflow.some(
    (action) =>
      !isRunBusy(snapshot.runs.find((run) => run.id === action.id)) &&
      snapshot.states.some((item) => item.id === action.id && item.tone === "attention"),
  );

  const overflowElapsed = overflow
    .map((action) => elapsedFor(snapshot.runs.find((run) => run.id === action.id)))
    .find(Boolean);

  return (
    <div ref={barRef} className="pa-bar" aria-label="Project actions">
      {visible.map((action) => renderAction(action, false))}
      {overflow.length > 0 ? (
        <details className="pa-menu">
          <summary aria-label={compact ? "Project actions" : "More project actions"}>
            {overflowBusy ? <ActionGlyph kind="running" /> : null}
            {overflowElapsed ? <span className="pa-elapsed">{overflowElapsed}</span> : null}
            {overflowFailed || loadError ? <ActionGlyph kind="failed" /> : null}
            {overflowAttention ? (
              <span className="pa-dot pa-dot-attention" aria-hidden="true" />
            ) : null}
            <span className="pa-label">{compact ? "Actions" : "More"}</span>
            <svg className="pa-glyph pa-chevron" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 6.5l4 4 4-4" />
            </svg>
          </summary>
          <div className="pa-popover">
            {overflow.map((action) => renderAction(action, true))}
            {loadError ? (
              <div className="pa-inline-error" role="alert">
                <span className="pa-inline-error-text">{loadError}</span>
                <button type="button" className="pa-inline-dismiss" onClick={onRefresh}>
                  Retry
                </button>
              </div>
            ) : null}
          </div>
        </details>
      ) : loadError ? (
        <div className="pa-group pa-failed">
          <button
            type="button"
            className="pa-button pa-icon-only"
            aria-label="Project actions refresh failed"
            aria-expanded={loadPopoverOpen}
            onClick={() => {
              onCloseError();
              setLoadPopoverOpen((open) => !open);
            }}
          >
            <ActionGlyph kind="failed" />
          </button>
          {loadPopoverOpen ? (
            <FailurePopover
              title="Refresh failed"
              message={loadError}
              retryLabel="Retry"
              onRetry={() => {
                setLoadPopoverOpen(false);
                onRefresh();
              }}
              onDismiss={null}
              onClose={() => setLoadPopoverOpen(false)}
            />
          ) : (
            <span className="pa-status pa-status-failed">
              <span className="pa-status-error">{loadError}</span>
            </span>
          )}
        </div>
      ) : null}
    </div>
  );
}

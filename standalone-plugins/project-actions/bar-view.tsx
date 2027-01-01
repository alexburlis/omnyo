import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { experimental_copyToClipboard } from "@omnyo/plugin-sdk/app";
import { isContainerContextMenuTarget } from "@omnyo/shared-ui/context-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@omnyo/shared-ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@omnyo/shared-ui/tooltip";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";
import type { Action, Run, State } from "./contract";
import { isRunBusy } from "./app-state";
import type { Snapshot } from "./state";

export type Glyph = "running" | "command" | "link" | "done" | "failed";

function ActionGlyph({ kind }: { kind: Glyph }) {
  if (kind === "running") return <span className="pa-glyph omnyo-spinner" aria-hidden="true" />;

  return (
    <svg className={`pa-glyph pa-glyph-${kind}`} viewBox="0 0 16 16" aria-hidden="true">
      {kind === "command" ? <path d="M5 3.5v9l7-4.5z" /> : null}
      {kind === "link" ? <path d="M5 11l6-6M6.5 5H11v4.5" /> : null}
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

function ActionMeter({ run }: { run: Run }) {
  const progress = run.activity?.progress;

  return (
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
  );
}

function runStatus(run: Run, elapsed: string | null) {
  const progress = run.activity?.progress;
  const text = run.activity?.text ?? (run.status === "stopping" ? "Force quitting" : "Running");

  const meta = [
    progress ? `Step ${progress.current} of ${progress.total}` : null,
    elapsed ? `${elapsed} elapsed` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <span className="pa-status-text">{text}</span>
      {meta ? <span className="pa-status-meta">{meta}</span> : null}
    </>
  );
}

function actionStatus(
  run: Run | undefined,
  elapsed: string | null,
  checked: State | undefined,
  failure: string | null,
) {
  if (run && isRunBusy(run)) return runStatus(run, elapsed);

  if (!checked && !failure) return null;

  return (
    <>
      {failure ? <span className="pa-status-error">{failure}</span> : null}
      {checked ? (
        <span className={failure ? "pa-status-meta" : "pa-status-text"}>{checked.text}</span>
      ) : null}
    </>
  );
}

function hasActivePeer(ownPanel?: HTMLElement | null) {
  return (
    typeof document !== "undefined" &&
    Array.from(
      document.querySelectorAll(
        ':is([aria-modal="true"],[data-omnyo-portaled-overlay]:is([role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"])):not([data-state="closed"],[data-omnyo-retention-hidden],[hidden],[inert])',
      ),
    ).some((panel) => panel !== ownPanel)
  );
}

function ActionHint({ children, status }: { children: ReactNode; status: ReactNode }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;

    const dismissForPeer = () => {
      if (hasActivePeer()) setOpen(false);
    };

    const observer = new MutationObserver(dismissForPeer);
    observer.observe(document.body, { childList: true });
    dismissForPeer();

    return () => observer.disconnect();
  }, [open]);

  return (
    <Tooltip open={open} onOpenChange={(next) => setOpen(next && !hasActivePeer())}>
      {children}
      <TooltipContent align="end" className="pa-status">
        {status}
      </TooltipContent>
    </Tooltip>
  );
}

interface HeaderPopoverProps {
  trigger: ReactElement;
  title: string;
  className: string;
  children: ReactNode;
  control?: { open: boolean; onOpenChange: (open: boolean) => void };
}

function HeaderPopover({ trigger, title, className, children, control }: HeaderPopoverProps) {
  const [expanded, setExpanded] = useState(false);
  const { open, onOpenChange } = control ?? { open: expanded, onOpenChange: setExpanded };
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;

    if (hasActivePeer(panel.current)) {
      onOpenChange(false);

      return;
    }

    const button = anchor.current;

    if (!button || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(([entry]) => {
      if (
        entry &&
        (!entry.isIntersecting ||
          entry.intersectionRect.width === 0 ||
          entry.intersectionRect.height === 0)
      )
        onOpenChange(false);
    });

    observer.observe(button);

    return () => observer.disconnect();
  }, [open, onOpenChange]);

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger ref={anchor} asChild>
        {trigger}
      </PopoverTrigger>
      <PopoverContent
        ref={panel}
        onOpenAutoFocus={(event) => {
          if (hasActivePeer(panel.current)) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          if (hasActivePeer(panel.current)) event.preventDefault();
        }}
        className={className}
        align="end"
        hideWhenDetached
        aria-label={title}
        mobileTitle={title}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

function FailureButton({
  trigger,
  open,
  onOpenChange,
  title,
  message,
  onRetry,
  onDismiss,
}: {
  trigger: ReactElement;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  message: string;
  onRetry: () => void;
  onDismiss?: () => void;
}) {
  return (
    <HeaderPopover
      control={{ open, onOpenChange }}
      title={title}
      className="pa-error-popover"
      trigger={trigger}
    >
      <div className="pa-error-body" role="alert">
        <div className="pa-error-header">
          <span className="pa-error-heading">
            <ActionGlyph kind="failed" />
            <span className="pa-error-title">{title}</span>
          </span>
          <button
            type="button"
            className="pa-error-close"
            aria-label={`Close ${title}`}
            onClick={() => onOpenChange(false)}
          >
            <svg className="pa-glyph" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
            </svg>
          </button>
        </div>
        <p className="pa-error-message">{message}</p>
        <div className="pa-error-actions">
          <button type="button" className="pa-error-button pa-error-retry" onClick={onRetry}>
            Retry
          </button>
          {onDismiss ? (
            <button type="button" className="pa-error-button pa-error-dismiss" onClick={onDismiss}>
              Dismiss
            </button>
          ) : null}
        </div>
      </div>
    </HeaderPopover>
  );
}

export interface ProjectActionsBarViewProps {
  menuOnly: ReadonlySet<string>;
  onMoveToMenu(id: string): void;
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
  menuOnly,
  onMoveToMenu,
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

  const [loadPopoverOpen, setLoadPopoverOpen] = useState(false);

  const elapsedFor = (run: Run | undefined) =>
    isRunBusy(run) && run?.startedAt ? formatElapsed(now - run.startedAt) : null;

  useEffect(() => {
    if (!loadError) setLoadPopoverOpen(false);
  }, [loadError]);

  function loadFailure(title: string, label: string | null, message: string) {
    return (
      <ActionHint status={<span className="pa-status-error">{message}</span>}>
        <TooltipTrigger asChild>
          <div className="pa-group pa-failed">
            <FailureButton
              trigger={
                <button
                  type="button"
                  className={label ? "pa-button" : "pa-button pa-icon-only"}
                  aria-label={title}
                  aria-describedby={statusIds}
                >
                  <ActionGlyph kind="failed" />
                  {label ? <span className="pa-label">{label}</span> : null}
                </button>
              }
              open={loadPopoverOpen}
              onOpenChange={(next) => {
                if (next) onCloseError();
                setLoadPopoverOpen(next);
              }}
              title={title}
              message={message}
              onRetry={() => {
                setLoadPopoverOpen(false);
                onRefresh();
              }}
            />
            <span className="sr-only" id={statusIds}>
              {message}
            </span>
          </div>
        </TooltipTrigger>
      </ActionHint>
    );
  }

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

    const hint = actionStatus(state, elapsed, checked, inOverflow ? null : failureMessage);

    const button = (
      <button
        type="button"
        className="pa-button"
        disabled={running}
        aria-busy={running}
        aria-describedby={hint ? statusId : undefined}
        title={running || checked || failed ? undefined : (state?.detail ?? action.label)}
        onClick={failed && !inOverflow ? undefined : () => onExecute(action)}
      >
        <ActionGlyph kind={glyph} />
        <span className="pa-label">{stopping ? `Quitting ${action.label}` : action.label}</span>
        {checked ? <span className={`pa-dot pa-dot-${checked.tone}`} aria-hidden="true" /> : null}
        {elapsed ? <span className="pa-elapsed">{elapsed}</span> : null}
      </button>
    );

    const control = (
      <div
        className={`pa-group${running ? " pa-running" : ""}${done ? " pa-done" : ""}${failed ? " pa-failed" : ""}`}
      >
        {failureMessage && !inOverflow ? (
          <FailureButton
            trigger={button}
            open={errorPopoverOpen}
            onOpenChange={(next) => {
              if (next) {
                setLoadPopoverOpen(false);
                onOpenError(action.id);
              } else onCloseError();
            }}
            title={`${action.label} failed`}
            message={failureMessage}
            onRetry={() => onExecute(action)}
            onDismiss={() =>
              onDismissError(action.id, state?.status === "failed" ? state.detail : null)
            }
          />
        ) : (
          button
        )}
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
        {state && isRunBusy(state) ? <ActionMeter run={state} /> : null}
        {hint ? (
          <span
            id={statusId}
            role={running ? "status" : undefined}
            className={inOverflow ? "pa-status" : "sr-only"}
          >
            {hint}
          </span>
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
    );

    const menu = (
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
          { kind: "separator" },
          {
            label: "Move to ••• menu",
            icon: "PinOff",
            onSelect: () => onMoveToMenu(action.id),
          },
        ]}
        shouldOpen={(event) => isContainerContextMenuTarget(event.target, ".pa-stop")}
      >
        {hint && !inOverflow ? <TooltipTrigger asChild>{control}</TooltipTrigger> : control}
      </ResourceContextMenu>
    );

    return hint && !inOverflow ? (
      <ActionHint key={action.id} status={hint}>
        {menu}
      </ActionHint>
    ) : (
      menu
    );
  }

  if (!snapshot.actions.length) {
    if (!loadError) return null;

    return (
      <div className="pa-bar" data-pinned="true" aria-label="Project actions">
        {loadFailure("Project actions failed to load", "Actions", loadError)}
      </div>
    );
  }

  const header = snapshot.actions.filter((action) => !menuOnly.has(action.id));

  if (!header.length && !loadError) return null;
  const visible = compact ? [] : header.slice(0, 2);
  const overflow = compact ? header : header.slice(2);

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
    <div className="pa-bar" data-pinned="true" aria-label="Project actions">
      {visible.map((action) => renderAction(action, false))}
      {overflow.length > 0 ? (
        <HeaderPopover
          title="Project actions"
          className="pa-popover"
          trigger={
            <button
              type="button"
              className="pa-menu"
              aria-label={compact ? "Project actions" : "More project actions"}
            >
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
            </button>
          }
        >
          {overflow.map((action) => renderAction(action, true))}
          {loadError ? (
            <div className="pa-inline-error" role="alert">
              <span className="pa-inline-error-text">{loadError}</span>
              <button type="button" className="pa-inline-dismiss" onClick={onRefresh}>
                Retry
              </button>
            </div>
          ) : null}
        </HeaderPopover>
      ) : loadError ? (
        loadFailure("Project actions refresh failed", null, loadError)
      ) : null}
    </div>
  );
}

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  definePluginApp,
  experimental_THREAD_ACTION_GROUPS,
  experimental_useAppContext,
  experimental_useAppNavigate,
  useRealtime,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import type { PluginThreadHeaderActionProps } from "@omnyo/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract, Action, Run, State } from "./contract";
import {
  isRunBusy,
  useDoneFlash,
  useProjectExecutionState,
  useStopConfirmation,
} from "./app-state";
import { useProjectActions } from "./state";
import { projectActionsThreadAction, type ThreadActionData } from "./thread-action";
import "./app.css";

type Glyph = "running" | "command" | "link" | "done" | "failed";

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

function useNow(ticking: boolean) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);

    return () => clearInterval(timer);
  }, [ticking]);

  return now;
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

/** The hover card for a status check: its text, and why the last click failed. */
function CheckStatus({ id, state, failure }: { id: string; state: State; failure: string | null }) {
  return (
    <span id={id} className="pa-status">
      <span className="pa-status-text">{state.text}</span>
      {failure ? <span className="pa-status-meta">{failure}</span> : null}
    </span>
  );
}

/** Lists again every `intervalMs` while the page is visible, which runs the status checks. */
function useCheckPolling(actions: Action[], refresh: () => Promise<void>) {
  const intervals = actions.flatMap((action) =>
    action.kind === "command" && action.check ? [action.check.intervalMs] : [],
  );

  const intervalMs = intervals.length ? Math.min(...intervals) : null;

  useEffect(() => {
    if (intervalMs === null) return;

    const poll = () => {
      if (document.visibilityState === "visible") void refresh();
    };

    const timer = setInterval(poll, intervalMs);
    document.addEventListener("visibilitychange", poll);

    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [intervalMs, refresh]);
}

function ProjectActionsBar({ projectId, compact }: { projectId: string; compact: boolean }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = experimental_useAppNavigate();

  const load = useCallback((id: string) => rpc.call("list", { projectId: id }), [rpc]);
  const { snapshot, loadError, refresh } = useProjectActions(projectId, load);
  const requestSeqRef = useRef(0);

  const runningIds = useMemo(() => {
    const next = new Set<string>();

    for (const run of snapshot.runs) {
      if (run.status === "running") next.add(run.id);
    }

    return next;
  }, [snapshot.runs]);

  const {
    confirmingId: confirming,
    arm: armStop,
    dismiss: dismissStop,
  } = useStopConfirmation(projectId, runningIds);

  const {
    starting,
    executionError,
    dispatch: dispatchExecution,
  } = useProjectExecutionState(projectId, snapshot.runs);

  const flashing = useDoneFlash(projectId, snapshot.runs);
  const statusIds = useId();
  const now = useNow(snapshot.runs.some(isRunBusy));
  const error = executionError ?? loadError;
  useCheckPolling(snapshot.actions, refresh);

  const elapsedFor = (run: Run | undefined) =>
    isRunBusy(run) && run?.startedAt ? formatElapsed(now - run.startedAt) : null;

  useRealtime("changed", () => {
    void refresh();
  });

  async function execute(action: Action) {
    requestSeqRef.current += 1;
    const requestId = String(requestSeqRef.current);
    const targetProjectId = projectId;
    dispatchExecution({
      type: "RUN_START",
      projectId: targetProjectId,
      actionId: action.id,
      requestId,
    });
    let nextError: string | null = null;

    try {
      const pending = rpc.call("run", { projectId: targetProjectId, id: action.id });
      void refresh();
      const result = await pending;

      if (result.status === "failed") nextError = `${action.label}: ${result.detail}`;
      else if (result.url && !navigate.openUrl(result.url))
        nextError = "Omnyo could not open the URL.";
    } catch {
      nextError = `Could not run ${action.label}.`;
    }

    dispatchExecution({
      type: "RUN_SETTLED",
      projectId: targetProjectId,
      actionId: action.id,
      requestId,
      error: nextError,
    });

    await refresh();
  }

  async function forceQuit(action: Action) {
    const targetProjectId = projectId;
    dismissStop();
    dispatchExecution({ type: "STOP_START", projectId: targetProjectId });

    try {
      await rpc.call("stop", { projectId: targetProjectId, id: action.id });
    } catch {
      dispatchExecution({
        type: "STOP_ERROR",
        projectId: targetProjectId,
        message: `Could not force quit ${action.label}.`,
      });
    }

    await refresh();
  }

  function button(action: Action) {
    const state = snapshot.runs.find((run) => run.id === action.id);
    const status = state?.status;
    const stopping = status === "stopping";
    const running = status === "running" || stopping || starting.has(action.id);
    const canStop = action.kind === "command" && status === "running";
    const done = flashing.has(action.id) && !running;
    const failed = status === "failed" && !running;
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
            if (event.key === "Escape") dismissStop();
          }}
        >
          <span className="pa-confirm-text">Quit {action.label}?</span>
          <button
            type="button"
            className="pa-button pa-danger"
            autoFocus
            onClick={() => {
              void forceQuit(action);
            }}
          >
            Force quit
          </button>
          <button type="button" className="pa-button" onClick={dismissStop}>
            Cancel
          </button>
        </div>
      );

    return (
      <div
        key={action.id}
        className={`pa-group${running ? " pa-running" : ""}${done ? " pa-done" : ""}${failed ? " pa-failed" : ""}`}
      >
        <button
          type="button"
          className="pa-button"
          disabled={running}
          aria-busy={running}
          aria-describedby={(state && isRunBusy(state)) || checked ? statusId : undefined}
          title={running || checked ? undefined : (state?.detail ?? action.label)}
          onClick={() => {
            void execute(action);
          }}
        >
          <ActionGlyph kind={glyph} />
          {stopping ? `Quitting ${action.label}` : action.label}
          {checked ? <span className={`pa-dot pa-dot-${checked.tone}`} aria-hidden="true" /> : null}
          {elapsed ? <span className="pa-elapsed">{elapsed}</span> : null}
        </button>
        {canStop ? (
          <button
            type="button"
            className="pa-button pa-stop"
            aria-label={`Force quit ${action.label}`}
            title={`Force quit ${action.label}`}
            onClick={() => armStop(action.id)}
          >
            <svg className="pa-glyph" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
            </svg>
          </button>
        ) : null}
        {state && isRunBusy(state) ? (
          <ActionStatus id={statusId} run={state} elapsed={elapsed} />
        ) : null}
        {checked ? (
          <CheckStatus
            id={statusId}
            state={checked}
            failure={failed ? (state?.detail ?? null) : null}
          />
        ) : null}
      </div>
    );
  }

  if (!snapshot.actions.length && !error) return null;
  const visible = compact ? [] : snapshot.actions.slice(0, 2);
  const overflow = compact ? snapshot.actions : snapshot.actions.slice(2);

  const overflowBusy = overflow.some(
    (action) =>
      isRunBusy(snapshot.runs.find((run) => run.id === action.id)) || starting.has(action.id),
  );

  const overflowAttention = overflow.some(
    (action) =>
      !isRunBusy(snapshot.runs.find((run) => run.id === action.id)) &&
      snapshot.states.some((item) => item.id === action.id && item.tone === "attention"),
  );

  const overflowElapsed = overflow
    .map((action) => elapsedFor(snapshot.runs.find((run) => run.id === action.id)))
    .find(Boolean);

  return (
    <div className="pa-bar" aria-label="Project actions">
      {visible.map(button)}
      {(overflow.length > 0 || error) && (
        <details className="pa-menu">
          <summary aria-label={compact ? "Project actions" : "More project actions"}>
            {overflowBusy ? <ActionGlyph kind="running" /> : null}
            {overflowElapsed ? <span className="pa-elapsed">{overflowElapsed}</span> : null}
            {error ? <ActionGlyph kind="failed" /> : null}
            {overflowAttention ? (
              <span className="pa-dot pa-dot-attention" aria-hidden="true" />
            ) : null}
            {compact ? "Actions" : "More"}
            <svg className="pa-glyph pa-chevron" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 6.5l4 4 4-4" />
            </svg>
          </summary>
          <div className="pa-popover">
            {overflow.map(button)}
            {error && <p role="alert">{error}</p>}
          </div>
        </details>
      )}
    </div>
  );
}

export function ProjectActions({ projectId, isCompactViewport }: PluginThreadHeaderActionProps) {
  return <ProjectActionsBar projectId={projectId} compact={isCompactViewport} />;
}

function useThreadActionData(): ThreadActionData {
  const rpc = useRpc<typeof rpcContract>();
  const { projectId } = experimental_useAppContext();
  const load = useCallback((id: string) => rpc.call("list", { projectId: id }), [rpc]);
  const { snapshot, refresh } = useProjectActions(projectId, load);

  const runningIds = useMemo(() => {
    const next = new Set<string>();

    for (const run of snapshot.runs) {
      if (run.status === "running") next.add(run.id);
    }

    return next;
  }, [snapshot.runs]);

  const {
    confirmingId: confirmingStop,
    arm: armStop,
    dismiss: dismissStop,
  } = useStopConfirmation(projectId, runningIds);

  useRealtime("changed", () => {
    void refresh();
  });

  return useMemo(
    () => ({
      projectId,
      snapshot,
      confirmingStop,
      armStop,
      async execute(id, actionId) {
        const pending = rpc.call("run", { projectId: id, id: actionId });

        void refresh();

        try {
          return await pending;
        } finally {
          await refresh();
        }
      },
      async stop(id, actionId) {
        dismissStop();

        try {
          await rpc.call("stop", { projectId: id, id: actionId });
        } finally {
          await refresh();
        }
      },
    }),
    [projectId, snapshot, confirmingStop, armStop, dismissStop, rpc, refresh],
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadHeaderAction({
    id: "actions",
    title: "Project actions",
    component: ProjectActions,
  });
  app.slots.experimental_threadAction({
    id: "actions",
    title: "Project actions",
    icon: "Zap",
    group: experimental_THREAD_ACTION_GROUPS.settings,
    useData: useThreadActionData,
    item: ({ thread, data, navigate }) =>
      projectActionsThreadAction({
        thread,
        data,
        openUrl: (url) => navigate.openUrl(url),
        notifyError: (message) => toast.error(message),
      }),
  });
});

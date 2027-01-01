import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  definePluginApp,
  experimental_THREAD_ACTION_GROUPS,
  experimental_useAppContext,
  experimental_useAppNavigate,
  useRealtime,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import type { PluginThreadHeaderActionProps } from "@omnyo/plugin-sdk/app";
import { usePlacement } from "./placement";
import { toast } from "sonner";
import type { rpcContract, Action, Run } from "./contract";
import {
  isRunBusy,
  useDoneFlash,
  useProjectExecutionState,
  useStopConfirmation,
} from "./app-state";
import { formatElapsed, ProjectActionsBarView } from "./bar-view";
import { useProjectActions } from "./state";
import { projectActionsThreadAction, type ThreadActionData } from "./thread-action";
import "./app.css";

export { formatElapsed };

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
    actionErrors,
    dismissedRunFailures,
    openErrorActionId,
    dispatch: dispatchExecution,
  } = useProjectExecutionState(projectId, snapshot.runs);

  const flashing = useDoneFlash(projectId, snapshot.runs);
  const now = useNow(snapshot.runs.some(isRunBusy));
  useCheckPolling(snapshot.actions, refresh);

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
    let startedStatus: Run["status"] | undefined;

    try {
      const pending = rpc.call("start", { projectId: targetProjectId, id: action.id });
      const result = await pending;
      startedStatus = result.status;

      if (result.status === "failed") nextError = result.detail || `Could not run ${action.label}.`;
      else if (result.url && !navigate.openUrl(result.url))
        nextError = "Omnyo could not open the URL.";
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message.trim() : "";
      nextError = reason || `Could not run ${action.label}.`;
    }

    dispatchExecution({
      type: "RUN_SETTLED",
      projectId: targetProjectId,
      actionId: action.id,
      requestId,
      error: nextError,
      startedStatus,
    });

    await refresh();
  }

  async function forceQuit(action: Action) {
    const targetProjectId = projectId;
    dismissStop();
    dispatchExecution({ type: "STOP_START", projectId: targetProjectId, actionId: action.id });

    try {
      await rpc.call("stop", { projectId: targetProjectId, id: action.id });
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message.trim() : "";

      dispatchExecution({
        type: "STOP_ERROR",
        projectId: targetProjectId,
        actionId: action.id,
        message: reason
          ? `Could not force quit ${action.label}: ${reason}`
          : `Could not force quit ${action.label}.`,
      });
    }

    await refresh();
  }

  const handleCloseError = useCallback(() => {
    dispatchExecution({ type: "CLOSE_ERROR_POPOVER", projectId });
  }, [dispatchExecution, projectId]);

  const handleOpenError = useCallback(
    (actionId: string) => {
      dispatchExecution({ type: "OPEN_ERROR", projectId, actionId });
    },
    [dispatchExecution, projectId],
  );

  const handleDismissError = useCallback(
    (actionId: string, runFailureDetail: string | null) => {
      dispatchExecution({
        type: "DISMISS_ERROR",
        projectId,
        actionId,
        runFailureDetail,
      });
    },
    [dispatchExecution, projectId],
  );

  const placement = usePlacement(projectId);

  return (
    <ProjectActionsBarView
      menuOnly={placement.menuOnly}
      onMoveToMenu={(id) => {
        if (!placement.setMenuOnly(id, true)) toast.error("Could not save button placement.");
      }}
      compact={compact}
      snapshot={snapshot}
      loadError={loadError}
      starting={starting}
      actionErrors={actionErrors}
      dismissedRunFailures={dismissedRunFailures}
      openErrorActionId={openErrorActionId}
      confirming={confirming}
      flashing={flashing}
      now={now}
      onExecute={(action) => {
        void execute(action);
      }}
      onForceQuit={(action) => {
        void forceQuit(action);
      }}
      onArmStop={armStop}
      onDismissStop={dismissStop}
      onOpenError={handleOpenError}
      onCloseError={handleCloseError}
      onDismissError={handleDismissError}
      onRefresh={() => {
        void refresh();
      }}
    />
  );
}

export function ProjectActions({ projectId, isCompactViewport }: PluginThreadHeaderActionProps) {
  return <ProjectActionsBar projectId={projectId} compact={isCompactViewport} />;
}

function useThreadActionData(): ThreadActionData {
  const rpc = useRpc<typeof rpcContract>();
  const { projectId } = experimental_useAppContext();
  const placement = usePlacement(projectId);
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
      placement,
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
    [projectId, placement, snapshot, confirmingStop, armStop, dismissStop, rpc, refresh],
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

import { useEffect, useMemo, useRef, useState } from "react";
import { useSdk } from "@omnyo/plugin-sdk/app";
import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import { z } from "zod";
import {
  WorkflowActivityMachine,
  type WorkflowActivityCommand,
  type WorkflowActivityEvent,
  type WorkflowActivitySnapshot,
} from "./workflow-activity-machine";

const activeRuns = z.object({
  runs: z.array(z.object({ id: z.string(), status: z.enum(["queued", "running"]) })),
});

function assertNever(value: never): never {
  throw new Error(`Unhandled command: ${JSON.stringify(value)}`);
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;

  for (const item of a) if (!b.has(item)) return false;

  return true;
}

function sameSnapshot(a: WorkflowActivitySnapshot, b: WorkflowActivitySnapshot): boolean {
  return (
    a.failed === b.failed && sameSet(a.working, b.working) && sameSet(a.uncertain, b.uncertain)
  );
}

export function useWorkflowActivity(
  threads: readonly PluginSidebarThread[],
  activeThreadId: string | null,
): WorkflowActivitySnapshot {
  const sdk = useSdk();

  const idsKey = threads
    .flatMap((thread) => (thread.isHidden || thread.isArchived ? [] : [thread.id]))
    .sort()
    .join(",");

  const ids = useMemo(() => (idsKey === "" ? [] : idsKey.split(",")), [idsKey]);
  const idsRef = useRef(ids);
  idsRef.current = ids;

  const activeThreadIdRef = useRef(activeThreadId);
  activeThreadIdRef.current = activeThreadId;

  const [snapshot, setSnapshot] = useState<WorkflowActivitySnapshot>(() => ({
    working: new Set<string>(),
    uncertain: new Set(ids),
    failed: false,
  }));

  const dispatchRef = useRef<((event: WorkflowActivityEvent) => void) | null>(null);

  useEffect(() => {
    let live = true;
    const machine = new WorkflowActivityMachine(idsRef.current, activeThreadIdRef.current);

    const runCommands = (commands: readonly WorkflowActivityCommand[]) => {
      for (const command of commands) {
        switch (command.type) {
          case "DISCOVER_PLUGINS":
            sdk.plugins.list().then(
              ({ plugins }) => {
                if (!live) return;

                const workflowEnabled = plugins.some(
                  (plugin) => plugin.id === "workflows" && plugin.enabled,
                );

                dispatch({ type: "DISCOVER_SUCCEEDED", workflowEnabled, now: Date.now() });
              },
              () => {
                if (!live) return;
                dispatch({ type: "DISCOVER_FAILED" });
              },
            );
            break;
          case "CHECK_THREAD":
            sdk.plugins
              .callRpc({
                pluginId: "workflows",
                method: "workflowActiveRuns",
                input: { threadId: command.threadId },
                outputSchema: activeRuns,
              })
              .then(
                ({ runs }) => {
                  if (!live) return;
                  dispatch({
                    type: "RPC_SUCCEEDED",
                    id: command.threadId,
                    epoch: command.epoch,
                    revision: command.revision,
                    working: runs.length > 0,
                    now: Date.now(),
                  });
                },
                () => {
                  if (!live) return;
                  dispatch({
                    type: "RPC_FAILED",
                    id: command.threadId,
                    epoch: command.epoch,
                    revision: command.revision,
                    now: Date.now(),
                  });
                },
              );
            break;
          default:
            assertNever(command);
        }
      }
    };

    const dispatch = (event: WorkflowActivityEvent) => {
      if (!live) return;
      const step = machine.dispatch(event);

      if (step.snapshotChanged) setSnapshot(machine.snapshot);

      if (step.commands.length > 0) runCommands(step.commands);
    };

    dispatchRef.current = dispatch;
    setSnapshot((previous) =>
      sameSnapshot(previous, machine.snapshot) ? previous : machine.snapshot,
    );
    dispatch({ type: "DISCOVER_REQUESTED" });

    const timer = window.setInterval(() => {
      dispatch({
        type: "POLL_TICK",
        now: Date.now(),
        visible: document.visibilityState !== "hidden",
      });
    }, 4000);

    const visible = () => {
      if (document.visibilityState !== "hidden") dispatch({ type: "DISCOVER_REQUESTED" });
    };

    document.addEventListener("visibilitychange", visible);

    const disposers = [
      sdk.subscribe({
        event: "thread:changed",
        callback: ({ id, changes }) => {
          if (
            id !== undefined &&
            changes.some((change) => change === "status-changed" || change === "queue-changed")
          )
            dispatch({ type: "THREAD_CHANGED", id, requireCheck: true, now: Date.now() });
        },
      }),
      sdk.subscribe({
        event: "realtime:connection",
        callback: ({ state: connection }) => {
          if (connection === "connected") dispatch({ type: "DISCOVER_REQUESTED" });
        },
      }),
      sdk.subscribe({
        event: "system:changed",
        callback: () => {
          dispatch({ type: "DISCOVER_REQUESTED" });
        },
      }),
    ];

    return () => {
      live = false;
      dispatchRef.current = null;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);

      for (const dispose of disposers) dispose();
    };
  }, [sdk]);

  useEffect(() => {
    dispatchRef.current?.({ type: "SYNC_THREADS", ids, now: Date.now() });
  }, [ids]);

  useEffect(() => {
    dispatchRef.current?.({ type: "SET_ACTIVE_THREAD", activeThreadId });
  }, [activeThreadId]);

  return snapshot;
}

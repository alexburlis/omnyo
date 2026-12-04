import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import {
  definePluginApp,
  experimental_useAppContext,
  experimental_useAppNavigate,
  useRealtime,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import type { rpcContract } from "./server";
import {
  assertNever,
  createInitialQueuesPageState,
  createQueuesPageActions,
  reduceQueuesPageState,
  type QueuesPageState,
} from "./queues-page-state";

function renderBody(
  state: QueuesPageState,
  navigateToThread: (threadId: string) => void,
  onRestore: (jobId: string) => void,
) {
  switch (state.kind) {
    case "loading":
      return <p role="status">Loading routes…</p>;
    case "load_failed":
      return (
        <p role="alert" className="text-sm text-destructive-text">
          {state.error}
        </p>
      );
    case "ready":
      return (
        <>
          {state.actionError ? (
            <p role="alert" className="text-sm text-destructive-text">
              {state.actionError}
            </p>
          ) : null}
          {state.jobs.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Routes appear here when messages queue behind a busy chat.
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border px-4">
              {state.jobs.map((job) => (
                <li key={job.id} className="space-y-2 py-4 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-medium">
                      {job.action === "new-chat"
                        ? "New chat"
                        : job.action === "steer"
                          ? "Steered"
                          : job.action === "combine"
                            ? "Combined"
                            : job.action === "queue"
                              ? "Queued"
                              : "Routing"}{" "}
                      · {job.count} {job.count === 1 ? "message" : "messages"}
                    </span>
                    <span className="text-xs text-muted-foreground">{job.state}</span>
                  </div>
                  <p className="text-muted-foreground">{job.reason}</p>
                  {job.error ? <p role="alert">{job.error}</p> : null}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => navigateToThread(job.threadId)}
                    >
                      Source chat
                    </Button>
                    {job.destinationThreadId ? (
                      <Button size="sm" onClick={() => navigateToThread(job.destinationThreadId!)}>
                        Open new chat
                      </Button>
                    ) : null}
                    {job.state === "error" && job.destinationThreadId ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={state.busyAction !== null}
                        onClick={() => onRestore(job.id)}
                      >
                        Restore source
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      );
    default:
      return assertNever(state);
  }
}

function QueuesPage() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = experimental_useAppNavigate();
  const context = experimental_useAppContext();

  const [state, dispatch] = useReducer(
    reduceQueuesPageState,
    undefined,
    createInitialQueuesPageState,
  );

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const actionLockedRef = useRef(false);

  const actions = useMemo(
    () =>
      createQueuesPageActions({
        rpc: {
          status: () => rpc.call("status"),
          classify: (threadId) => rpc.call("classify", { threadId }),
          restore: (id) => rpc.call("restore", { id }),
        },
        dispatch,
        isMounted: () => mountedRef.current,
        nextRequestId: () => {
          requestSeqRef.current += 1;

          return requestSeqRef.current;
        },
        isActionLocked: () => actionLockedRef.current,
        setActionLocked: (locked) => {
          actionLockedRef.current = locked;
        },
      }),
    [rpc],
  );

  const refresh = useCallback(() => {
    actions.refresh();
  }, [actions]);

  useEffect(() => {
    mountedRef.current = true;
    refresh();

    return () => {
      mountedRef.current = false;
    };
  }, [refresh]);

  useRealtime("routes-changed", refresh);

  const enabled = state.kind === "ready" ? state.enabled : false;

  return (
    <div className="h-full overflow-y-auto px-5 py-6">
      <div className="mx-auto max-w-3xl space-y-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold">Smart Queues</h1>
            <p className="text-sm text-muted-foreground">
              Automatic routing is {enabled ? "on" : "off"}.
            </p>
          </div>
          <Button variant="outline" onClick={refresh}>
            Refresh
          </Button>
        </div>
        {context.threadId ? (
          <Button
            disabled={state.kind !== "ready" || state.busyAction !== null}
            onClick={() => actions.classify(state.kind, context.threadId)}
          >
            Route this queue
          </Button>
        ) : null}
        {renderBody(
          state,
          (threadId) => navigate.toThread(threadId),
          (jobId) => actions.restore(state.kind, jobId),
        )}
      </div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "routes",
    title: "Smart Queues",
    icon: "Workflow",
    path: "routes",
    component: QueuesPage,
  });
});

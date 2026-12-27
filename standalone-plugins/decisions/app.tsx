import { useCallback, useEffect, useReducer, useRef } from "react";
import {
  definePluginApp,
  experimental_useAppNavigate,
  useRealtime,
  useRpc,
  useSdk,
  experimental_ThreadAttention as ThreadAttention,
} from "@omnyo/plugin-sdk/app";
import type { rpcContract } from "./server";
import {
  assertNever,
  createRequestGate,
  deriveOverviewView,
  dispatchOpenIndexFetch,
  dispatchOverviewFetch,
  initialOpenIndexState,
  initialOverviewState,
  selectOpenIndexThreads,
  transitionOpenIndex,
  transitionOverview,
  type OpenIndexThread,
} from "./overview-state";
import { Button } from "@omnyo/shared-ui/button";

const CHANGED = "decisions-changed";

const GLYPH = "decisions/signpost";

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/* ------------------------------------------------------------ data -- */

const DECISION_RELEVANT_CHANGES = new Set([
  "interactions-changed",
  "status-changed",
  "deleted",
  "archived",
]);

const NATIVE_REFRESH_DEBOUNCE_MS = 300;

/** Every chat with open decisions and its count. One cheap SELECT. */
function useNativeRefresh(refresh: () => void): void {
  const sdk = useSdk();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let deferred = false;

    const schedule = () => {
      if (typeof document !== "undefined" && document.hidden) {
        deferred = true;

        return;
      }

      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;

        if (typeof document !== "undefined" && document.hidden) {
          deferred = true;

          return;
        }

        refresh();
      }, NATIVE_REFRESH_DEBOUNCE_MS);
    };

    const unsubscribe = sdk.subscribe({
      event: "thread:changed",
      callback: (event) => {
        if (
          event.changes.length > 0 &&
          !event.changes.some((change) => DECISION_RELEVANT_CHANGES.has(change))
        ) {
          return;
        }

        schedule();
      },
    });

    const onVisibilityChange = () => {
      if (deferred && typeof document !== "undefined" && !document.hidden) {
        deferred = false;
        schedule();
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    return () => {
      if (timer !== null) clearTimeout(timer);

      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }

      unsubscribe();
    };
  }, [sdk, refresh]);
}

function useOpenIndex(): OpenIndexThread[] {
  const rpc = useRpc<typeof rpcContract>();
  const [state, dispatch] = useReducer(transitionOpenIndex, undefined, initialOpenIndexState);
  const gateRef = useRef(createRequestGate());

  const refetch = useCallback(() => {
    dispatchOpenIndexFetch(() => rpc.call("open_index"), gateRef.current, dispatch);
  }, [rpc]);

  useEffect(() => {
    const gate = gateRef.current;
    gate.mount();
    refetch();

    return () => {
      gate.unmount();
    };
  }, [refetch]);
  useRealtime(CHANGED, refetch);
  useNativeRefresh(refetch);

  return selectOpenIndexThreads(state);
}

/* ------------------------------------------------------------ page -- */

function renderOverviewContent(
  state: ReturnType<typeof initialOverviewState>,
  onOpenThread: (threadId: string) => void,
) {
  const view = deriveOverviewView(state);

  switch (view.kind) {
    case "loading":
      return (
        <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          Loading…
        </p>
      );
    case "load_failed":
      return (
        <p role="alert" className="text-sm text-destructive-text">
          {view.error}
        </p>
      );
    case "empty":
      return (
        <>
          {view.partialError === null ? null : (
            <p role="alert" className="text-sm text-destructive-text">
              {view.partialError}
            </p>
          )}
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
            No open decisions.
          </p>
        </>
      );
    case "groups":
      return (
        <>
          {view.partialError === null ? null : (
            <p role="alert" className="text-sm text-destructive-text">
              {view.partialError}
            </p>
          )}
          <ul className="space-y-4">
            {view.groups.map((group) => (
              <li key={group.threadId} className="rounded-lg border border-border bg-card p-4">
                <div className="mb-3 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onOpenThread(group.threadId)}
                      className="truncate text-left text-sm font-medium text-foreground hover:underline"
                    >
                      {group.title}
                    </button>
                    <p className="text-xs text-muted-foreground">
                      {group.projectName === "" ? null : <>{group.projectName} · </>}
                      {plural(group.decisions.length, "open decision", "open decisions")}
                    </p>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => onOpenThread(group.threadId)}>
                    Open chat
                  </Button>
                </div>
                <ThreadAttention threadId={group.threadId} />
              </li>
            ))}
          </ul>
        </>
      );
    default:
      return assertNever(view);
  }
}

function DecisionsPage() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = experimental_useAppNavigate();
  const [state, dispatch] = useReducer(transitionOverview, undefined, initialOverviewState);
  const gateRef = useRef(createRequestGate());

  const refetch = useCallback(() => {
    dispatchOverviewFetch(() => rpc.call("overview"), gateRef.current, dispatch, errorText);
  }, [rpc]);

  useEffect(() => {
    const gate = gateRef.current;
    gate.mount();
    refetch();

    return () => {
      gate.unmount();
    };
  }, [refetch]);
  useRealtime(CHANGED, refetch);
  useNativeRefresh(refetch);

  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto box-border w-full max-w-3xl space-y-4 px-4 pb-6 pt-3 md:px-5 md:pt-4">
        <p className="text-sm text-muted-foreground">
          Answer required questions or steer ongoing work.
        </p>
        {renderOverviewContent(state, (threadId) => navigate.toThread(threadId))}
      </div>
    </div>
  );
}

/** Total open decisions, on the page's sidebar row. */
function OpenCount() {
  const threads = useOpenIndex();
  const total = threads.reduce((sum, thread) => sum + thread.count, 0);

  if (total === 0) return null;

  return (
    <span className="text-xs tabular-nums text-muted-foreground" title={`${total} open`}>
      {total}
    </span>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "decisions",
    title: "Questions",
    icon: GLYPH,
    path: "decisions",
    component: DecisionsPage,
    experimental_sidebarAccessory: OpenCount,
  });
});

// The composer, header and thread menu open the same goal dialog. Loops live in Glance.
import * as React from "react";
import {
  definePluginApp,
  experimental_THREAD_ACTION_GROUPS,
  useComposer,
  usePluginResource,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@omnyo/plugin-sdk/app";

import { z } from "zod";
import type { rpcContract } from "./server.js";
import {
  createGoalDialogStore,
  goalLabel,
  goalThreadAction,
  type ThreadGoal,
} from "./goal-menu.js";
import {
  deriveGoalViews,
  executeGoalDialogSubmit,
  executeLoadGoalStates,
  reduceGoalStates,
  reduceSubmitState,
  type SubmitState,
  type ThreadGoalEntry,
} from "./goal-state.ts";
import { PlanRunBar } from "./plan-runs";
import { PlanSettings } from "./plan-settings";
import { Button } from "@omnyo/shared-ui/button";
import { Input } from "@omnyo/shared-ui/input";
import { Icon } from "@omnyo/shared-ui/icon";
import { Notice } from "@omnyo/shared-ui/notice";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";

const goalDialog = createGoalDialogStore();

const goalChange = z.object({ threadId: z.string() });

function useGoalChanges(onChange: (threadId: string) => void, onReconnect: () => void) {
  const connection = useRealtimeConnectionState();
  const previous = React.useRef(connection);

  useRealtime("pursue-changed", (payload) => {
    const changed = goalChange.safeParse(payload);

    if (changed.success) onChange(changed.data.threadId);
  });

  React.useEffect(() => {
    const reconnected = previous.current !== "connected" && connection === "connected";
    previous.current = connection;

    if (reconnected) onReconnect();
  }, [connection, onReconnect]);
}

function useGoalStates(threadIds: readonly string[]) {
  const rpc = useRpc<typeof rpcContract>();

  const [entries, dispatch] = React.useReducer(
    reduceGoalStates,
    new Map<string, ThreadGoalEntry>(),
  );

  const requested = React.useRef(new Set<string>());
  const seqRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const key = threadIds.join("\n");

  React.useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      requested.current.clear();
    };
  }, []);

  const load = React.useCallback(
    (ids: readonly string[]) =>
      executeLoadGoalStates({
        threadIds: ids,
        seqRef,
        mountedRef,
        dispatch,
        fetchGoals: async (batch) =>
          (await rpc.call("pursue_goals", { threadIds: [...batch] })).goals,
      }),
    [rpc],
  );

  React.useEffect(() => {
    const missing = key === "" ? [] : key.split("\n").filter((id) => !requested.current.has(id));

    for (const id of missing) requested.current.add(id);

    if (missing.length > 0) void load(missing);
  }, [key, load]);

  useGoalChanges(
    (id) => {
      if (requested.current.has(id)) void load([id]);
    },
    () => {
      if (key !== "") void load(key.split("\n"));
    },
  );

  const apply = React.useCallback((threadId: string, goal: ThreadGoal | null) => {
    if (!mountedRef.current) return;
    const seq = (seqRef.current += 1);
    dispatch({ kind: "apply", threadId, goal, seq });
  }, []);

  const { goals, failed } = React.useMemo(() => deriveGoalViews(entries), [entries]);

  return { goals, failed, apply };
}

// The header and composer can mount together. Share their read, and revalidate
// on return because changes while a chat is closed have no listeners.
function useThreadGoal(threadId: string) {
  const rpc = useRpc<typeof rpcContract>();

  const resource = usePluginResource({
    key: ["goal", threadId],
    staleTime: 0,
    load: async () => {
      const { goals } = await rpc.call("pursue_goals", { threadIds: [threadId] });

      return goals[threadId] ?? null;
    },
  });

  useGoalChanges((id) => {
    if (id === threadId) resource.invalidate();
  }, resource.invalidate);

  return resource;
}

function PursueComposerGoal() {
  const { scope } = useComposer();

  return scope.kind === "thread" ? <GoalBar threadId={scope.threadId} /> : null;
}

function GoalBar({ threadId }: { threadId: string }) {
  const { data: goal, status, invalidate } = useThreadGoal(threadId);

  if (status === "error") {
    return (
      <Notice
        tone="neutral"
        variant="bare"
        className="px-4 py-1.5"
        heading="Pursue status unavailable"
        actions={
          <Button type="button" size="xs" variant="ghost" onClick={invalidate}>
            Retry
          </Button>
        }
      />
    );
  }

  if (!goal || goal.status === "complete") return null;

  const active = goal.status === "active";

  return (
    <Notice tone={active ? "active" : "neutral"} icon={null} variant="bare">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-8 w-full min-w-0 justify-start gap-2 rounded-none px-4 text-xs focus-visible:ring-inset pointer-coarse:h-9"
        aria-haspopup="dialog"
        onClick={() => goalDialog.open(threadId)}
      >
        <Icon name="Target" aria-hidden />
        <span className="shrink-0 font-medium">{active ? "Pursue active" : "Pursue stopped"}</span>
        <span className="min-w-0 flex-1 truncate text-left">{goal.objective}</span>
        {active ? (
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {goal.iterations}/{goal.maxIterations} checks
          </span>
        ) : null}
        <Icon name="ChevronRight" className="text-muted-foreground" aria-hidden />
      </Button>
    </Notice>
  );
}

function PursueHeaderAction({ threadId }: { threadId: string }) {
  const { data: goal, status } = useThreadGoal(threadId);

  if (!goal || status === "error") return null;

  const label = goalLabel(goal);
  const active = goal.status === "active";

  return (
    <Button
      variant="ghost"
      size="sm"
      className={`h-7 max-w-[16rem] gap-1.5 px-2${active ? "" : " text-muted-foreground"}`}
      onClick={() => goalDialog.open(threadId)}
      aria-label={
        active
          ? `Goal, checked ${goal.iterations} of ${goal.maxIterations} times: ${goal.objective}`
          : `${label}: ${goal.objective}`
      }
    >
      <Icon name="Target" className="size-3.5 shrink-0" aria-hidden />
      <span className="shrink-0 text-xs font-medium">{active ? "Goal" : label}</span>
      {active ? (
        <span className="inline-flex h-4 shrink-0 items-center rounded-full bg-state-hover px-1.5 text-2xs font-semibold tabular-nums text-muted-foreground">
          {goal.iterations}/{goal.maxIterations}
        </span>
      ) : null}
      <span className="min-w-0 truncate text-xs text-muted-foreground">{goal.objective}</span>
    </Button>
  );
}

function GoalDialogContent({
  threadId,
  goal,
  apply,
}: {
  threadId: string;
  goal: ThreadGoal;
  apply: (threadId: string, goal: ThreadGoal | null) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [draft, setDraft] = React.useState(goal.objective);
  const [submitState, dispatchSubmit] = React.useReducer(reduceSubmitState, { kind: "idle" });
  const submitStateRef = React.useRef<SubmitState>(submitState);
  const mountedRef = React.useRef(true);
  const stoppedGoal = goal.status !== "active";
  const busy = submitState.kind === "submitting";
  const error = submitState.kind === "failed" ? submitState.message : null;

  React.useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const run = (action: () => Promise<{ goal: ThreadGoal | null }>) =>
    executeGoalDialogSubmit({
      threadId,
      stateRef: submitStateRef,
      mountedRef,
      dispatch: dispatchSubmit,
      action,
      apply,
      closeDialog: () => goalDialog.close(),
    });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : goalDialog.close())}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Icon name="Target" className="size-4 text-muted-foreground" aria-hidden />
            {stoppedGoal ? goalLabel(goal) : "Goal for this chat"}
          </DialogTitle>
          <DialogDescription>
            {stoppedGoal
              ? "This goal is no longer being checked. Dismiss it, or resume it with the same or a new objective."
              : "After each turn, an independent judge checks whether this objective is met. If not, the chat keeps working on what is missing; once it is met, the goal clears itself. Editing or cancelling never interrupts the current turn."}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Objective</span>
            <Input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="What has to be true when this chat is done"
              disabled={busy}
              autoFocus
            />
          </label>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between text-xs">
              <span className="font-medium text-muted-foreground">Checks used</span>
              <span className="tabular-nums text-foreground">
                {goal.iterations} of {goal.maxIterations}
              </span>
            </div>
            <div
              role="progressbar"
              aria-label="Checks used"
              aria-valuemin={0}
              aria-valuemax={goal.maxIterations}
              aria-valuenow={goal.iterations}
              className="h-1.5 overflow-hidden rounded-full bg-state-active"
            >
              <div
                className="h-full origin-left rounded-full bg-foreground transition-transform duration-(--motion-duration-slow) ease-(--motion-ease-smooth) motion-reduce:transition-none"
                style={{
                  transform: `scaleX(${Math.min(1, goal.iterations / Math.max(1, goal.maxIterations))})`,
                }}
              />
            </div>
          </div>
          {goal.lastVerdict !== null ? (
            <div className="rounded-lg border border-border bg-surface-recessed px-3 py-2.5">
              <p className="text-xs font-medium text-muted-foreground">Judge's last verdict</p>
              <p className="mt-1 text-sm leading-relaxed text-foreground">{goal.lastVerdict}</p>
            </div>
          ) : null}
          {error !== null ? (
            <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive-text">
              <Icon name="AlertCircle" className="size-3.5 shrink-0" aria-hidden />
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter className="gap-2 sm:justify-between sm:space-x-0">
          <Button
            variant="ghost"
            className="text-destructive-text hover:bg-destructive/10 hover:text-destructive-text"
            disabled={busy}
            onClick={() => run(() => rpc.call("pursue_clear_goal", { threadId }))}
          >
            {stoppedGoal ? "Dismiss" : "Cancel goal"}
          </Button>
          <Button
            disabled={
              busy ||
              draft.trim() === "" ||
              // A stopped goal resumes on the same objective, so an
              // unchanged draft is still a real action there.
              (draft === goal.objective && !stoppedGoal)
            }
            onClick={() =>
              run(() => rpc.call("pursue_edit_goal", { threadId, objective: draft.trim() }))
            }
          >
            {stoppedGoal ? "Resume" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function GoalDialog({ threadId }: { threadId: string }) {
  const { goals, failed, apply } = useGoalStates([threadId]);
  const goal = goals.get(threadId);
  const loadFailed = failed.has(threadId);

  React.useEffect(() => {
    if (goal === null || loadFailed) goalDialog.close();
  }, [goal, loadFailed]);

  if (goal === undefined || goal === null) return null;

  return <GoalDialogContent threadId={threadId} goal={goal} apply={apply} />;
}

function GoalDialogHost() {
  const threadId = React.useSyncExternalStore(
    goalDialog.subscribe,
    goalDialog.getSnapshot,
    goalDialog.getSnapshot,
  );

  return threadId === null ? null : <GoalDialog key={threadId} threadId={threadId} />;
}

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "plan-execution",
    title: "Plan execution defaults",
    component: PlanSettings,
  });
  app.composer.customize({
    id: "plan-runs",
    scopes: ["thread"],
    banners: [
      {
        id: "plan-runs",
        chrome: "bare",
        experimental_placement: "adjacent-to-composer",
        component: PlanRunBar,
      },
      {
        id: "goal",
        chrome: "bare",
        experimental_placement: "adjacent-to-composer",
        component: PursueComposerGoal,
      },
    ],
  });
  app.slots.experimental_threadHeaderAction({
    id: "pursue",
    title: "Goals",
    component: PursueHeaderAction,
  });
  app.slots.experimental_appOverlay({
    id: "goal-dialog",
    component: GoalDialogHost,
  });
  app.slots.experimental_threadAction({
    id: "goal",
    title: "Goal",
    icon: "Target",
    group: experimental_THREAD_ACTION_GROUPS.settings,
    useData: ({ threadIds }) => useGoalStates(threadIds).goals,
    item: ({ thread, data }) =>
      goalThreadAction(data.get(thread.id), () => goalDialog.open(thread.id)),
  });
});

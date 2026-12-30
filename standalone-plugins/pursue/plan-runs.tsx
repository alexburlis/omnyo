// Live plan runs a chat started, pinned directly above its composer so the
// newest message area always shows what is executing and one click opens it.
import { useCallback, useEffect, useRef, useState, type ComponentType } from "react";
import {
  experimental_useAppNavigate,
  useComposer,
  useRealtime,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import { z } from "zod";
import { planRunsChannel, type planRpcContract, type PlanRuns } from "./plan-contract";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";

type Run = PlanRuns["runs"][number];

// Blocked, waiting and queued changes do not all arrive as lifecycle events,
// so a visible bar rechecks while it has something to show.
const recheckMs = 15_000;

const changedSchema = z.object({ sourceThreadId: z.string() });

const presentation: Record<
  Run["kind"],
  { label: string; icon: string; tone: string; labelTone: string }
> = {
  running: {
    label: "Running",
    icon: "Loading",
    tone: "text-success-foreground",
    labelTone: "text-success-foreground",
  },
  "in-progress": {
    label: "Waiting",
    icon: "ListTodo",
    tone: "text-muted-foreground",
    labelTone: "text-foreground",
  },
  blocked: {
    label: "Blocked",
    icon: "AlertCircle",
    tone: "text-warning-text",
    labelTone: "text-warning-text",
  },
  pending: {
    label: "Starting",
    icon: "Loading",
    tone: "text-muted-foreground",
    labelTone: "text-foreground",
  },
};

function usePlanRuns(sourceThreadId: string) {
  const rpc = useRpc<typeof planRpcContract>();
  const [runs, setRuns] = useState<readonly Run[]>([]);
  const sequence = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++sequence.current;

    try {
      const result = await rpc.call("pursue_plan_runs", { sourceThreadId });

      if (current === sequence.current) setRuns(result.runs);
    } catch {
      // Keep the last known rows; the next event, focus or recheck retries.
    }
  }, [rpc, sourceThreadId]);

  useEffect(() => {
    void refresh();

    const visible = () => {
      if (document.visibilityState === "visible") void refresh();
    };

    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);

    return () => {
      sequence.current += 1;
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh]);

  useEffect(() => {
    if (runs.length === 0) return;

    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, recheckMs);

    return () => clearInterval(timer);
  }, [runs.length, refresh]);

  useRealtime(planRunsChannel, (payload) => {
    const changed = changedSchema.safeParse(payload);

    if (changed.success && changed.data.sourceThreadId === sourceThreadId) void refresh();
  });

  return runs;
}

type PlanRunBarProps = {
  experimental_ChildThreadStatus?: ComponentType<{ threadId: string }>;
};

function RunRow({
  run,
  open,
  experimental_ChildThreadStatus: ChildThreadStatus,
}: PlanRunBarProps & { run: Run; open: (threadId: string) => void }) {
  const { label, icon, tone, labelTone } = presentation[run.kind];
  const threadId = run.threadId;
  const spinning = run.kind === "running" || run.kind === "pending";

  const body = (
    <>
      <Icon
        name={icon}
        className={cn("size-3.5 shrink-0", tone, spinning && "motion-safe:animate-spin")}
        aria-hidden
      />
      <span className={cn("shrink-0 font-medium", labelTone)}>{label}</span>
      <span className="min-w-0 flex-1 truncate text-foreground">{run.title}</span>
      {run.message !== null && run.kind === "blocked" ? (
        <span className="hidden min-w-0 max-w-[40%] truncate text-muted-foreground sm:inline">
          {run.message}
        </span>
      ) : null}
      {threadId !== null ? (
        <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-md bg-state-hover px-1.5 font-medium text-foreground group-hover:bg-state-active">
          {ChildThreadStatus && <ChildThreadStatus threadId={threadId} />}
          Open run
          <Icon name="ArrowUpRight" className="size-3.5" aria-hidden />
        </span>
      ) : null}
    </>
  );

  const rowClass =
    "group flex w-full min-w-0 items-center gap-2 px-4 py-1.5 text-left text-xs leading-5";

  return threadId === null ? (
    <div role="listitem" className={rowClass} title={run.message ?? undefined}>
      {body}
    </div>
  ) : (
    <button
      type="button"
      role="listitem"
      className={cn(
        rowClass,
        "cursor-pointer hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      )}
      title={run.message ?? `Open the chat executing ${run.title}`}
      aria-label={`${label}: ${run.title}. Open run`}
      onClick={() => open(threadId)}
    >
      {body}
    </button>
  );
}

function PlanRunList({ sourceThreadId, ...props }: PlanRunBarProps & { sourceThreadId: string }) {
  const runs = usePlanRuns(sourceThreadId);
  const navigate = experimental_useAppNavigate();

  if (runs.length === 0) return null;

  return (
    <section
      aria-label="Plan runs"
      role="list"
      className="flex w-full min-w-0 flex-col divide-y divide-border-seam"
    >
      {runs.map((run) => (
        <RunRow
          key={run.threadId ?? `${run.title}\n${run.createdAt}`}
          {...props}
          run={run}
          open={(threadId) => navigate.toThread(threadId)}
        />
      ))}
    </section>
  );
}

export function PlanRunBar(props: PlanRunBarProps) {
  const composer = useComposer();

  return composer.scope.kind === "thread" ? (
    <PlanRunList {...props} key={composer.scope.threadId} sourceThreadId={composer.scope.threadId} />
  ) : null;
}

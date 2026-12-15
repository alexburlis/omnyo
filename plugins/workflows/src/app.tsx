import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { WorkerHistoryPanel } from "./worker-history.js";
import type { WorkerView } from "./ui-contract.js";
import { useDocumentVisibility } from "@/components/ui/hooks/use-document-visibility";
import {
  activityIconClass,
  activityMetaClass,
  activityRowClass,
  activityTextClass,
  type ActivityRowState,
} from "@/components/ui/activity-row-styles";
import { Button } from "@/components/ui/button";
import { CONTEXT_CARD_CLASS } from "@/components/ui/chrome-style-tokens";
import { DelayedLoading } from "@/components/ui/delayed-loading";
import { EmptyStateBlock } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import {
  DISCLOSURE_CHEVRON_TRANSITION,
  getDisclosureRevealClass,
} from "@/components/ui/motion";
import { Notice } from "@/components/ui/notice";
import { cn } from "@/lib/utils";
import {
  PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS,
  PromptStackCollapseRow,
  PromptStackCountSlot,
  PromptStackChevron,
  PromptStackPeekLayers,
  useDisclosureFocusHandoff,
} from "@/components/ui/prompt-stack-disclosure";
import { Skeleton } from "@/components/ui/skeleton";
import {
  countSettledWorkflowAgents,
  WorkflowPhaseStrip,
  WorkflowProgress,
  WorkflowRunSummary,
  WorkflowStatusPill,
  type WorkflowProgressAgent,
  type WorkflowProgressAgentState,
  type WorkflowProgressSnapshot,
  type WorkflowStatusPillState,
} from "@/components/ui/workflow-progress";
import {
  definePluginApp,
  experimental_useAppNavigate,
  useComposer,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  type PluginMessageDirectiveProps,
  type PluginThreadPanelProps,
} from "@omnyo/plugin-sdk/app";
import {
  WORKFLOW_RUNS_REALTIME_CHANNEL,
  workflowRunsSignalThreadId,
} from "./realtime-channel.js";
import type { workflowUiRpcContract } from "./ui-contract.js";
import type { WorkflowCallView, WorkflowRunView } from "./ui-contract.js";

type RunLoadState =
  | { status: "loading" }
  | {
      status: "ready";
      run: WorkflowRunView | null;
      refreshError: string | null;
    }
  | { status: "error"; message: string };

type ActiveRunsLoadState =
  | { status: "loading" }
  | { status: "ready"; runs: WorkflowRunView[] }
  | { status: "error" };

interface SharedWorkflowView {
  callsById: ReadonlyMap<string, WorkflowCallView>;
  currentPhaseIndex?: number;
  progress: WorkflowProgressSnapshot;
}

const ACTIVE_FALLBACK_POLL_INTERVAL_MS = 15_000;

const FAILED_POLL_RETRY_BASE_MS = 2_000;

const FAILED_POLL_RETRY_MAX_MS = 60_000;

const WORKFLOW_PANEL_ACTION_ID = "workflow-run";

const WORKFLOW_CARD_ROW_HEIGHT = 32;

const WORKFLOW_HEADER_BUTTON_CLASS =
  "flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-none bg-transparent px-3.5 py-1.5 text-xs text-foreground transition-colors hover:bg-background/80";

const WORKFLOW_OPEN_BUTTON_CLASS =
  "flex min-h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-none border-l border-border/35 bg-transparent text-muted-foreground transition-colors hover:text-foreground";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireRunId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const runId = value.trim();

  return /^wfr_[0-9a-f-]+$/i.test(runId) ? runId : null;
}

function directiveRunId(
  attributes: Readonly<Record<string, string>>,
): string | null {
  if (Object.keys(attributes).some((key) => key !== "run")) return null;

  return requireRunId(attributes.run);
}

function panelRunId(params: unknown): string | null | undefined {
  if (params === null) return null;

  if (!isRecord(params) || Object.keys(params).some((key) => key !== "runId")) {
    return undefined;
  }

  return requireRunId(params.runId) ?? undefined;
}

function isRunActive(run: WorkflowRunView): boolean {
  return run.status === "queued" || run.status === "running";
}

function runTerminalState(
  run: WorkflowRunView,
): "completed" | "failed" | "cancelled" | undefined {
  switch (run.status) {
    case "succeeded":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "queued":
    case "running":
      return undefined;
  }
}

function runPillState(
  status: WorkflowRunView["status"],
): WorkflowStatusPillState | null {
  switch (status) {
    case "queued":
      return "queued";
    case "running":
      return null;
    case "succeeded":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
  }
}

function runActivityState(run: WorkflowRunView): ActivityRowState {
  switch (run.status) {
    case "queued":
    case "running":
      return "active";
    case "succeeded":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "muted";
  }
}

function formatDuration(startedAt: number | null, finishedAt: number | null) {
  if (startedAt === null) return null;
  const durationMs = Math.max(0, (finishedAt ?? Date.now()) - startedAt);
  const totalSeconds = Math.round(durationMs / 1_000);

  if (totalSeconds < 60) return `${totalSeconds}s`;
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;

  return [
    hours > 0 ? `${hours}h` : null,
    minutes > 0 ? `${minutes}m` : null,
    seconds > 0 ? `${seconds}s` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" ");
}

function WorkflowDuration({ startedAt }: { startedAt: number }) {
  const [elapsed, setElapsed] = useState(() => Date.now() - startedAt);
  useEffect(() => {
    setElapsed(Date.now() - startedAt);

    const interval = window.setInterval(() => {
      setElapsed(Date.now() - startedAt);
    }, 1_000);

    return () => window.clearInterval(interval);
  }, [startedAt]);

  if (elapsed <= 1_000) return null;

  return <>{formatDuration(0, elapsed)}</>;
}

function WorkflowDetailScroll({
  currentPhaseIndex,
  progress,
}: {
  currentPhaseIndex?: number;
  progress: WorkflowProgressSnapshot;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState({ above: false, below: false });

  const contentKey = progress.agents
    .map((agent) => `${agent.index}:${agent.state}:${agent.lastProgressAt}`)
    .join("|");

  const updateOverflow = useCallback(() => {
    const element = scrollRef.current;

    if (element === null) return;

    const nextOverflow = {
      above: element.scrollTop > 1,
      below:
        element.scrollTop + element.clientHeight < element.scrollHeight - 1,
    };

    setOverflow((currentOverflow) =>
      currentOverflow.above === nextOverflow.above &&
      currentOverflow.below === nextOverflow.below
        ? currentOverflow
        : nextOverflow,
    );
  }, []);

  useEffect(() => {
    updateOverflow();
    const element = scrollRef.current;

    if (element === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateOverflow);
    observer.observe(element);

    return () => observer.disconnect();
  }, [contentKey, updateOverflow]);

  return (
    <div className="relative isolate min-w-0" data-detail-scroll="base">
      <div
        ref={scrollRef}
        onScroll={updateOverflow}
        data-detail-scroll-area="base"
        className="max-h-[288px] min-w-0 overflow-x-auto overflow-y-auto px-2.5 py-2"
      >
        <div aria-hidden className="-mb-px h-px w-full" />
        <WorkflowProgress
          progress={progress}
          settled={false}
          collapsiblePhases
          currentPhaseIndex={currentPhaseIndex}
        />
        <div aria-hidden className="h-px w-full" />
      </div>
      {overflow.above ? (
        <div
          aria-hidden
          data-detail-scroll-fade="above"
          className="pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-gradient-to-b from-background to-transparent"
        />
      ) : null}
      {overflow.below ? (
        <div
          aria-hidden
          data-detail-scroll-fade="below"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-6 bg-gradient-to-t from-background to-transparent"
        />
      ) : null}
    </div>
  );
}

function shortModelName(model: string): string {
  return model.replace(/^claude-/, "").replace(/-\d{8}$/, "");
}

function workflowAgentState(
  status: WorkflowCallView["status"],
): WorkflowProgressAgentState {
  switch (status) {
    case "queued":
      return "queued";
    case "running":
      return "running";
    case "succeeded":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
  }
}

function buildSharedWorkflowView(run: WorkflowRunView): SharedWorkflowView {
  const phases = run.phases.map((phase, index) => ({
    index: index + 1,
    title: phase.title,
  }));

  const otherWorkIndex =
    run.unphasedCalls.length === 0 ? null : phases.length + 1;

  const phaseIndexByTitle = new Map(
    phases.map((phase) => [phase.title, phase.index] as const),
  );

  if (otherWorkIndex !== null) {
    phases.push({ index: otherWorkIndex, title: "Other work" });
  }

  const calls = [
    ...run.phases.flatMap((phase) => phase.calls),
    ...run.unphasedCalls,
  ].sort((left, right) => left.index - right.index);

  const callsById = new Map(calls.map((call) => [call.id, call] as const));

  const agents: WorkflowProgressAgent[] = calls.map((call) => ({
    id: call.id,
    actionable: call.childThreadId !== null,
    index: call.index + 1,
    label: call.label,
    state: workflowAgentState(call.status),
    model: call.model,
    attempt: call.providerRetryAttempts + call.repairAttempts + 1,
    cached: call.cached,
    lastProgressAt: call.finishedAt ?? call.startedAt ?? call.createdAt,
    phaseIndex:
      call.phase === null
        ? (otherWorkIndex ?? undefined)
        : phaseIndexByTitle.get(call.phase),
    error: call.error ?? undefined,
    durationMs:
      call.startedAt !== null && call.finishedAt !== null
        ? Math.max(0, call.finishedAt - call.startedAt)
        : undefined,
    metadata: [
      call.provider,
      shortModelName(call.model),
      call.reasoningLevel,
      call.workspacePath === null
        ? `Environment ${call.environmentId} (historical location unavailable)`
        : `${call.hostId ?? call.environmentId}: ${call.workspacePath}`,
    ],
  }));

  return {
    callsById,
    currentPhaseIndex:
      run.currentPhase === null
        ? undefined
        : phaseIndexByTitle.get(run.currentPhase),
    progress: { phases, agents },
  };
}

function activateWorkflowAgent(
  agent: WorkflowProgressAgent,
  callsById: ReadonlyMap<string, WorkflowCallView>,
  toThread: (threadId: string) => void,
): void {
  const childThreadId =
    agent.id === undefined
      ? null
      : (callsById.get(agent.id)?.childThreadId ?? null);

  if (childThreadId !== null) toThread(childThreadId);
}

const WORKFLOW_RESOURCE_CACHE_TTL_MS = 60_000;

const workflowResourceCache = new WeakMap<
  object,
  Map<string, { state: unknown; fetchedAt: number }>
>();

function readCachedWorkflowState<State>(
  rpc: object,
  cacheKey: string,
): State | null {
  const entry = workflowResourceCache.get(rpc)?.get(cacheKey);

  if (!entry) return null;

  if (Date.now() - entry.fetchedAt >= WORKFLOW_RESOURCE_CACHE_TTL_MS) {
    workflowResourceCache.get(rpc)?.delete(cacheKey);

    return null;
  }

  return entry.state as State;
}

function writeCachedWorkflowState(
  rpc: object,
  cacheKey: string,
  state: unknown,
): void {
  const existing = workflowResourceCache.get(rpc) ?? new Map();
  existing.set(cacheKey, { state, fetchedAt: Date.now() });
  workflowResourceCache.set(rpc, existing);
}

function useWorkflowResource<State extends { status: string }>({
  rpc,
  resourceKey,
  threadId,
  initialState,
  fetchState,
  onError,
  isFailing,
  isActive,
}: {
  rpc: object;
  resourceKey: readonly unknown[];
  threadId: string;
  initialState: State;
  fetchState: () => Promise<State>;
  onError: (current: State, error: unknown) => State;
  isFailing: (state: State) => boolean;
  isActive: (state: State) => boolean;
}) {
  const cacheKey = JSON.stringify(resourceKey);

  const [state, setState] = useState<State>(
    () => readCachedWorkflowState<State>(rpc, cacheKey) ?? initialState,
  );

  const requestSequence = useRef(0);

  const load = useCallback(async () => {
    const sequence = ++requestSequence.current;

    try {
      const next = await fetchState();

      const resource = next as {
        run?: WorkflowRunView;
        runs?: WorkflowRunView[];
      };

      if (resource.run?.worker || resource.runs?.some((run) => run.worker))
        workflowResourceCache.get(rpc)?.delete(cacheKey);
      else if (sequence === requestSequence.current)
        writeCachedWorkflowState(rpc, cacheKey, next);

      if (sequence === requestSequence.current) setState(next);

      return true;
    } catch (error) {
      if (sequence === requestSequence.current) {
        setState((current) => onError(current, error));
      }

      return false;
    }
  }, [cacheKey, fetchState, onError, rpc]);

  useEffect(() => {
    const cached = readCachedWorkflowState<State>(rpc, cacheKey);

    if (cached !== null) {
      setState(cached);

      return () => {
        requestSequence.current += 1;
      };
    }

    setState(initialState);
    void load();

    return () => {
      requestSequence.current += 1;
    };
  }, [cacheKey, initialState, load, rpc]);

  const refreshOnSignal = useCoalescedLoad(load);
  useRealtime(WORKFLOW_RUNS_REALTIME_CHANNEL, (payload) => {
    if (workflowRunsSignalThreadId(payload) === threadId) {
      workflowResourceCache.get(rpc)?.delete(cacheKey);

      if (document.visibilityState !== "hidden") {
        refreshOnSignal();
      }
    }
  });

  const failing = isFailing(state);
  useVisibleActivePolling(load, failing || isActive(state), failing);

  return { state, load };
}

const LOADING_RUN_STATE: RunLoadState = { status: "loading" };

const LOADING_ACTIVE_RUNS_STATE: ActiveRunsLoadState = { status: "loading" };

function useWorkflowRun(
  threadId: string,
  runId: string | null,
): { state: RunLoadState; refresh: () => Promise<void> } {
  const rpc = useRpc<typeof workflowUiRpcContract>();

  const fetchState = useCallback(async (): Promise<RunLoadState> => {
    const result = await rpc.call("workflowRunView", { threadId, runId });

    return { status: "ready", run: result.run, refreshError: null };
  }, [rpc, runId, threadId]);

  const onError = useCallback(
    (current: RunLoadState, error: unknown): RunLoadState => {
      const message = error instanceof Error ? error.message : String(error);

      return current.status === "ready" &&
        current.run !== null &&
        !current.run.worker
        ? { ...current, refreshError: message }
        : { status: "error", message };
    },
    [],
  );

  const { state, load } = useWorkflowResource<RunLoadState>({
    rpc,
    resourceKey: ["workflow-run", threadId, runId],
    threadId,
    initialState: LOADING_RUN_STATE,
    fetchState,
    onError,
    isFailing: (s) =>
      s.status === "error" || (s.status === "ready" && s.refreshError !== null),
    isActive: (s) =>
      s.status === "ready" &&
      s.run !== null &&
      (!!s.run.worker || isRunActive(s.run)),
  });

  const refresh = useCallback(async () => {
    await load();
  }, [load]);

  return { state, refresh };
}

function useCoalescedLoad(load: () => Promise<boolean>): () => void {
  const latestLoad = useRef(load);
  useEffect(() => {
    latestLoad.current = load;
  }, [load]);
  const pending = useRef({ running: false, queued: false });

  return useCallback(() => {
    const state = pending.current;

    if (state.running) {
      state.queued = true;

      return;
    }

    state.running = true;

    const run = () => {
      void latestLoad.current().finally(() => {
        if (state.queued) {
          state.queued = false;
          run();
        } else {
          state.running = false;
        }
      });
    };

    run();
  }, []);
}

function pollDelayMs(consecutiveFailures: number): number {
  if (consecutiveFailures === 0) return ACTIVE_FALLBACK_POLL_INTERVAL_MS;

  return Math.min(
    FAILED_POLL_RETRY_BASE_MS * 2 ** (consecutiveFailures - 1),
    FAILED_POLL_RETRY_MAX_MS,
  );
}

function useVisibleActivePolling(
  load: () => Promise<boolean>,
  active: boolean,
  failing: boolean,
): void {
  const visible = useDocumentVisibility();
  const connection = useRealtimeConnectionState();
  const wasHidden = useRef(false);
  const wasDisconnected = useRef(false);

  useEffect(() => {
    if (!visible) {
      wasHidden.current = true;

      return;
    }

    if (!wasHidden.current) return;
    wasHidden.current = false;

    if (!active) return;
    void load();
  }, [active, load, visible]);

  useEffect(() => {
    if (connection !== "connected") {
      wasDisconnected.current = true;

      return;
    }

    if (!wasDisconnected.current) return;
    wasDisconnected.current = false;

    if (!active) return;
    void load();
  }, [active, connection, load]);

  const failingAtStart = useRef(failing);
  useEffect(() => {
    failingAtStart.current = failing;
  }, [failing]);
  const enabled = active && visible;
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timeout: number | null = null;
    let consecutiveFailures = failingAtStart.current ? 1 : 0;

    const schedule = () => {
      timeout = window.setTimeout(() => {
        void load().then((succeeded) => {
          consecutiveFailures = succeeded ? 0 : consecutiveFailures + 1;

          if (!cancelled) schedule();
        });
      }, pollDelayMs(consecutiveFailures));
    };

    schedule();

    return () => {
      cancelled = true;

      if (timeout !== null) window.clearTimeout(timeout);
    };
  }, [enabled, load]);
}

function useActiveWorkflowRuns(threadId: string): ActiveRunsLoadState {
  const rpc = useRpc<typeof workflowUiRpcContract>();

  const fetchState = useCallback(async (): Promise<ActiveRunsLoadState> => {
    const result = await rpc.call("workflowActiveRuns", { threadId });

    return { status: "ready", runs: result.runs };
  }, [rpc, threadId]);

  const onError = useCallback(
    (): ActiveRunsLoadState => ({ status: "error" }),
    [],
  );

  return useWorkflowResource<ActiveRunsLoadState>({
    rpc,
    resourceKey: ["workflow-active-runs", threadId],
    threadId,
    initialState: LOADING_ACTIVE_RUNS_STATE,
    fetchState,
    onError,
    isFailing: (s) => s.status === "error",
    isActive: (s) => s.status === "ready" && s.runs.some(isRunActive),
  }).state;
}

export function EmptyOrError({
  children,
  variant = "inline",
  tone = "neutral",
  title,
}: {
  children: ReactNode;
  variant?: "inline" | "panel";
  tone?: "neutral" | "error";
  title?: string;
}) {
  if (variant === "inline") {
    return (
      <div role="alert" className="text-sm text-muted-foreground">
        {children}
      </div>
    );
  }

  return (
    <div role={tone === "error" ? "alert" : "status"}>
      <EmptyStateBlock
        icon={tone === "error" ? "AlertCircle" : "Workflow"}
        tone={tone}
        title={
          title ??
          (tone === "error"
            ? "Couldn’t show this workflow run"
            : "No workflow runs yet")
        }
        description={children}
        className="px-2 py-8"
      />
    </div>
  );
}

export function LoadingPreview() {
  return (
    <DelayedLoading>
      <div className="space-y-2" aria-busy="true">
        <Skeleton className="h-3.5 w-44 rounded-sm" />
        <Skeleton className="h-3 w-2/3 rounded-sm" />
        <Skeleton className="h-3 w-1/2 rounded-sm" />
      </div>
    </DelayedLoading>
  );
}

export function WorkflowRunPanelState({ children }: { children: ReactNode }) {
  return <div className="p-4">{children}</div>;
}

function RefreshWarning({ message }: { message: string }) {
  return (
    <Notice role="status" tone="warning">
      Could not refresh: {message}. Retrying…
    </Notice>
  );
}

function WorkflowStatusBanner() {
  const { scope } = useComposer();

  if (scope.kind !== "thread") return null;

  return (
    <WorkflowStatusBannerLoaded
      key={scope.threadId}
      threadId={scope.threadId}
    />
  );
}

function WorkflowComposerSummary({ run }: { run: WorkflowRunView }) {
  const shared = buildSharedWorkflowView(run);

  return (
    <WorkflowRunSummary
      name={run.name}
      progress={shared.progress}
      currentPhaseIndex={shared.currentPhaseIndex}
      elapsed={
        run.startedAt === null ? null : (
          <WorkflowDuration startedAt={run.startedAt} />
        )
      }
      icon={
        <Icon
          name="Workflow"
          className={activityIconClass("active", "size-3.5 shrink-0")}
          aria-hidden
        />
      }
    />
  );
}

function WorkflowComposerCard({ run }: { run: WorkflowRunView }) {
  const navigate = experimental_useAppNavigate();
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const toggleId = useId();
  const shared = buildSharedWorkflowView(run);

  const focus = useDisclosureFocusHandoff(expanded, () =>
    setExpanded((value) => !value),
  );

  return (
    <section
      aria-label="Workflow"
      className={cn("overflow-hidden", CONTEXT_CARD_CLASS)}
      style={{ minHeight: WORKFLOW_CARD_ROW_HEIGHT }}
    >
      <div
        role="group"
        aria-label={`Workflow controls: ${run.name}`}
        className="flex w-full items-stretch"
      >
        <button
          ref={focus.triggerRef}
          type="button"
          id={toggleId}
          aria-expanded={expanded}
          aria-controls={bodyId}
          aria-label={`Workflow: ${run.name}`}
          onClick={focus.onTriggerClick}
          className={cn(
            WORKFLOW_HEADER_BUTTON_CLASS,
            PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS,
          )}
        >
          <WorkflowComposerSummary run={run} />
          <PromptStackChevron isExpanded={expanded} />
        </button>
        <button
          type="button"
          aria-label={`Open workflow ${run.name} in side panel`}
          onClick={() =>
            navigate.openThreadPanel({
              actionId: WORKFLOW_PANEL_ACTION_ID,
              title: run.name,
              params: { runId: run.id },
            })
          }
          className={WORKFLOW_OPEN_BUTTON_CLASS}
        >
          <Icon name="ArrowRight" className="size-3.5" aria-hidden />
        </button>
      </div>
      <section
        id={bodyId}
        role="region"
        aria-labelledby={toggleId}
        aria-hidden={!expanded}
        inert={!expanded}
        className={cn(
          getDisclosureRevealClass(expanded),
          "overflow-hidden",
          expanded && "border-t border-border",
        )}
      >
        <div className="overflow-hidden bg-popover">
          <WorkflowDetailScroll
            progress={shared.progress}
            currentPhaseIndex={shared.currentPhaseIndex}
          />
          <div className="px-1 pb-1">
            <PromptStackCollapseRow
              buttonRef={focus.collapseRef}
              controlsId={bodyId}
              label={`Collapse workflow ${run.name}`}
              onCollapse={focus.onCollapseClick}
            />
          </div>
        </div>
      </section>
    </section>
  );
}

function WorkflowStackFront({
  runs,
  onExpand,
  buttonRef,
}: {
  runs: readonly WorkflowRunView[];
  onExpand: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
}) {
  const front = runs[0]!;

  return (
    <PromptStackPeekLayers hiddenCount={runs.length - 1}>
      <section
        aria-label="Workflows"
        className={cn("overflow-hidden", CONTEXT_CARD_CLASS)}
        style={{ minHeight: WORKFLOW_CARD_ROW_HEIGHT }}
      >
        <button
          ref={buttonRef}
          type="button"
          aria-expanded={false}
          aria-label={`${runs.length} workflows running. Show all`}
          onClick={onExpand}
          className={cn(
            WORKFLOW_HEADER_BUTTON_CLASS,
            PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS,
            "w-full",
          )}
        >
          <WorkflowComposerSummary run={front} />
          <PromptStackCountSlot count={runs.length - 1} />
        </button>
      </section>
    </PromptStackPeekLayers>
  );
}

function WorkflowStatusBannerLoaded({ threadId }: { threadId: string }) {
  const state = useActiveWorkflowRuns(threadId);
  const [stackExpanded, setStackExpanded] = useState(false);
  const listId = useId();

  const focus = useDisclosureFocusHandoff(stackExpanded, () =>
    setStackExpanded((value) => !value),
  );

  if (stackExpanded && state.status === "ready" && state.runs.length < 2) {
    setStackExpanded(false);
  }

  if (state.status !== "ready" || state.runs.length === 0) return null;

  const runs = state.runs;
  const collapsed = runs.length > 1 && !stackExpanded;

  return (
    <section aria-label="Active workflows" className="flex flex-col gap-2">
      {collapsed ? (
        <WorkflowStackFront
          runs={runs}
          buttonRef={focus.triggerRef}
          onExpand={focus.onTriggerClick}
        />
      ) : null}
      <div hidden={collapsed} className="flex flex-col gap-1">
        <div id={listId} className="flex flex-col gap-2">
          {runs.map((run) => (
            <WorkflowComposerCard key={run.id} run={run} />
          ))}
        </div>
        {runs.length > 1 && stackExpanded ? (
          <PromptStackCollapseRow
            buttonRef={focus.collapseRef}
            controlsId={listId}
            label={`Collapse ${runs.length} workflows`}
            onCollapse={focus.onCollapseClick}
          />
        ) : null}
      </div>
    </section>
  );
}

function WorkflowPreviewDirective({
  attributes,
  source,
  message,
}: PluginMessageDirectiveProps) {
  const runId = directiveRunId(attributes);

  if (runId === null) {
    return (
      <EmptyOrError>
        workflow-preview requires exactly one valid run attribute, e.g.{" "}
        <code>::workflow-preview{'{run="wfr_…"}'}</code>
      </EmptyOrError>
    );
  }

  return (
    <WorkflowPreviewLoaded
      runId={runId}
      threadId={message.threadId}
      source={source}
    />
  );
}

function WorkflowPreviewLoaded({
  runId,
  threadId,
  source,
}: {
  runId: string;
  threadId: string;
  source: string;
}) {
  const navigate = experimental_useAppNavigate();
  const { state, refresh } = useWorkflowRun(threadId, runId);
  const [expanded, setExpanded] = useState(true);
  const bodyId = useId();
  const toggleId = useId();

  if (state.status === "loading") return <LoadingPreview />;

  if (state.status === "error") {
    return <EmptyOrError>{state.message}</EmptyOrError>;
  }

  if (state.run === null) {
    return <EmptyOrError>Workflow run not found.</EmptyOrError>;
  }

  const run = state.run;
  const shared = buildSharedWorkflowView(run);
  const activityState = runActivityState(run);

  if (run.worker)
    return <WorkerPanel key={run.id} run={run.worker} refresh={refresh} />;
  const pillState = runPillState(run.status);
  const duration = formatDuration(run.startedAt, run.finishedAt);
  const settledAgents = countSettledWorkflowAgents(shared.progress.agents);

  return (
    <section
      className="my-2 overflow-hidden rounded-lg border border-border bg-surface-recessed"
      title={source}
      aria-label="Workflow"
    >
      <button
        type="button"
        id={toggleId}
        aria-expanded={expanded}
        aria-controls={bodyId}
        aria-label={`Workflow: ${run.name}`}
        onClick={() => setExpanded((value) => !value)}
        className={activityRowClass(
          activityState,
          "flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-none px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-background/80",
        )}
      >
        <Icon
          name="Workflow"
          className={activityIconClass(activityState, "size-3.5 shrink-0")}
          aria-hidden
        />
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
          <span
            className={activityTextClass(
              activityState,
              "min-w-0 truncate no-underline",
            )}
            title={run.name}
          >
            {run.name}
          </span>
          {shared.progress.agents.length > 0 ? (
            <span
              className={activityMetaClass(
                activityState,
                "shrink-0 text-2xs tabular-nums",
              )}
            >
              {settledAgents}/{shared.progress.agents.length} agents
            </span>
          ) : null}
          {duration === null ? null : (
            <span
              className={activityMetaClass(
                activityState,
                "shrink-0 text-2xs tabular-nums",
              )}
            >
              {duration}
            </span>
          )}
        </span>
        {pillState === null ? null : <WorkflowStatusPill state={pillState} />}
        <Icon
          name="ChevronDown"
          className={cn(
            "size-3.5 shrink-0 text-subtle-foreground",
            DISCLOSURE_CHEVRON_TRANSITION,
            expanded && "rotate-180",
          )}
          aria-hidden
        />
      </button>
      <WorkflowPhaseStrip
        progress={shared.progress}
        currentPhaseIndex={shared.currentPhaseIndex}
        settled={!isRunActive(run)}
        className="px-3 pb-2"
      />
      <section
        id={bodyId}
        role="region"
        aria-labelledby={toggleId}
        aria-hidden={!expanded}
        inert={!expanded}
        className={cn(
          getDisclosureRevealClass(expanded),
          "overflow-hidden",
          expanded && "border-t border-border",
        )}
      >
        <div className="overflow-hidden bg-popover">
          <div
            data-detail-scroll-area="base"
            className="max-h-[288px] overflow-y-auto px-2.5 py-2"
          >
            <WorkflowProgress
              progress={shared.progress}
              settled={!isRunActive(run)}
              error={run.error}
              collapsiblePhases
              currentPhaseIndex={shared.currentPhaseIndex}
              terminalState={runTerminalState(run)}
              onAgentActivate={(agent) =>
                activateWorkflowAgent(agent, shared.callsById, (threadId) =>
                  navigate.toThread(threadId, {
                    experimental_userInitiated: true,
                  }),
                )
              }
            />
          </div>
        </div>
      </section>
      {state.refreshError === null ? null : (
        <div className="border-t border-border-seam bg-popover px-3 py-2">
          <RefreshWarning message={state.refreshError} />
        </div>
      )}
      <div className="flex min-h-9 items-center border-t border-border-seam bg-popover px-2">
        <span className="flex-1" />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={() =>
            navigate.openThreadPanel({
              actionId: WORKFLOW_PANEL_ACTION_ID,
              title: run.name,
              params: { runId: run.id },
            })
          }
        >
          Open in right panel
          <Icon name="ArrowRight" className="size-3" aria-hidden />
        </Button>
      </div>
    </section>
  );
}

function WorkflowRunPanel({ threadId, params }: PluginThreadPanelProps) {
  const runId = panelRunId(params);

  return (
    <div className="h-full min-h-0 flex-1 bg-border">
      {runId === undefined ? (
        <WorkflowRunPanelState>
          <EmptyOrError
            variant="panel"
            tone="error"
            title="Can’t open this workflow run"
          >
            This workflow panel has invalid run parameters.
          </EmptyOrError>
        </WorkflowRunPanelState>
      ) : (
        <WorkflowRunPanelLoaded threadId={threadId} runId={runId} />
      )}
    </div>
  );
}

function WorkerPanel({
  run,
  refresh,
}: {
  run: WorkerView;
  refresh: () => Promise<void>;
}) {
  const navigate = experimental_useAppNavigate();
  const rpc = useRpc<typeof workflowUiRpcContract>();
  const [runs, setRuns] = useState<WorkerView[]>([]);
  useEffect(() => {
    let active = true;
    void rpc
      .call("workflowWorkers", {
        threadId: run.originThreadId,
        machineId: run.machineId,
        runId: null,
      })
      .then(
        (items) => {
          if (active) setRuns(items);
        },
        () => {
          if (active) setRuns([]);
        },
      );

    return () => {
      active = false;
    };
  }, [rpc, run]);

  return (
    <WorkerHistoryPanel
      run={run}
      runs={runs}
      openWork={
        navigate.experimental_navigateToPath
          ? (key) =>
              navigate.experimental_navigateToPath?.(
                "/plugins/tasks/tasks/task/" + encodeURIComponent(key),
              )
          : undefined
      }
      select={(runId) =>
        navigate.openThreadPanel({
          actionId: WORKFLOW_PANEL_ACTION_ID,
          title: "Worker history",
          params: { runId },
        })
      }
      open={(threadId) =>
        navigate.toThread(threadId, { experimental_userInitiated: true })
      }
      act={async (command) => {
        try {
          return await rpc.call("workflowWorkerAction", command);
        } finally {
          await refresh();
        }
      }}
    />
  );
}

function WorkflowRunPanelLoaded({
  threadId,
  runId,
}: {
  threadId: string;
  runId: string | null;
}) {
  const navigate = experimental_useAppNavigate();
  const rpc = useRpc<typeof workflowUiRpcContract>();
  const { state, refresh } = useWorkflowRun(threadId, runId);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const run = state.status === "ready" ? state.run : null;

  const shared = useMemo(
    () => (run === null ? null : buildSharedWorkflowView(run)),
    [run],
  );

  if (state.status === "loading") {
    return (
      <WorkflowRunPanelState>
        <LoadingPreview />
      </WorkflowRunPanelState>
    );
  }

  if (state.status === "error") {
    return (
      <WorkflowRunPanelState>
        <EmptyOrError variant="panel" tone="error">
          {state.message}
        </EmptyOrError>
      </WorkflowRunPanelState>
    );
  }

  if (run === null || shared === null) {
    return (
      <WorkflowRunPanelState>
        <EmptyOrError variant="panel">
          Workflows started in this chat show their progress here.
        </EmptyOrError>
      </WorkflowRunPanelState>
    );
  }

  const pillState = runPillState(run.status);
  const duration = formatDuration(run.startedAt, run.finishedAt);
  const settledAgents = countSettledWorkflowAgents(shared.progress.agents);

  if (run.worker)
    return <WorkerPanel key={run.id} run={run.worker} refresh={refresh} />;

  const completedCalls = shared.progress.agents.filter(
    (agent) => agent.state === "done",
  ).length;

  const cachedCalls = shared.progress.agents.filter(
    (agent) => agent.cached,
  ).length;

  const stop = async () => {
    setStopping(true);
    setStopError(null);

    try {
      await rpc.call("workflowStopRun", { threadId, runId: run.id });
      await refresh();
    } catch (error) {
      setStopError(error instanceof Error ? error.message : String(error));
    } finally {
      setStopping(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-border">
      <div
        data-detail-scroll-area="workflow-panel"
        className="min-h-0 flex-1 overflow-y-auto p-4"
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-medium text-foreground">
              {run.name}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {run.description}
            </p>
          </div>
          {pillState === null ? null : <WorkflowStatusPill state={pillState} />}
        </div>
        <div className="mt-2 flex items-center gap-2 text-2xs tabular-nums text-subtle-foreground">
          <span>
            {shared.progress.agents.length > 0
              ? `${settledAgents}/${shared.progress.agents.length} agents · `
              : ""}
            {duration === null
              ? "Not started"
              : `${duration} ${isRunActive(run) ? "elapsed" : "total"}`}
          </span>
        </div>
        <WorkflowPhaseStrip
          progress={shared.progress}
          currentPhaseIndex={shared.currentPhaseIndex}
          settled={!isRunActive(run)}
          showLabels
          className="mt-3"
        />
        {stopError === null ? null : (
          <Notice tone="error" role="alert" className="mt-3">
            {stopError}
          </Notice>
        )}
        {state.refreshError === null ? null : (
          <div className="mt-3">
            <RefreshWarning message={state.refreshError} />
          </div>
        )}
        <div className="my-4 h-px bg-border-seam" />
        <h3 className="mb-2 text-xs font-medium text-muted-foreground">
          Phases
        </h3>
        <div className="-mx-2">
          <WorkflowProgress
            progress={shared.progress}
            settled={!isRunActive(run)}
            error={run.error}
            collapsiblePhases
            currentPhaseIndex={shared.currentPhaseIndex}
            terminalState={runTerminalState(run)}
            onAgentActivate={(agent) =>
              activateWorkflowAgent(agent, shared.callsById, (threadId) =>
                navigate.toThread(threadId, {
                  experimental_userInitiated: true,
                }),
              )
            }
          />
        </div>
        <div className="my-4 h-px bg-border-seam" />
        <h3 className="mb-2 text-xs font-medium text-muted-foreground">
          Run details
        </h3>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
          <dt className="text-subtle-foreground">Agent calls</dt>
          <dd className="text-right text-muted-foreground">
            {completedCalls} of {shared.progress.agents.length}
          </dd>
          <dt className="text-subtle-foreground">Cache hits</dt>
          <dd className="text-right text-muted-foreground">{cachedCalls}</dd>
          <dt className="text-subtle-foreground">Started</dt>
          <dd className="text-right text-muted-foreground">
            {run.startedAt === null
              ? "—"
              : new Date(run.startedAt).toLocaleTimeString()}
          </dd>
          <dt className="text-subtle-foreground">Result</dt>
          <dd className="text-right text-muted-foreground">
            {run.resultAvailable ? "Available" : "—"}
          </dd>
          <dt className="text-subtle-foreground">Run ID</dt>
          <dd
            className="truncate text-right font-mono text-muted-foreground"
            title={run.id}
          >
            {run.id.slice(-8)}
          </dd>
        </dl>
      </div>
      {isRunActive(run) ? (
        <div className="border-t border-border-seam p-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full text-destructive-text"
            disabled={stopping}
            onClick={() => void stop()}
          >
            {stopping ? "Stopping…" : "Stop workflow"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "workflow-status",
    scopes: ["thread"],
    banners: [
      { id: "active-runs", chrome: "bare", component: WorkflowStatusBanner },
    ],
  });
  app.slots.messageDirective({
    id: "workflow-preview",
    component: WorkflowPreviewDirective,
  });
  app.slots.threadPanelAction({
    id: WORKFLOW_PANEL_ACTION_ID,
    title: "Workflow run",
    icon: "Workflow",
    component: WorkflowRunPanel,
    layout: "flush",
  });
});

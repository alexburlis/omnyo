// New chat goals belong to the provider. Only saved plans and previously
// stored Pursue goals use the Inbox producer and judge lifecycle below.
// Loops remain Omnyo check waits and survive provider restarts.
import { defineRpcContract, type PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { planRpcContract, planRunsChannel } from "./plan-contract.ts";
import { createPlanService } from "./plans.ts";

const evaluationSchema = z.object({
  ownerThreadId: z.string(),
  goalCreatedAt: z.string(),
  goalRevision: z.number(),
  iteration: z.number(),
  judgeAttempt: z.number().int().min(1).max(2),
  judgeThreadId: z.string().nullable(),
  phase: z.enum(["spawning", "judging", "sending"]),
});

type Evaluation = z.infer<typeof evaluationSchema>;

type JudgeSpawnInput = Parameters<PluginApi["sdk"]["threads"]["spawn"]>[0];

const judgeWorkspaceSchema = z.object({
  environmentId: z.string(),
  turnRequestSequence: z.number().int().positive(),
  status: z.enum(["pending", "stale"]).default("pending"),
});

type JudgeWorkspace = z.infer<typeof judgeWorkspaceSchema>;

const goalSchema = z.object({
  threadId: z.string(),
  projectId: z.string(),
  objective: z.string(),
  iterations: z.number(),
  maxIterations: z.number(),
  status: z.enum(["active", "complete", "stopped"]),
  lastVerdict: z.string().nullable(),
  createdAt: z.string(),
  /** Bumped on every edit; a judge's verdict is discarded if it moved. */
  revision: z.number(),
  evaluation: evaluationSchema.optional(),
  /** Omnyo's producer record for this goal; null on an Omnyo without the Inbox API. */
  producerId: z.string().nullable().default(null),
});

type Goal = z.infer<typeof goalSchema>;

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

type GoalBase = {
  threadId: string;
  projectId: string;
  objective: string;
  iterations: number;
  maxIterations: number;
  lastVerdict: string | null;
  createdAt: string;
  revision: number;
  producerId: string | null;
};

type EvaluationMeta = {
  ownerThreadId: string;
  goalCreatedAt: string;
  goalRevision: number;
  iteration: number;
  judgeAttempt: 1 | 2;
};

type GoalWork =
  | { kind: "idle" }
  | { kind: "spawning-judge"; meta: EvaluationMeta }
  | { kind: "judging"; meta: EvaluationMeta; judgeThreadId: string }
  | { kind: "sending-continuation"; meta: EvaluationMeta; judgeThreadId: string | null };

type GoalDomainState =
  | { kind: "active"; base: GoalBase; work: GoalWork }
  | {
      kind: "stopping-at-limit";
      base: GoalBase;
      meta: EvaluationMeta;
      judgeThreadId: string | null;
    }
  | { kind: "stopped"; base: GoalBase };

type EvaluationBinding = {
  meta: EvaluationMeta;
  phase: Evaluation["phase"];
  judgeThreadId: string | null;
};

type GoalEvent =
  | { kind: "attach-producer"; producerId: string | null }
  | { kind: "begin-spawning-judge"; retry: boolean }
  | { kind: "judge-spawned"; judgeThreadId: string }
  | { kind: "begin-sending"; reason: string; atLimit: boolean }
  | { kind: "continuation-sent" }
  | { kind: "stop"; lastVerdict: string }
  | { kind: "edit"; objective: string; producerId: string | null }
  | { kind: "met" }
  | { kind: "clear" };

function uncertainDiagnostic(action: "judge creation" | "continuation delivery"): string {
  return `${action} outcome uncertain; automatic retry withheld`;
}

function isUncertainDiagnostic(lastVerdict: string | null): boolean {
  return (
    lastVerdict === uncertainDiagnostic("judge creation") ||
    lastVerdict === uncertainDiagnostic("continuation delivery")
  );
}

function decodeEvaluationMeta(evaluation: Evaluation): EvaluationMeta {
  return {
    ownerThreadId: evaluation.ownerThreadId,
    goalCreatedAt: evaluation.goalCreatedAt,
    goalRevision: evaluation.goalRevision,
    iteration: evaluation.iteration,
    judgeAttempt: evaluation.judgeAttempt === 2 ? 2 : 1,
  };
}

function decodeGoal(raw: Goal): GoalDomainState {
  const base: GoalBase = {
    threadId: raw.threadId,
    projectId: raw.projectId,
    objective: raw.objective,
    iterations: raw.iterations,
    maxIterations: raw.maxIterations,
    lastVerdict: raw.lastVerdict,
    createdAt: raw.createdAt,
    revision: raw.revision,
    producerId: raw.producerId ?? null,
  };

  if (raw.status === "complete") return { kind: "stopped", base };

  if (raw.status === "stopped") {
    if (
      raw.evaluation !== undefined &&
      raw.evaluation.phase === "sending" &&
      !isUncertainDiagnostic(raw.lastVerdict)
    ) {
      return {
        kind: "stopping-at-limit",
        base,
        meta: decodeEvaluationMeta(raw.evaluation),
        judgeThreadId: raw.evaluation.judgeThreadId,
      };
    }

    return { kind: "stopped", base };
  }

  if (raw.evaluation === undefined) {
    return { kind: "active", base, work: { kind: "idle" } };
  }

  const meta = decodeEvaluationMeta(raw.evaluation);

  switch (raw.evaluation.phase) {
    case "spawning":
      return { kind: "active", base, work: { kind: "spawning-judge", meta } };
    case "judging":
      return raw.evaluation.judgeThreadId === null
        ? { kind: "active", base, work: { kind: "idle" } }
        : {
            kind: "active",
            base,
            work: { kind: "judging", meta, judgeThreadId: raw.evaluation.judgeThreadId },
          };
    case "sending":
      return {
        kind: "active",
        base,
        work: {
          kind: "sending-continuation",
          meta,
          judgeThreadId: raw.evaluation.judgeThreadId,
        },
      };
    default:
      return assertNever(raw.evaluation.phase);
  }
}

function encodeEvaluation(
  meta: EvaluationMeta,
  judgeThreadId: string | null,
  phase: Evaluation["phase"],
): Evaluation {
  return {
    ownerThreadId: meta.ownerThreadId,
    goalCreatedAt: meta.goalCreatedAt,
    goalRevision: meta.goalRevision,
    iteration: meta.iteration,
    judgeAttempt: meta.judgeAttempt,
    judgeThreadId,
    phase,
  };
}

function encodeGoal(state: GoalDomainState): Goal {
  switch (state.kind) {
    case "stopped":
      return {
        ...state.base,
        status: "stopped",
      };
    case "stopping-at-limit":
      return {
        ...state.base,
        status: "stopped",
        evaluation: encodeEvaluation(state.meta, state.judgeThreadId, "sending"),
      };
    case "active":
      switch (state.work.kind) {
        case "idle":
          return {
            ...state.base,
            status: "active",
          };
        case "spawning-judge":
          return {
            ...state.base,
            status: "active",
            evaluation: encodeEvaluation(state.work.meta, null, "spawning"),
          };
        case "judging":
          return {
            ...state.base,
            status: "active",
            evaluation: encodeEvaluation(state.work.meta, state.work.judgeThreadId, "judging"),
          };
        case "sending-continuation":
          return {
            ...state.base,
            status: "active",
            evaluation: encodeEvaluation(state.work.meta, state.work.judgeThreadId, "sending"),
          };
        default:
          return assertNever(state.work);
      }

    default:
      return assertNever(state);
  }
}

function transitionGoal(state: GoalDomainState, event: GoalEvent): GoalDomainState | null {
  switch (event.kind) {
    case "met":
    case "clear":
      return null;
    case "edit":
      return {
        kind: "active",
        base: {
          ...state.base,
          objective: event.objective,
          iterations: 0,
          lastVerdict: null,
          revision: state.base.revision + 1,
          producerId: event.producerId,
        },
        work: { kind: "idle" },
      };
    case "attach-producer":
      if (state.kind !== "active") return state;

      return {
        kind: "active",
        base: { ...state.base, producerId: event.producerId },
        work: state.work,
      };
    case "begin-spawning-judge":
      if (state.kind !== "active") return state;

      return {
        kind: "active",
        base: state.base,
        work: {
          kind: "spawning-judge",
          meta: {
            ownerThreadId: state.base.threadId,
            goalCreatedAt: state.base.createdAt,
            goalRevision: state.base.revision,
            iteration: state.base.iterations,
            judgeAttempt: event.retry ? 2 : 1,
          },
        },
      };
    case "judge-spawned":
      if (state.kind !== "active" || state.work.kind !== "spawning-judge") return state;

      return {
        kind: "active",
        base: state.base,
        work: {
          kind: "judging",
          meta: state.work.meta,
          judgeThreadId: event.judgeThreadId,
        },
      };
    case "begin-sending": {
      if (state.kind !== "active" || state.work.kind !== "judging") return state;
      const iterations = state.base.iterations + 1;

      const nextBase: GoalBase = {
        ...state.base,
        iterations,
        lastVerdict: event.atLimit
          ? `iteration limit (${state.base.maxIterations}) reached: ${event.reason}`
          : event.reason,
      };

      if (event.atLimit) {
        return {
          kind: "stopping-at-limit",
          base: nextBase,
          meta: state.work.meta,
          judgeThreadId: state.work.judgeThreadId,
        };
      }

      return {
        kind: "active",
        base: nextBase,
        work: {
          kind: "sending-continuation",
          meta: state.work.meta,
          judgeThreadId: state.work.judgeThreadId,
        },
      };
    }

    case "continuation-sent":
      switch (state.kind) {
        case "active":
          if (state.work.kind !== "sending-continuation") return state;

          return { kind: "active", base: state.base, work: { kind: "idle" } };
        case "stopping-at-limit":
          return { kind: "stopped", base: state.base };
        case "stopped":
          return state;
        default:
          return assertNever(state);
      }

    case "stop":
      switch (state.kind) {
        case "active":
        case "stopping-at-limit":
          return {
            kind: "stopped",
            base: { ...state.base, lastVerdict: event.lastVerdict },
          };
        case "stopped":
          return state;
        default:
          return assertNever(state);
      }

    default:
      return assertNever(event);
  }
}

function goalBinding(goal: GoalDomainState): EvaluationBinding | undefined {
  switch (goal.kind) {
    case "stopped":
      return undefined;
    case "stopping-at-limit":
      return { meta: goal.meta, phase: "sending", judgeThreadId: goal.judgeThreadId };
    case "active":
      switch (goal.work.kind) {
        case "idle":
          return undefined;
        case "spawning-judge":
          return { meta: goal.work.meta, phase: "spawning", judgeThreadId: null };
        case "judging":
          return {
            meta: goal.work.meta,
            phase: "judging",
            judgeThreadId: goal.work.judgeThreadId,
          };
        case "sending-continuation":
          return {
            meta: goal.work.meta,
            phase: "sending",
            judgeThreadId: goal.work.judgeThreadId,
          };
        default:
          return assertNever(goal.work);
      }

    default:
      return assertNever(goal);
  }
}

function sameBinding(
  left: EvaluationBinding | undefined,
  right: EvaluationBinding | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;

  return (
    left.meta.ownerThreadId === right.meta.ownerThreadId &&
    left.meta.goalCreatedAt === right.meta.goalCreatedAt &&
    left.meta.goalRevision === right.meta.goalRevision &&
    left.meta.iteration === right.meta.iteration &&
    left.meta.judgeAttempt === right.meta.judgeAttempt &&
    left.judgeThreadId === right.judgeThreadId &&
    left.phase === right.phase
  );
}

/** A loop as stored: its settings and the Omnyo check wait that carries it. */
type Loop = {
  threadId: string;
  prompt: string;
  intervalMs: number;
  /** Checks finished in earlier waits; the current wait adds its own. */
  iterations: number;
  maxIterations: number | null;
  createdAt: string;
  waitId: string;
};

/** Before loops became Omnyo waits they carried their own timer. */
type LegacyLoop = Omit<Loop, "waitId"> & { waitId?: string; nextAtMs?: number };

const loopSchema = z.object({
  threadId: z.string(),
  prompt: z.string(),
  intervalMs: z.number(),
  /** When Omnyo checks next; null while a check is running. */
  nextAtMs: z.number().nullable(),
  iterations: z.number(),
  maxIterations: z.number().nullable(),
  createdAt: z.string(),
});

type LoopView = z.infer<typeof loopSchema>;

type InboxApi = PluginApi["sdk"]["experimental_inbox"];

type GoalVerdict = Parameters<InboxApi["settleProducer"]>[0]["verdict"];

type LoopWorkSignals = Extract<
  Parameters<PluginApi["sdk"]["threads"]["experimental_publishWork"]>[0]["contribution"],
  { kind: "signals" }
>["signals"];

const threadStateSchema = z.object({
  goal: goalSchema.nullable(),
  loop: loopSchema.nullable(),
});

/** Frontend ↔ backend contract for the thread-header control. */
export const rpcContract = defineRpcContract({
  pursue_state: {
    input: z.object({ threadId: z.string() }),
    output: threadStateSchema,
  },
  pursue_goals: {
    input: z.object({ threadIds: z.array(z.string()).max(200) }),
    output: z.object({ goals: z.record(z.string(), goalSchema) }),
  },
  pursue_edit_goal: {
    input: z.object({
      threadId: z.string(),
      objective: z.string().trim().min(1).max(2000),
    }),
    output: threadStateSchema,
  },
  pursue_clear_goal: {
    input: z.object({ threadId: z.string() }),
    output: threadStateSchema,
  },
  pursue_edit_loop: {
    input: z.object({
      threadId: z.string(),
      prompt: z.string().trim().min(1).max(2000),
    }),
    output: threadStateSchema,
  },
  pursue_clear_loop: {
    input: z.object({ threadId: z.string() }),
    output: threadStateSchema,
  },
});

/** Realtime channel the header control refetches on. */
const PURSUE_CHANGED = "pursue-changed";

const GOALS_KEY = "goals";

const LOOPS_KEY = "loops";

const JUDGES_KEY = "judge-thread-ids";

const ARCHIVED_JUDGES_KEY = "archived-judge-thread-ids";

const JUDGE_WORKSPACES_KEY = "judge-workspace-releases";

const DEFAULT_MAX_ITERATIONS = 12;

const JUDGE_TIMEOUT_MS = 240_000;

const JUDGE_POLL_MS = 2_000;

const MIN_INTERVAL_MS = 30_000;

const LOOP_WAIT_KEY = "pursue-loop";

/** Omnyo caps an agent's wait at 30 days after the owner last touched the chat. */
const LOOP_WAIT_MS = 30 * 86_400_000;

const WAIT_FOR_MAX = 60;

const CHECK_WHAT_MAX = 500;

const PRODUCER_LABEL_MAX = 120;

const VERDICT_SUMMARY_MAX = 500;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** `5m` / `30s` / `2h` / `1d` → milliseconds. Returns null on anything else. */
function parseInterval(raw: string): number | null {
  const match = /^(\d+)(s|m|h|d)$/.exec(raw.trim());

  if (match === null) return null;
  const amount = Number(match[1]);

  if (!Number.isFinite(amount) || amount <= 0) return null;

  switch (match[2]) {
    case "s":
      return amount * 1_000;
    case "m":
      return amount * 60_000;
    case "h":
      return amount * 3_600_000;
    case "d":
      return amount * 86_400_000;
    default:
      return null;
  }
}

function formatMs(ms: number): string {
  if (ms >= 86_400_000) return `${Math.round(ms / 86_400_000)}d`;

  if (ms >= 3_600_000) return `${Math.round(ms / 3_600_000)}h`;

  if (ms >= 60_000) return `${Math.round(ms / 60_000)}m`;

  return `${Math.round(ms / 1_000)}s`;
}

/**
 * What a judge answered.
 *
 * `unreadable` is deliberately not a third flavour of "unmet": a judge that
 * cannot say MET or UNMET has told us nothing about the workspace, and nudging
 * the worker on that basis is how a met goal keeps running.
 */
type Verdict =
  | { kind: "met" }
  | { kind: "unmet"; reason: string }
  | { kind: "unreadable" }
  | { kind: "inconclusive" };

const VERDICT_PREFIX = /^(?:final\s+answer|verdict|answer|result)\s*[:-]\s*/i;

/** Strip the markdown and punctuation a model wraps its one line in. */
function cleanVerdictLine(line: string): string {
  return line
    .replace(/^[\s>*_`#-]+/, "")
    .replace(/[\s*_`]+$/, "")
    .trim();
}

/**
 * Read MET / UNMET out of a judge's answer.
 *
 * Judges are told to answer in one line and mostly do, but they also bold it,
 * fence it, prefix it with "Verdict:" or add a sign-off after it. Reading only
 * the literal last line turns every one of those into "unparseable", which
 * used to mean "unmet" — so an achieved goal kept nudging the worker until it
 * ran out of iterations. Scan the last few lines instead, and accept MET only
 * when the line says nothing but MET, so a sentence like "Met the objective?
 * No." cannot end a goal early.
 */
function parseVerdict(raw: string): Verdict {
  const lines = raw
    .split("\n")
    .map(cleanVerdictLine)
    .filter((line) => line !== "" && !/^`{3,}/.test(line));

  for (const candidate of lines.slice(-4).reverse()) {
    const line = candidate.replace(VERDICT_PREFIX, "");

    if (/^met\b[\s.!]*$/i.test(line)) return { kind: "met" };
    const unmet = /^unmet\b[\s:-]*(.*)$/i.exec(line);

    if (unmet !== null) {
      const reason = (unmet[1] ?? "").replace(/^[\s:*_`-]+/, "").trim();

      return { kind: "unmet", reason: reason === "" ? "no reason given" : reason };
    }
  }

  return { kind: "unreadable" };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();

      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export default async function plugin(api: PluginApi) {
  api.agents.configure(({ thread, provider }) => ({
    tools: [],
    skills: ["pursue"],
    instructions:
      thread.experimental_visibility === "visible"
        ? [
            "For an explicit request to create a goal, use only this chat's native goal feature. Check omnyo pursue status and reuse a matching goal. Never start a second judge or substitute a loop.",
            provider.id === "codex"
              ? "Use Codex get_goal and create_goal. Report if native goal tools are unavailable."
              : provider.id === "claude-code"
                ? "Use Claude Code ProposeGoal if available, otherwise use omnyo pursue goal with the objective to send native /goal."
                : "This provider has no native goal integration in Omnyo. Tell the user if asked.",
            "A sent request is not confirmation. Report the provider state or the exact blocker.",
          ].join(" ")
        : undefined,
  }));

  const existingGoalMessage =
    "This chat has a Pursue goal. Clear or dismiss it before starting a native goal.";

  api.experimental_hooks.on("message.dispatch", async ({ thread, input }) => {
    if (
      /^(?:\/goal(?:\s|$)|create a goal(?:\s*:|\s+to\s))/iu.test(input.text.trimStart()) &&
      (await readGoals())[thread.id] !== undefined
    ) {
      return { action: "reject", message: existingGoalMessage };
    }

    return { action: "proceed" };
  });

  api.log.info("pursue loaded");
  const lifetime = new AbortController();
  let goalMutation: Promise<void> = Promise.resolve();
  let workspaceRelease: Promise<void> = Promise.resolve();

  api.onDispose(async () => {
    lifetime.abort();
    await goalMutation;
    await workspaceRelease;
  });

  const settings = api.settings.define({
    maxIterations: {
      type: "number",
      label: "Maximum checks for saved plans and existing Pursue goals",
      default: DEFAULT_MAX_ITERATIONS,
    },
    judgeModel: {
      type: "string",
      label: "Judge model for saved plans and existing Pursue goals (blank = project default)",
      default: "",
    },
  });

  const { maxIterations: configuredMax, judgeModel } = await settings.get();

  const parsedMax = z.number().positive().safeParse(configuredMax);
  const defaultMax = parsedMax.success ? Math.floor(parsedMax.data) : DEFAULT_MAX_ITERATIONS;

  const plans = createPlanService(api, async (threadId, projectId, objective) => {
    await mutateGoal(threadId, async (current) =>
      current !== undefined
        ? null
        : {
            kind: "active",
            base: {
              threadId,
              projectId,
              objective,
              iterations: 0,
              maxIterations: defaultMax,
              lastVerdict: null,
              createdAt: new Date().toISOString(),
              revision: 0,
              producerId: await startGoalProducer(threadId, objective),
            },
            work: { kind: "idle" },
          },
    );
  });

  // Tell the source chat's run bar when one of its plan runs changes state.
  const relayPlanRun = ({
    thread,
  }: {
    thread: { parentThreadId: string | null; originPluginId: string | null };
  }) => {
    if (thread.originPluginId === "pursue" && thread.parentThreadId !== null)
      api.realtime.publish(planRunsChannel, { sourceThreadId: thread.parentThreadId });
  };

  for (const event of [
    "thread.created",
    "thread.active",
    "thread.idle",
    "thread.failed",
    "thread.archived",
    "thread.unarchived",
    "thread.deleted",
  ] as const)
    api.events.on(event, relayPlanRun);

  api.rpc.register(planRpcContract, {
    pursue_plan_runs: plans.runs,
    pursue_plan_preview: plans.preview,
    pursue_plan_prepare: plans.prepare,
    pursue_plan_execute: plans.execute,
    pursue_plan_defaults: plans.defaults,
    pursue_plan_save_defaults: plans.saveDefaults,
  });

  // ---------------------------------------------------------------- storage

  async function readGoals(): Promise<Record<string, GoalDomainState>> {
    await goalMutation;
    const raw = (await api.storage.kv.get<Record<string, Goal>>(GOALS_KEY)) ?? {};

    return Object.fromEntries(Object.entries(raw).map(([id, goal]) => [id, decodeGoal(goal)]));
  }

  function withGoalMutation<T>(work: () => Promise<T>): Promise<T> {
    const mutation = goalMutation.then(work);
    goalMutation = mutation.then(
      () => undefined,
      () => undefined,
    );

    return mutation;
  }

  function mutateGoal(
    threadId: string,
    change: (
      current: GoalDomainState | undefined,
    ) => GoalDomainState | undefined | null | Promise<GoalDomainState | undefined | null>,
  ): Promise<boolean> {
    return withGoalMutation(async () => {
      if (lifetime.signal.aborted) return false;
      const goals = (await api.storage.kv.get<Record<string, Goal>>(GOALS_KEY)) ?? {};

      if (lifetime.signal.aborted) return false;
      const stored = goals[threadId];
      const current = stored === undefined ? undefined : decodeGoal(stored);
      const next = await change(current);

      if (next === null) return false;

      if (next === undefined) delete goals[threadId];
      else goals[threadId] = encodeGoal(next);
      await api.storage.kv.set(GOALS_KEY, goals);

      if (!lifetime.signal.aborted) api.realtime.publish(PURSUE_CHANGED, { threadId });

      return true;
    }).then(async (changed) => {
      await releaseJudgeWorkspaces();

      return changed;
    });
  }

  function sameGoal(current: GoalDomainState | undefined, expected: GoalDomainState): boolean {
    return (
      current !== undefined &&
      current.kind === expected.kind &&
      current.base.threadId === expected.base.threadId &&
      current.base.createdAt === expected.base.createdAt &&
      current.base.revision === expected.base.revision &&
      current.base.iterations === expected.base.iterations &&
      current.base.objective === expected.base.objective &&
      current.base.maxIterations === expected.base.maxIterations &&
      sameBinding(goalBinding(current), goalBinding(expected))
    );
  }

  function writeGoal(goal: GoalDomainState, expected?: GoalDomainState): Promise<boolean> {
    return mutateGoal(goal.base.threadId, (current) =>
      expected !== undefined && !sameGoal(current, expected) ? null : goal,
    );
  }

  function removeGoal(threadId: string, expected?: GoalDomainState): Promise<boolean> {
    return mutateGoal(threadId, (current) =>
      current === undefined || (expected !== undefined && !sameGoal(current, expected))
        ? null
        : undefined,
    );
  }

  const inbox = api.sdk.experimental_inbox;

  // Loop changes read and write one shared map, so they run one at a time.
  let loopMutation: Promise<unknown> = Promise.resolve();

  function withLoops<T>(work: () => Promise<T>): Promise<T> {
    const run = loopMutation.then(work);
    loopMutation = run.then(
      () => undefined,
      () => undefined,
    );

    return run;
  }

  async function readLoops(): Promise<Record<string, LegacyLoop>> {
    return (await api.storage.kv.get<Record<string, LegacyLoop>>(LOOPS_KEY)) ?? {};
  }

  async function writeLoop(loop: Loop): Promise<void> {
    const loops = await readLoops();
    loops[loop.threadId] = loop;
    await api.storage.kv.set(LOOPS_KEY, loops);
    api.realtime.publish(PURSUE_CHANGED, { threadId: loop.threadId });
    await publishLoopWork(loop.threadId, true);
  }

  async function removeLoop(threadId: string, { publish = true } = {}): Promise<boolean> {
    const loops = await readLoops();

    if (loops[threadId] === undefined) return false;
    delete loops[threadId];
    await api.storage.kv.set(LOOPS_KEY, loops);
    api.realtime.publish(PURSUE_CHANGED, { threadId });

    if (publish) await publishLoopWork(threadId, false);

    return true;
  }

  // ------------------------------------------------------------ work status

  const threads = api.sdk.threads;

  // Omnyo's shared work status drives the sidebar, the Glance card and Tidy's
  // archive readiness, and it counts only owners that report themselves. A
  // silent loop left its chat reading "Open · Next owner unconfirmed" and
  // eligible for archiving while the loop still owned the next step.
  async function publishLoopWork(threadId: string, live: boolean): Promise<void> {
    const signals: LoopWorkSignals = {
      complete: true,
      validUntil: null,
      activity: [],
      waits: live
        ? [
            {
              id: `pursue-loop:${threadId}`,
              reason: "This chat's loop checks in again by itself.",
              actor: { kind: "agent", id: threadId, label: "This chat's loop" },
            },
          ]
        : [],
      failures: [],
      postponement: null,
    };

    try {
      await threads.experimental_publishWork({
        threadId,
        pluginId: "pursue",
        contribution: { kind: "signals", signals },
      });
    } catch (error) {
      api.log.warn(`loop work status not published for ${threadId}: ${String(error)}`);
    }
  }

  // A judge thread goes idle like any other thread. Without this list its own
  // idle event would be treated as a worker turn and judged recursively.
  async function rememberJudge(threadId: string): Promise<void> {
    const ids = (await api.storage.kv.get<string[]>(JUDGES_KEY)) ?? [];
    await api.storage.kv.set(JUDGES_KEY, [...ids, threadId].slice(-200));
  }

  async function isJudge(threadId: string): Promise<boolean> {
    const ids = (await api.storage.kv.get<string[]>(JUDGES_KEY)) ?? [];

    return ids.includes(threadId);
  }

  const spawningJudges = new Set<string>();

  function isAlreadyGoneOrArchivedMessage(raw: string): boolean {
    const text = raw.toLowerCase();

    return (
      text.includes("404") ||
      text.includes("not found") ||
      text.includes("already archived") ||
      text.includes("deleted")
    );
  }

  async function archiveFinishedJudges(): Promise<void> {
    if (lifetime.signal.aborted) return;

    const candidates = await withGoalMutation<string[]>(async () => {
      if (lifetime.signal.aborted) return [];

      const goals = (await api.storage.kv.get<Record<string, Goal>>(GOALS_KEY)) ?? {};

      const workspaces =
        (await api.storage.kv.get<Record<string, JudgeWorkspace>>(JUDGE_WORKSPACES_KEY)) ?? {};

      const judges = (await api.storage.kv.get<string[]>(JUDGES_KEY)) ?? [];

      const archived = new Set(
        (await api.storage.kv.get<string[]>(ARCHIVED_JUDGES_KEY)) ?? [],
      );

      const needed = new Set<string>(spawningJudges);

      for (const goal of Object.values(goals)) {
        const binding = goalBinding(decodeGoal(goal));

        if (binding?.phase === "judging" && binding.judgeThreadId !== null) {
          needed.add(binding.judgeThreadId);
        }
      }

      const uniqueCandidates = new Set<string>();

      for (const threadId of judges) {
        if (needed.has(threadId) || archived.has(threadId)) continue;
        const workspace = workspaces[threadId];

        if (workspace !== undefined && workspace.status !== "stale") continue;
        uniqueCandidates.add(threadId);
      }

      return [...uniqueCandidates];
    });

    for (const threadId of candidates) {
      if (lifetime.signal.aborted) return;

      try {
        await api.sdk.threads.archive({ threadId });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        if (!isAlreadyGoneOrArchivedMessage(message)) {
          api.log.warn(`judge thread archival deferred for ${threadId}: ${message}`);
          continue;
        }
      }

      await withGoalMutation(async () => {
        if (lifetime.signal.aborted) return;

        const archived = (await api.storage.kv.get<string[]>(ARCHIVED_JUDGES_KEY)) ?? [];

        if (archived.includes(threadId)) return;
        await api.storage.kv.set(ARCHIVED_JUDGES_KEY, [...archived, threadId].slice(-200));
      });
    }
  }

  async function rememberJudgeWorkspace(
    threadId: string,
    environmentId: string | null,
    turnRequestSequence: number | null | undefined,
  ): Promise<void> {
    const parsed = judgeWorkspaceSchema.safeParse({ environmentId, turnRequestSequence });

    if (!parsed.success) return;
    await withGoalMutation(async () => {
      if (lifetime.signal.aborted) return;

      const workspaces =
        (await api.storage.kv.get<Record<string, JudgeWorkspace>>(JUDGE_WORKSPACES_KEY)) ?? {};

      // The first observed turn is the only authority to release this judge's
      // workspace. A later turn must never upgrade a stale cleanup request.
      if (workspaces[threadId] !== undefined) return;
      workspaces[threadId] = parsed.data;
      await api.storage.kv.set(JUDGE_WORKSPACES_KEY, workspaces);
    });
  }

  function releaseJudgeWorkspaces(): Promise<void> {
    const run = workspaceRelease.then(async () => {
      if (lifetime.signal.aborted) return;

      const { needed, workspaces } = await withGoalMutation(async () => {
        const goals = (await api.storage.kv.get<Record<string, Goal>>(GOALS_KEY)) ?? {};

        const workspaces =
          (await api.storage.kv.get<Record<string, JudgeWorkspace>>(JUDGE_WORKSPACES_KEY)) ?? {};

        const needed = new Set(
          Object.values(goals).flatMap((goal) => {
            const binding = goalBinding(decodeGoal(goal));

            return binding?.phase === "judging" && binding.judgeThreadId !== null
              ? [binding.judgeThreadId]
              : [];
          }),
        );

        return { needed, workspaces };
      });

      for (const [threadId, workspace] of Object.entries(workspaces)) {
        if (lifetime.signal.aborted) return;

        if (needed.has(threadId) || workspace.status === "stale") continue;

        try {
          const result = await api.sdk.threads.experimental_releaseWorkspace({
            threadId,
            environmentId: workspace.environmentId,
            turnRequestSequence: workspace.turnRequestSequence,
          });

          if (lifetime.signal.aborted) continue;

          switch (result) {
            case "busy":
              continue;
            case "released":
            case "already-released":
            case "stale":
              break;
            default:
              api.log.warn(`judge workspace release deferred for ${threadId}: unknown result`);
              continue;
          }

          await withGoalMutation(async () => {
            if (lifetime.signal.aborted) return;

            const current =
              (await api.storage.kv.get<Record<string, JudgeWorkspace>>(JUDGE_WORKSPACES_KEY)) ?? {};

            if (result === "stale") {
              current[threadId] = { ...workspace, status: "stale" };
              api.log.warn(`judge workspace release held for ${threadId}: its binding changed`);
            } else delete current[threadId];
            await api.storage.kv.set(JUDGE_WORKSPACES_KEY, current);
          });
        } catch (error) {
          api.log.warn(`judge workspace release deferred for ${threadId}: ${String(error)}`);
        }
      }

      await archiveFinishedJudges();
    });

    workspaceRelease = run.catch((error) => {
      api.log.warn(`judge workspace release deferred: ${String(error)}`);
    });

    return workspaceRelease;
  }

  // --------------------------------------------------------------- producer

  // Omnyo holds each iteration's result for the judge's verdict, so a goal that
  // keeps working stays in Running instead of raising a card per turn.
  async function startGoalProducer(threadId: string, objective: string): Promise<string | null> {
    const { producer } = await inbox.startProducer({
      threadId,
      kind: "goal",
      label: clip(`Pursuing: ${objective}`, PRODUCER_LABEL_MAX),
    });

    return producer.id;
  }

  // A verdict Omnyo fails to record leaves the held result to surface on its own
  // after 15 minutes, so the error is logged rather than retried.
  async function settleGoal(
    goal: GoalBase,
    verdict: GoalVerdict,
    summary: string,
  ): Promise<"active" | "ended" | null> {
    const producerId = goal.producerId;

    if (producerId === null) return null;

    try {
      const { producer } = await inbox.settleProducer({
        threadId: goal.threadId,
        producerId,
        verdict,
        summary: clip(summary, VERDICT_SUMMARY_MAX),
      });

      return producer.status;
    } catch (error) {
      api.log.error(`goal verdict ${verdict} not recorded on ${goal.threadId}: ${String(error)}`);

      return null;
    }
  }

  // ------------------------------------------------------------------ judge

  function judgePrompt(goal: GoalBase, lastAssistantText: string | null): string {
    return [
      "You are judging whether another agent has met an objective. You are read-only:",
      "inspect the workspace if it helps, but change nothing and create nothing.",
      "",
      `OBJECTIVE: ${goal.objective}`,
      "",
      "The worker agent just finished a turn. Its closing message was:",
      "---",
      lastAssistantText ?? "(the worker produced no closing message)",
      "---",
      "",
      "Decide whether the OBJECTIVE is now fully met. Judge the actual state of the",
      "workspace, not the worker's claims about it — verify anything checkable.",
      "",
      "Reply with exactly one line and nothing else:",
      "  MET",
      "or",
      "  UNMET: <one sentence naming what is still missing>",
    ].join("\n");
  }

  async function boundGoal(binding: EvaluationBinding): Promise<GoalDomainState | undefined> {
    if (lifetime.signal.aborted) return undefined;
    const goal = (await readGoals())[binding.meta.ownerThreadId];

    if (lifetime.signal.aborted) return undefined;
    const iterations = binding.meta.iteration + (binding.phase === "sending" ? 1 : 0);

    if (
      goal === undefined ||
      goal.base.threadId !== binding.meta.ownerThreadId ||
      goal.base.createdAt !== binding.meta.goalCreatedAt ||
      goal.base.revision !== binding.meta.goalRevision ||
      goal.base.iterations !== iterations ||
      !sameBinding(goalBinding(goal), binding)
    )
      return undefined;

    return goal;
  }

  async function applicableGoal(
    binding: EvaluationBinding,
  ): Promise<Extract<GoalDomainState, { kind: "active" }> | undefined> {
    const goal = await boundGoal(binding);

    if (goal?.kind !== "active") return undefined;
    const owner = await api.sdk.threads.get({ threadId: goal.base.threadId });

    if (lifetime.signal.aborted || owner.status !== "idle") return undefined;
    const current = await boundGoal(binding);

    return current?.kind === "active" ? current : undefined;
  }

  async function stopUncertain(binding: EvaluationBinding): Promise<void> {
    const goal = await boundGoal(binding);

    if (goal === undefined || goal.kind === "stopped") return;
    const action = binding.phase === "spawning" ? "judge creation" : "continuation delivery";
    const diagnostic = uncertainDiagnostic(action);
    const stopped = transitionGoal(goal, { kind: "stop", lastVerdict: diagnostic });

    if (stopped !== null && (await writeGoal(stopped, goal))) {
      await settleGoal(goal.base, "failed", `Goal stopped: ${diagnostic}`);
    }

    api.log.error(`${action} outcome uncertain on ${goal.base.threadId}; not repeated`);
  }

  async function runJudge(
    goal: Extract<GoalDomainState, { kind: "active" }>,
    lastAssistantText: string | null,
    retry = false,
  ): Promise<{ binding: EvaluationBinding; judgeAttempt: 1 | 2; verdict: Verdict | null } | undefined> {
    let activeGoal = goal;

    if (activeGoal.work.kind === "idle" || retry) {
      const worker = await api.sdk.threads.get({ threadId: activeGoal.base.threadId });

      if (lifetime.signal.aborted || worker.status !== "idle") return undefined;
      const current = (await readGoals())[activeGoal.base.threadId];

      if (current === undefined || current.kind !== "active" || !sameGoal(current, activeGoal)) {
        return undefined;
      }

      if (worker.environmentId === null) {
        const stopped = transitionGoal(current, {
          kind: "stop",
          lastVerdict: "judge unavailable: no environment",
        });

        if (stopped !== null && (await writeGoal(stopped, current))) {
          await settleGoal(current.base, "failed", "Goal stopped: judge unavailable: no environment");
        }

        return undefined;
      }

      const spawning = transitionGoal(current, { kind: "begin-spawning-judge", retry });

      if (
        spawning === null ||
        spawning.kind !== "active" ||
        spawning.work.kind !== "spawning-judge"
      ) {
        return undefined;
      }

      if (!(await writeGoal(spawning, current))) return undefined;

      const spawningBinding = goalBinding(spawning);

      if (spawningBinding === undefined) return undefined;

      try {
        const input: JudgeSpawnInput = {
          projectId: current.base.projectId,
          environment: { type: "reuse", environmentId: worker.environmentId },
          prompt: judgePrompt(current.base, lastAssistantText),
          visibility: "hidden",
          title: `pursue judge: ${current.base.objective.slice(0, 40)}`,
        };

        if (judgeModel !== "") input.model = judgeModel;
        const judge = await api.sdk.threads.spawn(input);

        if (lifetime.signal.aborted) return undefined;
        spawningJudges.add(judge.id);

        try {
          await rememberJudge(judge.id);
          const bound = await boundGoal(spawningBinding);

          if (bound === undefined || bound.kind !== "active") return undefined;
          const judging = transitionGoal(bound, { kind: "judge-spawned", judgeThreadId: judge.id });

          if (judging === null || judging.kind !== "active" || judging.work.kind !== "judging") {
            return undefined;
          }

          if (!(await writeGoal(judging, bound))) return undefined;
          activeGoal = judging;
        } finally {
          spawningJudges.delete(judge.id);
        }
      } catch (error) {
        if (lifetime.signal.aborted) return undefined;
        api.log.error(`judge creation failed on ${current.base.threadId}: ${String(error)}`);
        await stopUncertain(spawningBinding);

        return undefined;
      }
    }

    if (activeGoal.work.kind !== "judging") return undefined;
    const binding = goalBinding(activeGoal);

    if (binding === undefined) return undefined;
    const { judgeThreadId } = activeGoal.work;
    const { judgeAttempt } = activeGoal.work.meta;

    try {
      const deadline = Date.now() + JUDGE_TIMEOUT_MS;

      while (!lifetime.signal.aborted && Date.now() < deadline) {
        const judge = await api.sdk.threads.get({ threadId: judgeThreadId });

        if (lifetime.signal.aborted) return undefined;

        if (judge.status === "error") return { binding, judgeAttempt, verdict: null };

        if (judge.status === "idle") {
          const result = await api.sdk.threads.output({
            threadId: judge.id,
            experimental_includeTurnRequestSequence: true,
          });

          const output = result.output ?? "";

          if (lifetime.signal.aborted) return undefined;

          if (output.trim() !== "") {
            if (result.turnRequestSequence === null) {
              return { binding, judgeAttempt, verdict: { kind: "inconclusive" } };
            }

            try {
              await rememberJudgeWorkspace(judge.id, judge.environmentId, result.turnRequestSequence);
            } catch (error) {
              api.log.error(`judge workspace binding not saved for ${judge.id}: ${String(error)}`);

              return undefined;
            }

            return { binding, judgeAttempt, verdict: parseVerdict(output) };
          }
        }

        await sleep(JUDGE_POLL_MS, lifetime.signal);
      }

      return lifetime.signal.aborted ? undefined : { binding, judgeAttempt, verdict: null };
    } catch (error) {
      if (lifetime.signal.aborted) return undefined;
      api.log.error(`judge read failed on ${activeGoal.base.threadId}: ${String(error)}`);

      return { binding, judgeAttempt, verdict: null };
    }
  }

  const evaluating = new Set<string>();

  async function evaluateGoal(
    goal: Extract<GoalDomainState, { kind: "active" }>,
    lastAssistantText: string | null,
  ): Promise<void> {
    let result = await runJudge(goal, lastAssistantText);

    if (result === undefined) return;

    if (result.verdict?.kind === "unreadable" && result.judgeAttempt === 1) {
      const current = await applicableGoal(result.binding);

      if (current === undefined) return;
      result = await runJudge(current, lastAssistantText, true);

      if (result === undefined) return;
    }

    const current = await applicableGoal(result.binding);

    if (current === undefined) return;
    const { verdict } = result;

    if (verdict === null || verdict.kind === "unreadable" || verdict.kind === "inconclusive") {
      let lastVerdict = "judge unavailable";

      if (verdict?.kind === "unreadable") lastVerdict = "judge returned no clear verdict twice";

      if (verdict?.kind === "inconclusive")
        lastVerdict = "judge result is inconclusive: original turn cannot be verified";

      const stopped = transitionGoal(current, { kind: "stop", lastVerdict });

      if (stopped !== null && (await writeGoal(stopped, current))) {
        await settleGoal(current.base, "failed", `Goal stopped: ${lastVerdict}`);
      }

      return;
    }

    if (verdict.kind === "met") {
      if (await removeGoal(current.base.threadId, current)) {
        api.log.info(`goal met on ${current.base.threadId}, cleared`);
        await settleGoal(current.base, "met", `Goal met: ${current.base.objective}`);
      }

      return;
    }

    const iterations = current.base.iterations + 1;
    const atLimit = iterations >= current.base.maxIterations;

    const ruled = await settleGoal(
      current.base,
      atLimit ? "limit" : "unmet",
      atLimit
        ? `Goal stopped after ${current.base.maxIterations} checks: ${verdict.reason}`
        : verdict.reason,
    );

    if (!atLimit && ruled === "ended") {
      const stopped = transitionGoal(current, {
        kind: "stop",
        lastVerdict: "goal ended in Omnyo",
      });

      if (stopped !== null) await writeGoal(stopped, current);

      return;
    }

    const sending = transitionGoal(current, {
      kind: "begin-sending",
      reason: verdict.reason,
      atLimit,
    });

    if (sending === null) return;
    const sendingBinding = goalBinding(sending);

    if (sendingBinding === undefined) return;

    if (!(await writeGoal(sending, current))) return;

    if (lifetime.signal.aborted || (await boundGoal(sendingBinding)) === undefined) return;

    try {
      await api.sdk.threads.send({
        threadId: current.base.threadId,
        mode: "auto",
        input: [
          {
            type: "text",
            mentions: [],
            text: atLimit
              ? `[pursue] Goal stopped after ${current.base.maxIterations} iterations without being met. Still missing: ${verdict.reason}. Report where you got to and what is blocking it — do not keep going.`
              : [
                  `[pursue] Goal not met yet (check ${iterations}/${current.base.maxIterations}).`,
                  `Still missing: ${verdict.reason}`,
                  "",
                  `Keep working toward: ${current.base.objective}`,
                  "Stop and say so if you are blocked on something only the user can resolve.",
                ].join("\n"),
          },
        ],
      });
    } catch (error) {
      if (lifetime.signal.aborted) return;
      api.log.error(`goal send failed on ${current.base.threadId}: ${String(error)}`);
      await stopUncertain(sendingBinding);

      return;
    }

    const sentGoal = await boundGoal(sendingBinding);

    if (sentGoal !== undefined) {
      const next = transitionGoal(sentGoal, { kind: "continuation-sent" });

      if (next !== null) await writeGoal(next, sentGoal);
    }
  }

  async function evaluateThread(threadId: string, lastAssistantText: string | null): Promise<void> {
    if (lifetime.signal.aborted || evaluating.has(threadId)) return;
    evaluating.add(threadId);

    try {
      const goal = (await readGoals())[threadId];

      if (goal === undefined) return;

      switch (goal.kind) {
        case "stopped":
          return;
        case "stopping-at-limit": {
          const binding = goalBinding(goal);

          if (binding !== undefined) await stopUncertain(binding);

          return;
        }

        case "active":
          switch (goal.work.kind) {
            case "spawning-judge":
            case "sending-continuation": {
              const binding = goalBinding(goal);

              if (binding !== undefined) await stopUncertain(binding);

              return;
            }

            case "idle":
            case "judging": {
              const owner = await api.sdk.threads.get({ threadId });

              if (lifetime.signal.aborted || owner.status !== "idle") return;
              await evaluateGoal(goal, lastAssistantText);

              return;
            }

            default:
              return assertNever(goal.work);
          }

        default:
          return assertNever(goal);
      }
    } catch (error) {
      if (!lifetime.signal.aborted)
        api.log.error(`goal evaluation failed on ${threadId}: ${String(error)}`);
    } finally {
      evaluating.delete(threadId);
      await releaseJudgeWorkspaces();
    }
  }

  async function reconcileGoals(): Promise<void> {
    for (const goal of Object.values(await readGoals())) {
      switch (goal.kind) {
        case "stopped":
          break;
        case "stopping-at-limit":
          void evaluateThread(goal.base.threadId, null);
          break;
        case "active": {
          let currentGoal: GoalDomainState = goal;

          if (goal.base.producerId === null) {
            try {
              const producerId = await startGoalProducer(goal.base.threadId, goal.base.objective);
              const updated = transitionGoal(goal, { kind: "attach-producer", producerId });

              if (updated !== null && (await writeGoal(updated, goal))) {
                currentGoal = updated;
              }
            } catch (error) {
              api.log.error(`goal producer not started on ${goal.base.threadId}: ${String(error)}`);
            }
          }

          if (currentGoal.kind === "active" && currentGoal.work.kind !== "idle") {
            void evaluateThread(currentGoal.base.threadId, null);
          }

          break;
        }

        default:
          return assertNever(goal);
      }
    }
  }

  api.events.on("thread.created", async ({ thread }) => {
    await plans.initialize(thread);
  });

  function requireInbox(): InboxApi {
    return inbox;
  }

  // Omnyo owns the timing: it wakes the chat with the loop's prompt, keeps a turn
  // that ran `omnyo wait rearm` silent, and backs off while nothing changes.
  async function armLoop(settings: Omit<Loop, "waitId">, at: number): Promise<Loop> {
    const { wait } = await requireInbox().registerWait({
      threadId: settings.threadId,
      wait: {
        key: LOOP_WAIT_KEY,
        for: clip(`Loop: ${settings.prompt}`, WAIT_FOR_MAX),
        check: { what: clip(settings.prompt, CHECK_WHAT_MAX), at },
        resume: settings.prompt,
        by: Date.now() + LOOP_WAIT_MS,
      },
    });

    return { ...settings, waitId: wait.id };
  }

  async function openLoopWait(threadId: string): Promise<string | null> {
    const { waits } = await requireInbox().waits({ threadId });

    return waits.find((wait) => wait.key === LOOP_WAIT_KEY)?.id ?? null;
  }

  async function cancelLoopWait(threadId: string, waitId: string | undefined): Promise<void> {
    if (waitId === undefined) return;
    const inboxApi = requireInbox();
    const { wait } = await inboxApi.wait({ threadId, waitId });

    if (wait.status !== "closed") await inboxApi.cancelWait({ threadId, waitId });
  }

  /** Bring one loop in line with its Omnyo wait; the wait is the truth. */
  async function reconcileLoop(threadId: string): Promise<Loop | undefined> {
    const stored = (await readLoops())[threadId];

    if (stored === undefined) return undefined;
    const inboxApi = requireInbox();

    if (stored.waitId === undefined) {
      const { nextAtMs, ...settings } = stored;
      const adopted = await openLoopWait(threadId);

      const loop =
        adopted === null
          ? await armLoop(settings, Math.max(nextAtMs ?? 0, Date.now() + 1_000))
          : { ...settings, waitId: adopted };

      await writeLoop(loop);

      return loop;
    }

    const loop: Loop = { ...stored, waitId: stored.waitId };
    const { wait, closedReason } = await inboxApi.wait({ threadId, waitId: loop.waitId });

    if (wait.status !== "closed") {
      if (
        wait.status === "live" &&
        loop.maxIterations !== null &&
        loop.iterations + wait.checkCount >= loop.maxIterations
      ) {
        await inboxApi.cancelWait({ threadId, waitId: loop.waitId });
        await removeLoop(threadId);

        return undefined;
      }

      return loop;
    }

    // A turn that reported something ends the check; any other close (a
    // deadline, a cancel, an archive) ends the loop.
    if (closedReason !== "resumed") {
      await removeLoop(threadId);
      api.log.info(`loop on ${threadId} ended: its wait closed (${closedReason ?? "unknown"})`);

      return undefined;
    }

    const iterations = loop.iterations + wait.checkCount + 1;

    if (loop.maxIterations !== null && iterations >= loop.maxIterations) {
      await removeLoop(threadId);

      return undefined;
    }

    try {
      const next = await armLoop({ ...loop, iterations }, Date.now() + loop.intervalMs);
      await writeLoop(next);

      return next;
    } catch (error) {
      await removeLoop(threadId);
      api.log.error(`loop on ${threadId} ended: Omnyo refused its next check: ${String(error)}`);

      return undefined;
    }
  }

  async function reconcileLoopSafely(threadId: string): Promise<Loop | undefined> {
    try {
      return await withLoops(() => reconcileLoop(threadId));
    } catch (error) {
      api.log.error(`loop reconcile failed on ${threadId}: ${String(error)}`);

      return undefined;
    }
  }

  async function loopView(loop: Loop): Promise<LoopView> {
    const { wait } = await requireInbox().wait({ threadId: loop.threadId, waitId: loop.waitId });

    return {
      threadId: loop.threadId,
      prompt: loop.prompt,
      intervalMs: loop.intervalMs,
      nextAtMs: wait.nextCheckAt,
      iterations: loop.iterations + wait.checkCount,
      maxIterations: loop.maxIterations,
      createdAt: loop.createdAt,
    };
  }

  async function currentLoop(threadId: string): Promise<LoopView | null> {
    const loop = await reconcileLoopSafely(threadId);

    return loop === undefined ? null : await loopView(loop);
  }

  // ----------------------------------------------------------------- events

  api.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    if (await isJudge(thread.id)) {
      await releaseJudgeWorkspaces();

      return;
    }

    await plans.initialize(thread);
    await reconcileLoopSafely(thread.id);
    await evaluateThread(thread.id, lastAssistantText);
  });

  // A goal on a thread the user deleted would poke a dead thread forever.
  api.events.on("thread.deleted", async ({ thread }) => {
    await removeGoal(thread.id);
    await withLoops(() => removeLoop(thread.id, { publish: false }));
  });

  // Archive ends the chat's goal in Omnyo, so pursue drops it: no judge runs and
  // no continuation reaches the archived chat. A loop's wait closes with the
  // archive, and Undo reopens it, so the loop follows its wait.
  api.events.on("thread.archived", async ({ thread }) => {
    await removeGoal(thread.id);
  });

  api.background.service("reconcile", {
    async start(signal) {
      await reconcileGoals();
      await releaseJudgeWorkspaces();

      for (const threadId of Object.keys(await readLoops())) {
        const loop = await reconcileLoopSafely(threadId);

        if (loop !== undefined) await publishLoopWork(threadId, true);
      }

      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    },
  });

  // -------------------------------------------------------------------- RPC

  async function threadState(threadId: string) {
    const goal = (await readGoals())[threadId];

    return {
      goal: goal === undefined ? null : encodeGoal(goal),
      loop: await currentLoop(threadId),
    };
  }

  async function clearGoal(threadId: string): Promise<boolean> {
    let cleared: GoalDomainState | undefined;

    const removed = await mutateGoal(threadId, (current) => {
      if (current === undefined) return null;
      cleared = current;

      return transitionGoal(current, { kind: "clear" }) ?? undefined;
    });

    if (!removed || cleared === undefined) return false;

    if (cleared.kind === "active") {
      await settleGoal(cleared.base, "stopped", `Goal cleared: ${cleared.base.objective}`);
    }

    return true;
  }

  async function stopLoop(threadId: string): Promise<boolean> {
    return withLoops(async () => {
      const loop = (await readLoops())[threadId];

      if (loop === undefined) return false;
      await cancelLoopWait(threadId, loop.waitId);

      return removeLoop(threadId);
    });
  }

  async function startLoop(settings: Omit<Loop, "waitId">): Promise<Loop> {
    return withLoops(async () => {
      const existing = (await readLoops())[settings.threadId];

      await cancelLoopWait(settings.threadId, existing?.waitId);
      const loop = await armLoop(settings, Date.now() + settings.intervalMs);
      await writeLoop(loop);

      return loop;
    });
  }

  // Judgement is driven by `thread.idle`, so a goal that gains no turn never
  // gets judged again. Setting or retargeting one while the thread sits idle
  // would otherwise stall it forever: nothing else sends the turn whose
  // completion would trigger the next check.
  async function nudgeIfIdle(threadId: string, text: string): Promise<void> {
    const thread = await api.sdk.threads.get({ threadId });

    if (thread.status !== "idle") return; // a live turn ends in idle by itself
    await api.sdk.threads.send({
      threadId,
      mode: "auto",
      input: [{ type: "text", mentions: [], text }],
    });
  }

  api.rpc.register(rpcContract, {
    pursue_state: ({ threadId }) => threadState(threadId),
    pursue_goals: async ({ threadIds }) => {
      const stored = await readGoals();

      return {
        goals: Object.fromEntries(
          threadIds.flatMap((id) => {
            const goal = stored[id];

            return goal === undefined ? [] : [[id, encodeGoal(goal)]];
          }),
        ),
      };
    },

    pursue_edit_goal: async ({ threadId, objective }) => {
      const goal = (await readGoals())[threadId];

      if (goal === undefined) throw new Error("No goal on this thread.");

      const producerId = await startGoalProducer(threadId, objective);
      const next = transitionGoal(goal, { kind: "edit", objective, producerId });

      if (next === null) throw new Error("Goal changed while editing; refresh before editing again.");
      const updated = await writeGoal(next, goal);

      if (!updated) throw new Error("Goal changed while editing; refresh before editing again.");
      await nudgeIfIdle(
        threadId,
        `[pursue] The goal was changed to: ${objective}\nWork toward the new objective.`,
      );

      return threadState(threadId);
    },
    pursue_clear_goal: async ({ threadId }) => {
      await clearGoal(threadId);

      return threadState(threadId);
    },
    // Omnyo refuses new content under a live wait's key, so an edit closes the
    // current check and opens one with the new prompt at the same time.
    pursue_edit_loop: async ({ threadId, prompt }) => {
      await withLoops(async () => {
        const loop = await reconcileLoop(threadId);

        if (loop === undefined) throw new Error("No loop on this thread.");
        const { wait } = await requireInbox().wait({ threadId, waitId: loop.waitId });

        await cancelLoopWait(threadId, loop.waitId);
        await writeLoop(
          await armLoop(
            {
              threadId,
              prompt,
              intervalMs: loop.intervalMs,
              iterations: loop.iterations + wait.checkCount,
              maxIterations: loop.maxIterations,
              createdAt: loop.createdAt,
            },
            wait.nextCheckAt ?? Date.now() + loop.intervalMs,
          ),
        );
      });

      return threadState(threadId);
    },
    pursue_clear_loop: async ({ threadId }) => {
      await stopLoop(threadId);

      return threadState(threadId);
    },
  });

  // -------------------------------------------------------------------- CLI

  const usage = [
    "Usage:",
    "  omnyo pursue plan inspect <path> [--json]      Inspect a linked execution plan",
    "  omnyo pursue plan execute <path> [--selection JSON]  Execute it in a dedicated chat",
    "  omnyo pursue plan defaults [JSON]             Read or save plan model defaults",
    "  omnyo pursue goal <objective...>               Send a native goal to Codex or Claude Code",
    "  omnyo pursue goal clear                        Clear this thread's goal",
    "  omnyo pursue loop <interval> <prompt...>       Wake this thread with a prompt, first after <interval> (30s minimum)",
    "  omnyo pursue loop stop                         Stop this thread's loop",
    "  omnyo pursue status                            Show this thread's goal and loop",
    "  omnyo pursue list [--json]                     List saved-plan goals, earlier Pursue goals and loops",
    "",
    "Intervals are <number><s|m|h|d>, e.g. 30s, 5m, 2h. A check that runs",
    '"omnyo wait rearm" because nothing changed stays silent, and Omnyo then waits',
    "twice as long, up to a day.",
  ].join("\n");

  function describeGoal(goal: GoalDomainState): string {
    const verdict =
      goal.base.lastVerdict === null ? "" : ` — last check: ${goal.base.lastVerdict}`;

    const status = goal.kind === "active" ? "active" : "stopped";

    return `goal [${status}] ${goal.base.iterations}/${goal.base.maxIterations}  ${goal.base.objective}${verdict}`;
  }

  function describeLoop(loop: LoopView): string {
    const limit = loop.maxIterations === null ? "∞" : String(loop.maxIterations);

    const next =
      loop.nextAtMs === null
        ? "checking now"
        : `next in ${formatMs(Math.max(0, loop.nextAtMs - Date.now()))}`;

    return `loop from ${formatMs(loop.intervalMs)} (${loop.iterations}/${limit}, ${next})  ${loop.prompt}`;
  }

  api.cli.register({
    name: "pursue",
    summary: "Pursue a goal until it is met, or loop a prompt on an interval",
    commands: [
      {
        name: "plan",
        summary: "Inspect or execute a saved plan and configure execution defaults",
        usage:
          "omnyo pursue plan inspect <path> | execute <path> [--selection JSON] | defaults [JSON] [--json]",
      },
      {
        name: "goal",
        summary: "Send a native goal to Codex or Claude Code",
        usage: "omnyo pursue goal <objective...> | omnyo pursue goal clear",
      },
      {
        name: "loop",
        summary:
          "Wake this thread with a prompt until something changes; Omnyo owns the timing, so it survives thread restarts, unlike an in-session cron",
        usage: "omnyo pursue loop <interval> <prompt...> | omnyo pursue loop stop",
      },
      {
        name: "status",
        summary: "Show this thread's goal and loop",
        usage: "omnyo pursue status",
      },
      {
        name: "list",
        summary: "List saved-plan goals, earlier Pursue goals and loops",
        usage: "omnyo pursue list [--json]",
      },
    ],
    async run(argv, ctx) {
      const json = argv.includes("--json");
      const rest = argv.filter((arg) => arg !== "--json");

      let max: number | null = null;
      const maxIndex = rest.indexOf("--max");

      if (maxIndex !== -1) {
        const value = Number(rest[maxIndex + 1]);

        if (!Number.isFinite(value) || value < 1) {
          return { exitCode: 1, stderr: "--max needs a positive integer." };
        }

        max = Math.floor(value);
        rest.splice(maxIndex, 2);
      }

      const [command, ...args] = rest;
      const threadId = ctx.threadId;

      const needsThread = () => ({
        exitCode: 1,
        stderr: "Run this inside a thread — pursue acts on the calling thread.",
      });

      switch (command) {
        case undefined:
        case "help":
        case "--help":
          return { exitCode: 0, stdout: usage };

        case "plan": {
          const [action, ...parameters] = args;

          if (action === "defaults") {
            try {
              const config =
                parameters.length === 0
                  ? await plans.defaults()
                  : await plans.saveDefaults(
                      planRpcContract.pursue_plan_save_defaults.input.parse(
                        JSON.parse(parameters.join(" ")),
                      ),
                    );

              return { exitCode: 0, stdout: JSON.stringify(config) };
            } catch (cause) {
              return {
                exitCode: 1,
                stderr: cause instanceof Error ? cause.message : "Invalid plan defaults.",
              };
            }
          }

          if (threadId === undefined) return needsThread();

          if (action !== "inspect" && action !== "execute") return { exitCode: 1, stderr: usage };
          const selectionIndex = parameters.indexOf("--selection");

          const href = (
            selectionIndex === -1 ? parameters : parameters.slice(0, selectionIndex)
          ).join(" ");

          if (href === "") return { exitCode: 1, stderr: "Give a local Markdown plan path." };

          try {
            const preview = await plans.preview({ sourceThreadId: threadId, href });

            if (action === "inspect") return { exitCode: 0, stdout: JSON.stringify(preview) };

            if (preview.kind !== "plan")
              return { exitCode: 1, stderr: "This file is not an execution plan." };

            const selection =
              selectionIndex === -1
                ? preview.selection
                : planRpcContract.pursue_plan_execute.input.shape.selection.parse(
                    JSON.parse(parameters.slice(selectionIndex + 1).join(" ")),
                  );

            if (selection === null)
              return {
                exitCode: 1,
                stderr:
                  preview.execution.kind === "complete"
                    ? "This plan is already complete. No new execution was started."
                    : preview.execution.kind === "actionable" ||
                        preview.execution.kind === "running"
                      ? "Plan selection unavailable."
                      : preview.execution.message,
              };

            const result = await plans.execute({
              sourceThreadId: threadId,
              href,
              sha256: preview.sha256,
              environmentId: preview.environmentId,
              selection,
              requestId: crypto.randomUUID(),
            });

            return { exitCode: result.kind === "started" ? 0 : 1, stdout: JSON.stringify(result) };
          } catch (cause) {
            return {
              exitCode: 1,
              stderr: cause instanceof Error ? cause.message : "Plan actions are unavailable.",
            };
          }
        }

        case "goal": {
          if (threadId === undefined) return needsThread();

          const objective = args.join(" ").trim();

          if (!objective) return { exitCode: 1, stderr: "Give an objective. " + usage };

          if (max !== null) {
            return {
              exitCode: 1,
              stderr: "Native goals do not support Pursue --max checks. No goal was sent.",
            };
          }

          if ((await readGoals())[threadId] !== undefined) {
            if (objective !== "clear") return { exitCode: 1, stderr: existingGoalMessage };
            const removed = await clearGoal(threadId);

            return { exitCode: 0, stdout: removed ? "Goal cleared." : "No goal on this thread." };
          }

          const { providerId } = await api.sdk.threads.get({ threadId });

          if (providerId !== "codex" && providerId !== "claude-code") {
            return { exitCode: 1, stderr: "This provider does not support native goals in Omnyo." };
          }

          await api.sdk.threads.send({
            threadId,
            mode: "auto",
            input: [{ type: "text", mentions: [], text: "/goal " + objective }],
          });

          return {
            exitCode: 0,
            stdout: json
              ? JSON.stringify({ providerId, requested: objective })
              : "Native goal request sent to " +
                providerId +
                ". Check omnyo pursue status for confirmation.",
          };
        }

        case "loop": {
          if (threadId === undefined) return needsThread();

          if (args[0] === "stop") {
            const removed = await stopLoop(threadId);

            return {
              exitCode: 0,
              stdout: removed ? "Loop stopped." : "No loop on this thread.",
            };
          }

          const intervalMs = parseInterval(args[0] ?? "");

          if (intervalMs === null) {
            return {
              exitCode: 1,
              stderr: `Bad interval "${args[0] ?? ""}". Use 30s, 5m, 2h, 1d.`,
            };
          }

          if (intervalMs < MIN_INTERVAL_MS) {
            return {
              exitCode: 1,
              stderr: `Minimum interval is ${formatMs(MIN_INTERVAL_MS)}.`,
            };
          }

          const prompt = args.slice(1).join(" ").trim();

          if (prompt === "") {
            return { exitCode: 1, stderr: "Give a prompt to loop. " + usage };
          }

          let loop: Loop;

          try {
            loop = await startLoop({
              threadId,
              prompt,
              intervalMs,
              iterations: 0,
              maxIterations: max,
              createdAt: new Date().toISOString(),
            });
          } catch (error) {
            return { exitCode: 1, stderr: `Loop not set: ${String(error)}` };
          }

          return {
            exitCode: 0,
            stdout: json
              ? JSON.stringify(await loopView(loop))
              : `Loop set: first check in ${formatMs(intervalMs)}${max === null ? "" : `, at most ${max} checks`}. A check that finds nothing new runs "omnyo wait rearm" and stays silent. Stop it with "omnyo pursue loop stop".`,
          };
        }

        case "status": {
          if (threadId === undefined) return needsThread();

          const [stored, loop, timeline] = await Promise.all([
            readGoals(),
            currentLoop(threadId),
            api.sdk.threads.timeline({ threadId, summaryOnly: "true", segmentLimit: "1" }),
          ]);

          const goal = stored[threadId];
          const native = timeline.goal;
          const providerId = native && "provider" in native ? "claude-code" : "codex";
          const provider = providerId === "claude-code" ? "Claude Code" : "Codex";

          if (json)
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                goal: goal === undefined ? native : encodeGoal(goal),
                nativeGoal: goal && native ? native : undefined,
                providerId: native ? providerId : undefined,
                loop: loop ?? null,
              }),
            };

          const lines = [
            ...(native ? [provider + " goal [" + native.status + "]  " + native.objective] : []),
            ...(goal ? [describeGoal(goal)] : []),
            ...(!goal && !native ? ["No goal on this thread."] : []),
            loop ? describeLoop(loop) : "No loop on this thread.",
          ];

          return { exitCode: 0, stdout: lines.join("\n") };
        }

        case "list": {
          const goals = Object.values(await readGoals());
          const loops: LoopView[] = [];

          for (const id of Object.keys(await readLoops())) {
            const loop = await currentLoop(id);

            if (loop !== null) loops.push(loop);
          }

          if (json)
            return {
              exitCode: 0,
              stdout: JSON.stringify({ goals: goals.map(encodeGoal), loops }),
            };

          if (goals.length === 0 && loops.length === 0) {
            return { exitCode: 0, stdout: "No Pursue-managed goals or loops. Use status for this chat’s native goal." };
          }

          const lines = [
            ...goals.map((goal) => `${goal.base.threadId}  ${describeGoal(goal)}`),
            ...loops.map((loop) => `${loop.threadId}  ${describeLoop(loop)}`),
          ];

          return { exitCode: 0, stdout: lines.join("\n") };
        }
      }

      return { exitCode: 1, stderr: usage };
    },
  });
}

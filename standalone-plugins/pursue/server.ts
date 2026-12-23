import { defineRpcContract, type PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { planRpcContract, planRunsChannel } from "./plan-contract.ts";
import { createPlanService } from "./plans.ts";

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

type LoopWorkSignals = Extract<
  Parameters<PluginApi["sdk"]["threads"]["experimental_publishWork"]>[0]["contribution"],
  { kind: "signals" }
>["signals"];

const threadStateSchema = z.object({
  loop: loopSchema.nullable(),
});

/** Glance controls the recurring wait attached to this chat. */
export const rpcContract = defineRpcContract({
  pursue_state: {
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

const LOOP_CHANGED = "pursue-changed";

const LOOPS_KEY = "loops";

const MIN_INTERVAL_MS = 30_000;

const LOOP_WAIT_KEY = "pursue-loop";

/** Omnyo caps an agent's wait at 30 days after the owner last touched the chat. */
const LOOP_WAIT_MS = 30 * 86_400_000;

const WAIT_FOR_MAX = 60;

const CHECK_WHAT_MAX = 500;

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

// Keep the installed storage and thread ownership namespace across upgrades.
// Only the provider can start a goal. Old objectives remain available as history.
const legacyGoal = z
  .object({
    threadId: z.string(),
    status: z.enum(["active", "complete", "stopped"]),
    producerId: z.string().nullish(),
    objective: z.string(),
  })
  .passthrough();

const workspace = z.object({
  environmentId: z.string(),
  turnRequestSequence: z.number().int().positive(),
  status: z.enum(["pending", "stale"]).default("pending"),
});

export default async function plugin(api: PluginApi) {
  const plans = createPlanService(api);

  const legacyGoals = async () =>
    z.record(z.string(), legacyGoal).parse((await api.storage.kv.get("goals")) ?? {});

  async function retireChecks() {
    const goals = await legacyGoals();

    for (const goal of Object.values(goals)) {
      if (goal.status !== "active") continue;

      const summary = clip(
        "Automatic checks retired. The chat is unchanged. " + goal.objective,
        500,
      );

      if (goal.producerId) {
        try {
          await api.sdk.experimental_inbox.settleProducer({
            threadId: goal.threadId,
            producerId: goal.producerId,
            verdict: "stopped",
            summary,
          });
        } catch (error) {
          api.log.error(
            "Could not close the old check for " + goal.threadId + ": " + String(error),
          );
          continue;
        }
      }

      goal.status = "stopped";
      await api.storage.kv.set("goals", goals);
    }
  }

  // Finish only releases that the old runner already bound to a specific turn.
  let releases = Promise.resolve();
  let retirement = Promise.resolve();
  const pending = new Set<string>();

  function releaseWorkspaces() {
    const work = releases.then(async () => {
      const key = "judge-workspace-releases";
      const stored = z.record(z.string(), workspace).parse((await api.storage.kv.get(key)) ?? {});

      for (const [threadId, binding] of Object.entries(stored)) {
        if (binding.status === "stale") continue;
        pending.add(threadId);

        try {
          const result = await api.sdk.threads.experimental_releaseWorkspace({
            threadId,
            environmentId: binding.environmentId,
            turnRequestSequence: binding.turnRequestSequence,
          });

          if (result === "busy") continue;

          if (result === "stale") binding.status = "stale";
          else if (result === "released" || result === "already-released") delete stored[threadId];
          else continue;
          await api.storage.kv.set(key, stored);
          pending.delete(threadId);
        } catch (error) {
          api.log.warn("Workspace release deferred for " + threadId + ": " + String(error));
        }
      }
    });

    releases = work.catch((error) => api.log.error(String(error)));

    return work;
  }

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
    api.realtime.publish(LOOP_CHANGED, { threadId: loop.threadId });
    await publishLoopWork(loop.threadId, true);
  }

  async function removeLoop(threadId: string, { publish = true } = {}): Promise<boolean> {
    const loops = await readLoops();

    if (loops[threadId] === undefined) return false;
    delete loops[threadId];
    await api.storage.kv.set(LOOPS_KEY, loops);
    api.realtime.publish(LOOP_CHANGED, { threadId });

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

  // Omnyo owns the timing: it wakes the chat with the loop's prompt, keeps a turn
  // that ran `omnyo wait rearm` silent, and backs off while nothing changes.
  async function armLoop(settings: Omit<Loop, "waitId">, at: number): Promise<Loop> {
    const { wait } = await inbox.registerWait({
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
    const { waits } = await inbox.waits({ threadId });

    return waits.find((wait) => wait.key === LOOP_WAIT_KEY)?.id ?? null;
  }

  async function cancelLoopWait(threadId: string, waitId: string | undefined): Promise<void> {
    if (waitId === undefined) return;

    const { wait } = await inbox.wait({ threadId, waitId });

    if (wait.status !== "closed") await inbox.cancelWait({ threadId, waitId });
  }

  /** Bring one loop in line with its Omnyo wait; the wait is the truth. */
  async function reconcileLoop(threadId: string): Promise<Loop | undefined> {
    const stored = (await readLoops())[threadId];

    if (stored === undefined) return undefined;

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
    const { wait, closedReason } = await inbox.wait({ threadId, waitId: loop.waitId });

    if (wait.status !== "closed") {
      if (
        wait.status === "live" &&
        loop.maxIterations !== null &&
        loop.iterations + wait.checkCount >= loop.maxIterations
      ) {
        await inbox.cancelWait({ threadId, waitId: loop.waitId });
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
    const { wait } = await inbox.wait({ threadId: loop.threadId, waitId: loop.waitId });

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
    const loop = await withLoops(() => reconcileLoop(threadId));

    return loop === undefined ? null : await loopView(loop);
  }

  api.onDispose(async () => {
    await Promise.all([loopMutation, releases, retirement]);
  });
  api.events.on("thread.idle", async ({ thread }) => {
    if (pending.has(thread.id)) await releaseWorkspaces();
    await plans.initialize(thread);
    await reconcileLoopSafely(thread.id);
  });
  api.events.on("thread.deleted", async ({ thread }) => {
    await withLoops(() => removeLoop(thread.id, { publish: false }));
  });
  api.background.service("reconcile", {
    async start(signal) {
      retirement = retireChecks().catch((error) => api.log.error(String(error)));
      await Promise.all([
        retirement,
        releaseWorkspaces().catch((error) => api.log.error(String(error))),
      ]);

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
    return { loop: await currentLoop(threadId) };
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

  api.rpc.register(rpcContract, {
    pursue_state: ({ threadId }) => threadState(threadId),
    // Omnyo refuses new content under a live wait's key, so an edit closes the
    // current check and opens one with the new prompt at the same time.
    pursue_edit_loop: async ({ threadId, prompt }) => {
      await withLoops(async () => {
        const loop = await reconcileLoop(threadId);

        if (loop === undefined) throw new Error("No loop on this thread.");
        const { wait } = await inbox.wait({ threadId, waitId: loop.waitId });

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
    "  omnyo runs plan inspect <path> [--json]      Inspect a linked execution plan",
    "  omnyo runs plan execute <path> [--selection JSON]  Execute it in a dedicated chat",
    "  omnyo runs plan defaults [JSON]             Read or save plan model defaults",
    "  omnyo runs loop <interval> <prompt...>       Wake this thread with a prompt, first after <interval> (30s minimum)",
    "  omnyo runs loop stop                         Stop this thread's loop",
    "  omnyo runs status                            Show this chat’s loop",
    "  omnyo runs list [--json]                     List scheduled loops",
    "  omnyo runs history --json                    Read retired checks",
    "Intervals are <number><s|m|h|d>, e.g. 30s, 5m, 2h. A check that runs",
    '"omnyo wait rearm" because nothing changed stays silent, and Omnyo then waits',
    "twice as long, up to a day.",
  ].join("\n");

  function describeLoop(loop: LoopView): string {
    const limit = loop.maxIterations === null ? "∞" : String(loop.maxIterations);

    const next =
      loop.nextAtMs === null
        ? "checking now"
        : `next in ${formatMs(Math.max(0, loop.nextAtMs - Date.now()))}`;

    return `loop from ${formatMs(loop.intervalMs)} (${loop.iterations}/${limit}, ${next})  ${loop.prompt}`;
  }

  api.cli.register({
    name: "runs",
    summary: "Execute saved plans and manage recurring waits",
    commands: [
      {
        name: "plan",
        summary: "Inspect or execute a saved plan and configure execution defaults",
        usage:
          "omnyo runs plan inspect <path> | execute <path> [--selection JSON] | defaults [JSON] [--json]",
      },
      {
        name: "loop",
        summary:
          "Wake this thread with a prompt until something changes; Omnyo owns the timing, so it survives thread restarts, unlike an in-session cron",
        usage: "omnyo runs loop <interval> <prompt...> | omnyo runs loop stop",
      },
      {
        name: "status",
        summary: "Show this thread's loop",
        usage: "omnyo runs status",
      },
      { name: "history", summary: "Read retired checks", usage: "omnyo runs history --json" },
      {
        name: "list",
        summary: "List scheduled loops",
        usage: "omnyo runs list [--json]",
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
        stderr: "Run this inside a chat.",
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
              : `Loop set: first check in ${formatMs(intervalMs)}${max === null ? "" : `, at most ${max} checks`}. A check that finds nothing new runs "omnyo wait rearm" and stays silent. Stop it with "omnyo runs loop stop".`,
          };
        }

        case "history":
          return { exitCode: 0, stdout: JSON.stringify(await legacyGoals()) };
        case "status": {
          if (threadId === undefined) return needsThread();
          const loop = await currentLoop(threadId);

          return {
            exitCode: 0,
            stdout: json
              ? JSON.stringify({ loop })
              : loop
                ? describeLoop(loop)
                : "No loop on this thread.",
          };
        }

        case "list": {
          const loops: LoopView[] = [];

          for (const id of Object.keys(await readLoops())) {
            const loop = await currentLoop(id);

            if (loop !== null) loops.push(loop);
          }

          return {
            exitCode: 0,
            stdout: json
              ? JSON.stringify({ loops })
              : loops.map((loop) => loop.threadId + "  " + describeLoop(loop)).join("\n") ||
                "No scheduled loops.",
          };
        }
      }

      return { exitCode: 1, stderr: usage };
    },
  });
}

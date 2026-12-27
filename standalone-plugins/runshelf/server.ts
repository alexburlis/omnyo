import type { PluginApi, PluginRpcHandlers } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { createRunShelfCli } from "./cli.ts";
import {
  hostContract,
  rpcContract,
  runshelfPayloadSchema,
  threadWorkSummarySchema,
  type RunShelfData,
  type SessionReference,
} from "./contracts.ts";
import {
  applyCleanupOutcome,
  applyReconciledInspect,
  beginReconcile,
  markCleanupPending,
  markUnavailable,
  updateEpochAndRetention,
} from "./state-machine.ts";
import { createReferenceStore } from "./store.ts";

const DEFAULT_ACTOR = "build-agent";

const threadNotFoundSchema = z.object({
  code: z.literal("thread_not_found"),
});

const RUNNING_STATUSES = new Set(["starting", "active", "stopping", "pending"]);

type ThreadWorkSummary = Awaited<ReturnType<PluginApi["sdk"]["threads"]["experimental_work"]>>;

function hasOpenWork(work: ThreadWorkSummary): boolean {
  const parsed = threadWorkSummarySchema.safeParse(work);

  if (!parsed.success) return false;
  const obj = parsed.data;

  return (
    (obj.activity !== undefined && obj.activity.length > 0) ||
    (obj.waits !== undefined && obj.waits.length > 0) ||
    (obj.requiredInput !== undefined && obj.requiredInput.length > 0) ||
    (obj.postponement !== undefined && obj.postponement !== null) ||
    obj.primary?.reason?.code === "unverified-work"
  );
}

export default function runshelfPlugin(api: PluginApi) {
  const host = api.hosts.experimental_client({ contract: hostContract });
  const store = createReferenceStore(api.storage.kv);
  const lifetime = new AbortController();
  const hostQueues = new Map<string, Promise<void>>();

  api.onDispose(() => lifetime.abort());

  function serializeForHost<T>(hostId: string, work: () => Promise<T>): Promise<T> {
    const previous = hostQueues.get(hostId) ?? Promise.resolve();
    const next = previous.then(work, work);

    hostQueues.set(
      hostId,
      next.then(
        () => {},
        () => {},
      ),
    );

    return next;
  }

  async function resolveHost(targetMachine: string | undefined, taskId: string): Promise<string> {
    const hosts = await api.sdk.hosts.list({ signal: lifetime.signal });

    if (targetMachine) {
      const trimmed = targetMachine.trim();
      const exact = hosts.find((entry) => entry.id === trimmed);

      const matches = exact ? [exact] : hosts.filter((entry) => entry.name === trimmed);

      if (matches.length === 0) {
        throw new Error(`Machine '${trimmed}' was not found`);
      }

      if (matches.length > 1) {
        throw new Error(`Machine name '${trimmed}' is ambiguous; pass an exact host ID`);
      }

      const selected = matches[0]!;

      if (selected.status !== "connected") {
        throw new Error(
          `Machine '${selected.id}' is offline; refusing to create a replacement browser on another machine`,
        );
      }

      return selected.id;
    }

    const thread = await api.sdk.threads.get({
      threadId: taskId,
      signal: lifetime.signal,
    });

    if (!thread.environmentId) {
      throw new Error(`Thread '${taskId}' has no environment host; pass --machine <host-id>`);
    }

    const env = await api.sdk.environments.get({
      environmentId: thread.environmentId,
      signal: lifetime.signal,
    });

    if (!env.hostId) {
      throw new Error(
        `Environment '${thread.environmentId}' has no host ID; pass --machine <host-id>`,
      );
    }

    const hostEntry = hosts.find((entry) => entry.id === env.hostId);

    if (!hostEntry || hostEntry.status !== "connected") {
      throw new Error(
        `Machine '${env.hostId}' is offline; refusing to create a replacement browser on another machine`,
      );
    }

    return env.hostId;
  }

  async function isHostConnected(machineId: string): Promise<boolean> {
    const hosts = await api.sdk.hosts.list({ signal: lifetime.signal });

    return hosts.some((entry) => entry.id === machineId && entry.status === "connected");
  }

  async function execOnHost(machineId: string, args: string[], timeoutMs = 120_000) {
    return host.call(
      "exec",
      { args, timeoutMs },
      { hostId: machineId, signal: lifetime.signal, timeoutMs },
    );
  }

  async function reconcileReference(ref: SessionReference): Promise<SessionReference> {
    const now = Date.now();
    const marking = beginReconcile(ref, now);

    if (marking !== ref) await store.save(marking);

    const inspect = await execOnHost(
      ref.machineId,
      ["inspect", ref.sessionId, "--actor", ref.actorId],
      30_000,
    );

    const reconciled = applyReconciledInspect(marking, inspect.data, inspect.errorCode, Date.now());

    await store.save(reconciled);

    return reconciled;
  }

  async function deliverCleanup(
    ref: SessionReference,
  ): Promise<"cleaned" | "preserved" | "pending"> {
    if (
      ref.state === "closed" ||
      ref.state === "preserved" ||
      ref.retentionPolicy === "persistent"
    ) {
      return "preserved";
    }

    if (!(await isHostConnected(ref.machineId))) {
      await store.save(markUnavailable(ref, Date.now()));

      return "pending";
    }

    const inspected = await reconcileReference(ref);

    if (inspected.state === "closed") {
      return "cleaned";
    }

    if (inspected.state === "preserved") {
      return "preserved";
    }

    if (inspected.state !== "cleanup_pending") {
      return "preserved";
    }

    const res = await execOnHost(
      inspected.machineId,
      [
        "task",
        "finish",
        inspected.sessionId,
        "--task",
        inspected.taskId,
        "--actor",
        inspected.actorId,
        "--expect-control-epoch",
        String(inspected.ownershipEpoch),
      ],
      60_000,
    );

    const now = Date.now();

    if (!res.ok) {
      const updated = applyCleanupOutcome(inspected, "retryable", now);

      await store.save(updated);

      return "pending";
    }

    const data = res.data ?? {};
    const cleanedList = Array.isArray(data.cleaned) ? data.cleaned : [];
    const alreadyGone = Array.isArray(data.alreadyGone) ? data.alreadyGone : [];
    const preservedList = Array.isArray(data.preserved) ? data.preserved : [];

    if (cleanedList.length > 0) {
      await store.save(applyCleanupOutcome(inspected, "cleaned", now));

      return "cleaned";
    }

    if (alreadyGone.length > 0) {
      await store.save(applyCleanupOutcome(inspected, "already-gone", now));

      return "cleaned";
    }

    if (preservedList.length > 0) {
      await store.save(applyCleanupOutcome(inspected, "preserved", now));

      return "preserved";
    }

    await store.save(applyCleanupOutcome(inspected, "retryable", now));

    return "pending";
  }

  async function runOnReference(
    taskId: string,
    sessionTarget: string,
    buildArgs: (ref: SessionReference) => string[],
    mutate: boolean,
  ): Promise<{
    reference: SessionReference | null;
    result: RunShelfData | null;
  }> {
    const existing = await store.find(taskId, sessionTarget);

    if (!existing) {
      throw new Error(
        `No tracked RunShelf browser session '${sessionTarget}' found for task '${taskId}'`,
      );
    }

    return serializeForHost(existing.machineId, async () => {
      let current = existing;

      if (!(await isHostConnected(current.machineId))) {
        current = markUnavailable(current, Date.now());
        await store.save(current);
        throw new Error(
          `Machine '${current.machineId}' hosting browser session '${current.sessionId}' is offline; reference preserved. Do not recreate on another machine.`,
        );
      }

      if (current.state === "unavailable" || current.state === "reconciling") {
        current = await reconcileReference(current);

        if (current.state === "closed") {
          throw new Error(
            `Browser session '${current.sessionId}' no longer exists on machine '${current.machineId}'`,
          );
        }

        if (mutate && current.state === "preserved") {
          throw new Error(
            `Browser session '${current.sessionId}' on machine '${current.machineId}' is preserved (human control or uncertain ownership)`,
          );
        }

        if (mutate && current.retentionPolicy !== "persistent") {
          const renewed = await execOnHost(current.machineId, [
            "task",
            "renew",
            current.sessionId,
            "--task",
            current.taskId,
            "--actor",
            current.actorId,
          ]);

          if (renewed.ok) {
            const parsed = runshelfPayloadSchema.safeParse(renewed.data);
            const firstRow = parsed.success ? parsed.data.renewed?.[0] : undefined;

            if (firstRow) {
              current = updateEpochAndRetention(current, firstRow, Date.now());
              await store.save(current);
            }
          }
        }
      }

      const args = [...buildArgs(current), "--actor", current.actorId, "--task", current.taskId];

      if (mutate) {
        args.push("--expect-control-epoch", String(current.ownershipEpoch));
      }

      const res = await execOnHost(current.machineId, args);

      if (!res.ok) {
        throw new Error(
          res.errorMessage ?? `RunShelf command failed (${res.errorCode ?? res.exitCode})`,
        );
      }

      current = updateEpochAndRetention(current, res.data, Date.now());
      await store.save(current);

      return { reference: current, result: res.data };
    });
  }

  async function reconcileAll(filter?: { machineId?: string; taskId?: string }) {
    const all = await store.listAll();

    const candidates = all.filter((ref) => {
      if (ref.state === "closed") return false;

      if (filter?.machineId && ref.machineId !== filter.machineId) return false;

      if (filter?.taskId && ref.taskId !== filter.taskId) return false;

      return true;
    });

    let reconciled = 0;
    let cleaned = 0;
    let pending = 0;

    for (const ref of candidates) {
      await serializeForHost(ref.machineId, async () => {
        if (!(await isHostConnected(ref.machineId))) {
          await store.save(markUnavailable(ref, Date.now()));
          pending += 1;

          return;
        }

        if (ref.state === "cleanup_pending") {
          const outcome = await deliverCleanup(ref);

          reconciled += 1;

          if (outcome === "cleaned") cleaned += 1;
          else if (outcome === "pending") pending += 1;

          return;
        }

        // Check thread liveness for renewal or cleanup.
        try {
          const thread = await api.sdk.threads.get({
            threadId: ref.taskId,
            signal: lifetime.signal,
          });

          if (thread.archivedAt !== null || thread.deletedAt !== null) {
            const queued = markCleanupPending(ref, "task-archived", Date.now());

            await store.save(queued);

            const outcome = await deliverCleanup(queued);

            reconciled += 1;

            if (outcome === "cleaned") cleaned += 1;
            else if (outcome === "pending") pending += 1;

            return;
          }

          let current = ref;

          if (current.state === "unavailable" || current.state === "reconciling") {
            current = await reconcileReference(current);
            reconciled += 1;
          }

          if (
            current.state !== "closed" &&
            current.state !== "preserved" &&
            current.retentionPolicy !== "persistent"
          ) {
            const isActive = RUNNING_STATUSES.has(thread.status);
            let openWork = false;

            if (!isActive) {
              try {
                const work = await api.sdk.threads.experimental_work({
                  threadId: current.taskId,
                  signal: lifetime.signal,
                });

                openWork = hasOpenWork(work);
              } catch {
                // If open work cannot be read, renew conservatively rather than expiring active waits.
                openWork = true;
              }
            }

            if (isActive || openWork) {
              const renewed = await execOnHost(current.machineId, [
                "task",
                "renew",
                current.sessionId,
                "--task",
                current.taskId,
                "--actor",
                current.actorId,
              ]);

              if (renewed.ok) {
                const parsed = runshelfPayloadSchema.safeParse(renewed.data);

                const firstRow = parsed.success ? parsed.data.renewed?.[0] : undefined;

                if (firstRow) {
                  await store.save(updateEpochAndRetention(current, firstRow, Date.now()));
                }
              }

              reconciled += 1;
            }
          }
        } catch (error) {
          if (threadNotFoundSchema.safeParse(error).success) {
            const queued = markCleanupPending(ref, "task-deleted", Date.now());

            await store.save(queued);

            const outcome = await deliverCleanup(queued);

            reconciled += 1;

            if (outcome === "cleaned") cleaned += 1;
            else if (outcome === "pending") pending += 1;
          }
        }
      });
    }

    return { reconciled, cleaned, pending };
  }

  async function finishTask(taskId: string, session?: string) {
    const refs = (await store.listByTask(taskId)).filter((ref) => {
      if (ref.state === "closed") return false;

      if (session) {
        return ref.sessionId.toLowerCase() === session.toLowerCase() || ref.sessionName === session;
      }

      return true;
    });

    const cleaned: string[] = [];
    const pending: string[] = [];
    const preserved: string[] = [];

    for (const ref of refs) {
      await serializeForHost(ref.machineId, async () => {
        const queued = markCleanupPending(ref, "task-finished", Date.now());

        if (queued === ref && ref.state !== "cleanup_pending") {
          preserved.push(ref.sessionId);

          return;
        }

        await store.save(queued);

        const outcome = await deliverCleanup(queued);

        if (outcome === "cleaned") cleaned.push(ref.sessionId);
        else if (outcome === "pending") pending.push(ref.sessionId);
        else preserved.push(ref.sessionId);
      });
    }

    return { cleaned, pending, preserved };
  }

  const handlers: PluginRpcHandlers<typeof rpcContract> = {
    async up(input) {
      const machineId = await resolveHost(input.machine, input.taskId);
      const actorId = input.actor ?? DEFAULT_ACTOR;

      return serializeForHost(machineId, async () => {
        const args = [
          "up",
          input.backend,
          "--name",
          input.name,
          "--actor",
          actorId,
          "--task",
          input.taskId,
        ];

        if (input.url) args.push("--url", input.url);

        if (input.browserProfile) {
          args.push("--browser-profile", input.browserProfile);
        }

        if (input.keep) args.push("--keep");

        const res = await execOnHost(machineId, args, 180_000);

        if (!res.ok || !res.data) {
          throw new Error(res.errorMessage ?? `Failed to start RunShelf browser on ${machineId}`);
        }

        const payload = runshelfPayloadSchema.safeParse(res.data);

        if (!payload.success || !payload.data.sessionID) {
          throw new Error("RunShelf did not return a sessionID");
        }

        const control = payload.data.control;
        const now = Date.now();

        const ref: SessionReference = {
          machineId,
          sessionId: payload.data.sessionID,
          sessionName: payload.data.name ?? input.name,
          backend: input.backend,
          taskId: input.taskId,
          actorId,
          ownershipEpoch: control?.epoch ?? 0,
          retentionPolicy: control?.browserRetention ?? "temporary",
          profileName: control?.browserProfileName ?? input.browserProfile ?? null,
          state: "available",
          cleanupReason: null,
          createdAt: now,
          updatedAt: now,
          lastRenewedAt: now,
          lastVerifiedAt: now,
        };

        await store.save(ref);

        return { reference: ref, result: res.data };
      });
    },
    async list(input) {
      const all = await store.listAll();

      return {
        references: all.filter((ref) => {
          if (ref.state === "closed") return false;

          if (input.taskId && ref.taskId !== input.taskId) return false;

          if (input.machineId && ref.machineId !== input.machineId) return false;

          return true;
        }),
      };
    },
    inspect: ({ taskId, session }) =>
      runOnReference(taskId, session, (ref) => ["inspect", ref.sessionId], false),
    navigate: ({ taskId, session, url, diff, full }) =>
      runOnReference(
        taskId,
        session,
        (ref) => [
          "browser",
          "navigate",
          ref.sessionId,
          "--url",
          url,
          ...(full ? ["--full"] : diff ? ["--diff"] : []),
        ],
        true,
      ),
    snapshot: ({ taskId, session, diff, full }) =>
      runOnReference(
        taskId,
        session,
        (ref) => [
          "browser",
          "snapshot",
          ref.sessionId,
          ...(full ? ["--full"] : diff ? ["--diff"] : []),
        ],
        false,
      ),
    click: ({ taskId, session, ref: nodeRef, selector, x, y, diff, full }) =>
      runOnReference(
        taskId,
        session,
        (target) => [
          "browser",
          "click",
          target.sessionId,
          ...(nodeRef ? ["--ref", nodeRef] : []),
          ...(selector ? ["--selector", selector] : []),
          ...(x !== undefined && y !== undefined ? ["--x", String(x), "--y", String(y)] : []),
          ...(full ? ["--full"] : diff ? ["--diff"] : []),
        ],
        true,
      ),
    type: ({ taskId, session, ref: nodeRef, selector, text, submit, diff, full }) =>
      runOnReference(
        taskId,
        session,
        (target) => [
          "browser",
          "type",
          target.sessionId,
          ...(nodeRef ? ["--ref", nodeRef] : []),
          ...(selector ? ["--selector", selector] : []),
          "--text",
          text,
          ...(submit ? ["--submit"] : []),
          ...(full ? ["--full"] : diff ? ["--diff"] : []),
        ],
        true,
      ),
    eval: ({ taskId, session, expr }) =>
      runOnReference(
        taskId,
        session,
        (ref) => ["browser", "eval", ref.sessionId, "--expr", expr],
        true,
      ),
    wait: ({ taskId, session, selector, text, timeoutSeconds }) =>
      runOnReference(
        taskId,
        session,
        (ref) => [
          "browser",
          "wait",
          ref.sessionId,
          ...(selector ? ["--selector", selector] : []),
          ...(text ? ["--text", text] : []),
          ...(timeoutSeconds ? ["--timeout", `${timeoutSeconds}s`] : []),
        ],
        false,
      ),
    console: ({ taskId, session, sinceLast }) =>
      runOnReference(
        taskId,
        session,
        (ref) => ["browser", "console", ref.sessionId, ...(sinceLast ? ["--since-last"] : [])],
        false,
      ),
    network: ({ taskId, session, sinceLast }) =>
      runOnReference(
        taskId,
        session,
        (ref) => ["browser", "network", ref.sessionId, ...(sinceLast ? ["--since-last"] : [])],
        false,
      ),
    screenshot: ({ taskId, session, output, maxWidth, format, quality }) =>
      runOnReference(
        taskId,
        session,
        (ref) => [
          "screenshot",
          ref.sessionId,
          "--output",
          output,
          ...(maxWidth ? ["--max-width", String(maxWidth)] : []),
          ...(format ? ["--format", format] : []),
          ...(quality ? ["--quality", String(quality)] : []),
        ],
        false,
      ),
    peek: ({ taskId, session, output }) =>
      runOnReference(
        taskId,
        session,
        (ref) => ["peek", ref.sessionId, ...(output ? ["--output", output] : [])],
        false,
      ),
    promote: ({ taskId, session, browserProfile, keep }) =>
      runOnReference(
        taskId,
        session,
        (ref) => [
          "browser",
          "promote",
          ref.sessionId,
          ...(browserProfile ? ["--browser-profile", browserProfile] : []),
          ...(keep ? ["--keep"] : []),
        ],
        true,
      ),
    stop: ({ taskId, session }) =>
      runOnReference(taskId, session, (ref) => ["stop", ref.sessionId], true),
    release: ({ taskId, session }) =>
      runOnReference(taskId, session, (ref) => ["control", "release", ref.sessionId], true),
    finish: ({ taskId, session }) => finishTask(taskId, session),
    async profilesList({ machine, backend, actor }) {
      const hostId = await resolveHost(machine, "global");

      const res = await execOnHost(hostId, [
        "profile",
        "list",
        ...(backend ? [backend] : []),
        "--actor",
        actor ?? DEFAULT_ACTOR,
      ]);

      if (!res.ok) throw new Error(res.errorMessage ?? "profile list failed");

      return { result: res.data ?? {} };
    },
    async profilesDelete({ machine, name, backend, actor }) {
      const hostId = await resolveHost(machine, "global");

      const res = await execOnHost(hostId, [
        "profile",
        "delete",
        name,
        ...(backend ? [backend] : []),
        "--actor",
        actor ?? DEFAULT_ACTOR,
      ]);

      if (!res.ok) throw new Error(res.errorMessage ?? "profile delete failed");

      return { result: res.data ?? {} };
    },
    reconcile: (input) => reconcileAll(input),
  };

  api.rpc.register(rpcContract, handlers);
  api.cli.register(createRunShelfCli(handlers));

  api.agents.configure(() => ({
    tools: [],
    skills: ["runshelf-omnyo"],
    instructions:
      "Use `omnyo runshelf` for cross-machine RunShelf browser sessions. Pass `--machine <host>` on `up` when targeting another connected Mac; subsequent calls route automatically to the hosting machine. Never recreate a browser on another machine while its host is offline.",
  }));

  api.events.on("experimental_host.disconnected", async ({ host: down }) => {
    const refs = await store.listByMachine(down.id);

    for (const ref of refs) {
      await store.save(markUnavailable(ref, Date.now()));
    }
  });

  api.events.on("experimental_host.connected", async ({ host: up }) => {
    await reconcileAll({ machineId: up.id });
  });

  for (const event of ["thread.archived", "thread.deleted"] as const) {
    api.events.on(event, async ({ thread }) => {
      await finishTask(thread.id);
    });
  }

  api.background.service("restart-reconcile", {
    async start() {
      try {
        await reconcileAll();
      } catch (error) {
        api.log.warn(
          `RunShelf restart reconciliation failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  });

  api.background.schedule("reconcile", "*/3 * * * *", async () => {
    await reconcileAll();
  });
}

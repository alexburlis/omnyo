import {
  housekeepingStageBudget,
  hasHousekeepingBudget,
} from "./housekeeping-budget.js";
import { randomUUID } from "node:crypto";
import type { ManagedState } from "./managed-contract.js";
import { recoverySummary } from "./managed-recovery-preview.js";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  defaultHousekeepingBudget,
  housekeepingHealthSchema,
  type HousekeepingHealth,
  housekeepingHostContract,
  housekeepingHostSignals,
  housekeepingHostStateSchema,
  type HousekeepingAdapterPreview,
  type HousekeepingBudget,
  type HousekeepingHostState,
  type HousekeepingRun,
  type HousekeepingStage,
  type HousekeepingSource,
} from "./housekeeping-contract.js";

const KEY = "housekeeping.hosts.v1";

const FAILURES_KEY = "housekeeping.failures.v1";

const HEALTH_KEY = "housekeeping.health.v1";

export function describeBlockedScratch(
  blocked: ReadonlyArray<{
    hold: { code: string } | null;
    snapshot: { logicalBytes: number } | null;
  }>,
) {
  if (!blocked.length) return "";

  const recorded = blocked.filter((item) => item.hold?.code !== "path-missing");
  const missing = blocked.length - recorded.length;

  const logical = recorded.reduce(
    (sum, item) => sum + (item.snapshot?.logicalBytes ?? 0),
    0,
  );

  return `${blocked.length} approved allocations held. ${missing} missing paths excluded from ${logical} recorded logical bytes. Check managed cleanup.`;
}

export function summarizeCleanup(
  hostId: string,
  run: HousekeepingRun,
  previous?: HousekeepingHealth,
): HousekeepingHealth | undefined {
  if (
    run.mode !== "apply" ||
    run.finishedAt === null ||
    previous?.runId === run.id
  )
    return previous;

  const issues = run.stages
    .filter(
      (s) =>
        s.state === "held" ||
        s.state === "failed" ||
        (s.state === "deferred" &&
          (s.name !== "local-policy" || run.registrationRevision !== null)),
    )
    .map((s) => ({
      name: s.name,
      reason: s.reason ?? s.state,
      runs:
        1 + (previous?.issues.find((old) => old.name === s.name)?.runs ?? 0),
    }));

  if (!issues.length && (run.state === "held" || run.state === "failed"))
    issues.push({
      name: "housekeeping",
      reason: run.reason ?? run.state,
      runs:
        1 +
        (previous?.issues.find((old) => old.name === "housekeeping")?.runs ??
          0),
    });
  const reportedBytes = run.stages.reduce((sum, s) => sum + (s.bytes ?? 0), 0);

  return {
    hostId,
    runId: run.id,
    checkedAt: run.finishedAt,
    issues,
    reportedBytes,
    unmeasured: run.stages.some((s) => s.bytes === null),
    lastRemovalAt:
      reportedBytes > 0 || run.stages.some((s) => (s.items ?? 0) > 0)
        ? run.finishedAt
        : (previous?.lastRemovalAt ?? null),
  };
}

const INTERVAL = 60 * 60_000;

const recordsSchema = z.array(housekeepingHostStateSchema).max(1000);

const failuresSchema = z
  .array(z.object({ hostId: z.string(), message: z.string() }).strict())
  .max(1000);

function stage(
  name: string,
  state: HousekeepingStage["state"],
  reason: string | null = null,
  items: number | null = 0,
  bytes: number | null = 0,
): HousekeepingStage {
  return { name, state, reason, items, bytes };
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

export function createHousekeepingService(
  api: PluginApi,
  options: {
    reconcileManaged: (
      hostId: string,
    ) => Promise<
      Pick<ManagedState, "failures"> &
        Partial<Pick<ManagedState, "policy" | "allocations">>
    >;
    reconcileWorktrees?: (
      hostId: string,
      mode: "preview" | "apply",
    ) => Promise<HousekeepingStage>;
    now?: () => number;
  },
) {
  const worker = api.hosts.experimental_client({
    contract: housekeepingHostContract,
    experimental_signals: housekeepingHostSignals,
  });

  const now = options.now ?? Date.now;
  let queue: Promise<unknown> = Promise.resolve();
  const pendingStarts = new Map<string, Promise<HousekeepingHostState>>();
  let disposed = false;

  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(() => {
      if (disposed) throw new Error("Storage & retention is disabled.");

      return operation();
    });

    queue = result.catch(() => undefined);

    return result;
  }

  function changed() {
    api.realtime.publish("housekeeping-changed", null);
  }

  async function records() {
    return recordsSchema.parse((await api.storage.kv.get(KEY)) ?? []);
  }

  async function health() {
    return z
      .array(housekeepingHealthSchema)
      .parse((await api.storage.kv.get(HEALTH_KEY)) ?? []);
  }

  async function failures() {
    return failuresSchema.parse((await api.storage.kv.get(FAILURES_KEY)) ?? []);
  }

  async function recordFailure(hostId: string, message: string | null) {
    const previous = await failures();
    const next = previous.filter((entry) => entry.hostId !== hostId);

    if (message !== null) next.push({ hostId, message });

    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      await api.storage.kv.set(FAILURES_KEY, next);
      changed();
    }

    if (message !== null) {
      const item = await local(hostId);

      if (item.currentRun !== null && item.currentRun.reason !== message) {
        item.currentRun = {
          ...item.currentRun,
          state: "held",
          reason: message,
        };
        await save(item);
      }
    }
  }

  async function save(item: HousekeepingHostState) {
    const stored = await records();
    const index = stored.findIndex((value) => value.hostId === item.hostId);

    if (index < 0) stored.push(item);
    else stored[index] = item;
    const before = await api.storage.kv.get(KEY);

    if (JSON.stringify(before) !== JSON.stringify(stored)) {
      await api.storage.kv.set(KEY, stored);
      changed();
    }
  }

  async function local(hostId: string): Promise<HousekeepingHostState> {
    return (
      (await records()).find((item) => item.hostId === hostId) ?? {
        hostId,
        registration: null,
        currentRun: null,
        lastRun: null,
        nextRunAt: null,
      }
    );
  }

  async function finish(
    item: HousekeepingHostState,
    hostRun: HousekeepingRun,
  ): Promise<HousekeepingHostState> {
    const previous = item.currentRun;

    if (previous === null || previous.id !== hostRun.id) return item;

    const coordinatorManaged = new Set([
      "unused-plugin-artifacts",
      "managed-scratch",
      ...(options.reconcileWorktrees ? ["worktrees"] : []),
    ]);

    let run: HousekeepingRun = {
      ...hostRun,
      reserved:
        previous.stages.some(
          (entry) => entry.name === "unused-plugin-artifacts",
        ) &&
        (previous.reserved.items > 0 || previous.reserved.bytes > 0)
          ? previous.reserved
          : hostRun.reserved,
      stages: [
        ...hostRun.stages,
        ...previous.stages.filter(
          (entry) =>
            coordinatorManaged.has(entry.name) &&
            !hostRun.stages.some((hostStage) => hostStage.name === entry.name),
        ),
      ],
    };

    if (
      run.state === "planned" ||
      run.state === "running" ||
      hostRun.reserved.items > 0 ||
      hostRun.reserved.bytes > 0 ||
      run.stages.some(
        (entry) =>
          entry.state === "running" && !coordinatorManaged.has(entry.name),
      )
    ) {
      item.currentRun = run;
      await save(item);

      return item;
    }

    const stagesToRun = [
      "unused-plugin-artifacts",
      "managed-scratch",
      ...(options.reconcileWorktrees ? ["worktrees"] : []),
    ];

    for (const name of stagesToRun) {
      const existing = run.stages.find((entry) => entry.name === name);

      if (existing !== undefined) {
        if (existing.state === "running")
          run = {
            ...run,
            state: "held",
            reason:
              "A coordinator stage has an uncertain result and was not replayed.",
            stages: run.stages.map((entry) =>
              entry.name === name
                ? {
                    ...entry,
                    state: "held",
                    reason:
                      "The previous coordinator stopped before its receipt.",
                  }
                : entry,
            ),
          };
        continue;
      }

      run = { ...run, stages: [...run.stages, stage(name, "running")] };
      item.currentRun = run;
      await save(item);
      let outcome: HousekeepingStage;

      try {
        if (name === "worktrees" && options.reconcileWorktrees) {
          outcome = await options.reconcileWorktrees(item.hostId, run.mode);
        } else if (name === "managed-scratch") {
          if (run.mode === "preview")
            outcome = stage(
              name,
              "deferred",
              "Managed scratch is inspected through its existing managed status. Preview does not reconcile or remove it.",
            );
          else {
            const managed = await options.reconcileManaged(item.hostId);

            const failures =
              managed.policy?.budgetScope === "machine"
                ? managed.failures.filter((f) => f.hostId === item.hostId)
                : managed.failures;

            const local =
              managed.allocations?.filter((a) => a.hostId === item.hostId) ??
              [];

            const blocked = local.filter(
              (a) => a.phase === "approved" && a.hold !== null,
            );

            const recovery = recoverySummary(local);

            const details = [
              failures.length
                ? `Managed reconciliation reported ${failures.length} ${failures.length === 1 ? "failure" : "failures"}. Check managed inventory and host availability.`
                : "",
              describeBlockedScratch(blocked),
              recovery.total
                ? `${recovery.total} ${recovery.total === 1 ? "allocation needs" : "allocations need"} recovery review. ${recovery.recordedLogicalBytes} recorded logical bytes, ${recovery.unmeasured} unmeasured. Use managed recovery-preview.`
                : "",
            ]
              .filter(Boolean)
              .join(" ");

            outcome = details
              ? stage(name, "held", details, null, null)
              : stage(name, "complete", null, null, null);
          }
        } else {
          const otherOwner = (await records()).some(
            (entry) =>
              entry.hostId !== item.hostId &&
              entry.currentRun !== null &&
              entry.currentRun.stages.some(
                (value) => value.name === "unused-plugin-artifacts",
              ) &&
              (entry.currentRun.reserved.items > 0 ||
                entry.currentRun.reserved.bytes > 0),
          );

          const budget = housekeepingStageBudget(
            run,
            "unused-plugin-artifacts",
            now(),
          );

          const { maxItems, maxBytes } = budget;

          if (otherOwner)
            outcome = stage(
              name,
              "held",
              "Another maintenance run holds an unresolved coordinator cache cleanup reservation.",
            );
          else if (!hasHousekeepingBudget(budget))
            outcome = stage(
              name,
              "deferred",
              "The run budget is exhausted before this stage.",
            );
          else {
            const preview = await api.sdk.plugins.experimental_pruneCache({
              dryRun: true,
              maxItems,
              maxBytes,
            });

            if (
              preview.budget?.maxItems !== maxItems ||
              preview.budget.maxBytes !== maxBytes
            )
              outcome = stage(
                name,
                "held",
                "Coordinator update required for bounded plugin cache cleanup.",
              );
            else {
              if (run.mode === "apply") {
                run = {
                  ...run,
                  reserved: { items: maxItems, bytes: maxBytes },
                };
                item.currentRun = run;
                await save(item);
              }

              if (
                run.mode === "apply" &&
                now() - run.startedAt >= run.budget.budgetSeconds * 1000
              ) {
                run = { ...run, reserved: { items: 0, bytes: 0 } };
                outcome = stage(
                  name,
                  "deferred",
                  "The admission window expired before cache removal.",
                );
              } else {
                const result =
                  run.mode === "preview"
                    ? preview
                    : await api.sdk.plugins.experimental_pruneCache({
                        dryRun: false,
                        maxItems,
                        maxBytes,
                      });

                if (
                  result.budget?.maxItems !== maxItems ||
                  result.budget.maxBytes !== maxBytes
                )
                  throw new Error("The bounded cleanup receipt is uncertain.");
                run = { ...run, reserved: { items: 0, bytes: 0 } };
                outcome = stage(
                  name,
                  "complete",
                  null,
                  result.removed.length,
                  result.bytes,
                );
              }
            }
          }
        }
      } catch (error) {
        outcome = stage(
          name,
          "held",
          `This maintenance stage could not produce a verified terminal receipt: ${errorMessage(error)}`,
        );
      }

      run = {
        ...run,
        stages: run.stages.map((entry) =>
          entry.name === name ? outcome : entry,
        ),
      };
      item.currentRun = run;
      await save(item);
    }

    if (run.reserved.items > 0 || run.reserved.bytes > 0) {
      item.currentRun = {
        ...run,
        state: "held",
        reason:
          "The coordinator cleanup outcome is uncertain. Its budget reservation remains held without replay.",
      };
      await save(item);

      return item;
    }

    if (
      run.stages.some(
        (entry) => entry.state === "held" || entry.state === "failed",
      )
    )
      run = {
        ...run,
        state: "held",
        reason: run.reason ?? "One or more maintenance stages remain held.",
      };
    run = { ...run, finishedAt: now() };

    if (run.mode === "apply") {
      const all = await health();

      const next = summarizeCleanup(
        item.hostId,
        run,
        all.find((h) => h.hostId === item.hostId),
      );

      if (next)
        await api.storage.kv.set(HEALTH_KEY, [
          ...all.filter((h) => h.hostId !== item.hostId),
          next,
        ]);
    }

    item.lastRun = run;
    item.currentRun = null;

    if (run.mode === "apply") item.nextRunAt = now() + INTERVAL;
    await save(item);

    return item;
  }

  async function refresh(hostId: string) {
    const item = await local(hostId);
    const host = await worker.call("housekeepingHostState", null, { hostId });
    item.registration = host.registration;
    await recordFailure(hostId, null);

    if (item.currentRun !== null) {
      let run: HousekeepingRun;

      try {
        run = await worker.call(
          "housekeepingHostRun",
          { id: item.currentRun.id },
          { hostId },
        );
      } catch (error) {
        if (
          errorMessage(error) ===
          "The cleanup run is unknown. It was not replayed."
        ) {
          console.warn(
            "[housekeeping] clearing stale unknown run from host state",
            { hostId, runId: item.currentRun.id },
          );
          item.currentRun = null;

          if (host.currentRun !== null) item.currentRun = host.currentRun;

          if (host.lastRun !== null && item.lastRun?.id !== host.lastRun.id)
            item.lastRun = host.lastRun;
          await save(item);

          return item;
        }

        throw error;
      }

      return finish(item, run);
    }

    if (host.currentRun !== null) item.currentRun = host.currentRun;

    if (host.lastRun !== null && item.lastRun?.id !== host.lastRun.id)
      item.lastRun = host.lastRun;
    await save(item);

    return item;
  }

  async function start(
    hostId: string,
    budget: HousekeepingBudget,
    mode: "preview" | "apply",
  ) {
    const item = await refresh(hostId);

    if (item.currentRun !== null) return item;

    const run: HousekeepingRun = {
      id: randomUUID(),
      mode,
      state: "planned",
      startedAt: now(),
      finishedAt: null,
      registrationRevision: item.registration?.revision ?? null,
      bindingsDigest: item.registration?.bindingsDigest ?? null,
      budget,
      reserved: { items: 0, bytes: 0 },
      stages: [],
      reason: null,
    };

    item.currentRun = run;
    await save(item);

    try {
      await worker.call("housekeepingHostStart", { run }, { hostId });
    } catch {
      item.currentRun = {
        ...run,
        state: "held",
        reason:
          "The host launch response is uncertain. Status will reconcile this exact run without replay.",
      };
      await save(item);
    }

    return item;
  }

  const unsubscribe = worker.experimental_onSignal("changed", (event) => {
    if (disposed) return;
    void serial(async () => {
      try {
        await refresh(event.hostId);
      } catch (error) {
        const message = errorMessage(error);
        console.warn("[housekeeping] signal refresh failed", {
          hostId: event.hostId,
          error: message,
        });
        await recordFailure(
          event.hostId,
          `The host maintenance receipt could not be inspected (${message}). The existing run and reservations remain held without replay.`,
        );
      }
    });
  });

  api.onDispose(() => {
    disposed = true;
    unsubscribe();
  });

  function requestStart(
    input: { hostId: string; budget: HousekeepingBudget },
    mode: "apply" | "preview",
  ) {
    const pending = pendingStarts.get(input.hostId);

    if (pending !== undefined) return pending;
    const operation = serial(() => start(input.hostId, input.budget, mode));
    pendingStarts.set(input.hostId, operation);
    void operation
      .finally(() => {
        if (pendingStarts.get(input.hostId) === operation)
          pendingStarts.delete(input.hostId);
      })
      .catch(() => undefined);

    return operation;
  }

  return {
    health,
    status: () =>
      serial(async () => {
        const stored = await records();
        const savedFailures = await failures();
        let connected: Awaited<ReturnType<typeof api.sdk.hosts.list>> = [];

        const liveFailures = new Map(
          savedFailures.map((entry) => [entry.hostId, entry.message]),
        );

        try {
          connected = await api.sdk.hosts.list();
        } catch (error) {
          const message = errorMessage(error);
          console.warn("[housekeeping] host directory unavailable", {
            error: message,
          });
          liveFailures.set(
            "coordinator",
            `The current host directory is unavailable: ${message}`,
          );
        }

        const liveEligible = new Set(
          connected
            .filter(
              (host) =>
                host.status === "connected" && host.type === "persistent",
            )
            .map((host) => host.id),
        );

        const storedById = new Map(stored.map((item) => [item.hostId, item]));

        const ids = [
          ...new Set([...stored.map((item) => item.hostId), ...liveEligible]),
        ];

        const hosts: HousekeepingHostState[] = [];

        for (const hostId of ids) {
          const existing = storedById.get(hostId);

          const snapshot: HousekeepingHostState = existing
            ? { ...existing }
            : {
                hostId,
                registration: null,
                currentRun: null,
                lastRun: null,
                nextRunAt: null,
              };

          if (!liveEligible.has(hostId)) {
            hosts.push(snapshot);
            continue;
          }

          try {
            const host = await worker.call("housekeepingHostState", null, {
              hostId,
            });

            snapshot.registration = host.registration;

            if (snapshot.currentRun !== null) {
              const hostRun = await worker.call(
                "housekeepingHostRun",
                { id: snapshot.currentRun.id },
                { hostId },
              );

              const keepCoordinatorReservation =
                snapshot.currentRun.stages.some(
                  (entry) => entry.name === "unused-plugin-artifacts",
                ) &&
                (snapshot.currentRun.reserved.items > 0 ||
                  snapshot.currentRun.reserved.bytes > 0);

              const hasCoordinatorHold = snapshot.currentRun.stages.some(
                (entry) =>
                  !hostRun.stages.some((h) => h.name === entry.name) &&
                  (entry.state === "held" || entry.state === "failed"),
              );

              snapshot.currentRun = {
                ...hostRun,
                state:
                  keepCoordinatorReservation || hasCoordinatorHold
                    ? snapshot.currentRun.state
                    : hostRun.state,
                reason:
                  keepCoordinatorReservation || hasCoordinatorHold
                    ? (snapshot.currentRun.reason ?? hostRun.reason)
                    : hostRun.reason,
                reserved: keepCoordinatorReservation
                  ? snapshot.currentRun.reserved
                  : hostRun.reserved,
                stages: [
                  ...hostRun.stages,
                  ...snapshot.currentRun.stages.filter(
                    (entry) =>
                      !hostRun.stages.some((h) => h.name === entry.name),
                  ),
                ],
              };
            } else if (host.currentRun !== null) {
              snapshot.currentRun = host.currentRun;
            }

            if (
              host.lastRun !== null &&
              snapshot.lastRun?.id !== host.lastRun.id
            ) {
              snapshot.lastRun = host.lastRun;
            }

            liveFailures.delete(hostId);
            hosts.push(snapshot);
          } catch (error) {
            const message = errorMessage(error);
            console.warn("[housekeeping] status probe failed", {
              hostId,
              error: message,
            });
            liveFailures.set(
              hostId,
              `The host could not be inspected (${message}). Existing run ownership and reservations remain held without replay.`,
            );
            hosts.push(snapshot);
          }
        }

        return {
          hosts,
          failures: [...liveFailures.entries()].map(([hostId, message]) => ({
            hostId,
            message,
          })),
        };
      }),
    run: (input: { hostId: string; budget: HousekeepingBudget }) =>
      requestStart(input, "apply"),
    preview: (input: { hostId: string; budget: HousekeepingBudget }) =>
      requestStart(input, "preview"),
    adapterPreview: (
      input: HousekeepingSource & { hostId: string },
    ): Promise<HousekeepingAdapterPreview> =>
      serial(async () => {
        const { hostId, ...source } = input;

        return {
          hostId,
          ...(await worker.call("housekeepingHostAdapterPreview", source, {
            hostId,
          })),
        };
      }),
    adapterAdopt: (input: {
      hostId: string;
      revision: number;
      previewDigest: string;
    }) =>
      serial(async () => {
        const { hostId, ...confirmation } = input;
        await worker.call("housekeepingHostAdapterAdopt", confirmation, {
          hostId,
        });
        const item = await refresh(hostId);
        item.nextRunAt = now() + INTERVAL;
        await save(item);

        return item;
      }),
    adapterRemove: (input: {
      hostId: string;
      revision: number;
      previewDigest: string;
    }) =>
      serial(async () => {
        const { hostId, ...confirmation } = input;
        await worker.call("housekeepingHostAdapterRemove", confirmation, {
          hostId,
        });

        return refresh(hostId);
      }),
    reconcile: (selectedHost?: string) =>
      serial(async () => {
        let connected;

        try {
          connected = await api.sdk.hosts.list();
          await recordFailure("coordinator", null);
        } catch (error) {
          const message = errorMessage(error);
          console.warn("[housekeeping] reconcile host list failed", {
            error: message,
          });
          await recordFailure(
            "coordinator",
            `The current host directory is unavailable (${message}). Maintenance discovery remains held.`,
          );

          return;
        }

        const online = new Set(
          connected
            .filter(
              (host) =>
                host.status === "connected" && host.type === "persistent",
            )
            .map((host) => host.id),
        );

        const inScope = (hostId: string) =>
          selectedHost === undefined || hostId === selectedHost;

        for (const hostId of online) {
          if (!inScope(hostId)) continue;
          const item = await local(hostId);

          if (item.nextRunAt === null) {
            item.nextRunAt = now();
            await save(item);
          }
        }

        const stored = await records();

        for (const item of stored) {
          if (!inScope(item.hostId)) continue;

          if (
            item.currentRun === null &&
            (item.nextRunAt === null || item.nextRunAt > now())
          )
            continue;

          if (!online.has(item.hostId)) {
            await recordFailure(
              item.hostId,
              "The maintenance host is offline. Its existing run and reservations remain held until reconnect.",
            );
            continue;
          }

          try {
            const current = await refresh(item.hostId);

            if (
              current.currentRun === null &&
              current.nextRunAt !== null &&
              current.nextRunAt <= now()
            )
              await start(
                item.hostId,
                { ...defaultHousekeepingBudget },
                "apply",
              );
          } catch (error) {
            const message = errorMessage(error);
            console.warn("[housekeeping] reconcile host refresh failed", {
              hostId: item.hostId,
              error: message,
            });
            await recordFailure(
              item.hostId,
              `The host maintenance receipt could not be inspected (${message}). The existing run and reservations remain held without replay.`,
            );
          }
        }
      }),
  };
}

export type HousekeepingService = ReturnType<typeof createHousekeepingService>;

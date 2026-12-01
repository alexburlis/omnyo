import { randomUUID } from "node:crypto";
import type { z } from "zod";
import {
  cuaConsumerAction,
  cuaKeepAction,
  cuaReconcileAction,
  cuaRegistration,
  type CuaConsumerAction,
  type CuaInventory,
  type CuaResource,
  type CuaRuntimeConfig,
  type CuaStopInput,
  type CuaStopResult,
} from "./cua-contract";
import {
  cuaBootstrapHold,
  cuaResourceView,
  cuaStopHold,
  isCuaReleaseDue,
  sameCuaRuntime,
} from "./cua-policy";
import type { CuaStore } from "./cua-store";

type CuaConsumer = CuaResource["consumers"][number];

export type CuaLifecycle =
  | { kind: "active"; consumers: CuaConsumer[] }
  | { kind: "idle"; idleSince: number | null; lastHoldReason: string | null }
  | { kind: "stopping"; requestedAt: number; idleSince: number | null }
  | { kind: "uncertain"; requestedAt: number; reason: string; idleSince: number | null }
  | { kind: "stopped"; completedAt: number };

export type CuaLifecycleEvent =
  | { type: "recover-interrupted" }
  | { type: "acquire"; consumer: CuaConsumer }
  | { type: "release"; consumerId: string; at: number }
  | { type: "expire-consumers"; remaining: CuaConsumer[]; at: number }
  | { type: "keep-updated"; at: number }
  | { type: "hold"; reason: string }
  | { type: "begin-stop"; requestedAt: number }
  | { type: "stop-finished"; result: CuaStopResult; at: number }
  | { type: "reconcile"; outcome: "running" | "stopped"; at: number };

const NON_STABLE_ERROR =
  "The Cua resource is stopping, stopped, or has an uncertain shutdown outcome.";

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export function decodeCuaLifecycle(resource: CuaResource): CuaLifecycle {
  switch (resource.transition.kind) {
    case "stable":
      if (resource.consumers.length > 0) return { kind: "active", consumers: resource.consumers };

      return {
        kind: "idle",
        idleSince: resource.idleSince,
        lastHoldReason: resource.lastHoldReason,
      };

    case "stopping":
      return {
        kind: "stopping",
        requestedAt: resource.transition.requestedAt,
        idleSince: resource.idleSince,
      };

    case "uncertain":
      return {
        kind: "uncertain",
        requestedAt: resource.transition.requestedAt,
        reason: resource.transition.reason,
        idleSince: resource.idleSince,
      };

    case "stopped":
      return { kind: "stopped", completedAt: resource.transition.completedAt };

    default:
      return assertNever(resource.transition);
  }
}

export function encodeCuaLifecycle(resource: CuaResource, lifecycle: CuaLifecycle): CuaResource {
  switch (lifecycle.kind) {
    case "active":
      return {
        ...resource,
        consumers: lifecycle.consumers,
        idleSince: null,
        lastHoldReason: null,
        transition: { kind: "stable" },
      };

    case "idle":
      return {
        ...resource,
        consumers: [],
        idleSince: lifecycle.idleSince,
        lastHoldReason: lifecycle.lastHoldReason,
        transition: { kind: "stable" },
      };

    case "stopping":
      return {
        ...resource,
        consumers: [],
        idleSince: lifecycle.idleSince,
        lastHoldReason: null,
        transition: { kind: "stopping", requestedAt: lifecycle.requestedAt },
      };

    case "uncertain":
      return {
        ...resource,
        consumers: [],
        idleSince: lifecycle.idleSince,
        lastHoldReason: null,
        transition: {
          kind: "uncertain",
          requestedAt: lifecycle.requestedAt,
          reason: lifecycle.reason,
        },
      };

    case "stopped":
      return {
        ...resource,
        consumers: [],
        idleSince: null,
        lastHoldReason: null,
        transition: { kind: "stopped", completedAt: lifecycle.completedAt },
      };

    default:
      return assertNever(lifecycle);
  }
}

export function transitionCuaLifecycle(
  lifecycle: CuaLifecycle,
  event: CuaLifecycleEvent,
): CuaLifecycle {
  switch (event.type) {
    case "recover-interrupted":
      switch (lifecycle.kind) {
        case "stopping":
          return {
            kind: "uncertain",
            requestedAt: lifecycle.requestedAt,
            reason:
              "Housekeeping restarted during a shutdown. Reconcile the resource before retrying.",
            idleSince: lifecycle.idleSince,
          };

        case "active":
        case "idle":
        case "uncertain":
        case "stopped":
          return lifecycle;

        default:
          return assertNever(lifecycle);
      }

    case "acquire":
      switch (lifecycle.kind) {
        case "active":
          if (lifecycle.consumers.some((item) => item.id === event.consumer.id)) return lifecycle;

          return { kind: "active", consumers: [...lifecycle.consumers, event.consumer] };

        case "idle":
        case "stopped":
          return { kind: "active", consumers: [event.consumer] };

        case "stopping":
        case "uncertain":
          throw new Error(NON_STABLE_ERROR);

        default:
          return assertNever(lifecycle);
      }

    case "release":
      switch (lifecycle.kind) {
        case "active": {
          const remaining = lifecycle.consumers.filter((item) => item.id !== event.consumerId);

          if (remaining.length === lifecycle.consumers.length) return lifecycle;

          return remaining.length > 0
            ? { kind: "active", consumers: remaining }
            : { kind: "idle", idleSince: event.at, lastHoldReason: null };
        }

        case "idle":
          return lifecycle;

        case "stopping":
        case "uncertain":
        case "stopped":
          throw new Error(NON_STABLE_ERROR);

        default:
          return assertNever(lifecycle);
      }

    case "expire-consumers":
      switch (lifecycle.kind) {
        case "active":
          if (event.remaining.length === lifecycle.consumers.length) return lifecycle;

          return event.remaining.length > 0
            ? { kind: "active", consumers: event.remaining }
            : { kind: "idle", idleSince: event.at, lastHoldReason: null };

        case "idle":
        case "stopping":
        case "uncertain":
        case "stopped":
          return lifecycle;

        default:
          return assertNever(lifecycle);
      }

    case "keep-updated":
      switch (lifecycle.kind) {
        case "active":
          return lifecycle;

        case "idle":
          return { kind: "idle", idleSince: event.at, lastHoldReason: null };

        case "stopping":
        case "uncertain":
        case "stopped":
          throw new Error(NON_STABLE_ERROR);

        default:
          return assertNever(lifecycle);
      }

    case "hold":
      switch (lifecycle.kind) {
        case "idle":
          return { kind: "idle", idleSince: lifecycle.idleSince, lastHoldReason: event.reason };

        case "active":
        case "stopping":
        case "uncertain":
        case "stopped":
          return lifecycle;

        default:
          return assertNever(lifecycle);
      }

    case "begin-stop":
      switch (lifecycle.kind) {
        case "idle":
          return {
            kind: "stopping",
            requestedAt: event.requestedAt,
            idleSince: lifecycle.idleSince,
          };

        case "active":
        case "stopping":
        case "uncertain":
        case "stopped":
          return lifecycle;

        default:
          return assertNever(lifecycle);
      }

    case "stop-finished":
      switch (lifecycle.kind) {
        case "stopping":
          switch (event.result.kind) {
            case "stopped":
              return { kind: "stopped", completedAt: event.at };

            case "held":
              return {
                kind: "idle",
                idleSince: lifecycle.idleSince,
                lastHoldReason: event.result.reason,
              };

            case "uncertain":
              return {
                kind: "uncertain",
                requestedAt: lifecycle.requestedAt,
                reason: event.result.reason,
                idleSince: lifecycle.idleSince,
              };

            default:
              return assertNever(event.result);
          }

        case "active":
        case "idle":
        case "uncertain":
        case "stopped":
          return lifecycle;

        default:
          return assertNever(lifecycle);
      }

    case "reconcile":
      switch (lifecycle.kind) {
        case "stopping":
        case "uncertain":
          return event.outcome === "stopped"
            ? { kind: "stopped", completedAt: event.at }
            : { kind: "idle", idleSince: event.at, lastHoldReason: null };

        case "active":
        case "idle":
        case "stopped":
          return lifecycle;

        default:
          return assertNever(lifecycle);
      }

    default:
      return assertNever(event);
  }
}

export interface CuaHost {
  inspect(hostId: string, config?: CuaRuntimeConfig): Promise<CuaInventory>;
  stop(hostId: string, input: CuaStopInput): Promise<CuaStopResult>;
  reconcile(hostId: string, vm: CuaResource["vm"]): Promise<"running" | "stopped" | "unknown">;
}

export function createCuaService({
  store,
  host,
  ownerStatus,
  now = Date.now,
}: {
  store: CuaStore;
  host: CuaHost;
  ownerStatus: (ownerThreadId: string) => Promise<"finished" | "active" | "unknown">;
  now?: () => number;
}) {
  let queue: Promise<void> = Promise.resolve();
  let recovered = false;

  function exclusive<T>(work: () => Promise<T> | T): Promise<T> {
    const result = queue.then(async () => {
      if (!recovered) {
        for (const resource of store.list()) {
          const lifecycle = decodeCuaLifecycle(resource);
          const next = transitionCuaLifecycle(lifecycle, { type: "recover-interrupted" });

          if (next !== lifecycle) store.save(encodeCuaLifecycle(resource, next));
        }

        recovered = true;
      }

      return work();
    });

    queue = result.then(
      () => {},
      () => {},
    );

    return result;
  }

  function requireResource(id: string): CuaResource {
    const resource = store.get(id);

    if (resource === null) throw new Error("The Cua resource is not registered.");

    return resource;
  }

  function requireOwner(resource: CuaResource, ownerThreadId: string): void {
    if (resource.ownerThreadId !== ownerThreadId)
      throw new Error("Only the registered owner can change this Cua resource.");
  }

  function save(resource: CuaResource) {
    store.save(resource);

    return cuaResourceView(resource, now());
  }

  function action(input: CuaConsumerAction, acquire: boolean) {
    const checked = cuaConsumerAction.parse(input);

    return exclusive(async () => {
      const resource = requireResource(checked.resourceId);
      const lifecycle = decodeCuaLifecycle(resource);
      const allowResume = acquire && lifecycle.kind === "stopped";

      if (allowResume) {
        requireOwner(resource, checked.ownerThreadId);

        if (resource.ownership !== "managed")
          throw new Error("Only a previously managed resource can be reacquired after shutdown.");
        const inspection = await host.inspect(resource.hostId, resource.config);

        const sandbox = inspection.sandboxes.find(
          (candidate) =>
            candidate.name === resource.sandbox.name &&
            candidate.containerId === resource.sandbox.containerId &&
            candidate.createdAt === resource.sandbox.createdAt,
        );

        if (sandbox === undefined)
          throw new Error("The original Cua sandbox identity could not be verified after resume.");

        if (
          inspection.vm === null ||
          (inspection.vm.pid === resource.vm.pid &&
            inspection.vm.startedAt === resource.vm.startedAt)
        )
          throw new Error(
            `${NON_STABLE_ERROR} A stopped Cua resource must be resumed into a verified new virtual machine instance.`,
          );
        const hold = cuaBootstrapHold(sandbox);

        if (hold !== null) throw new Error(hold);

        const timestamp = now();

        const next = transitionCuaLifecycle(lifecycle, {
          type: "acquire",
          consumer: {
            id: checked.consumerId,
            ownerThreadId: checked.ownerThreadId,
            acquiredAt: timestamp,
          },
        });

        return save({
          ...encodeCuaLifecycle(resource, next),
          vm: inspection.vm,
          sandbox,
          lastObserved: { at: timestamp, memory: inspection.memory },
        });
      }

      if (lifecycle.kind !== "active" && lifecycle.kind !== "idle")
        throw new Error(NON_STABLE_ERROR);

      const existing =
        lifecycle.kind === "active"
          ? lifecycle.consumers.find((item) => item.id === checked.consumerId)
          : undefined;

      if (existing !== undefined && existing.ownerThreadId !== checked.ownerThreadId)
        throw new Error("The Cua consumer belongs to another owner.");

      if (acquire) {
        const inspection = await host.inspect(resource.hostId, resource.config);

        if (
          inspection.vm?.pid !== resource.vm.pid ||
          inspection.vm.startedAt !== resource.vm.startedAt
        )
          throw new Error("The Cua virtual machine identity changed.");

        if (
          !inspection.sandboxes.some(
            (sandbox) =>
              sandbox.name === resource.sandbox.name &&
              sandbox.containerId === resource.sandbox.containerId &&
              sandbox.createdAt === resource.sandbox.createdAt,
          )
        )
          throw new Error("The Cua sandbox identity changed.");

        if (existing !== undefined) return cuaResourceView(resource, now());

        const timestamp = now();

        const next = transitionCuaLifecycle(lifecycle, {
          type: "acquire",
          consumer: {
            id: checked.consumerId,
            ownerThreadId: checked.ownerThreadId,
            acquiredAt: timestamp,
          },
        });

        return save({
          ...encodeCuaLifecycle(resource, next),
          lastObserved: { at: timestamp, memory: inspection.memory },
        });
      }

      if (existing === undefined) return cuaResourceView(resource, now());

      const next = transitionCuaLifecycle(lifecycle, {
        type: "release",
        consumerId: checked.consumerId,
        at: now(),
      });

      return save(encodeCuaLifecycle(resource, next));
    });
  }

  return {
    register(input: z.input<typeof cuaRegistration>) {
      const checked = cuaRegistration.parse(input);

      return exclusive(async () => {
        const observation = await host.inspect(checked.hostId);
        const sandbox = observation.sandboxes.find((item) => item.name === checked.sandboxName);

        if (sandbox === undefined || observation.vm === null)
          throw new Error(
            "The Cua sandbox and virtual machine must both have a verified running identity.",
          );
        const age = now() - Date.parse(sandbox.createdAt);

        if (checked.ownership === "managed" && (age < 0 || age > 120_000))
          throw new Error(
            "Only a sandbox created within the past two minutes can be registered as managed. Older sandboxes remain observed only.",
          );

        const bootstrapHold = checked.ownership === "managed" ? cuaBootstrapHold(sandbox) : null;

        if (bootstrapHold !== null) throw new Error(bootstrapHold);

        if (
          store
            .list(checked.hostId)
            .some(
              (item) =>
                item.config.home === observation.config.home &&
                item.sandbox.name === sandbox.name &&
                decodeCuaLifecycle(item).kind !== "stopped",
            )
        )
          throw new Error("This Cua sandbox already has a resource owner.");
        const timestamp = now();

        return save({
          id: randomUUID(),
          hostId: checked.hostId,
          ownerThreadId: checked.ownerThreadId,
          ownership: checked.ownership,
          config: observation.config,
          vm: observation.vm,
          sandbox,
          consumers: [
            {
              id: checked.initialConsumerId,
              ownerThreadId: checked.ownerThreadId,
              acquiredAt: timestamp,
            },
          ],
          keepRequested: false,
          idleGraceMs: checked.idleGraceMs,
          idleSince: null,
          lastHoldReason: null,
          lastObserved: { at: timestamp, memory: observation.memory },
          transition: { kind: "stable" },
          registeredAt: timestamp,
        });
      });
    },
    acquire(input: CuaConsumerAction) {
      return action(input, true);
    },
    release(input: CuaConsumerAction) {
      return action(input, false);
    },
    keep(input: z.infer<typeof cuaKeepAction>) {
      const checked = cuaKeepAction.parse(input);

      return exclusive(() => {
        const resource = requireResource(checked.resourceId);
        const lifecycle = decodeCuaLifecycle(resource);

        if (lifecycle.kind !== "active" && lifecycle.kind !== "idle")
          throw new Error(NON_STABLE_ERROR);

        requireOwner(resource, checked.ownerThreadId);

        if (resource.keepRequested === checked.keep) return cuaResourceView(resource, now());

        const next = transitionCuaLifecycle(lifecycle, { type: "keep-updated", at: now() });

        return save({
          ...encodeCuaLifecycle(resource, next),
          keepRequested: checked.keep,
        });
      });
    },
    list(input: { hostId?: string } = {}) {
      return exclusive(() => ({
        resources: store.list(input.hostId).map((resource) => cuaResourceView(resource, now())),
      }));
    },
    observe(input: { hostId: string }) {
      return exclusive(() => host.inspect(input.hostId));
    },
    reconcile(input: z.infer<typeof cuaReconcileAction>) {
      const checked = cuaReconcileAction.parse(input);

      return exclusive(async () => {
        const resource = requireResource(checked.resourceId);
        requireOwner(resource, checked.ownerThreadId);
        const lifecycle = decodeCuaLifecycle(resource);

        if (lifecycle.kind !== "uncertain" && lifecycle.kind !== "stopping")
          return cuaResourceView(resource, now());
        const outcome = await host.reconcile(resource.hostId, resource.vm);

        if (outcome === "unknown") return cuaResourceView(resource, now());

        const timestamp = now();

        for (const related of store.list(resource.hostId).filter((item) => {
          const itemLifecycle = decodeCuaLifecycle(item);

          return (
            sameCuaRuntime(resource, item) &&
            item.vm.pid === resource.vm.pid &&
            item.vm.startedAt === resource.vm.startedAt &&
            (itemLifecycle.kind === "uncertain" || itemLifecycle.kind === "stopping")
          );
        })) {
          const next = transitionCuaLifecycle(decodeCuaLifecycle(related), {
            type: "reconcile",
            outcome,
            at: timestamp,
          });

          save(encodeCuaLifecycle(related, next));
        }

        return cuaResourceView(requireResource(resource.id), now());
      });
    },
    sweep({ allowStop }: { allowStop: boolean }) {
      return exclusive(async () => {
        const outcomes: Array<{ resourceId: string; result: CuaStopResult }> = [];

        for (const resource of store.list()) {
          const lifecycle = decodeCuaLifecycle(resource);

          if (lifecycle.kind !== "active") continue;
          const consumers = [];

          for (const consumer of lifecycle.consumers) {
            let status: "finished" | "active" | "unknown";

            try {
              status = await ownerStatus(consumer.ownerThreadId);
            } catch {
              status = "unknown";
            }

            if (status !== "finished") consumers.push(consumer);
          }

          const next = transitionCuaLifecycle(lifecycle, {
            type: "expire-consumers",
            remaining: consumers,
            at: now(),
          });

          if (next !== lifecycle) save(encodeCuaLifecycle(resource, next));
        }

        if (!allowStop) return { outcomes };
        const visited = new Set<string>();

        for (const resource of store.list()) {
          const runtimeKey = `${resource.hostId}:${resource.config.home}`;

          if (visited.has(runtimeKey) || !isCuaReleaseDue(resource, now())) continue;
          visited.add(runtimeKey);

          const related = store
            .list(resource.hostId)
            .filter(
              (candidate) =>
                sameCuaRuntime(resource, candidate) &&
                decodeCuaLifecycle(candidate).kind !== "stopped",
            );

          if (
            !related.every(
              (candidate) =>
                isCuaReleaseDue(candidate, now()) &&
                candidate.vm.pid === resource.vm.pid &&
                candidate.vm.startedAt === resource.vm.startedAt,
            )
          ) {
            const held = transitionCuaLifecycle(decodeCuaLifecycle(resource), {
              type: "hold",
              reason: "Another registered sandbox or consumer retains the shared virtual machine.",
            });

            save(encodeCuaLifecycle(resource, held));
            continue;
          }

          let inspection: CuaInventory;

          try {
            inspection = await host.inspect(resource.hostId, resource.config);
          } catch {
            for (const candidate of related) {
              const held = transitionCuaLifecycle(decodeCuaLifecycle(candidate), {
                type: "hold",
                reason: "Cua inspection failed before shutdown.",
              });

              save(encodeCuaLifecycle(candidate, held));
            }

            continue;
          }

          const observedAt = now();

          const stopInput = {
            config: resource.config,
            vm: resource.vm,
            sandboxes: related.map((candidate) => candidate.sandbox),
          };

          const hold = cuaStopHold(stopInput, inspection);

          if (hold !== null) {
            for (const candidate of related) {
              const held = transitionCuaLifecycle(decodeCuaLifecycle(candidate), {
                type: "hold",
                reason: hold,
              });

              save({
                ...encodeCuaLifecycle(candidate, held),
                lastObserved: { at: observedAt, memory: inspection.memory },
              });
            }

            continue;
          }

          const requestedAt = now();
          const stoppingCandidates: Array<{ resource: CuaResource; lifecycle: CuaLifecycle }> = [];

          for (const candidate of related) {
            const stopping = transitionCuaLifecycle(decodeCuaLifecycle(candidate), {
              type: "begin-stop",
              requestedAt,
            });

            const saved = {
              ...encodeCuaLifecycle(candidate, stopping),
              lastObserved: { at: observedAt, memory: inspection.memory },
            };

            save(saved);
            stoppingCandidates.push({ resource: saved, lifecycle: stopping });
          }

          let result: CuaStopResult;

          try {
            result = await host.stop(resource.hostId, stopInput);
          } catch {
            result = {
              kind: "uncertain",
              reason:
                "The host did not return a verified shutdown outcome. Reconcile before retrying.",
            };
          }

          for (const entry of stoppingCandidates) {
            const next = transitionCuaLifecycle(entry.lifecycle, {
              type: "stop-finished",
              result,
              at: now(),
            });

            save(encodeCuaLifecycle(entry.resource, next));
            outcomes.push({ resourceId: entry.resource.id, result });
          }
        }

        return { outcomes };
      });
    },
    settled() {
      return queue;
    },
  };
}

export type CuaService = ReturnType<typeof createCuaService>;

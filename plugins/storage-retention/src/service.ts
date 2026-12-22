import { readThreads } from "./sdk-data.js";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { policySchema, runSchema, type Policy, type Run } from "./contract.js";
import { selectCandidates, type RetentionThread } from "./policy.js";
import { hostStorageContract } from "./host-contract.js";

const DEFAULT_POLICY: Policy = {
  archiveAfterDays: null,
  deleteAfterDays: null,
  deleteStorageOnArchive: false,
  deleteDevDataOnCheckoutRemoval: false,
};

const BATCH_LIMIT = 50;

const UNINSPECTABLE_COOLDOWN_MS = 6 * 60 * 60_000;

const UNINSPECTABLE_ROOTS_KEY = "retention.uninspectableRoots.v1";

const MAX_UNINSPECTABLE_ROOTS = 500;

type RetentionServiceState = "idle" | "sweeping" | "disposed";

interface UninspectableRoot {
  retryAfter: number;
  threadUpdatedAt: number;
  reason: string;
}

interface SweepInspectionCache {
  threadsById: Map<string, RetentionThread>;
  uninspectableHosts: Map<string, unknown>;
  uninspectableEnvs: Map<string, unknown>;
  hostRoots: Map<string, string>;
  envToHost: Map<string, string>;
  environmentsLoaded: boolean;
}

function extractErrorDetails(error: unknown): {
  status: number | null;
  hostId: string | null;
  message: string;
} {
  const message = error instanceof Error ? error.message : String(error);

  if (typeof error !== "object" || error === null) {
    return { status: null, hostId: null, message };
  }

  const record = error as {
    status?: unknown;
    hostId?: unknown;
    body?: { status?: unknown; hostId?: unknown } | null;
  };

  const status =
    typeof record.status === "number"
      ? record.status
      : typeof record.body?.status === "number"
        ? record.body.status
        : null;

  const hostId =
    typeof record.hostId === "string"
      ? record.hostId
      : typeof record.body?.hostId === "string"
        ? record.body.hostId
        : null;

  return { status, hostId, message };
}

/** Returns true when storage inspection failed due to HTTP 502 / no known storage location. */
function isNoKnownStorageLocationError(error: unknown): boolean {
  const { status, message } = extractErrorDetails(error);

  return status === 502 || /no known storage location/i.test(message);
}

/** Returns true when storage inspection failed due to HTTP 409 / unavailable environment. */
function isEnvironmentUnavailableError(error: unknown): boolean {
  const { status, message } = extractErrorDetails(error);

  return status === 409 || /environment is unavailable/i.test(message);
}

/** Returns true when an inspection failure should place the root thread in a 6h cooldown. */
function isCooldownInspectError(error: unknown): boolean {
  return (
    isEnvironmentUnavailableError(error) || isNoKnownStorageLocationError(error)
  );
}

export function createService(api: PluginApi) {
  const worker = api.hosts.experimental_client({
    contract: hostStorageContract,
  });

  let serviceState: RetentionServiceState = "idle";

  let uninspectableRootsLoaded = false;

  const uninspectableRoots = new Map<string, UninspectableRoot>();

  async function ensureUninspectableRootsLoaded() {
    if (uninspectableRootsLoaded) return;
    uninspectableRootsLoaded = true;

    try {
      const saved = await api.storage.kv.get(UNINSPECTABLE_ROOTS_KEY);

      if (saved === null || typeof saved !== "object" || Array.isArray(saved))
        return;

      for (const [rootId, raw] of Object.entries(saved)) {
        if (
          raw !== null &&
          typeof raw === "object" &&
          !Array.isArray(raw) &&
          typeof (raw as UninspectableRoot).retryAfter === "number" &&
          typeof (raw as UninspectableRoot).threadUpdatedAt === "number" &&
          typeof (raw as UninspectableRoot).reason === "string"
        ) {
          uninspectableRoots.set(rootId, raw as UninspectableRoot);
        }
      }
    } catch {}
  }

  async function saveUninspectableRoots() {
    try {
      const entries = [...uninspectableRoots.entries()]
        .sort((left, right) => right[1].retryAfter - left[1].retryAfter)
        .slice(0, MAX_UNINSPECTABLE_ROOTS);

      await api.storage.kv.set(
        UNINSPECTABLE_ROOTS_KEY,
        Object.fromEntries(entries),
      );
    } catch {}
  }

  const isDisposed = () => serviceState === "disposed";

  api.onDispose(() => {
    serviceState = "disposed";
  });

  function requireActive() {
    if (isDisposed())
      throw new Error("Storage & retention plugin is disabled.");
  }

  async function readPolicy() {
    const stored = await api.storage.kv.get("policy");

    return stored === null || stored === undefined
      ? DEFAULT_POLICY
      : policySchema.parse(stored);
  }

  async function state() {
    const [policy, lastRun] = await Promise.all([
      readPolicy(),
      api.storage.kv.get("lastRun"),
    ]);

    return {
      policy,
      lastRun: lastRun == null ? null : runSchema.parse(lastRun),
    };
  }

  async function loadEnvironmentsForSweep(cache: SweepInspectionCache) {
    if (cache.environmentsLoaded) return;
    cache.environmentsLoaded = true;

    try {
      for (let offset = 0; ; offset += 500) {
        const page = await api.sdk.environments.list({ limit: 500, offset });

        for (const env of page) {
          cache.envToHost.set(env.id, env.hostId);
        }

        if (page.length < 500) break;
      }
    } catch {
      return;
    }
  }

  async function retainsStorage(
    memberIds: readonly string[],
    cache?: SweepInspectionCache,
  ) {
    const byHost = new Map<string, string[]>();

    for (const threadId of memberIds) {
      const envId = cache?.threadsById.get(threadId)?.environmentId ?? null;

      if (cache && envId !== null) {
        const cachedEnvError = cache.uninspectableEnvs.get(envId);

        if (cachedEnvError !== undefined) throw cachedEnvError;

        const knownHostId = cache.envToHost.get(envId);

        if (knownHostId !== undefined) {
          const cachedHostError = cache.uninspectableHosts.get(knownHostId);

          if (cachedHostError !== undefined) throw cachedHostError;
        }
      }

      let location: { hostId: string; storageRootPath: string };

      try {
        location = await api.sdk.threads.storageLocation({ threadId });
      } catch (error) {
        if (cache && isNoKnownStorageLocationError(error)) {
          if (envId !== null) {
            cache.uninspectableEnvs.set(envId, error);
            await loadEnvironmentsForSweep(cache);
          }

          const { hostId: errorHostId } = extractErrorDetails(error);

          const resolvedHostId =
            errorHostId ??
            (envId !== null ? cache.envToHost.get(envId) : undefined);

          if (resolvedHostId !== undefined) {
            cache.uninspectableHosts.set(resolvedHostId, error);
          }
        }

        throw error;
      }

      if (cache && envId !== null) {
        cache.envToHost.set(envId, location.hostId);
      }

      if (cache) {
        const cachedHostError = cache.uninspectableHosts.get(location.hostId);

        if (cachedHostError !== undefined) throw cachedHostError;
      }

      const names = byHost.get(location.hostId) ?? [];
      names.push(threadId);
      byHost.set(location.hostId, names);
    }

    for (const [hostId, names] of byHost) {
      const cachedHostError = cache?.uninspectableHosts.get(hostId);

      if (cachedHostError !== undefined) throw cachedHostError;

      let rootPath = cache?.hostRoots.get(hostId);

      if (rootPath === undefined) {
        let host: Awaited<ReturnType<typeof api.sdk.hosts.get>>;

        try {
          host = await api.sdk.hosts.get({ hostId });
        } catch (error) {
          if (cache && isNoKnownStorageLocationError(error)) {
            cache.uninspectableHosts.set(hostId, error);

            if (
              memberIds.some(
                (id) => cache.threadsById.get(id)?.environmentId !== null,
              )
            ) {
              await loadEnvironmentsForSweep(cache);
            }
          }

          throw error;
        }

        if (host.threadStorageRootPath === null) {
          const error = new Error(
            "Retention cannot inspect this machine's thread storage",
          );

          if (cache) {
            cache.uninspectableHosts.set(hostId, error);

            if (
              memberIds.some(
                (id) => cache.threadsById.get(id)?.environmentId !== null,
              )
            ) {
              await loadEnvironmentsForSweep(cache);
            }
          }

          throw error;
        }

        rootPath = host.threadStorageRootPath;
        cache?.hostRoots.set(hostId, rootPath);
      }

      const inspected = await worker.call(
        "retainedEntries",
        { rootPath, names },
        { hostId },
      );

      if (inspected.retained.length > 0) return true;
    }

    return false;
  }

  async function handoffExpiryToken(rootId: string, ids: Set<string>) {
    const { handoffDeletion } = await api.sdk.threads.childSummary({
      threadId: rootId,
    });

    if (
      !handoffDeletion ||
      handoffDeletion.incomplete !== false ||
      handoffDeletion.blockedReason ||
      handoffDeletion.memberIds.length !== ids.size ||
      !handoffDeletion.memberIds.every((id) => ids.has(id))
    )
      return undefined;

    return handoffDeletion.expiryToken;
  }

  async function candidates(
    policy: Policy,
    sweepCache?: SweepInspectionCache,
    deleteLimit?: number,
  ) {
    await ensureUninspectableRootsLoaded();
    const now = Date.now();
    const threads = await readThreads(api);
    const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
    const result = selectCandidates(threads, policy, now);
    const deletions: typeof result.delete = [];
    let dirtyCooldowns = false;

    for (const [rootId, entry] of uninspectableRoots) {
      const rootThread = threadsById.get(rootId);

      if (
        now >= entry.retryAfter ||
        rootThread === undefined ||
        rootThread.deletedAt !== null ||
        rootThread.updatedAt > entry.threadUpdatedAt
      ) {
        uninspectableRoots.delete(rootId);
        dirtyCooldowns = true;
      }
    }

    const cache: SweepInspectionCache = sweepCache ?? {
      threadsById,
      uninspectableHosts: new Map(),
      uninspectableEnvs: new Map(),
      hostRoots: new Map(),
      envToHost: new Map(),
      environmentsLoaded: false,
    };

    cache.threadsById = threadsById;

    for (const group of result.delete) {
      if (deleteLimit !== undefined && deletions.length >= deleteLimit) break;

      const rootUpdatedAt = threadsById.get(group.rootId)?.updatedAt ?? 0;
      const cooldown = uninspectableRoots.get(group.rootId);

      if (
        cooldown !== undefined &&
        now < cooldown.retryAfter &&
        rootUpdatedAt <= cooldown.threadUpdatedAt
      ) {
        continue;
      }

      try {
        if (
          group.handoff &&
          !(await handoffExpiryToken(group.rootId, new Set(group.memberIds)))
        )
          continue;

        if (!(await retainsStorage(group.memberIds, cache))) {
          if (uninspectableRoots.delete(group.rootId)) dirtyCooldowns = true;
          deletions.push(group);
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);

        if (isCooldownInspectError(error)) {
          uninspectableRoots.set(group.rootId, {
            retryAfter: now + UNINSPECTABLE_COOLDOWN_MS,
            threadUpdatedAt: rootUpdatedAt,
            reason,
          });
          dirtyCooldowns = true;
        }

        api.log.warn(
          `Kept ${group.rootId}: its storage could not be inspected: ${reason}`,
        );
      }
    }

    if (dirtyCooldowns) await saveUninspectableRoots();

    return { archive: result.archive, delete: deletions };
  }

  async function preview(policy: Policy) {
    requireActive();
    const result = await candidates(policy);

    const count = (groups: typeof result.archive) =>
      new Set(groups.flatMap((group) => group.memberIds)).size;

    return {
      archiveCount: count(result.archive),
      deleteCount: count(result.delete),
    };
  }

  async function configure(policy: Policy) {
    requireActive();
    await api.storage.kv.set("policy", policySchema.parse(policy));
    api.realtime.publish("policy-changed", null);

    return state();
  }

  async function sweep() {
    if (serviceState !== "idle") return;
    serviceState = "sweeping";

    try {
      const policy = await readPolicy();

      if (policy.archiveAfterDays === null && policy.deleteAfterDays === null)
        return;

      const sweepCache: SweepInspectionCache = {
        threadsById: new Map(),
        uninspectableHosts: new Map(),
        uninspectableEnvs: new Map(),
        hostRoots: new Map(),
        envToHost: new Map(),
        environmentsLoaded: false,
      };

      const selected = await candidates(policy, sweepCache, BATCH_LIMIT);

      const run: Run = {
        ranAt: Date.now(),
        archivedCount: 0,
        deletedCount: 0,
        failedCount: 0,
      };

      for (const action of ["archive", "delete"] as const) {
        for (const candidate of selected[action].slice(0, BATCH_LIMIT)) {
          if (isDisposed()) return;
          const current = await readPolicy();

          if (isDisposed()) return;

          if (
            current.archiveAfterDays !== policy.archiveAfterDays ||
            current.deleteAfterDays !== policy.deleteAfterDays
          )
            break;

          try {
            const fresh = selectCandidates(
              await readThreads(api),
              current,
              Date.now(),
            )[action].find((entry) => entry.rootId === candidate.rootId);

            if (isDisposed()) return;

            if (fresh === undefined) continue;

            let handoffToken: string | undefined;

            if (action === "delete") {
              const ids = new Set(fresh.memberIds);

              if (
                candidate.handoff !== fresh.handoff ||
                candidate.memberIds.length !== ids.size ||
                !candidate.memberIds.every((id) => ids.has(id))
              )
                continue;

              if (fresh.handoff) {
                handoffToken = await handoffExpiryToken(fresh.rootId, ids);

                if (!handoffToken) continue;
              }
            }

            if (
              action === "delete" &&
              (await retainsStorage(fresh.memberIds, sweepCache))
            )
              continue;

            if (action === "archive") {
              const result = await api.sdk.threads.archive({
                threadId: candidate.rootId,
              });

              run.archivedCount += result.archivedThreadIds.length;
            } else {
              if (isDisposed() || current.deleteAfterDays === null) break;
              const latest = await readPolicy();

              if (
                isDisposed() ||
                latest.deleteAfterDays !== current.deleteAfterDays
              )
                break;
              await api.sdk.threads.delete({
                ...(handoffToken && { handoffToken }),
                archivedBefore: Date.now() - current.deleteAfterDays * 86400000,
                threadId: candidate.rootId,
                childThreadsConfirmed: true,
              });
              run.deletedCount += fresh.memberIds.length;
            }
          } catch (error) {
            run.failedCount++;
            api.log.warn(
              `Could not ${action} ${candidate.rootId}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }

      if (!isDisposed()) {
        await api.storage.kv.set("lastRun", run);
        api.realtime.publish("changed", null);
      }
    } finally {
      if (serviceState === "sweeping") {
        serviceState = "idle";
      }
    }
  }

  return { state, preview, configure, sweep };
}

export type Service = ReturnType<typeof createService>;

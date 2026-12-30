import { createHash } from "node:crypto";
import {
  getEnvironment,
  getHost,
  getThread,
  listPublicHosts,
  type HostRow,
} from "@omnyo/db";
import { createAsyncTtlMemo } from "../lib/async-ttl-memo.js";
import type {
  HostDaemonOnlineRpcResult,
  HostDaemonSkillTree,
} from "@omnyo/host-daemon-contract";
import type { SkillSummary } from "@omnyo/server-contract";
import { ApiError } from "../../errors.js";
import type { WorkSessionDeps } from "../../types.js";
import { activeUseGrants } from "../hosts/host-sharing.js";
import {
  callHostOnlineRpc,
  callHostRetryableOnlineRpc,
} from "../hosts/online-rpc.js";
import { assertHostAllowedForActiveCaller } from "../hosts/caller-host-scope.js";
import { hashSkillTreeEntries } from "./injected-skills.js";

const DEVICE_SKILL_SOURCE_TIMEOUT_MS = 10_000;

const DEVICE_SKILL_HOT_PATH_TIMEOUT_MS = 1_500;

const DEVICE_SKILL_INVENTORY_TTL_MS = 5 * 60_000;

const DEVICE_SKILL_FAILURE_COOLDOWN_MS = 60_000;

export interface DeviceSkill {
  id: string;
  sourceId: string;
  sessionId?: string;
  hostId: string;
  name: string;
  description: string;
}

function personal(
  deps: WorkSessionDeps,
  host: HostRow | null,
  owner: string,
): host is HostRow {
  return (
    !!host &&
    host.ownerUserId === owner &&
    host.type === "persistent" &&
    host.phase === "active" &&
    host.destroyedAt === null &&
    host.executionEnabled === 1 &&
    host.availability === "available" &&
    activeUseGrants(deps.db, [host.id]).length === 0
  );
}

export function available(
  deps: WorkSessionDeps,
  host: HostRow | null,
  owner: string,
): host is HostRow {
  if (!host) return false;

  const session = deps.hub.getDaemonSessionIdForHost(host.id);

  return (
    personal(deps, host, owner) &&
    session !== null &&
    deps.hub.getVerifiedDaemonIsolation(session) === null
  );
}

export function isCurrentDevice(
  deps: WorkSessionDeps,
  skill: DeviceSkill,
  owner: string | undefined,
) {
  return (
    !!owner &&
    skill.sessionId === deps.hub.getDaemonSessionIdForHost(skill.hostId) &&
    available(deps, getHost(deps.db, skill.hostId), owner)
  );
}

function stableId(hostId: string, sourceId: string) {
  return (
    "skill_" +
    createHash("sha256")
      .update("device\0" + hostId + "\0" + sourceId)
      .digest("hex")
  );
}

function newInventoryCache() {
  return createAsyncTtlMemo<
    string,
    HostDaemonOnlineRpcResult<"host.device_skills">
  >({
    ttlMs: DEVICE_SKILL_INVENTORY_TTL_MS,
    staleWhileRevalidate: true,
    maxEntries: 64,
  });
}

function keyHostId(key: string): string | null {
  try {
    const parsed = JSON.parse(key) as unknown;

    return Array.isArray(parsed) && typeof parsed[1] === "string"
      ? parsed[1]
      : null;
  } catch {
    return null;
  }
}

const inventories = new WeakMap<
  WorkSessionDeps["db"],
  ReturnType<typeof newInventoryCache>
>();

const failureCooldowns = new WeakMap<
  WorkSessionDeps["db"],
  Map<string, number>
>();

interface LastInventory {
  owner: string;
  expiresAt: number;
  names: string[];
}

const summaries = new WeakMap<
  WorkSessionDeps["db"],
  Map<string, LastInventory>
>();

export function sourceLabel(host: HostRow) {
  return (
    host.name
      .replace(/[\p{C}]/gu, "")
      .trim()
      .slice(0, 80) || "Personal machine"
  );
}

export function offlineSkills(
  deps: WorkSessionDeps,
  target: string,
  owner: string,
) {
  const hints: { name: string; label: string; expiresAt: number }[] = [];

  if (!available(deps, getHost(deps.db, target), owner)) return hints;
  const last = summaries.get(deps.db);

  if (!last) return hints;

  for (const [id, summary] of last) {
    if (summary.owner !== owner) continue;
    const host = getHost(deps.db, id);

    if (summary.expiresAt <= Date.now() || !personal(deps, host, owner)) {
      last.delete(id);
      continue;
    }

    if (deps.hub.getDaemonSessionIdForHost(id) !== null) continue;
    const label = sourceLabel(host);

    for (const name of summary.names)
      hints.push({ name, label, expiresAt: summary.expiresAt });
  }

  return hints;
}

const subscribedInventoryDbs = new WeakSet<WorkSessionDeps["db"]>();

function getInventoryState(deps: WorkSessionDeps) {
  let cache = inventories.get(deps.db);
  let last = summaries.get(deps.db);

  if (!last) {
    last = new Map();
    summaries.set(deps.db, last);
  }

  if (!cache) {
    cache = newInventoryCache();
    inventories.set(deps.db, cache);
  }

  let cooldowns = failureCooldowns.get(deps.db);

  if (!cooldowns) {
    cooldowns = new Map();
    failureCooldowns.set(deps.db, cooldowns);
  }

  if (
    !subscribedInventoryDbs.has(deps.db) &&
    typeof deps.hub.onChangedMessage === "function"
  ) {
    subscribedInventoryDbs.add(deps.db);
    deps.hub.onChangedMessage((message) => {
      if (
        message.entity === "host" &&
        !message.changes.includes("host-disconnected")
      ) {
        if (message.id === undefined) last.clear();
        else last.delete(message.id);
      }

      if (
        message.entity !== "host" ||
        (!message.changes.includes("host-connected") &&
          !message.changes.includes("host-disconnected"))
      ) {
        return;
      }

      if (message.id === undefined) {
        cache.clear();
        cooldowns.clear();

        return;
      }

      const changedHostId = message.id;
      cache.invalidateWhere((key) => keyHostId(key) === changedHostId);

      for (const key of cooldowns.keys()) {
        if (keyHostId(key) === changedHostId) cooldowns.delete(key);
      }
    });
  }

  return { cache, cooldowns, last };
}

function recordFailureCooldown(
  cooldowns: Map<string, number>,
  key: string,
  now = Date.now(),
): void {
  cooldowns.delete(key);
  cooldowns.set(key, now + DEVICE_SKILL_FAILURE_COOLDOWN_MS);

  while (cooldowns.size > 128) {
    const oldest = cooldowns.keys().next();

    if (oldest.done) break;
    cooldowns.delete(oldest.value);
  }
}

async function waitWithinHotPathBudget<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeout = new Promise<{ timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
    timer.unref?.();
  });

  try {
    return await Promise.race([
      promise.then((value) => ({ timedOut: false as const, value })),
      timeout,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function resolveDeviceSkills(
  deps: WorkSessionDeps,
  target: string,
  owner: string,
  occupied: Iterable<string>,
  refresh = true,
): Promise<DeviceSkill[]> {
  const skills = await resolveDeviceCandidates(deps, target, owner, refresh);
  const names = new Set(occupied);

  return skills.filter((skill) => {
    if (names.has(skill.name)) return false;
    names.add(skill.name);

    return true;
  });
}

export async function resolveDeviceCandidates(
  deps: WorkSessionDeps,
  target: string,
  owner: string,
  refresh = true,
  progress?: (batch: DeviceSkill[], incomplete: boolean) => void,
): Promise<DeviceSkill[]> {
  if (!available(deps, getHost(deps.db, target), owner)) return [];

  const hosts = listPublicHosts(deps.db, {
    ownerUserId: owner,
    type: "persistent",
  })
    .filter((host) => available(deps, host, owner))
    .sort(
      (a, b) =>
        Number(b.id === target) - Number(a.id === target) ||
        a.id.localeCompare(b.id),
    );

  const { cache, cooldowns, last } = getInventoryState(deps);

  const readHost = async (host: HostRow): Promise<DeviceSkill[]> => {
    const startedAt = Date.now();
    const session = deps.hub.getDaemonSessionIdForHost(host.id);

    if (!session) return [];
    const cacheKey = JSON.stringify([owner, host.id, session]);
    const cooldownUntil = cooldowns.get(cacheKey);

    if (cooldownUntil !== undefined) {
      if (cooldownUntil > startedAt) {
        progress?.([], true);

        return [];
      }

      cooldowns.delete(cacheKey);
    }

    const fetchInventory = cache
      .run(
        cacheKey,
        async () => {
          try {
            const result = await callHostOnlineRpc(deps, {
              hostId: host.id,
              expectedSessionId: session,
              timeoutMs: DEVICE_SKILL_SOURCE_TIMEOUT_MS,
              command: { type: "host.device_skills" },
            });

            if (
              session === deps.hub.getDaemonSessionIdForHost(host.id) &&
              available(deps, getHost(deps.db, host.id), owner)
            ) {
              last.delete(host.id);
              last.set(host.id, {
                owner,
                expiresAt: Date.now() + DEVICE_SKILL_INVENTORY_TTL_MS,
                names: [
                  ...new Set(
                    result.skills
                      .map((s) => s.name)
                      .filter((name) =>
                        /^(?!.*--)[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u.test(
                          name,
                        ),
                      ),
                  ),
                ].slice(0, 1000),
              });

              while (last.size > 64) last.delete(last.keys().next().value!);
            }

            cooldowns.delete(cacheKey);

            return result;
          } catch (error) {
            recordFailureCooldown(cooldowns, cacheKey);
            throw error;
          }
        },
        refresh,
      )
      .then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );

    const settled = refresh
      ? { timedOut: false as const, value: await fetchInventory }
      : await waitWithinHotPathBudget(
          fetchInventory,
          DEVICE_SKILL_HOT_PATH_TIMEOUT_MS,
        );

    if (settled.timedOut) {
      progress?.([], true);
      deps.logger.debug(
        {
          hostId: host.id,
          elapsedMs: Date.now() - startedAt,
          reason: "hot_path_budget",
        },
        "Device skill inventory deferred to background",
      );

      return [];
    }

    if (!settled.value.ok) {
      const error = settled.value.error;
      progress?.([], true);
      deps.logger.debug(
        {
          hostId: host.id,
          elapsedMs: Date.now() - startedAt,
          reason:
            error instanceof ApiError && error.body.code === "command_timeout"
              ? "timeout"
              : "unavailable",
        },
        "Device skill inventory unavailable",
      );

      return [];
    }

    const { skills } = settled.value.value;

    if (
      session !== deps.hub.getDaemonSessionIdForHost(host.id) ||
      !available(deps, getHost(deps.db, host.id), owner)
    )
      return [];

    const batch = skills.flatMap(({ id, name, description }) =>
      /^(?!.*--)[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u.test(name)
        ? [
            {
              id: stableId(host.id, id),
              sourceId: id,
              sessionId: session,
              name,
              description: description ?? name,
              hostId: host.id,
            },
          ]
        : [],
    );

    if (available(deps, getHost(deps.db, target), owner))
      progress?.(batch, skills.length >= 1000);

    return batch;
  };

  const batches: DeviceSkill[][] = [];
  let index = 0;

  const worker = async () => {
    while (index < hosts.length) {
      const position = index++;
      batches[position] = await readHost(hosts[position]!);
    }
  };

  await Promise.all(Array.from({ length: Math.min(8, hosts.length) }, worker));

  if (!available(deps, getHost(deps.db, target), owner)) return [];

  return batches.flat();
}

export function deviceSkillSummary(skill: DeviceSkill): SkillSummary {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    scope: "shared-user",
    provider: null,
    pluginId: null,
    manageable: false,
    registrySkillId: null,
    filePath: "device-skill:" + skill.id + "/SKILL.md",
  };
}

function unavailable() {
  return new ApiError(
    409,
    "device_skill_unavailable",
    "Device skill unavailable or changed. Refresh the catalog and check the source device.",
  );
}

export async function readDeviceSkill(
  deps: WorkSessionDeps,
  target: string,
  owner: string,
  skill: DeviceSkill,
): Promise<HostDaemonSkillTree> {
  assertHostAllowedForActiveCaller(target, "load a skill");

  const session = deps.hub.getDaemonSessionIdForHost(skill.hostId);

  const authorized = () =>
    (!skill.sessionId || session === skill.sessionId) &&
    session === deps.hub.getDaemonSessionIdForHost(skill.hostId) &&
    available(deps, getHost(deps.db, target), owner) &&
    available(deps, getHost(deps.db, skill.hostId), owner);

  if (!authorized() || stableId(skill.hostId, skill.sourceId) !== skill.id)
    throw unavailable();

  const tree = await callHostOnlineRpc(deps, {
    hostId: skill.hostId,
    expectedSessionId: session!,
    timeoutMs: DEVICE_SKILL_SOURCE_TIMEOUT_MS,
    command: {
      type: "host.export_device_skill",
      id: skill.sourceId,
      name: skill.name,
    },
  });

  const paths = new Set<string>();
  let size = 0;

  const entries = tree.entries.map((entry) => {
    if (
      paths.has(entry.path) ||
      entry.path
        .split("/")
        .some((part) => !part || part.startsWith(".") || /[\\:\0]/u.test(part))
    )
      throw unavailable();
    paths.add(entry.path);
    const bytes = Buffer.from(entry.contentBase64, "base64");
    size += bytes.length;

    if (paths.size > 1000 || size > 10 * 1024 * 1024) throw unavailable();

    return { path: entry.path, mode: entry.mode, bytes };
  });

  if (
    !authorized() ||
    !paths.has("SKILL.md") ||
    hashSkillTreeEntries(entries) !== tree.treeHash
  )
    throw unavailable();

  return tree;
}

export async function prepareDeviceSkillAttachment(
  deps: WorkSessionDeps,
  threadId: string,
  target: string,
  owner: string,
  skill: DeviceSkill,
  expectedRevision?: string,
) {
  const checkThread = () => {
    const thread = getThread(deps.db, threadId);

    if (
      !thread?.environmentId ||
      thread.ownerUserId !== owner ||
      getEnvironment(deps.db, thread.environmentId)?.hostId !== target ||
      !available(deps, getHost(deps.db, target), owner) ||
      !isCurrentDevice(deps, skill, owner)
    )
      throw unavailable();
  };

  checkThread();
  const tree = await readDeviceSkill(deps, target, owner, skill);

  if (expectedRevision && tree.treeHash !== expectedRevision)
    throw unavailable();
  const entry = tree.entries.find((item) => item.path === "SKILL.md");

  if (!entry) throw unavailable();
  checkThread();

  return async () => {
    checkThread();

    const { basePath } = await callHostRetryableOnlineRpc(deps, {
      hostId: target,
      timeoutMs: 10000,
      command: { type: "host.attach_device_skill", threadId, tree },
    });

    checkThread();

    return {
      basePath,
      content: Buffer.from(entry.contentBase64, "base64").toString("utf8"),
      revision: tree.treeHash,
    };
  };
}

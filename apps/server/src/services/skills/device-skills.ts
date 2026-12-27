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

export interface DeviceSkill {
  id: string;
  sourceId: string;
  hostId: string;
  name: string;
  description: string;
}

function available(
  deps: WorkSessionDeps,
  host: HostRow | null,
  owner: string,
): host is HostRow {
  if (!host) return false;

  const session = deps.hub.getDaemonSessionIdForHost(host.id);

  return (
    host.ownerUserId === owner &&
    host.type === "persistent" &&
    host.phase === "active" &&
    host.destroyedAt === null &&
    host.executionEnabled === 1 &&
    host.availability === "available" &&
    session !== null &&
    deps.hub.getVerifiedDaemonIsolation(session) === null &&
    activeUseGrants(deps.db, [host.id]).length === 0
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
  >({ ttlMs: 10000, maxEntries: 64 });
}

const inventories = new WeakMap<
  WorkSessionDeps["db"],
  ReturnType<typeof newInventoryCache>
>();

export async function resolveDeviceSkills(
  deps: WorkSessionDeps,
  target: string,
  owner: string,
  occupied: Iterable<string>,
  refresh = true,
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
        a.createdAt - b.createdAt ||
        a.id.localeCompare(b.id),
    );

  const cache = inventories.get(deps.db) ?? newInventoryCache();
  inventories.set(deps.db, cache);

  const batches = await Promise.all(
    hosts.map(async (host) => {
      const startedAt = Date.now();

      try {
        const session = deps.hub.getDaemonSessionIdForHost(host.id);

        if (!session) return [];

        const { skills } = await cache.run(
          JSON.stringify([owner, host.id, session]),
          () =>
            callHostOnlineRpc(deps, {
              hostId: host.id,
              expectedSessionId: session,
              timeoutMs: DEVICE_SKILL_SOURCE_TIMEOUT_MS,
              command: { type: "host.device_skills" },
            }),
          refresh,
        );

        if (
          session !== deps.hub.getDaemonSessionIdForHost(host.id) ||
          !available(deps, getHost(deps.db, host.id), owner)
        )
          return [];

        return skills.flatMap(({ id, name, description }) =>
          /^(?!.*--)[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u.test(name)
            ? [
                {
                  id: stableId(host.id, id),
                  sourceId: id,
                  name,
                  description: description ?? name,
                  hostId: host.id,
                },
              ]
            : [],
        );
      } catch (error) {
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
    }),
  );

  if (!available(deps, getHost(deps.db, target), owner)) return [];

  const names = new Set(occupied);

  return batches.flat().filter((skill) => {
    if (names.has(skill.name)) return false;
    names.add(skill.name);

    return true;
  });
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

  const authorized = () =>
    available(deps, getHost(deps.db, target), owner) &&
    available(deps, getHost(deps.db, skill.hostId), owner);

  if (!authorized() || stableId(skill.hostId, skill.sourceId) !== skill.id)
    throw unavailable();

  const tree = await callHostOnlineRpc(deps, {
    hostId: skill.hostId,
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

export async function attachDeviceSkill(
  deps: WorkSessionDeps,
  threadId: string,
  target: string,
  owner: string,
  skill: DeviceSkill,
) {
  const checkThread = () => {
    const thread = getThread(deps.db, threadId);

    if (
      !thread?.environmentId ||
      thread.ownerUserId !== owner ||
      getEnvironment(deps.db, thread.environmentId)?.hostId !== target ||
      !available(deps, getHost(deps.db, target), owner) ||
      !available(deps, getHost(deps.db, skill.hostId), owner)
    )
      throw unavailable();
  };

  checkThread();
  const tree = await readDeviceSkill(deps, target, owner, skill);
  const entry = tree.entries.find((item) => item.path === "SKILL.md");

  if (!entry) throw unavailable();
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
}

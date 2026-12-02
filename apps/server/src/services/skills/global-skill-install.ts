import { listHosts, listNonDestroyedHostsByIds } from "@omnyo/db";
import type {
  CliSkillMachineStatus,
  SystemCliSkillsStatusResponse,
  SystemInstallCliSkillsResponse,
} from "@omnyo/server-contract";
import type {
  HostGlobalSkillsStatusResult,
  HostInstallGlobalSkill,
  HostPlatform,
} from "@omnyo/host-daemon-contract";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import {
  callHostOnlineRpc,
  callHostOnlineRpcForWork,
} from "../hosts/online-rpc.js";
import {
  createAsyncTtlMemo,
  type AsyncTtlMemo,
} from "../lib/async-ttl-memo.js";
import {
  hashSkillTreeEntries,
  readSkillTreeManifest,
  resolveServerOwnedSkillCatalogEntries,
} from "./injected-skills.js";

const GLOBAL_CLI_SKILL_NAMES: readonly string[] = ["omnyo-cli"];

const STATUS_TIMEOUT_MS = 5_000;

const GLOBAL_CLI_SKILL_STATUS_TTL_MS = 30_000;

const globalSkillStatusCaches = new WeakMap<
  object,
  AsyncTtlMemo<string, CliSkillMachineStatus>
>();

const subscribedGlobalSkillStatusDbs = new WeakSet<object>();

function getGlobalSkillStatusCache(
  deps: GlobalSkillInstallDeps,
): AsyncTtlMemo<string, CliSkillMachineStatus> {
  if (!subscribedGlobalSkillStatusDbs.has(deps.db)) {
    subscribedGlobalSkillStatusDbs.add(deps.db);

    if (typeof deps.hub.onChangedMessage === "function") {
      deps.hub.onChangedMessage((message) => {
        const cache = globalSkillStatusCaches.get(deps.db);

        if (cache === undefined) return;

        if (
          message.entity === "host" &&
          message.changes.some(
            (change) =>
              change === "host-connected" || change === "host-disconnected",
          )
        ) {
          cache.invalidateWhere((key) => key.startsWith(`${message.id}\0`));

          return;
        }

        if (
          message.entity === "system" &&
          message.changes.some(
            (change) =>
              change === "config-changed" || change === "plugins-changed",
          )
        ) {
          cache.clear();
        }
      });
    }
  }

  let cache = globalSkillStatusCaches.get(deps.db);

  if (cache === undefined) {
    cache = createAsyncTtlMemo<string, CliSkillMachineStatus>({
      ttlMs: (status) =>
        status === "unknown" ? 0 : GLOBAL_CLI_SKILL_STATUS_TTL_MS,
      maxEntries: 128,
    });
    globalSkillStatusCaches.set(deps.db, cache);
  }

  return cache;
}

export function listInstallableMachineIds(
  deps: GlobalSkillInstallDeps,
): string[] {
  return listHosts(deps.db)
    .filter((host) => host.type !== "ephemeral")
    .map((host) => host.id);
}

type InstallGlobalCliSkillsResult = SystemInstallCliSkillsResponse;

type GlobalSkillInstallDeps = Pick<
  AppDeps,
  | "config"
  | "db"
  | "hub"
  | "lifecycleDedupers"
  | "logger"
  | "machineAuth"
  | "providerRegistry"
  | "aiServices"
  | "pluginHostArtifacts"
  | "skillTreeRegistry"
  | "telemetry"
  | "vault"
>;

interface InstallGlobalCliSkillsArgs {
  hostIds: readonly string[];
}

interface GlobalCliSkill {
  install: HostInstallGlobalSkill;
  windowsTreeHash: string | null;
}

function windowsReportedFileMode(mode: number): number {
  return (mode & 0o200) === 0 ? 0o444 : 0o666;
}

function windowsReportedTreeHash(
  skillTreeRegistry: GlobalSkillInstallDeps["skillTreeRegistry"],
  treeHash: string,
): string | null {
  const rootPath = skillTreeRegistry.resolve(treeHash);

  if (rootPath === undefined) return null;

  try {
    const manifest = readSkillTreeManifest(rootPath);

    return hashSkillTreeEntries(
      manifest.entries.map((entry) => ({
        ...entry,
        mode: windowsReportedFileMode(entry.mode),
      })),
    );
  } catch {
    return null;
  }
}

function resolveGlobalCliSkills(
  deps: GlobalSkillInstallDeps,
): GlobalCliSkill[] {
  return resolveServerOwnedSkillCatalogEntries({
    builtinSkillsRootPath: deps.config.builtinSkillsRootPath,
    dataDir: deps.config.dataDir,
    logger: deps.logger,
    skillTreeRegistry: deps.skillTreeRegistry,
  }).flatMap(({ provenance, runtimeSource }) =>
    provenance.kind === "builtin" &&
    runtimeSource.kind === "tree" &&
    GLOBAL_CLI_SKILL_NAMES.includes(runtimeSource.name)
      ? [
          {
            install: {
              name: runtimeSource.name,
              treeHash: runtimeSource.treeHash,
              entryPath: runtimeSource.entryPath,
            },
            windowsTreeHash: windowsReportedTreeHash(
              deps.skillTreeRegistry,
              runtimeSource.treeHash,
            ),
          },
        ]
      : [],
  );
}

function resolveMachineSkillStatus(args: {
  entries: HostGlobalSkillsStatusResult["entries"];
  platform: HostPlatform | null;
  skills: readonly GlobalCliSkill[];
}): CliSkillMachineStatus {
  const expectedByName = new Map(
    args.skills.map((skill) => [
      skill.install.name,
      args.platform === "win32"
        ? skill.windowsTreeHash
        : skill.install.treeHash,
    ]),
  );

  const relevant = args.entries.filter((entry) =>
    expectedByName.has(entry.name),
  );

  if (relevant.length === 0 || relevant.every((e) => e.treeHash === null)) {
    return "missing";
  }

  if (relevant.some((entry) => expectedByName.get(entry.name) === null)) {
    return "unknown";
  }

  return relevant.every(
    (entry) => entry.treeHash === expectedByName.get(entry.name),
  )
    ? "installed"
    : "outdated";
}

export async function readGlobalCliSkillStatus(
  deps: GlobalSkillInstallDeps,
  args: InstallGlobalCliSkillsArgs,
): Promise<SystemCliSkillsStatusResponse> {
  const hosts = listNonDestroyedHostsByIds(deps.db, args.hostIds);
  const skills = resolveGlobalCliSkills(deps);

  const skillsKey = skills
    .map((skill) => `${skill.install.name}:${skill.install.treeHash}`)
    .join(",");

  const cache = getGlobalSkillStatusCache(deps);

  const machines = await Promise.all(
    hosts.map(async (host) => {
      const base = { hostId: host.id, hostName: host.name };

      if (skills.length === 0 || !deps.hub.hasDaemonForHost(host.id)) {
        return { ...base, status: "unknown" as const };
      }

      const status = await cache.run(`${host.id}\0${skillsKey}`, async () => {
        try {
          const result = await callHostOnlineRpc(deps, {
            hostId: host.id,
            timeoutMs: STATUS_TIMEOUT_MS,
            command: {
              type: "host.global_skills_status",
              names: skills.map((skill) => skill.install.name),
            },
          });

          return resolveMachineSkillStatus({
            entries: result.entries,
            platform: deps.hub.getDaemonPlatformForHost(host.id),
            skills,
          });
        } catch (error) {
          deps.logger.debug(
            { hostId: host.id, err: error },
            "Could not read the Omnyo CLI skill status from a machine",
          );

          return "unknown" as const;
        }
      });

      return { ...base, status };
    }),
  );

  return { machines };
}

function installFailureMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  const message = error instanceof Error ? error.message : String(error);

  return message.trim().length > 0 ? message : "The install failed";
}

export async function installGlobalCliSkills(
  deps: GlobalSkillInstallDeps,
  args: InstallGlobalCliSkillsArgs,
): Promise<InstallGlobalCliSkillsResult> {
  const hosts = listNonDestroyedHostsByIds(deps.db, args.hostIds);

  const missingHostId = args.hostIds.find(
    (hostId) => !hosts.some((host) => host.id === hostId),
  );

  if (missingHostId !== undefined) {
    throw new ApiError(
      404,
      "host_not_found",
      `Machine ${missingHostId} was not found`,
    );
  }

  const skills = resolveGlobalCliSkills(deps);

  if (skills.length === 0) {
    throw new ApiError(
      500,
      "cli_skill_unavailable",
      "The built-in Omnyo CLI skill is unavailable on this server",
    );
  }

  const results = await Promise.all(
    hosts.map(async (host) => {
      try {
        const result = await callHostOnlineRpcForWork(deps, {
          hostId: host.id,
          timeoutMs: COMMAND_TIMEOUT_MS,
          command: {
            type: "host.install_global_skills",
            skills: skills.map((skill) => skill.install),
          },
        });

        return {
          ok: true as const,
          hostId: host.id,
          hostName: host.name,
          installations: [...result.installations],
        };
      } catch (error) {
        deps.logger.warn(
          { hostId: host.id, err: error },
          "Failed to install the Omnyo CLI skills on a machine",
        );

        return {
          ok: false as const,
          hostId: host.id,
          hostName: host.name,
          errorMessage: installFailureMessage(error),
        };
      }
    }),
  );

  const statusCache = globalSkillStatusCaches.get(deps.db);

  if (statusCache !== undefined) {
    for (const host of hosts) {
      statusCache.invalidateWhere((key) => key.startsWith(`${host.id}\0`));
    }
  }

  return { results };
}

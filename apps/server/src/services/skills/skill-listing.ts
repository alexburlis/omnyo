import { listProjectSourcesByProjectIds } from "@omnyo/db";
import {
  deviceSkillSummary,
  resolveDeviceSkills,
  readDeviceSkill,
} from "./device-skills.js";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  resolveDataDirSkillsRootPath,
  isBlockedSkillDirectory,
  legacyOwnedSkillIdentitySeedV1,
} from "@omnyo/config/skill-storage-paths";
import { replaceFile } from "@omnyo/process-utils/file-transfer";
import type {
  DiscoveredSkill,
  SkillRootKind,
} from "@omnyo/host-daemon-contract";
import type {
  SkillProvider,
  SkillScope,
  SkillSummary,
} from "@omnyo/server-contract";
import { editableSkillScopeSchema } from "@omnyo/server-contract";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import {
  callHostOnlineRpcForWork,
  callHostRetryableOnlineRpc,
} from "../hosts/online-rpc.js";
import {
  createAsyncTtlMemo,
  type AsyncTtlMemo,
} from "../lib/async-ttl-memo.js";
import type { ProjectCommandWorkspace as CommandWorkspace } from "../projects/project-workspace.js";
import { resolveServerOwnedSkillCatalogEntries } from "./injected-skills.js";
import { resolveSkillCatalog } from "./skill-catalog.js";
import { hostPathDirname, resolveSharedSkills } from "./shared-skills.js";
import {
  DEFAULT_PATH_LIST_EXCLUDE_NAMES,
  SKILL_PATH_LIST_INCLUDE_HIDDEN,
} from "../../routes/route-helpers.js";
import {
  providerHasNativeRootSurface,
  scanProviderNativeRoots,
} from "../providers/native-roots.js";

const SKILL_FILE_NAME = "SKILL.md";

const SERVER_SKILL_FILE_LIMIT = 200;

const SERVER_SKILL_CONTENT_LIMIT_BYTES = 25 * 1024 * 1024;

const SKILL_SCOPE_ORDER: readonly SkillScope[] = [
  "omnyo-project",
  "omnyo-user",
  "omnyo-builtin",
  "shared-project",
  "shared-user",
  "provider-project",
  "provider-user",
  "plugin",
];

function hostPathBasename(filePath: string): string {
  return /^[a-zA-Z]:[\\/]/u.test(filePath)
    ? path.win32.basename(filePath)
    : path.posix.basename(filePath);
}

function isBundledProviderSkill(filePath: string): boolean {
  return /(^|[\\/])\.system([\\/]|$)/u.test(filePath);
}

interface MappedScope {
  scope: SkillScope;
  provider: SkillProvider | null;
  manageable: boolean;
}

export function mapSkillScope(
  provider: SkillProvider,
  rootKind: SkillRootKind,
  filePath: string,
): MappedScope {
  switch (rootKind) {
    case "omnyo-project":
      return { scope: "omnyo-project", provider: null, manageable: true };
    case "omnyo-data-dir":
      return { scope: "omnyo-user", provider: null, manageable: true };
    case "omnyo-builtin":
      return { scope: "omnyo-builtin", provider: null, manageable: false };
    case "provider-project":
      return { scope: "provider-project", provider, manageable: true };
    case "provider-user":
      return {
        scope: "provider-user",
        provider,
        manageable: !isBundledProviderSkill(filePath),
      };
    case "shared-project":
      return { scope: "shared-project", provider: null, manageable: false };
    case "shared-user":
      return { scope: "shared-user", provider: null, manageable: false };
    case "plugin":
      return { scope: "plugin", provider, manageable: false };
  }
}

interface ProviderSkillDiscovery {
  provider: SkillProvider;
  skills: DiscoveredSkill[];
}

function compareSkillSummaries(
  left: SkillSummary,
  right: SkillSummary,
): number {
  const scopeDelta =
    SKILL_SCOPE_ORDER.indexOf(left.scope) -
    SKILL_SCOPE_ORDER.indexOf(right.scope);

  if (scopeDelta !== 0) {
    return scopeDelta;
  }

  const providerDelta = (left.provider ?? "").localeCompare(
    right.provider ?? "",
  );

  if (providerDelta !== 0) {
    return providerDelta;
  }

  const nameDelta = left.name.localeCompare(right.name);

  if (nameDelta !== 0) {
    return nameDelta;
  }

  return left.filePath.localeCompare(right.filePath);
}

export function assembleSkillList(
  perProvider: readonly ProviderSkillDiscovery[],
): SkillSummary[] {
  const byPath = new Map<string, SkillSummary>();
  const discoveringProviders = new Map<string, Set<SkillProvider>>();

  for (const { provider, skills } of perProvider) {
    for (const skill of skills) {
      const mapped = mapSkillScope(provider, skill.rootKind, skill.filePath);

      if (mapped.provider !== null && mapped.scope.startsWith("provider-")) {
        const providers =
          discoveringProviders.get(skill.filePath) ?? new Set<SkillProvider>();

        providers.add(mapped.provider);
        discoveringProviders.set(skill.filePath, providers);
      }

      if (byPath.has(skill.filePath)) {
        continue;
      }

      byPath.set(skill.filePath, {
        id: skill.id,
        name: skill.name,
        description: skill.description,
        provider: mapped.provider,
        scope: mapped.scope,
        pluginId:
          skill.rootKind === "plugin"
            ? (skill.name.split(":", 1)[0] ?? skill.name)
            : null,
        filePath: skill.filePath,
        manageable: mapped.manageable && !skill.linked,
        registrySkillId: null,
      });
    }
  }

  return [...byPath.values()]
    .map((skill) =>
      (discoveringProviders.get(skill.filePath)?.size ?? 0) > 1
        ? { ...skill, provider: null }
        : skill,
    )
    .sort(compareSkillSummaries);
}

function skillId(identitySeed: string, logicalPath: string): string {
  return `skill_${createHash("sha256")
    .update(`${identitySeed}\0${logicalPath}`)
    .digest("hex")}`;
}

function listServerOwnedSkills(deps: AppDeps): SkillSummary[] {
  return resolveServerOwnedSkillCatalogEntries({
    builtinSkillsRootPath: null,
    dataDir: deps.config.dataDir,
    logger: deps.logger,
    skillTreeRegistry: deps.skillTreeRegistry,
  })
    .map(({ runtimeSource }): SkillSummary | null => {
      if (runtimeSource.kind !== "tree") return null;

      const rootPath = path.join(
        resolveDataDirSkillsRootPath(deps.config.dataDir),
        runtimeSource.name,
      );

      const logicalPath = `${runtimeSource.name}/${runtimeSource.entryPath}`;

      return {
        id: skillId(
          legacyOwnedSkillIdentitySeedV1("omnyo-data-dir"),
          logicalPath,
        ),
        name: runtimeSource.name,
        description: runtimeSource.description,
        provider: null,
        scope: "omnyo-user",
        pluginId: null,
        filePath: path.join(rootPath, runtimeSource.entryPath),
        manageable: true,
        registrySkillId: null,
      };
    })
    .filter((skill): skill is SkillSummary => skill !== null)
    .sort(compareSkillSummaries);
}

function listPluginSkills(deps: AppDeps): SkillSummary[] {
  return resolveSkillCatalog(deps)
    .map(({ provenance, runtimeSource }): SkillSummary | null => {
      if (provenance.kind !== "plugin" || runtimeSource.kind !== "tree") {
        return null;
      }

      const rootPath = deps.skillTreeRegistry.resolve(runtimeSource.treeHash);

      if (rootPath === undefined) return null;

      return {
        id: skillId(
          `plugin:${provenance.pluginId}`,
          `${runtimeSource.name}/${runtimeSource.entryPath}`,
        ),
        name: runtimeSource.name,
        description: runtimeSource.description,
        provider: null,
        scope: "plugin",
        pluginId: provenance.pluginId,
        filePath: path.join(rootPath, runtimeSource.entryPath),
        manageable: false,
        registrySkillId: null,
      };
    })
    .filter((skill): skill is SkillSummary => skill !== null)
    .sort(compareSkillSummaries);
}

const PROJECT_SKILLS_TTL_MS = 30_000;

const projectSkillsCaches = new WeakMap<
  object,
  AsyncTtlMemo<string, SkillSummary[]>
>();

const subscribedProjectSkillsDbs = new WeakSet<object>();

function normalizeSkillSourcePath(filePath: string): string {
  return filePath.replace(/(?<=[^:\\/])[\\/]+$/u, "");
}

function matchesProjectSkillKey(
  key: string,
  hostId: string,
  normalizedPath: string,
): boolean {
  const separatorIndex = key.indexOf("\0");

  if (separatorIndex === -1) return false;

  return (
    key.slice(0, separatorIndex) === hostId &&
    normalizeSkillSourcePath(key.slice(separatorIndex + 1)) === normalizedPath
  );
}

function ensureProjectSkillsCacheSubscription(
  deps: Pick<AppDeps, "db" | "hub">,
): void {
  if (subscribedProjectSkillsDbs.has(deps.db)) return;
  subscribedProjectSkillsDbs.add(deps.db);

  if (typeof deps.hub.onChangedMessage !== "function") return;
  deps.hub.onChangedMessage((message) => {
    const cache = projectSkillsCaches.get(deps.db);

    if (cache === undefined) return;

    if (
      message.entity === "host" &&
      message.changes.some(
        (change) =>
          change === "host-connected" || change === "host-disconnected",
      )
    ) {
      if (!message.id) {
        cache.clear();

        return;
      }

      cache.invalidateWhere((key) => key.startsWith(`${message.id}\0`));

      return;
    }

    if (
      message.entity === "project" &&
      message.changes.includes("project-sources-changed")
    ) {
      if (!message.id) {
        cache.clear();

        return;
      }

      try {
        const sources = listProjectSourcesByProjectIds(deps.db, [message.id]);

        if (sources.length > 0) {
          const normalizedSources = sources.map((source) => ({
            hostId: source.hostId,
            normalizedPath: normalizeSkillSourcePath(source.path),
          }));

          cache.invalidateWhere((key) =>
            normalizedSources.some((source) =>
              matchesProjectSkillKey(key, source.hostId, source.normalizedPath),
            ),
          );

          return;
        }
      } catch {}

      cache.clear();

      return;
    }

    if (
      message.entity === "system" &&
      message.changes.some(
        (change) =>
          change === "config-changed" ||
          change === "plugins-changed" ||
          change === "provider-registrations-changed",
      )
    ) {
      cache.clear();
    }
  });
}

function getProjectSkillsCache(
  deps: Pick<AppDeps, "db" | "hub">,
): AsyncTtlMemo<string, SkillSummary[]> {
  ensureProjectSkillsCacheSubscription(deps);
  let cache = projectSkillsCaches.get(deps.db);

  if (cache === undefined) {
    cache = createAsyncTtlMemo<string, SkillSummary[]>({
      ttlMs: PROJECT_SKILLS_TTL_MS,
      maxEntries: 128,
      staleWhileRevalidate: true,
    });
    projectSkillsCaches.set(deps.db, cache);
  }

  return cache;
}

export function invalidateProjectSkillsCache(
  deps: Pick<AppDeps, "db">,
  hostId?: string,
): void {
  const cache = projectSkillsCaches.get(deps.db);

  if (cache === undefined) return;

  if (hostId === undefined) {
    cache.clear();

    return;
  }

  cache.invalidateWhere((key) => key.startsWith(`${hostId}\0`));
}

async function projectLocalSkills(
  deps: AppDeps,
  args: { workspace: CommandWorkspace },
): Promise<SkillSummary[]> {
  const key = `${args.workspace.hostId}\0${args.workspace.cwd ?? ""}`;

  const skills = await getProjectSkillsCache(deps).run(key, async () => {
    const skillProviders = deps.providerRegistry
      .list()
      .filter(providerHasNativeRootSurface);

    const [perProvider, sharedSkills] = await Promise.all([
      Promise.all(
        skillProviders.map(
          async (registration): Promise<ProviderSkillDiscovery> => {
            const result = await scanProviderNativeRoots(deps, {
              type: "host.list_skills",
              registration,
              hostId: args.workspace.hostId,
              cwd: args.workspace.cwd,
            });

            return { provider: registration.info.id, skills: result.skills };
          },
        ),
      ),
      resolveSharedSkills(deps, {
        hostId: args.workspace.hostId,
        cwd: args.workspace.cwd,
      }),
    ]);

    return [
      ...assembleSkillList(perProvider),
      ...sharedSkills.summaries,
      ...listServerOwnedSkills(deps),
      ...listPluginSkills(deps),
    ].sort(compareSkillSummaries);
  });

  return skills.filter(
    (skill) =>
      !isServerOwnedSkill(deps, skill) ||
      !isBlockedSkillDirectory(path.dirname(skill.filePath)),
  );
}

async function projectSkillSources(
  deps: AppDeps,
  args: { workspace: CommandWorkspace; refresh?: boolean },
) {
  const local = await projectLocalSkills(deps, args);

  const devices = args.workspace.ownerUserId
    ? await resolveDeviceSkills(
        deps,
        args.workspace.hostId,
        args.workspace.ownerUserId,
        local.map((skill) => skill.name),
        args.refresh ?? false,
      )
    : [];

  return { local, devices };
}

export async function listProjectSkills(
  deps: AppDeps,
  args: { workspace: CommandWorkspace },
): Promise<SkillSummary[]> {
  const { local, devices } = await projectSkillSources(deps, args);

  return [...local, ...devices.map(deviceSkillSummary)].sort(
    compareSkillSummaries,
  );
}

function isServerOwnedSkill(deps: AppDeps, skill: SkillSummary): boolean {
  const skillDirectoryPath = path.dirname(skill.filePath);

  if (
    skill.scope === "plugin" &&
    skill.provider === null &&
    skill.pluginId !== null
  ) {
    return true;
  }

  if (skill.scope === "omnyo-user") {
    return (
      path.dirname(skillDirectoryPath) ===
      resolveDataDirSkillsRootPath(deps.config.dataDir)
    );
  }

  return (
    skill.scope === "omnyo-builtin" &&
    path.dirname(skillDirectoryPath) === deps.config.builtinSkillsRootPath
  );
}

function validateServerSkillRelativePath(relativePath: string): string[] {
  if (
    relativePath.includes("\0") ||
    relativePath.includes("\\") ||
    path.posix.isAbsolute(relativePath)
  ) {
    throw new ApiError(400, "invalid_path", "Path must be relative");
  }

  const segments = relativePath.split("/");

  if (
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment === "." ||
        segment === ".." ||
        segment.startsWith("."),
    )
  ) {
    throw new ApiError(404, "not_found", "Skill file not found");
  }

  return segments;
}

function isPathWithinRoot(candidatePath: string, rootPath: string): boolean {
  const relativePath = path.relative(rootPath, candidatePath);

  return (
    relativePath === "" ||
    (!relativePath.startsWith("..") && !path.isAbsolute(relativePath))
  );
}

async function resolveServerSkillFile(
  skill: SkillSummary,
  relativePath: string,
): Promise<string> {
  const segments = validateServerSkillRelativePath(relativePath);
  const rootPath = path.dirname(skill.filePath);
  const candidatePath = path.join(rootPath, ...segments);

  const [realRootPath, realCandidatePath, candidateStat] = await Promise.all([
    fs.realpath(rootPath).catch(() => null),
    fs.realpath(candidatePath).catch(() => null),
    fs.lstat(candidatePath).catch(() => null),
  ]);

  if (
    realRootPath === null ||
    realCandidatePath === null ||
    candidateStat === null ||
    !candidateStat.isFile() ||
    candidateStat.isSymbolicLink() ||
    !isPathWithinRoot(realCandidatePath, realRootPath)
  ) {
    throw new ApiError(404, "not_found", "Skill file not found");
  }

  return realCandidatePath;
}

async function listServerSkillFiles(
  skill: SkillSummary,
): Promise<{ files: string[]; truncated: boolean }> {
  const rootPath = path.dirname(skill.filePath);
  const files: string[] = [];
  let truncated = false;

  async function walk(currentPath: string): Promise<void> {
    const entries = await fs
      .readdir(currentPath, { withFileTypes: true })
      .catch(() => null);

    if (entries === null) return;
    entries.sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
      if (files.length >= SERVER_SKILL_FILE_LIMIT) {
        truncated = true;

        return;
      }

      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const entryPath = path.join(currentPath, entry.name);

      if (entry.isDirectory()) {
        await walk(entryPath);

        if (truncated) return;
      } else if (entry.isFile()) {
        files.push(
          path.relative(rootPath, entryPath).split(path.sep).join("/"),
        );
      }
    }
  }

  await walk(rootPath);
  files.sort((left, right) => {
    if (left === SKILL_FILE_NAME) return -1;

    if (right === SKILL_FILE_NAME) return 1;

    return left.localeCompare(right);
  });

  return { files, truncated };
}

async function resolveProjectSkill(
  deps: AppDeps,
  args: {
    skillId: string;
    workspace: CommandWorkspace;
  },
) {
  const local = await projectLocalSkills(deps, args);
  const skill = local.find((item) => item.id === args.skillId);

  if (skill) return { skill, device: null };

  const devices = args.workspace.ownerUserId
    ? await resolveDeviceSkills(
        deps,
        args.workspace.hostId,
        args.workspace.ownerUserId,
        local.map((item) => item.name),
        false,
      )
    : [];

  const device = devices.find((item) => item.id === args.skillId);

  if (!device || !args.workspace.ownerUserId)
    throw new ApiError(404, "not_found", "Skill not found");
  const { hostId, ownerUserId } = args.workspace;

  return {
    skill: deviceSkillSummary(device),
    device: () => readDeviceSkill(deps, hostId, ownerUserId, device),
  };
}

export async function listProjectSkillFiles(
  deps: AppDeps,
  args: {
    skillId: string;
    workspace: CommandWorkspace;
  },
): Promise<{ files: string[]; truncated: boolean }> {
  const { skill, device } = await resolveProjectSkill(deps, args);

  if (isServerOwnedSkill(deps, skill)) {
    return listServerSkillFiles(skill);
  }

  const tree = await device?.();

  if (tree)
    return { files: tree.entries.map((entry) => entry.path), truncated: false };
  const rootPath = hostPathDirname(skill.filePath);

  const result = await callHostRetryableOnlineRpc(deps, {
    hostId: args.workspace.hostId,
    timeoutMs: COMMAND_TIMEOUT_MS,
    command: {
      type: "host.list_files",
      followRootSymlink: true,
      path: rootPath,
      limit: 200,
      includeHidden: SKILL_PATH_LIST_INCLUDE_HIDDEN,
      respectGitIgnore: false,
      excludeNames: [...DEFAULT_PATH_LIST_EXCLUDE_NAMES],
    },
  });

  const files = result.files
    .map((file) => file.path)
    .sort((left, right) => {
      if (left === "SKILL.md") return -1;

      if (right === "SKILL.md") return 1;

      return left.localeCompare(right);
    });

  return { files, truncated: result.truncated };
}

export async function readProjectSkill(
  deps: AppDeps,
  args: {
    skillId: string;
    path: string;
    workspace: CommandWorkspace;
  },
): Promise<{ content: string; revision: string }> {
  const { skill, device } = await resolveProjectSkill(deps, args);

  if (isServerOwnedSkill(deps, skill)) {
    const filePath = await resolveServerSkillFile(skill, args.path);
    const stat = await fs.stat(filePath);

    if (stat.size > SERVER_SKILL_CONTENT_LIMIT_BYTES) {
      throw new ApiError(413, "file_too_large", "Skill file is too large");
    }

    const contents = await fs.readFile(filePath);

    return {
      content: contents.toString("utf8"),
      revision: createHash("sha256").update(contents).digest("hex"),
    };
  }

  const tree = await device?.();

  if (tree) {
    const entry = tree.entries.find((item) => item.path === args.path);

    if (!entry) throw new ApiError(404, "not_found", "Skill file not found");
    const bytes = Buffer.from(entry.contentBase64, "base64");

    return {
      content: bytes.toString("utf8"),
      revision: createHash("sha256").update(bytes).digest("hex"),
    };
  }

  const rootPath = hostPathDirname(skill.filePath);

  const result = await callHostRetryableOnlineRpc(deps, {
    hostId: args.workspace.hostId,
    timeoutMs: COMMAND_TIMEOUT_MS,
    command: {
      type: "host.read_file_relative",
      followRootSymlink: true,
      rootPath,
      path: args.path,
      dotfiles: "deny",
    },
  });

  return {
    content:
      result.contentEncoding === "utf8"
        ? result.content
        : Buffer.from(result.content, "base64").toString("utf8"),
    revision: result.sha256,
  };
}

export async function writeProjectSkill(
  deps: AppDeps,
  args: {
    skillId: string;
    content: string;
    revision: string;
    workspace: CommandWorkspace;
  },
): Promise<{ filePath: string; revision: string }> {
  const { skill } = await resolveProjectSkill(deps, args);
  const editableScope = editableSkillScopeSchema.safeParse(skill.scope);

  if (!skill.manageable || !editableScope.success) {
    throw new ApiError(
      403,
      "forbidden",
      "Bundled skills cannot be edited in Omnyo",
    );
  }

  if (editableScope.data === "omnyo-project" && args.workspace.cwd === null) {
    throw new ApiError(
      409,
      "invalid_request",
      "No workspace resolved for this project's skills",
    );
  }

  if (editableScope.data === "omnyo-user" && isServerOwnedSkill(deps, skill)) {
    const skillFilePath = await resolveServerSkillFile(skill, SKILL_FILE_NAME);

    const result = await replaceFile({
      contents: Buffer.from(args.content, "utf8"),
      expectedSha256: args.revision,
      path: skillFilePath,
    });

    if (result.outcome === "conflict") {
      throw new ApiError(409, "conflict", "Skill changed before it was saved");
    }

    invalidateProjectSkillsCache(deps);

    return { filePath: skillFilePath, revision: result.sha256 };
  }

  if (
    editableScope.data !== "omnyo-user" &&
    editableScope.data !== "omnyo-project"
  ) {
    const result = await callHostOnlineRpcForWork(deps, {
      hostId: args.workspace.hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "host.write_file",
        path: skill.filePath,
        rootPath: hostPathDirname(skill.filePath),
        content: args.content,
        contentEncoding: "utf8",
        createParents: false,
        expectedSha256: args.revision,
      },
    });

    if (result.outcome !== "written") {
      throw new ApiError(409, "conflict", "Skill changed before it was saved");
    }

    invalidateProjectSkillsCache(deps, args.workspace.hostId);

    return { filePath: skill.filePath, revision: result.sha256 };
  }

  const result = await callHostOnlineRpcForWork(deps, {
    hostId: args.workspace.hostId,
    timeoutMs: COMMAND_TIMEOUT_MS,
    command: {
      type: "host.write_skill",
      scope: editableScope.data,
      name: skill.name,
      cwd: args.workspace.cwd,
      content: args.content,
      expectedSha256: args.revision,
    },
  });

  if (result.outcome === "conflict") {
    throw new ApiError(409, "conflict", "Skill changed before it was saved");
  }

  invalidateProjectSkillsCache(deps, args.workspace.hostId);

  return { filePath: result.filePath, revision: result.sha256 };
}

export async function deleteProjectSkill(
  deps: AppDeps,
  args: {
    skillId: string;
    workspace: CommandWorkspace;
  },
): Promise<string> {
  const { skill } = await resolveProjectSkill(deps, args);
  const editableScope = editableSkillScopeSchema.safeParse(skill.scope);

  if (!skill.manageable || !editableScope.success) {
    throw new ApiError(
      403,
      "forbidden",
      "Bundled skills cannot be deleted in Omnyo",
    );
  }

  if (editableScope.data === "omnyo-project" && args.workspace.cwd === null) {
    throw new ApiError(
      409,
      "invalid_request",
      "No workspace resolved for this project's skills",
    );
  }

  if (editableScope.data === "omnyo-user" && isServerOwnedSkill(deps, skill)) {
    const skillsRootPath = resolveDataDirSkillsRootPath(deps.config.dataDir);
    const skillDirectoryPath = path.dirname(skill.filePath);

    const [realRootPath, realSkillPath] = await Promise.all([
      fs.realpath(skillsRootPath).catch(() => null),
      fs.realpath(skillDirectoryPath).catch(() => null),
    ]);

    if (
      realRootPath === null ||
      realSkillPath === null ||
      realSkillPath !==
        path.join(realRootPath, path.basename(skillDirectoryPath))
    ) {
      throw new ApiError(404, "not_found", "Skill not found");
    }

    const skillFileStat = await fs
      .lstat(path.join(realSkillPath, SKILL_FILE_NAME))
      .catch(() => null);

    if (
      skillFileStat === null ||
      !skillFileStat.isFile() ||
      skillFileStat.isSymbolicLink()
    ) {
      throw new ApiError(404, "not_found", "Skill not found");
    }

    await fs.rm(realSkillPath, { recursive: true, force: false });

    invalidateProjectSkillsCache(deps);

    return realSkillPath;
  }

  let daemonName = skill.name;
  let rootPath: string | null = null;

  if (
    editableScope.data !== "omnyo-user" &&
    editableScope.data !== "omnyo-project"
  ) {
    const skillDirPath = hostPathDirname(skill.filePath);
    daemonName = hostPathBasename(skillDirPath);
    rootPath = hostPathDirname(skillDirPath);
  }

  const result = await callHostOnlineRpcForWork(deps, {
    hostId: args.workspace.hostId,
    timeoutMs: COMMAND_TIMEOUT_MS,
    command: {
      type: "host.delete_skill",
      scope: editableScope.data,
      name: daemonName,
      cwd: args.workspace.cwd,
      rootPath,
    },
  });

  invalidateProjectSkillsCache(deps, args.workspace.hostId);

  return result.deletedPath;
}

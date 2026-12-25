import { selectedSkillMentions } from "./selected-skill-mentions.js";
import {
  jsonValueSchema,
  type PermissionEscalation,
  type PromptInput,
  type ReasoningLevel,
  type RuntimePermissionPolicy,
  type ServiceTier,
  experimental_compareVersions as compareVersions,
  experimental_isPathWithinDirectory as isPathWithinDirectory,
  experimental_versionFrom as versionFrom,
} from "@omnyo/plugin-sdk/provider-bridge";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ReasoningEffort as CodexReasoningEffort } from "./generated/codex-app-server/schema/ReasoningEffort.js";
import type { JsonValue } from "./generated/codex-app-server/schema/serde_json/JsonValue.js";
import type { SandboxPolicy } from "./generated/codex-app-server/schema/v2/SandboxPolicy.js";
import type { DynamicToolSpec } from "./generated/codex-app-server/schema/v2/DynamicToolSpec.js";
import type { SandboxMode as CodexSandboxMode } from "./generated/codex-app-server/schema/v2/SandboxMode.js";
import type { ThreadStartParams } from "./generated/codex-app-server/schema/v2/ThreadStartParams.js";
import type { UserInput as CodexUserInput } from "./generated/codex-app-server/schema/v2/UserInput.js";
import type { AskForApproval } from "./generated/codex-app-server/schema/v2/AskForApproval.js";
import type { ApprovalsReviewer } from "./generated/codex-app-server/schema/v2/ApprovalsReviewer.js";
import { mapOmnyoReasoningLevelToCodex } from "./models.js";

export type CodexSessionOptions = {
  executionConfinement?: import("./bridge/protected-ask.js").ExecutionConfinement;
  model?: string;
  serviceTier?: ServiceTier;
  reasoningLevel?: ReasoningLevel;
  memoryEnabled?: boolean;
  providerSubagentsEnabled?: boolean;
  instructions?: string;
  envVars?: Record<string, string>;
} & RuntimePermissionPolicy;

export type CodexSandboxControl =
  | {
      kind: "sandbox";
      workspaceNetworkAccess: boolean;
      allowedSandboxModes?: readonly CodexSandboxMode[];
    }
  | {
      kind: "profile";
      workspaceProfile: string;
      workspaceAllowed: boolean;
      fullAccessAllowed: boolean;
    };

interface CodexApprovalSettings {
  approvalPolicy: AskForApproval;
  approvalsReviewer: ApprovalsReviewer;
}

type CodexPermissionSettings = CodexApprovalSettings &
  ({ sandboxPolicy: SandboxPolicy } | { permissions: string });

export type CodexThreadPermissionSettings = CodexApprovalSettings &
  ({ sandbox: CodexSandboxMode } | { permissions: string });

const CODEX_FULL_ACCESS_PROFILE = ":danger-full-access";

export type OmnyoThreadStartParams = ThreadStartParams & {
  permissions?: string | null;
  experimentalRawEvents?: boolean;
  dynamicTools?: DynamicToolSpec[];
  daybreakEnabled?: boolean;
};

export type OmnyoThreadForkParams = {
  threadId: string;
  lastTurnId?: string | null;
  model?: string | null;
  serviceTier?: string | null;
  cwd?: string | null;
  approvalPolicy?: AskForApproval | null;
  approvalsReviewer?: ApprovalsReviewer | null;
  sandbox?: CodexSandboxMode | null;
  permissions?: string | null;
  config?: { [key in string]?: JsonValue } | null;
  baseInstructions?: string | null;
  developerInstructions?: string | null;
  dynamicTools?: DynamicToolSpec[];
};

interface ToCodexPermissionSettingsArgs {
  additionalWorkspaceWriteRoots: readonly string[];
  gitWritableRoots: readonly string[];
  options: CodexSessionOptions;
  sandboxControl: CodexSandboxControl;
}

const CODEX_WORKSPACE_NETWORK_CONFIG_KEY =
  "sandbox_workspace_write.network_access";

export const codexSandboxConfigSchema = z.object({
  config: z.object({
    default_permissions: z.string().nullish(),
    sandbox_workspace_write: z
      .object({ network_access: z.boolean().nullish() })
      .nullish(),
    features: z
      .object({ tool_search: z.boolean().nullish() })
      .passthrough()
      .nullish(),
  }),
  origins: z.record(z.string(), z.unknown()),
});

export const codexSandboxRequirementsSchema = z.object({
  requirements: z
    .object({
      allowedPermissionProfiles: z.record(z.string(), z.boolean()).nullish(),
      allowedPermissions: z.array(z.string()).nullish(),
      allowedSandboxModes: z
        .array(z.enum(["read-only", "workspace-write", "danger-full-access"]))
        .nullish(),
      defaultPermissions: z.string().nullish(),
      network: z.record(z.string(), z.unknown()).nullish(),
    })
    .nullable(),
});

export const codexPermissionProfileListSchema = z.object({
  nextCursor: z.string().nullish(),
  data: z.array(
    z.object({ id: z.string(), allowed: z.boolean().default(true) }),
  ),
});

interface CodexSandboxSettings {
  config: z.infer<typeof codexSandboxConfigSchema>;
  requirements: z.infer<typeof codexSandboxRequirementsSchema>;
}

export function codexWorkspaceProfile(
  args: CodexSandboxSettings,
): string | null {
  const requirements = args.requirements.requirements;

  const profile =
    requirements?.defaultPermissions ?? args.config.config.default_permissions;

  if (profile === CODEX_FULL_ACCESS_PROFILE) return ":workspace";

  return (
    profile ??
    (requirements?.allowedPermissionProfiles != null ||
    requirements?.allowedPermissions != null
      ? ":workspace"
      : null)
  );
}

export function resolveCodexSandboxControl(
  args: CodexSandboxSettings & {
    profiles: z.infer<typeof codexPermissionProfileListSchema> | null;
  },
): CodexSandboxControl {
  const workspaceProfile = codexWorkspaceProfile(args);
  const requirements = args.requirements.requirements;

  if (workspaceProfile === null) {
    return {
      kind: "sandbox",
      workspaceNetworkAccess: resolveCodexWorkspaceNetworkAccess(args),
      ...(requirements?.allowedSandboxModes == null
        ? {}
        : { allowedSandboxModes: requirements.allowedSandboxModes }),
    };
  }

  const profileAllowed = (id: string): boolean =>
    args.profiles?.data.some(
      (profile) => profile.id === id && profile.allowed,
    ) === true &&
    requirements?.allowedPermissionProfiles?.[id] !== false &&
    (requirements?.allowedPermissions == null ||
      requirements.allowedPermissions.includes(id));

  return {
    kind: "profile",
    workspaceProfile,
    workspaceAllowed: profileAllowed(workspaceProfile),
    fullAccessAllowed:
      profileAllowed(CODEX_FULL_ACCESS_PROFILE) &&
      (requirements?.allowedSandboxModes == null ||
        requirements.allowedSandboxModes.includes("danger-full-access")),
  };
}

function resolveCodexWorkspaceNetworkAccess(
  args: CodexSandboxSettings,
): boolean {
  const configured = args.config.config.sandbox_workspace_write?.network_access;
  const requirements = args.requirements.requirements;

  const managedPermissions =
    requirements !== null &&
    (requirements.allowedPermissionProfiles != null ||
      requirements.allowedPermissions != null ||
      requirements.defaultPermissions != null ||
      requirements.network != null);

  if (managedPermissions) {
    return configured ?? false;
  }

  if (CODEX_WORKSPACE_NETWORK_CONFIG_KEY in args.config.origins) {
    return configured ?? false;
  }

  return true;
}

interface BuildCodexConfigArgs {
  supportsAgentsEnabled: boolean;
  sandboxControl: CodexSandboxControl;
  additionalWorkspaceWriteRoots: readonly string[];
  gitWritableRoots: readonly string[];
  options?: CodexSessionOptions;
  threadId: string;
}

interface RealpathContainedDirectoryArgs {
  candidatePath: string;
  trustedParentPath: string;
}

interface RegularFileInsideDirectoryArgs {
  filePath: string;
  trustedParentPath: string;
}

interface AddRefWritableRootsArgs {
  commonDir: string;
  headRef: string | null;
  writableRoots: string[];
}

interface AddDetachedHeadWritableRootsArgs {
  commonDir: string;
  writableRoots: string[];
}

interface AddOptionalContainedDirectoryArgs extends RealpathContainedDirectoryArgs {
  writableRoots: string[];
}

interface LinkedWorktreeGitDirBelongsToWorkspaceArgs {
  gitDir: string;
  workspaceGitFile: string;
  workspacePath: string;
}

interface ContainedDirectoryResult {
  path: string;
  status: "contained";
}

interface MissingDirectoryResult {
  status: "missing";
}

interface EscapedDirectoryResult {
  status: "escaped";
}

type RealpathContainedDirectoryResult =
  | ContainedDirectoryResult
  | MissingDirectoryResult
  | EscapedDirectoryResult;

type GitHeadState =
  | { type: "detached" }
  | { ref: string; type: "ref" }
  | { type: "unsafe" };

interface CodexInstructionSource {
  instructionMode: "append" | "replace";
  options: { instructions?: string };
}

interface CodexInstructionOverrides {
  baseInstructions?: ThreadStartParams["baseInstructions"];
  developerInstructions?: ThreadStartParams["developerInstructions"];
}

export function resolveCodexInstructionOverrides(
  command: CodexInstructionSource,
): CodexInstructionOverrides {
  const instructions = command.options.instructions?.trim();

  if (!instructions) {
    return {};
  }

  if (command.instructionMode === "replace") {
    return { baseInstructions: instructions };
  }

  return { developerInstructions: instructions };
}

function toWorkspaceWriteCodexSandboxPolicy(
  writableRoots: readonly string[],
  networkAccess: boolean,
): SandboxPolicy {
  return {
    type: "workspaceWrite",
    writableRoots: [...writableRoots],
    networkAccess,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  };
}

function toEscalationApprovalPolicy(
  escalation: PermissionEscalation,
): AskForApproval {
  return escalation === "deny" ? "never" : "on-request";
}

function toWorkspaceApprovalPolicy(options: {
  approvalReviewer: "automatic" | "user";
  permissionEscalation: PermissionEscalation;
}): AskForApproval {
  if (options.approvalReviewer === "automatic") {
    return "on-request";
  }

  return toEscalationApprovalPolicy(options.permissionEscalation);
}

function readTextFileIfPresent(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function realpathDirectoryIfPresent(directoryPath: string): string | null {
  try {
    if (!fs.statSync(directoryPath).isDirectory()) {
      return null;
    }

    return fs.realpathSync.native(directoryPath);
  } catch {
    return null;
  }
}

function regularFilePathInsideDirectoryIfPresent(
  args: RegularFileInsideDirectoryArgs,
): string | null {
  try {
    const filePath = path.normalize(args.filePath);

    if (
      !fs.lstatSync(filePath).isFile() ||
      !isPathInsideOrEqual(args.trustedParentPath, filePath)
    ) {
      return null;
    }

    return filePath;
  } catch {
    return null;
  }
}

function resolveGitPath(cwd: string, rawPath: string): string {
  return path.isAbsolute(rawPath)
    ? path.normalize(rawPath)
    : path.normalize(path.resolve(cwd, rawPath));
}

function parseGitDirPointer(content: string): string | null {
  const firstLine = content.split(/\r?\n/u)[0]?.trim();

  if (!firstLine?.startsWith("gitdir:")) {
    return null;
  }

  const rawGitDir = firstLine.slice("gitdir:".length).trim();

  return rawGitDir.length > 0 ? rawGitDir : null;
}

function parseGitHeadState(content: string | null): GitHeadState {
  const firstLine = content?.split(/\r?\n/u)[0]?.trim();

  if (!firstLine) {
    return { type: "unsafe" };
  }

  if (!firstLine.startsWith("ref:")) {
    return /^[0-9a-fA-F]{40}([0-9a-fA-F]{24})?$/u.test(firstLine)
      ? { type: "detached" }
      : { type: "unsafe" };
  }

  const ref = firstLine.slice("ref:".length).trim();

  return ref.length > 0 ? { type: "ref", ref } : { type: "unsafe" };
}

function resolveCommonGitDir(gitDir: string): string | null {
  const commonDirContent = readTextFileIfPresent(
    path.join(gitDir, "commondir"),
  );

  const commonDir = commonDirContent?.split(/\r?\n/u)[0]?.trim();

  if (!commonDir) {
    return null;
  }

  return path.isAbsolute(commonDir)
    ? path.normalize(commonDir)
    : path.normalize(path.resolve(gitDir, commonDir));
}

function linkedWorktreeGitDirBelongsToWorkspace(
  args: LinkedWorktreeGitDirBelongsToWorkspaceArgs,
): boolean {
  const rawBacklink = readTextFileIfPresent(path.join(args.gitDir, "gitdir"))
    ?.split(/\r?\n/u)[0]
    ?.trim();

  if (!rawBacklink) {
    return false;
  }

  const linkedGitFile = regularFilePathInsideDirectoryIfPresent({
    filePath: resolveGitPath(args.gitDir, rawBacklink),
    trustedParentPath: args.workspacePath,
  });

  return linkedGitFile === args.workspaceGitFile;
}

function isPathInsideOrEqual(
  parentPath: string,
  candidatePath: string,
): boolean {
  return isPathWithinDirectory(parentPath, candidatePath);
}

function realpathContainedDirectory(
  args: RealpathContainedDirectoryArgs,
): RealpathContainedDirectoryResult {
  const realCandidatePath = realpathDirectoryIfPresent(args.candidatePath);

  if (!realCandidatePath) {
    return { status: "missing" };
  }

  if (!isPathInsideOrEqual(args.trustedParentPath, realCandidatePath)) {
    return { status: "escaped" };
  }

  return { status: "contained", path: realCandidatePath };
}

function isSafeGitHeadRef(ref: string): boolean {
  return (
    ref.startsWith("refs/") &&
    !path.isAbsolute(ref) &&
    !ref.includes("\\") &&
    !ref.split("/").some((part) => part === "" || part === "." || part === "..")
  );
}

function addOptionalContainedDirectory(
  args: AddOptionalContainedDirectoryArgs,
): boolean {
  const result = realpathContainedDirectory({
    trustedParentPath: args.trustedParentPath,
    candidatePath: args.candidatePath,
  });

  switch (result.status) {
    case "contained":
      args.writableRoots.push(result.path);

      return true;
    case "missing":
      return true;
    case "escaped":
      return false;
  }
}

function addRefWritableRoots(args: AddRefWritableRootsArgs): boolean {
  if (!args.headRef || !isSafeGitHeadRef(args.headRef)) {
    return true;
  }

  const refsRoot = realpathContainedDirectory({
    trustedParentPath: args.commonDir,
    candidatePath: path.join(args.commonDir, "refs"),
  });

  if (refsRoot.status === "escaped") {
    return false;
  }

  if (
    refsRoot.status === "contained" &&
    !addOptionalContainedDirectory({
      trustedParentPath: refsRoot.path,
      candidatePath: path.dirname(path.join(args.commonDir, args.headRef)),
      writableRoots: args.writableRoots,
    })
  ) {
    return false;
  }

  const logsRefsRoot = realpathContainedDirectory({
    trustedParentPath: args.commonDir,
    candidatePath: path.join(args.commonDir, "logs", "refs"),
  });

  if (logsRefsRoot.status === "escaped") {
    return false;
  }

  if (
    logsRefsRoot.status === "contained" &&
    !addOptionalContainedDirectory({
      trustedParentPath: logsRefsRoot.path,
      candidatePath: path.dirname(
        path.join(args.commonDir, "logs", args.headRef),
      ),
      writableRoots: args.writableRoots,
    })
  ) {
    return false;
  }

  return true;
}

function addDetachedHeadWritableRoots(
  args: AddDetachedHeadWritableRootsArgs,
): boolean {
  return (
    addOptionalContainedDirectory({
      trustedParentPath: args.commonDir,
      candidatePath: path.join(args.commonDir, "refs", "heads"),
      writableRoots: args.writableRoots,
    }) &&
    addOptionalContainedDirectory({
      trustedParentPath: args.commonDir,
      candidatePath: path.join(args.commonDir, "logs", "refs", "heads"),
      writableRoots: args.writableRoots,
    })
  );
}

export function gitWritableRootsForWorkspace(
  cwd: string | undefined,
): string[] {
  const workspacePath = cwd ? realpathDirectoryIfPresent(cwd) : null;

  if (!workspacePath) {
    return [];
  }

  const dotGitPath = path.join(workspacePath, ".git");

  const workspaceGitFile = regularFilePathInsideDirectoryIfPresent({
    filePath: dotGitPath,
    trustedParentPath: workspacePath,
  });

  if (!workspaceGitFile) {
    return [];
  }

  const dotGitContent = readTextFileIfPresent(workspaceGitFile);

  if (!dotGitContent) {
    return [];
  }

  const rawGitDir = parseGitDirPointer(dotGitContent);

  if (!rawGitDir) {
    return [];
  }

  const gitDir = realpathDirectoryIfPresent(
    resolveGitPath(workspacePath, rawGitDir),
  );

  if (!gitDir) {
    return [];
  }

  if (
    !linkedWorktreeGitDirBelongsToWorkspace({
      gitDir,
      workspaceGitFile,
      workspacePath,
    })
  ) {
    return [];
  }

  const commonDirCandidate = resolveCommonGitDir(gitDir);

  const commonDir = commonDirCandidate
    ? realpathDirectoryIfPresent(commonDirCandidate)
    : null;

  if (!commonDir) {
    return [];
  }

  const worktreesRoot = realpathContainedDirectory({
    trustedParentPath: commonDir,
    candidatePath: path.join(commonDir, "worktrees"),
  });

  if (
    worktreesRoot.status !== "contained" ||
    !isPathInsideOrEqual(worktreesRoot.path, gitDir)
  ) {
    return [];
  }

  const objectsRoot = realpathContainedDirectory({
    trustedParentPath: commonDir,
    candidatePath: path.join(commonDir, "objects"),
  });

  if (objectsRoot.status !== "contained") {
    return [];
  }

  const writableRoots = [gitDir, objectsRoot.path];

  const headState = parseGitHeadState(
    readTextFileIfPresent(path.join(gitDir, "HEAD")),
  );

  switch (headState.type) {
    case "detached":
      if (!addDetachedHeadWritableRoots({ commonDir, writableRoots })) {
        return [];
      }

      break;
    case "ref":
      if (
        !addRefWritableRoots({
          commonDir,
          headRef: headState.ref,
          writableRoots,
        })
      ) {
        return [];
      }

      break;
    case "unsafe":
      break;
  }

  return [...new Set(writableRoots)];
}

function combineWorkspaceWriteRoots(
  roots: readonly string[],
  additionalRoots: readonly string[],
): string[] {
  return [...new Set([...additionalRoots, ...roots])];
}

export function shouldCaptureWorkspaceWriteGitRoots(
  options: CodexSessionOptions,
): boolean {
  return (
    !options.executionConfinement && options.permissionScope === "workspace"
  );
}

function toCodexApprovalsReviewer(
  options: CodexSessionOptions,
): ApprovalsReviewer {
  return options.approvalReviewer === "automatic" ? "auto_review" : "user";
}

function toCodexApprovalSettings(
  options: CodexSessionOptions,
): CodexApprovalSettings {
  switch (options.permissionScope) {
    case "workspace":
      return {
        approvalPolicy: toWorkspaceApprovalPolicy(options),
        approvalsReviewer: toCodexApprovalsReviewer(options),
      };
    case "full":
      return {
        approvalPolicy: "never",
        approvalsReviewer: toCodexApprovalsReviewer(options),
      };
  }
}

function toCodexPermissionProfile(
  options: CodexSessionOptions,
  control: Extract<CodexSandboxControl, { kind: "profile" }>,
): string {
  if (options.permissionScope === "workspace") {
    if (!control.workspaceAllowed)
      throw new Error(
        `Codex permission profile "${control.workspaceProfile}" is unavailable or denied by this machine's requirements.`,
      );

    return control.workspaceProfile;
  }

  if (!control.fullAccessAllowed) {
    throw new Error(
      `Codex requirements on this machine do not allow full access (${CODEX_FULL_ACCESS_PROFILE}).`,
    );
  }

  return CODEX_FULL_ACCESS_PROFILE;
}

function assertCodexSandboxAllowed(
  options: CodexSessionOptions,
  control: Extract<CodexSandboxControl, { kind: "sandbox" }>,
): void {
  const mode =
    options.permissionScope === "workspace"
      ? "workspace-write"
      : "danger-full-access";

  if (
    control.allowedSandboxModes !== undefined &&
    !control.allowedSandboxModes.includes(mode)
  ) {
    throw new Error(
      `Codex requirements on this machine do not allow the requested sandbox mode "${mode}".`,
    );
  }
}

function confinedApprovals(
  control: CodexSandboxControl,
): CodexApprovalSettings {
  if (
    control.kind !== "sandbox" ||
    control.workspaceNetworkAccess ||
    (control.allowedSandboxModes &&
      !control.allowedSandboxModes.includes("read-only"))
  )
    throw new Error(
      "Select an isolated Codex route with read-only permissions.",
    );

  return { approvalPolicy: "never", approvalsReviewer: "user" };
}

export function toCodexThreadPermissionSettings(
  options: CodexSessionOptions,
  control: CodexSandboxControl,
): CodexThreadPermissionSettings {
  if (options.executionConfinement)
    return { ...confinedApprovals(control), sandbox: "read-only" };
  const approvals = toCodexApprovalSettings(options);

  if (control.kind === "profile") {
    return {
      ...approvals,
      permissions: toCodexPermissionProfile(options, control),
    };
  }

  assertCodexSandboxAllowed(options, control);

  return {
    ...approvals,
    sandbox:
      options.permissionScope === "workspace"
        ? "workspace-write"
        : "danger-full-access",
  };
}

export function toCodexPermissionSettings(
  args: ToCodexPermissionSettingsArgs,
): CodexPermissionSettings {
  if (args.options.executionConfinement) {
    if (
      args.additionalWorkspaceWriteRoots.length ||
      args.gitWritableRoots.length
    )
      throw new Error("Private sessions cannot grant writable roots.");

    return {
      ...confinedApprovals(args.sandboxControl),
      sandboxPolicy: { type: "readOnly", networkAccess: false },
    };
  }

  const approvals = toCodexApprovalSettings(args.options);
  const control = args.sandboxControl;

  if (control.kind === "profile") {
    return {
      ...approvals,
      permissions: toCodexPermissionProfile(args.options, control),
    };
  }

  assertCodexSandboxAllowed(args.options, control);

  return {
    ...approvals,
    sandboxPolicy:
      args.options.permissionScope === "workspace"
        ? toWorkspaceWriteCodexSandboxPolicy(
            combineWorkspaceWriteRoots(
              args.gitWritableRoots,
              args.additionalWorkspaceWriteRoots,
            ),
            control.workspaceNetworkAccess,
          )
        : { type: "dangerFullAccess" },
  };
}

export function toCodexServiceTier(
  tier: ServiceTier | undefined,
): string | null | undefined {
  return tier === "default" ? null : tier;
}

export function toCodexReasoningEffort(
  reasoningLevel: ReasoningLevel,
): CodexReasoningEffort {
  const codexEffort = mapOmnyoReasoningLevelToCodex(reasoningLevel);

  if (codexEffort == null) {
    throw new Error(
      `Codex does not support the ${reasoningLevel} reasoning level.`,
    );
  }

  return codexEffort;
}

interface CodexCatalogSkill {
  name: string;
  path: string;
}

function codexSkillDirectoryName(skill: CodexCatalogSkill): string {
  const directory = path.basename(path.dirname(skill.path));
  const separator = skill.name.lastIndexOf(":");

  return separator === -1
    ? directory
    : `${skill.name.slice(0, separator + 1)}${directory}`;
}

export function toCodexUserInput(
  input: PromptInput[],
  skills: readonly CodexCatalogSkill[] = [],
): CodexUserInput[] {
  const selected = new Map<string, CodexUserInput>();

  for (const chunk of input) {
    if (chunk.type !== "text") continue;

    for (const mention of selectedSkillMentions(chunk)) {
      const name = mention.resource.name;

      const skill =
        skills.find((entry) => entry.name === name) ??
        skills.find((entry) => codexSkillDirectoryName(entry) === name);

      if (skill === undefined) continue;
      selected.set(skill.path, {
        type: "skill",
        name: skill.name,
        path: skill.path,
      });
    }
  }

  const chunks = input.map((chunk): CodexUserInput => {
    switch (chunk.type) {
      case "text":
        return { type: "text", text: chunk.text, text_elements: [] };
      case "image":
        return { type: "image", url: chunk.url };
      case "localImage":
        return { type: "localImage", path: chunk.path };
      case "localFile":
        return {
          type: "text",
          text: chunk.name
            ? `[Attached file "${chunk.name}": ${chunk.path}]`
            : `[Attached file: ${chunk.path}]`,
          text_elements: [],
        };
    }
  });

  return [...chunks, ...selected.values()];
}

const OMNYO_CONTEXT_ENV_NAMES = [
  "OMNYO_PROJECT_ID",
  "OMNYO_ENVIRONMENT_ID",
  "OMNYO_THREAD_STORAGE",
  "OMNYO_CLI",
  "OMNYO_SERVER_URL",
  "OMNYO_HOST_DAEMON_PORT",
] as const;

const CODEX_AGENTS_ENABLED_MINIMUM_VERSION = "0.145.0";

export function codexSupportsAgentsEnabled(
  userAgent: string | undefined,
): boolean {
  const version = versionFrom(
    userAgent?.match(/^[^/\s]+\/(\S+)/u)?.[1] ?? null,
  );

  return (
    version !== null &&
    compareVersions(version, CODEX_AGENTS_ENABLED_MINIMUM_VERSION) >= 0
  );
}

export function buildCodexConfig(
  args: BuildCodexConfigArgs,
): { [key in string]?: JsonValue } | undefined {
  if (args.options?.executionConfinement)
    return {
      "agents.enabled": false,
      "features.multi_agent_v2": false,
      "memories.use_memories": false,
      "memories.generate_memories": false,
      "features.shell_tool": false,
      web_search: "disabled",
      "shell_environment_policy.inherit": "none",
    };
  const config: { [key in string]?: JsonValue } = {};

  for (const name of OMNYO_CONTEXT_ENV_NAMES) {
    const value = args.options?.envVars?.[name];

    if (value !== undefined)
      config[`shell_environment_policy.set.${name}`] = value;
  }

  if (args.threadId)
    config["shell_environment_policy.set.OMNYO_THREAD_ID"] = args.threadId;

  if (args.options?.reasoningLevel) {
    config["model_reasoning_effort"] = toCodexReasoningEffort(
      args.options.reasoningLevel,
    );
  }

  if (args.options?.providerSubagentsEnabled === false) {
    if (args.supportsAgentsEnabled) {
      config["agents.enabled"] = false;
      config["features.multi_agent_v2"] = false;
    } else {
      config["features.multi_agent"] = false;
      config["features.multi_agent_v2.max_concurrent_threads_per_session"] = 1;
    }
  }

  config["memories.use_memories"] = args.options?.memoryEnabled ?? true;
  config["memories.generate_memories"] = args.options?.memoryEnabled ?? true;

  if (
    args.options?.permissionScope === "workspace" &&
    args.sandboxControl.kind === "sandbox"
  ) {
    const writableRoots = combineWorkspaceWriteRoots(
      args.gitWritableRoots,
      args.additionalWorkspaceWriteRoots,
    );

    if (writableRoots.length > 0) {
      config["sandbox_workspace_write.writable_roots"] = [...writableRoots];
    }
  }

  return Object.keys(config).length > 0 ? config : undefined;
}

export const OMNYO_CODEX_TOOL_NAMESPACE = "omnyo";

const CODEX_DEFERRED_NAMESPACE_MINIMUM_VERSION = "0.179.0";

export function codexSupportsDeferredNamespace(
  userAgent: string | undefined,
): boolean {
  const version = versionFrom(
    userAgent?.match(/^[^/\s]+\/(\S+)/u)?.[1] ?? null,
  );

  return (
    version !== null &&
    compareVersions(version, CODEX_DEFERRED_NAMESPACE_MINIMUM_VERSION) >= 0
  );
}

interface CodexDynamicToolInput {
  name: string;
  description: string;
  inputSchema: unknown;
  exposure?: "eager" | "deferred-native" | "deferred-lookup";
  searchHint?: string;
}

export interface ToCodexDynamicToolsOptions {
  supportsDeferredNamespace?: boolean;
}

export function toCodexDynamicTools(
  dynamicTools: readonly CodexDynamicToolInput[] | undefined,
  options?: ToCodexDynamicToolsOptions,
): DynamicToolSpec[] | undefined {
  if (dynamicTools === undefined) {
    return undefined;
  }

  if (options?.supportsDeferredNamespace !== true) {
    return dynamicTools.map((tool) => ({
      type: "function",
      name: tool.name,
      description: tool.description,
      inputSchema: jsonValueSchema.parse(tool.inputSchema),
    }));
  }

  const eagerTools: DynamicToolSpec[] = [];

  const deferredTools: Array<{
    type: "function";
    name: string;
    description: string;
    inputSchema: JsonValue;
    deferLoading: true;
  }> = [];

  for (const tool of dynamicTools) {
    const parsedSchema = jsonValueSchema.parse(tool.inputSchema);

    if (tool.exposure === "deferred-native") {
      deferredTools.push({
        type: "function",
        name: tool.name,
        description: tool.description,
        inputSchema: parsedSchema,
        deferLoading: true,
      });
    } else {
      eagerTools.push({
        type: "function",
        name: tool.name,
        description: tool.description,
        inputSchema: parsedSchema,
      });
    }
  }

  if (deferredTools.length === 0) {
    return eagerTools;
  }

  return [
    ...eagerTools,
    {
      type: "namespace",
      name: OMNYO_CODEX_TOOL_NAMESPACE,
      description: "Omnyo tools. Search to load full schemas and instructions.",
      tools: deferredTools,
    },
  ];
}

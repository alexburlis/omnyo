import { hostDaemonSkillTreeSchema } from "./skill-tree.js";
import {
  inventoryProvider,
  inventoryResultSchema,
} from "./capability-inventory.js";
import { hostDaemonExecutionContextSchema } from "./execution-isolation.js";
import {
  claudeProfileIdSchema,
  claudeProfileManageCommandSchema,
  claudeProfileManagementResultSchema,
} from "./claude-profiles.js";
import { hostHousekeepingStatusSchema } from "./housekeeping.js";
import {
  acpDetectionAgentSchema,
  providerCliDetectionResponseSchema,
} from "./provider-detection.js";
import {
  macosLaunchAgentRepairResultSchema,
  macosOpenPrivacySettingsResultSchema,
  macosPermissionKindSchema,
  macosPermissionsStatusSchema,
} from "./macos-permissions.js";
import {
  macosOpenSpotlightSettingsResultSchema,
  macosSpotlightApplyResultSchema,
  macosSpotlightRestoreResultSchema,
  macosSpotlightStatusSchema,
} from "./macos-spotlight.js";
import {
  desktopBrowserCommandSchemas,
  desktopBrowserResultSchemas,
} from "./desktop-browser.js";
import {
  desktopBrowserCookieSyncCommandSchemas,
  desktopBrowserCookieSyncResultSchemas,
} from "./desktop-browser-cookie-sync.js";
import {
  serverMoveCommandSchemas,
  serverMoveResultSchemas,
} from "./server-move.js";
import {
  availableModelSchema,
  serviceTierSchema,
  discoveredWorkspacePropertiesSchema,
  dynamicToolSchema,
  gitActivitySchema,
  gitBranchOptionsSchema,
  gitSourceInspectionSchema,
  instructionModeSchema,
  pendingInteractionResolutionSchema,
  permissionModeSchema,
  promptInputSchema,
  providerForkSchema,
  threadGitDiffResponseSchema,
  runtimeThreadExecutionOptionsSchema,
  rawDiffFileStatSchema,
  workspaceDiffTargetSchema,
  workspaceStatusSchema,
  gitHostPullRequestSchema,
  clientTurnRequestIdSchema,
  gitBranchNameSchema,
  jsonObjectSchema,
  jsonValueSchema,
  providerNativeRootSetSchema,
  providerNativeRootsSchema,
  BRANCH_LIST_LIMIT_MAX,
  BRANCH_LIST_QUERY_MAX_LENGTH,
  FILE_LIST_EXCLUDE_NAME_MAX_LENGTH,
  FILE_LIST_EXCLUDE_NAMES_MAX,
  FILE_LIST_LIMIT_MAX,
  FILE_LIST_QUERY_MAX_LENGTH,
  fileLineRangeSchema,
  flattenPromptInputGroups,
  antigravityLoginRequestSchema,
  antigravityLoginResultSchema,
} from "@omnyo/domain";
import { z } from "zod";
import {
  checkoutClaimCommandSchema,
  checkoutInspectionCommandSchema,
  checkoutInspectionSchema,
  checkoutReservationSchema,
} from "./checkout.js";
import {
  managedPreviewLaunchSchema,
  managedPreviewStatusSchema,
} from "./previews.js";
import {
  previewTransportCommandSchemas,
  previewTransportResultSchemas,
} from "./preview-transport.js";
import {
  pathsExistRequestSchema,
  pathsExistResponseSchema,
  pickFolderResponseSchema,
  providerCliInstallEventSchema,
  providerCliInstallActionKindSchema,
} from "./local.js";
import { workspaceResolutionFailureSchema } from "./workspace.js";
import {
  contentSearchOperationSchema,
  contentSearchResultSchema,
} from "./content-search.js";
import { HOST_ARTIFACT_MAX_BYTES } from "./protocol.js";
import {
  providerHealthResultSchema,
  providerStartupMsSchema,
  providerInstallationStatusSchema,
  providerUsageResultSchema,
  providerUsageSchema,
  providerUsageWindowSchema,
} from "@omnyo/provider-bridge-protocol";

export {
  HOST_ARTIFACT_MAX_BYTES,
  HOST_DAEMON_PROTOCOL_VERSION,
} from "./protocol.js";

export {
  workspaceResolutionFailureCodeSchema,
  type WorkspaceResolutionFailure,
  type WorkspaceResolutionFailureCode,
} from "./workspace.js";

export {
  FILE_LIST_EXCLUDE_NAMES_MAX,
  FILE_LIST_LIMIT_MAX,
  FILE_LIST_QUERY_MAX_LENGTH,
} from "@omnyo/domain";

const INJECTED_SKILL_NAME_PATTERN =
  /^(?!.*--)[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u;

export const workspaceContextSchema = z.object({
  workspacePath: z.string().min(1),
});

export type WorkspaceContext = z.infer<typeof workspaceContextSchema>;

function isConnectBaseDomain(value: string): boolean {
  try {
    const parsed = new URL(`https://${value}`);

    return (
      parsed.host === value &&
      parsed.username === "" &&
      parsed.password === "" &&
      parsed.pathname === "/" &&
      parsed.search === "" &&
      parsed.hash === ""
    );
  } catch {
    return false;
  }
}

export const hostDaemonConnectTunnelIdentitySchema = z
  .object({
    label: z
      .string()
      .min(1)
      .max(63)
      .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/)
      .refine((label) => !label.includes("--")),
    baseDomain: z.string().min(1).refine(isConnectBaseDomain),
  })
  .strict();

export type HostDaemonConnectTunnelIdentity = z.infer<
  typeof hostDaemonConnectTunnelIdentitySchema
>;

const hostDaemonThreadTargetSchema = z
  .object({
    environmentId: z.string().min(1),
    threadId: z.string().min(1),
  })
  .strict();

const hostDaemonInjectedSkillSourceBaseSchema = z
  .object({
    name: z.string().max(64).regex(INJECTED_SKILL_NAME_PATTERN),
    description: z.string().min(1).max(1024),
    visibility: z.enum(["eager", "deferred"]).optional(),
  })
  .strict();

export const hostDaemonInjectedSkillSourceSchema = z.discriminatedUnion(
  "kind",
  [
    hostDaemonInjectedSkillSourceBaseSchema
      .extend({
        kind: z.literal("tree"),
        treeHash: z.string().regex(/^[a-f0-9]{64}$/u),
        entryPath: z.string().min(1),
        sourceType: z.enum(["builtin", "data-dir"]),
      })
      .strict(),
    hostDaemonInjectedSkillSourceBaseSchema
      .extend({
        kind: z.literal("workspace-path"),
        sourceType: z.literal("project"),
        sourceRootPath: z.string().min(1),
        skillFilePath: z.string().min(1),
      })
      .strict(),
    hostDaemonInjectedSkillSourceBaseSchema
      .extend({
        kind: z.literal("host-path"),
        sourceType: z.enum(["shared-user", "shared-project"]),
        sourceRootPath: z.string().min(1),
        skillFilePath: z.string().min(1),
      })
      .strict(),
  ],
);

export type HostDaemonInjectedSkillSource = z.infer<
  typeof hostDaemonInjectedSkillSourceSchema
>;

const hostDaemonBridgeLaunchSchema = z
  .object({
    pluginId: z.string().min(1),
    source: z
      .object({
        kind: z.literal("artifact"),
        digest: z.string().regex(/^[a-f0-9]{64}$/u),
        byteLength: z.number().int().positive().max(HOST_ARTIFACT_MAX_BYTES),
      })
      .strict(),
    capabilities: z
      .object({
        providerInstallation: z.boolean(),
        supportsServiceTier: z.boolean(),
        permissionModes: z.array(permissionModeSchema).min(1),
        supportsThreadArchive: z.boolean(),
        supportsThreadRename: z.boolean(),
        fork: providerForkSchema,
      })
      .strict(),
    providerOptions: jsonObjectSchema,
    envPassthrough: z.array(z.string().min(1)),
  })
  .strict();

export type HostDaemonBridgeLaunch = z.infer<
  typeof hostDaemonBridgeLaunchSchema
>;

export const hostDaemonContributedEnvEntrySchema = z
  .object({
    name: z.string().regex(/^[A-Z_][A-Z0-9_]*$/u),
    value: z.union([
      z.string(),
      z.object({ serverPath: z.string().startsWith("/") }).strict(),
    ]),
    source: z.union([
      z.object({ plugin: z.string().min(1) }).strict(),
      z
        .object({
          core: z.enum([
            "machine-git",
            "machine-environment",
            "project-environment",
          ]),
        })
        .strict(),
    ]),
    reason: z.string(),
  })
  .strict();

export type HostDaemonContributedEnvEntry = z.infer<
  typeof hostDaemonContributedEnvEntrySchema
>;

const hostPreviewStatusCommandSchema = z
  .object({
    type: z.literal("host.preview.status"),
    preview: managedPreviewLaunchSchema,
  })
  .strict();

const terminalForegroundCommandSchema = z
  .object({
    type: z.literal("terminal.foreground"),
    terminalId: z.string().min(1),
  })
  .strict();

export const terminalForegroundResultSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("idle") }).strict(),
  z
    .object({
      state: z.literal("busy"),
      command: z.string().min(1).nullable(),
    })
    .strict(),
  z.object({ state: z.literal("unknown") }).strict(),
]);

export type TerminalForegroundResult = z.infer<
  typeof terminalForegroundResultSchema
>;

const hostPreviewEnsureCommandSchema = z
  .object({
    type: z.literal("host.preview.ensure"),
    preview: managedPreviewLaunchSchema,
    workspaceContext: workspaceContextSchema,
    contributedEnv: z.array(hostDaemonContributedEnvEntrySchema),
    force: z.boolean().optional(),
  })
  .strict();

const hostDaemonThreadRuntimeContextSchema = z
  .object({
    executionContext: hostDaemonExecutionContextSchema.optional(),
    workspaceContext: workspaceContextSchema,
    claudeProfileBinding: z
      .object({ profileId: claudeProfileIdSchema })
      .strict()
      .optional(),
    projectId: z.string().min(1),
    providerId: z.string().min(1),
    bridgeLaunch: hostDaemonBridgeLaunchSchema,
    options: runtimeThreadExecutionOptionsSchema,
    instructions: z.string().min(1),
    dynamicTools: z.array(dynamicToolSchema),
    contributedEnv: z.array(hostDaemonContributedEnvEntrySchema).default([]),
    injectedSkillSources: z.array(hostDaemonInjectedSkillSourceSchema),
    instructionMode: instructionModeSchema,
    catalogRevision: z.string().min(1).optional(),
  })
  .strict();

const hostDaemonExistingThreadRuntimeContextSchema =
  hostDaemonThreadRuntimeContextSchema.extend({
    providerThreadId: z.string().min(1),
  });

const turnResumeContextSchema =
  hostDaemonExistingThreadRuntimeContextSchema.omit({
    options: true,
  });

const hostDaemonEnvironmentTargetSchema = z
  .object({
    environmentId: z.string().min(1),
  })
  .strict();

const hostDaemonWorkspaceTargetSchema =
  hostDaemonEnvironmentTargetSchema.extend({
    workspaceContext: workspaceContextSchema,
  });

const hostDaemonThreadWorkspaceTargetSchema =
  hostDaemonThreadTargetSchema.extend({
    workspaceContext: workspaceContextSchema,
  });

type HostDaemonPromptInput = z.infer<typeof promptInputSchema>;

interface GroupedPromptInputCommand {
  input: HostDaemonPromptInput[];
  inputGroups?: HostDaemonPromptInput[][];
}

function refineGroupedInputMatchesFlatInput(
  value: GroupedPromptInputCommand,
  ctx: z.RefinementCtx,
): void {
  if (value.inputGroups === undefined) return;

  if (
    JSON.stringify(value.input) ===
    JSON.stringify(flattenPromptInputGroups(value.inputGroups))
  ) {
    return;
  }

  ctx.addIssue({
    code: "custom",
    message: "input must match the flattened inputGroups",
    path: ["inputGroups"],
  });
}

const threadStartCommandSchema = hostDaemonThreadTargetSchema
  .merge(hostDaemonThreadRuntimeContextSchema)
  .extend({
    type: z.literal("thread.start"),
    requestId: clientTurnRequestIdSchema,
    input: z.array(promptInputSchema),
    inputGroups: z.array(z.array(promptInputSchema).min(1)).min(1).optional(),
    threadStoragePath: z.string().min(1).optional(),
    fork: z
      .object({
        sourceProviderThreadId: z.string().min(1),
        sourceProviderCheckpointId: z.string().min(1).optional(),
        restoreArchivedSource: z.boolean().optional(),
      })
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.fork === undefined && value.input.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "input must contain at least one entry",
        path: ["input"],
      });
    }

    refineGroupedInputMatchesFlatInput(value, ctx);
  });

const threadRewindPrepareCommandSchema = hostDaemonThreadTargetSchema
  .merge(hostDaemonThreadRuntimeContextSchema)
  .extend({
    type: z.literal("thread.rewind.prepare"),
    leaseId: z.string().min(1),
    sourceProviderThreadId: z.string().min(1),
    retainThroughProviderCheckpoint: z.string().min(1),
  })
  .strict();

const threadRewindDiscardCommandSchema = hostDaemonThreadTargetSchema
  .extend({
    type: z.literal("thread.rewind.discard"),
    leaseId: z.string().min(1),
  })
  .strict();

const turnSubmitTargetSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("start"),
  }),
  z.object({
    mode: z.literal("auto"),
    expectedTurnId: z.string().min(1).nullable(),
  }),
  z.object({
    mode: z.literal("steer"),
    expectedTurnId: z.string().min(1).nullable(),
  }),
]);

export type TurnSubmitTarget = z.infer<typeof turnSubmitTargetSchema>;

const turnSubmitCommandSchema = hostDaemonThreadTargetSchema
  .extend({
    type: z.literal("turn.submit"),
    requestId: clientTurnRequestIdSchema,
    input: z.array(promptInputSchema).min(1),
    inputGroups: z.array(z.array(promptInputSchema).min(1)).min(1).optional(),
    steerSource: z.enum(["user", "non-user"]).optional(),
    options: runtimeThreadExecutionOptionsSchema,
    bridgeLaunch: hostDaemonBridgeLaunchSchema,
    resumeContext: turnResumeContextSchema,
    target: turnSubmitTargetSchema,
    catalogRevision: z.string().min(1).optional(),
  })
  .strict()
  .superRefine(refineGroupedInputMatchesFlatInput);

const threadStopIntentSchema = z.enum(["interrupt", "release"]);

export type ThreadStopIntent = z.infer<typeof threadStopIntentSchema>;

export const threadStopCommandSchema = hostDaemonThreadTargetSchema
  .extend({
    type: z.literal("thread.stop"),
    intent: threadStopIntentSchema,
    forceForUpdate: z.literal(true).optional(),
  })
  .strict();

const threadStorageDeleteCommandSchema = hostDaemonThreadTargetSchema.extend({
  type: z.literal("thread.storage.delete"),
  processPolicy: z.literal("wait-for-idle").optional(),

  nativeSessions: z
    .union([
      z
        .object({
          providerId: z.enum(["codex", "claude-code"]),
          sessionIds: z.array(z.uuid()).min(1),
          claudeProfileId: z.uuid().optional(),
        })
        .strict(),
      z
        .object({
          providerId: z.literal("acp-antigravity"),
          sessionIds: z.array(z.uuid()).min(1),
          requireLaunchReceipt: z.literal(true),
        })
        .strict(),
    ])
    .optional(),
});

const threadSpeedSetCommandSchema = hostDaemonThreadTargetSchema
  .extend({
    type: z.literal("thread.speed.set"),
    serviceTier: serviceTierSchema,
  })
  .strict();

const threadGoalClearCommandSchema = hostDaemonThreadTargetSchema
  .extend({
    type: z.literal("thread.goal.clear"),
    options: runtimeThreadExecutionOptionsSchema,
    bridgeLaunch: hostDaemonBridgeLaunchSchema,
    resumeContext: turnResumeContextSchema,
  })
  .strict();

const threadPlanCancelCommandSchema = hostDaemonThreadTargetSchema
  .extend({
    type: z.literal("thread.plan.cancel"),
    expectedTurnId: z.string().min(1),
  })
  .strict();

const threadRenameCommandSchema = hostDaemonThreadTargetSchema
  .extend({
    type: z.literal("thread.rename"),
    title: z.string().min(1),
  })
  .strict();

const threadArchiveCommandSchema = hostDaemonThreadWorkspaceTargetSchema
  .extend({
    type: z.literal("thread.archive"),
    providerId: z.string().min(1),
    providerThreadId: z.string().min(1),
    bridgeLaunch: hostDaemonBridgeLaunchSchema,
  })
  .strict();

const threadUnarchiveCommandSchema = hostDaemonThreadTargetSchema
  .extend({
    type: z.literal("thread.unarchive"),
    providerId: z.string().min(1),
    providerThreadId: z.string().min(1),
    bridgeLaunch: hostDaemonBridgeLaunchSchema,
  })
  .strict();

const interactiveResolveCommandSchema = hostDaemonThreadTargetSchema
  .extend({
    type: z.literal("interactive.resolve"),
    interactionId: z.string().min(1),
    providerId: z.string().min(1),
    providerThreadId: z.string().min(1),
    providerRequestId: z.string().min(1),
    resolution: pendingInteractionResolutionSchema,
  })
  .strict();

const hostReadFileIfNoneMatchSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("any") }).strict(),
  z
    .object({
      kind: z.literal("sha256"),
      values: z.array(z.string().regex(/^[a-f0-9]{64}$/u)).min(1),
    })
    .strict(),
]);

export type HostReadFileIfNoneMatch = z.infer<
  typeof hostReadFileIfNoneMatchSchema
>;

const hostReadFileCommandSchema = z
  .object({
    type: z.literal("host.read_file"),
    path: z.string().min(1),
    rootPath: z.string().min(1).optional(),
    ref: z.string().min(1).optional(),
    ifNoneMatch: hostReadFileIfNoneMatchSchema.optional(),
    lineRange: fileLineRangeSchema.optional(),
  })
  .superRefine((command, context) => {
    if (command.ref !== undefined && command.rootPath === undefined) {
      context.addIssue({
        code: "custom",
        path: ["rootPath"],
        message: "rootPath is required when ref is set",
      });
    }
  });

export const HOST_FILE_CHUNK_MAX_BYTES = 256 * 1024;

export const HOST_IMAGE_THUMBNAIL_MAX_BYTES = 4 * 1024 * 1024;

const hostReadFileChunkCommandSchema = z
  .object({
    type: z.literal("host.read_file_chunk"),
    path: z.string().min(1),
    rootPath: z.string().min(1),
    offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    length: z.number().int().nonnegative().max(HOST_FILE_CHUNK_MAX_BYTES),
    revision: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .nullable(),
  })
  .strict();

const hostReadFileChunkResultSchema = z
  .object({
    path: z.string().min(1),
    sizeBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    modifiedAtMs: z.number().finite(),
    mimeType: z.string().nullable(),
    revision: z.string().regex(/^[a-f0-9]{64}$/u),
    offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    content: z
      .instanceof(Uint8Array)
      .refine((content) => content.byteLength <= HOST_FILE_CHUNK_MAX_BYTES),
  })
  .strict();

const hostReadImageThumbnailCommandSchema = z
  .object({
    type: z.literal("host.read_image_thumbnail"),
    path: z.string().min(1),
    rootPath: z.string().min(1),
    width: z.number().int().min(16).max(4096),
    mode: z.enum(["lossless", "fast"]),
    ifNoneMatchRevision: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .optional(),
  })
  .strict();

const hostReadImageThumbnailResultSchema = z
  .object({
    path: z.string().min(1),
    sizeBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    modifiedAtMs: z.number().finite(),
    mimeType: z.string().nullable(),
    revision: z.string().regex(/^[a-f0-9]{64}$/u),
    outcome: z.enum([
      "thumbnail",
      "not_modified",
      "original_inline",
      "original_stream",
      "unsupported",
    ]),
    thumbnailMimeType: z.literal("image/webp").optional(),
    content: z
      .instanceof(Uint8Array)
      .refine(
        (content) => content.byteLength <= HOST_IMAGE_THUMBNAIL_MAX_BYTES,
      ),
  })
  .strict();

const hostReadFileRelativeDotfilePolicySchema = z.enum(["allow", "deny"]);

export type HostReadFileRelativeDotfilePolicy = z.infer<
  typeof hostReadFileRelativeDotfilePolicySchema
>;

const hostReadFileRelativeCommandSchema = z
  .object({
    type: z.literal("host.read_file_relative"),
    followRootSymlink: z.boolean(),
    rootPath: z.string().min(1),
    path: z.string().min(1),
    dotfiles: hostReadFileRelativeDotfilePolicySchema,
  })
  .strict();

const hostWriteFileCommandSchema = z
  .object({
    type: z.literal("host.write_file"),
    path: z.string().min(1),
    rootPath: z.string().min(1).optional(),
    content: z.string(),
    contentEncoding: z.enum(["utf8", "base64"]),
    createParents: z.boolean(),
    expectedSha256: z.string().nullable().optional(),
    mode: z.number().int().min(0).max(0o777).optional(),
  })
  .strict();

const fileListExcludeNamesSchema = z
  .array(z.string().min(1).max(FILE_LIST_EXCLUDE_NAME_MAX_LENGTH))
  .max(FILE_LIST_EXCLUDE_NAMES_MAX);

const hostListFilesCommandSchema = z.object({
  type: z.literal("host.list_files"),
  discovery: z.literal("icons").optional(),
  followRootSymlink: z.boolean(),
  path: z.string().min(1),
  query: z.string().max(FILE_LIST_QUERY_MAX_LENGTH).optional(),
  limit: z.number().int().positive().max(FILE_LIST_LIMIT_MAX),
  includeHidden: z.boolean(),
  respectGitIgnore: z.boolean(),
  excludeNames: fileListExcludeNamesSchema,
});

const hostPathEntryKindSchema = z.enum(["file", "directory"]);

export type HostPathEntryKind = z.infer<typeof hostPathEntryKindSchema>;

const hostPathEntrySchema = z.object({
  kind: hostPathEntryKindSchema,
  path: z.string(),
  name: z.string(),
  score: z.number(),
  positions: z.array(z.number().int().nonnegative()),
});

export type HostPathEntry = z.infer<typeof hostPathEntrySchema>;

const hostListPathsCommandSchema = z
  .object({
    type: z.literal("host.list_paths"),
    path: z.string().min(1),
    query: z.string().max(FILE_LIST_QUERY_MAX_LENGTH).optional(),
    limit: z.number().int().positive().max(FILE_LIST_LIMIT_MAX),
    includeFiles: z.boolean(),
    includeDirectories: z.boolean(),
    includeHidden: z.boolean(),
    respectGitIgnore: z.boolean(),
    excludeNames: fileListExcludeNamesSchema,
  })
  .refine((command) => command.includeFiles || command.includeDirectories, {
    message: "At least one path kind must be included",
  });

const hostMkdirCommandSchema = z
  .object({
    type: z.literal("host.mkdir"),
    path: z.string().min(1),
    rootPath: z.string().min(1).optional(),
    recursive: z.boolean(),
  })
  .strict();

const hostMovePathCommandSchema = z
  .object({
    type: z.literal("host.move_path"),
    sourcePath: z.string().min(1),
    destinationPath: z.string().min(1),
    rootPath: z.string().min(1).optional(),
  })
  .strict();

const hostDeleteThreadStorageCommandSchema = z
  .object({
    type: z.literal("host.delete_thread_storage"),
    processPolicy: z.literal("wait-for-idle").optional(),
    threadId: z.string().min(1),
  })
  .strict();

const hostRemovePathCommandSchema = z
  .object({
    type: z.literal("host.remove_path"),
    path: z.string().min(1),
    rootPath: z.string().min(1).optional(),
    recursive: z.boolean(),
  })
  .strict();

const hostBrowseDirectoryCommandSchema = z.object({
  type: z.literal("host.browse_directory"),
  path: z.string().min(1).optional(),
});

const hostPathsExistCommandSchema = pathsExistRequestSchema
  .extend({
    type: z.literal("host.paths_exist"),
  })
  .strict();

const hostAgentProcessesTerminateCommandSchema = z
  .object({
    type: z.literal("host.agent_processes.terminate"),
  })
  .strict();

const hostAgentProcessesTerminateResultSchema = z
  .object({
    contained: z.boolean(),
    terminatedProcessCount: z.number().int().nonnegative(),
  })
  .strict();

const prepareWorkspaceIdentityV1CommandSchema = z
  .object({
    type: z.literal("host.prepare_workspace_identity_v1"),
    rootPath: z.string().min(1),
  })
  .strict();

const prepareWorkspaceIdentityV1ResultSchema = z
  .object({
    status: z.enum(["current", "adopted"]),
    rootPath: z.string().min(1),
  })
  .strict();

const projectInspectCommandSchema = z
  .object({
    type: z.literal("project.inspect"),
    path: z.string().min(1),
  })
  .strict();

const projectCloneDefaultPathCommandSchema = z
  .object({
    type: z.literal("project.clone_default_path"),
    projectSlug: z.string().min(1),
  })
  .strict();

const projectCloneCommandSchema = z
  .object({
    type: z.literal("project.clone"),
    checkout: checkoutReservationSchema.optional(),
    operationId: z.string().min(1),
    contributedEnv: z.array(hostDaemonContributedEnvEntrySchema).default([]),
    remoteUrl: z
      .string()
      .min(1)
      .refine((value) => !value.trimStart().startsWith("-"), {
        message: "Git remote URL cannot start with '-'",
      }),
    projectSlug: z.string().min(1),
    targetPath: z.string().min(1).optional(),
  })
  .strict();

const hostPickFolderCommandSchema = z
  .object({
    type: z.literal("host.pick_folder"),
  })
  .strict();

const pluginHostArtifactSchema = z
  .object({
    digest: z.string().regex(/^[a-f0-9]{64}$/u),
    byteLength: z.number().int().positive().max(HOST_ARTIFACT_MAX_BYTES),
  })
  .strict();

const MAX_NODE_TIMER_DELAY_MS = 2_147_483_647;

const environmentHookRunCommandSchema = z
  .object({
    type: z.literal("environment.hook.run"),
    contributedEnv: z.array(hostDaemonContributedEnvEntrySchema).default([]),
    resumeOnly: z.boolean().default(false),
    operationId: z.string().min(1),
    path: z.string().min(1),
    kind: z.enum(["setup", "teardown"]),
    timeoutMs: z.number().int().positive().max(MAX_NODE_TIMER_DELAY_MS),
  })
  .strict();

const environmentHookCancelCommandSchema = z
  .object({
    type: z.literal("environment.hook.cancel"),
    operationId: z.string().min(1),
  })
  .strict();

const pluginHostCallCommandSchema = z
  .object({
    type: z.literal("plugin.host.call"),
    contributedEnv: z.array(hostDaemonContributedEnvEntrySchema).default([]),
    pluginId: z.string().min(1),
    generation: z.string().min(1),
    artifact: pluginHostArtifactSchema,
    callId: z.string().min(1),
    method: z.string().min(1),
    replacementKey: z.string().min(1).max(128).nullable().default(null),
    input: jsonValueSchema,
    timeoutMs: z.number().int().positive().max(MAX_NODE_TIMER_DELAY_MS),
  })
  .strict();

const pluginHostCancelCommandSchema = z
  .object({
    type: z.literal("plugin.host.cancel"),
    pluginId: z.string().min(1),
    generation: z.string().min(1),
    callId: z.string().min(1),
  })
  .strict();

const pluginHostDisposeCommandSchema = z
  .object({
    type: z.literal("plugin.host.dispose"),
    pluginId: z.string().min(1),
    generation: z.string().min(1),
    includeRetained: z.boolean().default(false),
  })
  .strict();

const connectTunnelEnsureIdentityCommandSchema = z
  .object({
    type: z.literal("connect-tunnel.ensure-identity"),
  })
  .strict();

const directoryEntrySchema = z.object({
  kind: hostPathEntryKindSchema,
  name: z.string(),
  path: z.string(),
});

export type DirectoryEntry = z.infer<typeof directoryEntrySchema>;

const directoryListingSchema = z.object({
  directory: z.string(),
  parent: z.string().nullable(),
  entries: z.array(directoryEntrySchema),
});

const hostCommandSourceSchema = z.enum(["skill", "command"]);

export type HostCommandSource = z.infer<typeof hostCommandSourceSchema>;

const hostCommandOriginSchema = z.enum(["project", "user"]);

export type HostCommandOrigin = z.infer<typeof hostCommandOriginSchema>;

const skillAuthorsSchema = z.array(z.string().min(1).max(120)).max(6);

const skillInstalledAtSchema = z.number().finite().nonnegative();

const hostProviderCommandSchema = z.object({
  name: z.string(),
  source: hostCommandSourceSchema,
  origin: hostCommandOriginSchema,
  description: z.string().nullable(),
  argumentHint: z.string().nullable(),
  authors: skillAuthorsSchema.optional(),
  installedAt: skillInstalledAtSchema.optional(),
});

export type HostProviderCommand = z.infer<typeof hostProviderCommandSchema>;

const hostListCommandsCommandSchema = z
  .object({
    type: z.literal("host.list_commands"),
    providerId: z.string().min(1),
    cwd: z.string().min(1).nullable(),
    nativeRoots: providerNativeRootSetSchema,
  })
  .strict();

const hostListCommandMetadataCommandSchema = hostListCommandsCommandSchema
  .extend({
    type: z.literal("host.list_command_metadata"),
    sharedSkillRoots: providerNativeRootsSchema,
    projectSkillRead: z
      .object({
        limit: z.number().int().positive(),
        maxFileBytes: z.number().int().positive(),
        excludeNames: z.array(z.string()),
      })
      .strict(),
  })
  .strict();

const skillRootKindSchema = z.enum([
  "omnyo-project",
  "omnyo-data-dir",
  "omnyo-builtin",
  "provider-project",
  "provider-user",
  "shared-project",
  "shared-user",
  "plugin",
]);

export type SkillRootKind = z.infer<typeof skillRootKindSchema>;

const discoveredSkillSchema = z.object({
  id: z.string().regex(/^skill_[a-f0-9]{64}$/u),
  name: z.string(),
  description: z.string().nullable(),
  filePath: z.string(),
  rootKind: skillRootKindSchema,
  linked: z.boolean(),
  authors: skillAuthorsSchema.optional(),
  installedAt: skillInstalledAtSchema.optional(),
});

export type DiscoveredSkill = z.infer<typeof discoveredSkillSchema>;

const hostListSkillsCommandSchema = z
  .object({
    type: z.literal("host.list_skills"),
    providerId: z.string().min(1),
    cwd: z.string().min(1).nullable(),
    nativeRoots: providerNativeRootSetSchema,
  })
  .strict();

const hostReadWorkspaceAgentContextCommandSchema = z
  .object({
    type: z.literal("host.read_workspace_agent_context"),
    includeAgentInstructions: z.boolean(),
    projectSkillRead: z
      .object({
        limit: z.number().int().positive(),
        maxFileBytes: z.number().int().positive(),
        maxContentBytes: z.number().int().positive(),
        excludeNames: z.array(z.string()),
      })
      .strict(),
    rootPath: z.string().min(1),
    sharedSkillRoots: providerNativeRootsSchema,
  })
  .strict();

const workspaceProjectSkillFileSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("budget-exceeded"),
      directoryName: z.string().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("file"),
      directoryName: z.string().min(1),
      content: z.string(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("oversized"),
      directoryName: z.string().min(1),
      sizeBytes: z.number().int().nonnegative(),
    })
    .strict(),
]);

export type WorkspaceProjectSkillFile = z.infer<
  typeof workspaceProjectSkillFileSchema
>;

export const deletableSkillScopeSchema = z.enum([
  "omnyo-user",
  "omnyo-project",
  "provider-user",
  "provider-project",
]);

const hostDeleteSkillCommandSchema = z
  .object({
    type: z.literal("host.delete_skill"),
    scope: deletableSkillScopeSchema,
    name: z.string().min(1),
    cwd: z.string().min(1).nullable(),
    rootPath: z.string().min(1).nullable(),
  })
  .strict()
  .superRefine((command, context) => {
    if (command.scope === "omnyo-project" && command.cwd === null) {
      context.addIssue({
        code: "custom",
        path: ["cwd"],
        message: "cwd is required to delete an Omnyo project skill",
      });
    }

    const isOwnedScope =
      command.scope === "omnyo-user" || command.scope === "omnyo-project";

    if (isOwnedScope && command.rootPath !== null) {
      context.addIssue({
        code: "custom",
        path: ["rootPath"],
        message: "rootPath must be null for an Omnyo skill",
      });
    }

    if (!isOwnedScope && command.rootPath === null) {
      context.addIssue({
        code: "custom",
        path: ["rootPath"],
        message: "rootPath is required for a provider skill",
      });
    }
  });

const writableOwnedSkillScopeSchema = z.enum(["omnyo-user", "omnyo-project"]);

const hostWriteSkillCommandSchema = z
  .object({
    type: z.literal("host.write_skill"),
    scope: writableOwnedSkillScopeSchema,
    name: z.string().min(1),
    cwd: z.string().min(1).nullable(),
    content: z.string().min(1).max(1_000_000),
    expectedSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  })
  .strict()
  .superRefine((command, context) => {
    if (command.scope === "omnyo-project" && command.cwd === null) {
      context.addIssue({
        code: "custom",
        path: ["cwd"],
        message: "cwd is required to edit an Omnyo project skill",
      });
    }
  });

const hostInstallGlobalSkillSchema = z
  .object({
    name: z.string().max(64).regex(INJECTED_SKILL_NAME_PATTERN),
    treeHash: z.string().regex(/^[a-f0-9]{64}$/u),
    entryPath: z.string().min(1),
  })
  .strict();

export type HostInstallGlobalSkill = z.infer<
  typeof hostInstallGlobalSkillSchema
>;

const hostInstallGlobalSkillsCommandSchema = z
  .object({
    type: z.literal("host.install_global_skills"),
    skills: z.array(hostInstallGlobalSkillSchema).min(1).max(64),
  })
  .strict();

const hostGlobalSkillsStatusCommandSchema = z
  .object({
    type: z.literal("host.global_skills_status"),
    names: z
      .array(z.string().max(64).regex(INJECTED_SKILL_NAME_PATTERN))
      .min(1)
      .max(64),
  })
  .strict();

const hostInspectGitSourceCommandSchema = z
  .object({
    type: z.literal("host.inspect_git_source"),
    path: z.string().min(1),
    remoteRefresh: z.enum(["background", "blocking"]),
  })
  .strict();

const hostListBranchOptionsCommandSchema = z
  .object({
    type: z.literal("host.list_branch_options"),
    path: z.string().min(1),
    query: z.string().max(BRANCH_LIST_QUERY_MAX_LENGTH).optional(),
    selectedBranch: gitBranchNameSchema.optional(),
    limit: z.number().int().positive().max(BRANCH_LIST_LIMIT_MAX),
    remoteRefresh: z.enum(["background", "none"]),
  })
  .strict();

const providerListModelsCommandSchema = z.object({
  selectedModel: z.string().min(1).optional(),
  type: z.literal("provider.list_models"),
  claudeProfileBinding: z
    .object({ profileId: claudeProfileIdSchema })
    .strict()
    .optional(),
  providerId: z.string().min(1),
  bridgeLaunch: hostDaemonBridgeLaunchSchema,
  cwd: z.string().min(1).optional(),
  contributedEnv: z.array(hostDaemonContributedEnvEntrySchema).default([]),
});

const providerHealthCommandSchema = z
  .object({
    type: z.literal("provider.health"),
    claudeProfileBinding: z
      .object({ profileId: claudeProfileIdSchema })
      .strict()
      .optional(),
    providerId: z.string().min(1),
    bridgeLaunch: hostDaemonBridgeLaunchSchema,
    cwd: z.string().min(1).optional(),
  })
  .strict();

const providerAntigravityLoginCommandSchema = z
  .object({
    type: z.literal("provider.antigravity_login"),
    request: antigravityLoginRequestSchema,
  })
  .strict();

const providerInstallationStatusCommandSchema = z
  .object({
    type: z.literal("provider.installation.status"),
    providerId: z.string().min(1),
    bridgeLaunch: hostDaemonBridgeLaunchSchema,
  })
  .strict();

const providerInstallationRunCommandSchema = z
  .object({
    type: z.literal("provider.installation.run"),
    providerId: z.string().min(1),
    action: providerCliInstallActionKindSchema,
    bridgeLaunch: hostDaemonBridgeLaunchSchema,
  })
  .strict();

const providerInstallationStartCommandSchema =
  providerInstallationRunCommandSchema.extend({
    type: z.literal("provider.installation.start"),
    operationId: z.string().min(1).max(128),
  });

const providerInstallationGetCommandSchema = z
  .object({
    type: z.literal("provider.installation.get"),
    operationId: z.string().min(1).max(128),
  })
  .strict();

export const providerInstallationOperationSchema = z
  .object({
    operationId: z.string().min(1).max(128),
    providerId: z.string().min(1),
    action: providerCliInstallActionKindSchema,
    state: z.enum(["installing", "verifying", "completed", "failed"]),
    events: z.array(providerCliInstallEventSchema),
  })
  .strict();

export type ProviderInstallationOperation = z.infer<
  typeof providerInstallationOperationSchema
>;

export type {
  ProviderHealth,
  ProviderHealthResult,
} from "@omnyo/provider-bridge-protocol";

const provisionInitiatorSchema = z
  .object({
    threadId: z.string().min(1),
    provisioningId: z.string().min(1),
  })
  .strict();

const environmentProvisionCommandBaseSchema =
  hostDaemonEnvironmentTargetSchema.extend({
    type: z.literal("environment.attach"),
    directoryIdentity: z
      .string()
      .regex(/^\d+:\d+$/u)
      .optional(),
    initiator: provisionInitiatorSchema.nullable(),
  });

const unmanagedEnvironmentProvisionCommandSchema =
  environmentProvisionCommandBaseSchema
    .extend({
      path: z.string().min(1),
      setupScriptTimeoutMs: z.number().int().positive().nullable(),
      contributedEnv: z.array(hostDaemonContributedEnvEntrySchema),
    })
    .strict();

const environmentProvisionCommandSchema =
  unmanagedEnvironmentProvisionCommandSchema;

export type EnvironmentProvisionCommand = z.infer<
  typeof environmentProvisionCommandSchema
>;

const environmentProvisionCancelCommandSchema =
  hostDaemonEnvironmentTargetSchema
    .extend({
      type: z.literal("environment.attach.cancel"),
    })
    .strict();

const workspaceStatusCommandSchema = hostDaemonWorkspaceTargetSchema.extend({
  type: z.literal("workspace.status"),
  mergeBaseBranch: gitBranchNameSchema.optional(),
  maxFiles: z.number().int().positive(),
  maxUntrackedLineStatFiles: z.number().int().positive(),
  maxUntrackedLineStatBytes: z.number().int().positive(),
});

const safeWorkspaceDiffTargetSchema = workspaceDiffTargetSchema.refine(
  (target) => {
    if (target.type === "commit") {
      return !target.sha.startsWith("-") && !/[\0\r\n]/u.test(target.sha);
    }

    if (target.type === "branch_committed" || target.type === "all") {
      return (
        !target.mergeBaseBranch.startsWith("-") &&
        !/[\0\r\n]/u.test(target.mergeBaseBranch)
      );
    }

    return true;
  },
  { message: "Git diff target must not start with '-'" },
);

const workspaceDiffCommandSchema = hostDaemonWorkspaceTargetSchema.extend({
  type: z.literal("workspace.diff"),
  target: safeWorkspaceDiffTargetSchema,
  maxDiffBytes: z.number().int().positive(),
  maxFileListBytes: z.number().int().positive(),
  maxUntrackedFiles: z.number().int().positive(),
});

const workspaceDiffFilesCommandSchema = hostDaemonWorkspaceTargetSchema.extend({
  type: z.literal("workspace.diffFiles"),
  target: safeWorkspaceDiffTargetSchema,
  maxFiles: z.number().int().positive(),
});

const workspaceDiffPatchCommandSchema = hostDaemonWorkspaceTargetSchema.extend({
  type: z.literal("workspace.diffPatch"),
  target: safeWorkspaceDiffTargetSchema,
  paths: z.array(z.string()),
  maxBytesPerFile: z.number().int().positive(),
});

const workspaceGitActivityCommandSchema =
  hostDaemonWorkspaceTargetSchema.extend({
    type: z.literal("workspace.gitActivity"),
    repositoryPath: z.string().optional(),
    windows: z
      .array(
        z.object({
          startMs: z.number().int().nonnegative(),
          endMs: z.number().int().nonnegative(),
        }),
      )
      .min(1)
      .max(200),
    maxCommits: z.number().int().positive(),
    maxPushes: z.number().int().positive(),
  });

const workspacePullRequestCommandSchema =
  hostDaemonWorkspaceTargetSchema.extend({
    type: z.literal("workspace.pull_request"),
  });

const pullRequestMergeMethodSchema = z.enum(["merge", "squash", "rebase"]);

const workspacePullRequestReadyCommandSchema = hostDaemonWorkspaceTargetSchema
  .extend({
    type: z.literal("workspace.pull_request_action"),
    operation: z.literal("ready"),
  })
  .strict();

const workspacePullRequestDraftCommandSchema = hostDaemonWorkspaceTargetSchema
  .extend({
    type: z.literal("workspace.pull_request_action"),
    operation: z.literal("draft"),
  })
  .strict();

const workspacePullRequestMergeCommandSchema = hostDaemonWorkspaceTargetSchema
  .extend({
    type: z.literal("workspace.pull_request_action"),
    operation: z.literal("merge"),
    method: pullRequestMergeMethodSchema,
  })
  .strict();

const workspacePullRequestActionCommandSchema = z.discriminatedUnion(
  "operation",
  [
    workspacePullRequestReadyCommandSchema,
    workspacePullRequestDraftCommandSchema,
    workspacePullRequestMergeCommandSchema,
  ],
);

const workspaceCommitCommandSchema = hostDaemonWorkspaceTargetSchema
  .extend({
    type: z.literal("workspace.commit"),
    message: z.string().min(1),
  })
  .strict();

const fileReadResultSchema = z.object({
  path: z.string(),
  content: z.string(),
  contentEncoding: z.enum(["base64", "utf8"]),
  mimeType: z.string().optional(),
  sizeBytes: z.number().int().nonnegative(),
  modifiedAtMs: z.number().nonnegative().optional(),
  sha256: z.string(),
});

const fileReadNotModifiedResultSchema = fileReadResultSchema
  .omit({ content: true })
  .extend({ notModified: z.literal(true) });

const hostReadFileResultSchema = z.union([
  fileReadResultSchema.extend({
    linePage: z
      .object({
        omittedBefore: z.number().int().nonnegative(),
        omittedAfter: z.number().int().nonnegative(),
        totalLines: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
  }),
  fileReadNotModifiedResultSchema,
]);

const fileWriteResultSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      outcome: z.literal("written"),
      sha256: z.string(),
      sizeBytes: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      outcome: z.literal("conflict"),
      currentSha256: z.string().nullable(),
    })
    .strict(),
]);

const hostWorkspaceStatusSchema = workspaceStatusSchema.extend({
  mergeBase: workspaceStatusSchema.shape.mergeBase
    .unwrap()
    .extend({ squashMergeCheckComplete: z.boolean().default(true) })
    .nullable(),
});

const workspaceStatusResultSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      outcome: z.literal("available"),
      workspaceStatus: hostWorkspaceStatusSchema,
    })
    .strict(),
  z
    .object({
      outcome: z.literal("unavailable"),
      failure: workspaceResolutionFailureSchema,
    })
    .strict(),
]);

const workspaceDiffResultSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      outcome: z.literal("available"),
      diff: threadGitDiffResponseSchema,
    })
    .strict(),
  z
    .object({
      outcome: z.literal("unavailable"),
      failure: workspaceResolutionFailureSchema,
    })
    .strict(),
]);

const workspaceDiffFilesResultSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      outcome: z.literal("available"),
      files: z.array(rawDiffFileStatSchema),
      shortstat: z.string(),
      mergeBaseRef: z.string().nullable(),
      truncated: z.boolean(),
    })
    .strict(),
  z
    .object({
      outcome: z.literal("unavailable"),
      failure: workspaceResolutionFailureSchema,
    })
    .strict(),
]);

const workspaceDiffPatchResultSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      outcome: z.literal("available"),
      patches: z.array(
        z
          .object({
            path: z.string(),
            patch: z.string(),
            truncated: z.boolean(),
          })
          .strict(),
      ),
    })
    .strict(),
  z
    .object({
      outcome: z.literal("unavailable"),
      failure: workspaceResolutionFailureSchema,
    })
    .strict(),
]);

const workspaceGitActivityResultSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      outcome: z.literal("available"),
      activity: gitActivitySchema,
    })
    .strict(),
  z
    .object({
      outcome: z.literal("unavailable"),
      failure: workspaceResolutionFailureSchema,
    })
    .strict(),
]);

const workspacePullRequestResultSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      outcome: z.literal("available"),
      pullRequest: gitHostPullRequestSchema,
    })
    .strict(),
  z.object({ outcome: z.literal("absent") }).strict(),
  z
    .object({
      outcome: z.literal("unavailable"),
      message: z.string().min(1),
    })
    .strict(),
]);

const fileListResultSchema = z.object({
  files: z.array(z.object({ path: z.string(), name: z.string() })),
  truncated: z.boolean(),
});

const pathListResultSchema = z.object({
  paths: z.array(hostPathEntrySchema),
  truncated: z.boolean(),
});

const hostPathMutationResultSchema = z.object({ ok: z.literal(true) }).strict();

const pluginHostCallResultSchema = z
  .object({ output: jsonValueSchema })
  .strict();

const pluginHostCancelResultSchema = z
  .object({ cancelled: z.boolean() })
  .strict();

const pluginHostDisposeResultSchema = z
  .object({ disposed: z.boolean() })
  .strict();

const commandListResultSchema = z.object({
  commands: z.array(hostProviderCommandSchema),
});

const commandMetadataResultSchema = z
  .object({
    commands: z.array(hostProviderCommandSchema),
    projectSkills: z.array(
      z
        .object({
          name: z.string(),
          description: z.string(),
          sourceRootPath: z.string(),
          authors: skillAuthorsSchema.optional(),
          installedAt: skillInstalledAtSchema.optional(),
        })
        .strict(),
    ),
    sharedSkills: z.array(discoveredSkillSchema),
  })
  .strict();

const skillListResultSchema = z.object({
  skills: z.array(discoveredSkillSchema),
});

const hostReadWorkspaceAgentContextResultSchema = z
  .object({
    agentInstructions: z.string().nullable(),
    projectSkills: z.array(workspaceProjectSkillFileSchema),
    projectSkillsTruncated: z.boolean(),
    sharedSkills: z.array(discoveredSkillSchema),
  })
  .strict();

const deleteSkillResultSchema = z.object({
  deletedPath: z.string(),
});

const installGlobalSkillsResultSchema = z
  .object({
    installations: z.array(
      z
        .object({
          name: z.string(),
          path: z.string(),
        })
        .strict(),
    ),
  })
  .strict();

const globalSkillsStatusResultSchema = z
  .object({
    entries: z.array(
      z
        .object({
          name: z.string(),
          path: z.string(),
          treeHash: z
            .string()
            .regex(/^[a-f0-9]{64}$/u)
            .nullable(),
        })
        .strict(),
    ),
  })
  .strict();

export type HostGlobalSkillsStatusResult = z.infer<
  typeof globalSkillsStatusResultSchema
>;

const writeSkillResultSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("written"),
    filePath: z.string(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  }),
  z.object({
    outcome: z.literal("conflict"),
    currentSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .nullable(),
  }),
]);

const providerListModelsResultSchema = z.object({
  models: z.array(availableModelSchema),
  selectedOnlyModels: z.array(availableModelSchema),
});

export const COMPETING_TURN_ERROR_CODE = "competing_turn" as const;

export const STALE_TURN_ERROR_CODE = "stale_turn" as const;

export const STEER_UNCONFIRMED_ERROR_CODE = "steer_unconfirmed" as const;

export const TURN_START_UNCONFIRMED_ERROR_CODE =
  "turn_start_unconfirmed" as const;

const threadStopResultSchema = z
  .object({
    providerCheckpointId: z.string().min(1).nullable(),
    activeTurnRetained: z.boolean().optional(),
  })
  .strict();

const emptyCommandResultSchema = z.object({});

const turnSubmitTraceSpanNameSchema = z.enum([
  "lanes.entered",
  "skills.staged",
  "runtime.ready",
  "input.staged",
  "bridge.encode",
  "bridge.sent",
  "bridge.reply",
  "bridge.turnStarted",
  "handler.finished",
  "events.flushed",
]);

export type TurnSubmitTraceSpanName = z.infer<
  typeof turnSubmitTraceSpanNameSchema
>;

const turnSubmitTraceSchema = z
  .object({
    spans: z.array(
      z
        .object({
          name: turnSubmitTraceSpanNameSchema,
          atMs: z.number().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict();

export type TurnSubmitTrace = z.infer<typeof turnSubmitTraceSchema>;

const startupDuration = z.number().nonnegative();

const threadStartupMsSchema = z.object({
  providerCheck: startupDuration,
  stageInput: startupDuration,
  resolveBridge: startupDuration,
  resolveWorkspace: startupDuration,
  processReady: startupDuration,
  prepareSession: startupDuration,
  threadConstruction: startupDuration,
  provider: providerStartupMsSchema,
});

const threadStartResultSchema = z.object({
  providerThreadId: z.string().min(1),
  startupMs: threadStartupMsSchema.optional().catch(undefined),
  trace: turnSubmitTraceSchema.optional(),
});

const turnSubmitResultSchema = z.object({ trace: turnSubmitTraceSchema });

const projectPathResultSchema = z.object({ path: z.string().min(1) }).strict();

const projectInspectResultSchema = projectPathResultSchema
  .extend({ gitRemoteUrl: z.string().min(1).nullable() })
  .strict();

const projectCloneResultSchema = projectInspectResultSchema;

const environmentProvisionResultSchema = discoveredWorkspacePropertiesSchema;

const environmentProvisionCancelResultSchema = z.object({
  aborted: z.boolean(),
});

const workspaceCommitResultSchema = z.object({
  commitSha: z.string().min(1),
  commitSubject: z.string().min(1),
});

const workspacePullRequestActionResultSchema = z.object({}).strict();

export { providerUsageWindowSchema };

export type {
  ProviderUsage,
  ProviderUsageResult,
} from "@omnyo/provider-bridge-protocol";

export const providerUsageResponseSchema = z.record(
  z.string().min(1),
  providerUsageSchema,
);

export type ProviderUsageResponse = z.infer<typeof providerUsageResponseSchema>;

const providerUsageCommandSchema = z
  .object({
    type: z.literal("provider.usage"),
    providerId: z.string().min(1),
    bridgeLaunch: hostDaemonBridgeLaunchSchema,
    claudeProfileBinding:
      providerListModelsCommandSchema.shape.claudeProfileBinding,
  })
  .strict();

const providerCliInstallResultSchema = z
  .object({
    events: z.array(providerCliInstallEventSchema),
  })
  .strict();

export const discoveredRepoSchema = z
  .object({
    path: z.string().min(1),
    name: z.string().min(1),
    lastActivityAt: z.string().datetime(),
    originUrl: z.string().min(1).nullable(),
  })
  .strict();

export type DiscoveredRepo = z.infer<typeof discoveredRepoSchema>;

export const discoverReposResultSchema = z
  .object({
    repos: z.array(discoveredRepoSchema),
    truncated: z.boolean(),
  })
  .strict();

export type DiscoverReposResult = z.infer<typeof discoverReposResultSchema>;

const discoverReposCommandSchema = z
  .object({
    type: z.literal("host.discover_repos"),
    maxDepth: z.number().int().min(1).max(8),
    sinceDays: z.number().int().min(1).max(3650),
    limit: z.number().int().min(1).max(200),
  })
  .strict();

type HostDaemonCommandTransport = "settled" | "onlineRpc";

export type HostDaemonCommandEnvironmentLane = "read" | "write";

type HostDaemonFlushEventsBeforeResult = boolean | "when-initiated";

interface HostDaemonCommandDescriptor<
  Type extends string,
  Schema extends z.ZodTypeAny,
  ResultSchema extends z.ZodTypeAny,
  Transport extends HostDaemonCommandTransport,
  Retryable extends boolean,
> {
  type: Type;
  schema: Schema;
  resultSchema: ResultSchema;
  transport: Transport;
  retryable: Retryable;
  flushEventsBeforeResult: HostDaemonFlushEventsBeforeResult;
  envLane: HostDaemonCommandEnvironmentLane | null;
}

function onlineRpc<
  const Type extends string,
  Schema extends z.ZodTypeAny,
  ResultSchema extends z.ZodTypeAny,
  const Retryable extends boolean = false,
>(
  type: Type,
  schema: Schema,
  resultSchema: ResultSchema,
  retryable: Retryable = false as Retryable,
  envLane: HostDaemonCommandEnvironmentLane | null = null,
): HostDaemonCommandDescriptor<
  Type,
  Schema,
  ResultSchema,
  "onlineRpc",
  Retryable
> {
  return {
    type,
    schema,
    resultSchema,
    transport: "onlineRpc",
    retryable,
    flushEventsBeforeResult: false,
    envLane,
  };
}

function settled<
  const Type extends string,
  Schema extends z.ZodTypeAny,
  ResultSchema extends z.ZodTypeAny,
>(
  type: Type,
  schema: Schema,
  resultSchema: ResultSchema,
  flushEventsBeforeResult: HostDaemonFlushEventsBeforeResult = false,
  envLane: HostDaemonCommandEnvironmentLane | null = null,
): HostDaemonCommandDescriptor<Type, Schema, ResultSchema, "settled", false> {
  return {
    type,
    schema,
    resultSchema,
    transport: "settled",
    retryable: false,
    flushEventsBeforeResult,
    envLane,
  };
}

type CommandGroupDescriptors<
  CommandMap extends Record<string, z.ZodTypeAny>,
  ResultMap extends Record<keyof CommandMap, z.ZodTypeAny>,
  RetryableKeys extends keyof CommandMap = never,
> = {
  [K in Extract<keyof CommandMap, string>]: HostDaemonCommandDescriptor<
    K,
    CommandMap[K],
    ResultMap[K],
    "onlineRpc",
    K extends RetryableKeys ? true : false
  >;
};

function registerCommandGroup<
  const CommandMap extends Record<string, z.ZodTypeAny>,
  const ResultMap extends Record<keyof CommandMap, z.ZodTypeAny>,
  const RetryableKeys extends keyof CommandMap = never,
>(
  commandSchemas: CommandMap,
  resultSchemas: ResultMap,
  retryableTypes: readonly RetryableKeys[] = [],
): CommandGroupDescriptors<CommandMap, ResultMap, RetryableKeys> {
  const retryableSet = new Set<string>(retryableTypes as readonly string[]);

  return Object.fromEntries(
    Object.keys(commandSchemas).map((type) => [
      type,
      onlineRpc(
        type,
        commandSchemas[type]!,
        resultSchemas[type]!,
        retryableSet.has(type),
      ),
    ]),
  ) as CommandGroupDescriptors<CommandMap, ResultMap, RetryableKeys>;
}

export const hostDaemonCommandRegistry = {
  ...registerCommandGroup(
    previewTransportCommandSchemas,
    previewTransportResultSchemas,
    ["preview.socket.close"],
  ),
  "host.preview.status": onlineRpc(
    "host.preview.status",
    hostPreviewStatusCommandSchema,
    managedPreviewStatusSchema,
    true,
  ),
  "terminal.foreground": onlineRpc(
    "terminal.foreground",
    terminalForegroundCommandSchema,
    terminalForegroundResultSchema,
    true,
  ),
  "host.preview.ensure": onlineRpc(
    "host.preview.ensure",
    hostPreviewEnsureCommandSchema,
    managedPreviewStatusSchema,
    true,
  ),
  ...registerCommandGroup(
    desktopBrowserCommandSchemas,
    desktopBrowserResultSchemas,
  ),
  ...registerCommandGroup(
    desktopBrowserCookieSyncCommandSchemas,
    desktopBrowserCookieSyncResultSchemas,
  ),
  "thread.rewind.discard": settled(
    "thread.rewind.discard",
    threadRewindDiscardCommandSchema,
    emptyCommandResultSchema,
    true,
    "read",
  ),
  "thread.rewind.prepare": settled(
    "thread.rewind.prepare",
    threadRewindPrepareCommandSchema,
    threadStartResultSchema,
    true,
    "read",
  ),
  "thread.start": settled(
    "thread.start",
    threadStartCommandSchema,
    threadStartResultSchema,
    true,
    "read",
  ),
  "turn.submit": settled(
    "turn.submit",
    turnSubmitCommandSchema,
    turnSubmitResultSchema,
    true,
    "read",
  ),
  "thread.stop": settled(
    "thread.stop",
    threadStopCommandSchema,
    threadStopResultSchema,
    true,
  ),
  "thread.storage.delete": settled(
    "thread.storage.delete",
    threadStorageDeleteCommandSchema,
    threadStopResultSchema.extend({
      nativeSessionCleanup: z
        .object({
          preserved: z.number().int().nonnegative(),
          preservedSessionIds: z.array(z.uuid()).optional(),
          antigravityRemovedSessionIds: z.array(z.uuid()).optional(),
          antigravityHolds: z
            .array(
              z
                .object({
                  sessionId: z.uuid(),
                  reason: z.enum([
                    "unverified-location",
                    "unsupported-provider",
                    "preserved",
                    "unconfirmed",
                    "not-exclusive",
                  ]),
                })
                .strict(),
            )
            .optional(),
        })
        .optional(),
    }),
    true,
  ),
  "thread.speed.set": settled(
    "thread.speed.set",
    threadSpeedSetCommandSchema,
    z.object({ ok: z.literal(true) }).strict(),
    true,
    "read",
  ),
  "thread.goal.clear": settled(
    "thread.goal.clear",
    threadGoalClearCommandSchema,
    z.object({ cleared: z.boolean() }).strict(),
    true,
    "read",
  ),
  "thread.plan.cancel": settled(
    "thread.plan.cancel",
    threadPlanCancelCommandSchema,
    z.object({ cancelled: z.boolean() }).strict(),
    true,
  ),
  "thread.rename": settled(
    "thread.rename",
    threadRenameCommandSchema,
    emptyCommandResultSchema,
  ),
  "thread.archive": settled(
    "thread.archive",
    threadArchiveCommandSchema,
    emptyCommandResultSchema,
    false,
    "write",
  ),
  "thread.unarchive": settled(
    "thread.unarchive",
    threadUnarchiveCommandSchema,
    emptyCommandResultSchema,
    false,
    "write",
  ),
  "interactive.resolve": settled(
    "interactive.resolve",
    interactiveResolveCommandSchema,
    emptyCommandResultSchema,
  ),
  "environment.attach": settled(
    "environment.attach",
    environmentProvisionCommandSchema,
    environmentProvisionResultSchema,
    "when-initiated",
    "write",
  ),
  "project.clone": settled(
    "project.clone",
    projectCloneCommandSchema,
    projectCloneResultSchema,
  ),
  "environment.attach.cancel": settled(
    "environment.attach.cancel",
    environmentProvisionCancelCommandSchema,
    environmentProvisionCancelResultSchema,
    true,
  ),
  "workspace.commit": settled(
    "workspace.commit",
    workspaceCommitCommandSchema,
    workspaceCommitResultSchema,
    false,
    "write",
  ),
  "workspace.pull_request_action": settled(
    "workspace.pull_request_action",
    workspacePullRequestActionCommandSchema,
    workspacePullRequestActionResultSchema,
    false,
    "write",
  ),
  "host.content_search_v1": onlineRpc(
    "host.content_search_v1",
    z.strictObject({
      type: z.literal("host.content_search_v1"),
      path: z.string().min(1),
      excludeNames: fileListExcludeNamesSchema,
      sessionId: z.string().min(1),
      searchId: z.uuid(),
      operation: contentSearchOperationSchema,
    }),
    contentSearchResultSchema,
  ),
  "host.list_files": onlineRpc(
    "host.list_files",
    hostListFilesCommandSchema,
    fileListResultSchema,
    true,
  ),
  "shared.run.prepare": onlineRpc(
    "shared.run.prepare",
    z
      .object({
        type: z.literal("shared.run.prepare"),
        executionContext: hostDaemonExecutionContextSchema,
        sourceWorkspacePath: z.string().min(1),
      })
      .strict(),
    z
      .object({
        workspacePath: z.string().min(1),
        runId: z.string().min(1),
        expiresAt: z.number().int().positive(),
      })
      .strict(),
  ),
  "host.list_paths": onlineRpc(
    "host.list_paths",
    hostListPathsCommandSchema,
    pathListResultSchema,
    true,
  ),
  "host.mkdir": onlineRpc(
    "host.mkdir",
    hostMkdirCommandSchema,
    hostPathMutationResultSchema,
  ),
  "host.move_path": onlineRpc(
    "host.move_path",
    hostMovePathCommandSchema,
    hostPathMutationResultSchema,
  ),
  "host.delete_thread_storage": onlineRpc(
    "host.delete_thread_storage",
    hostDeleteThreadStorageCommandSchema,
    hostPathMutationResultSchema,
  ),
  "host.remove_path": onlineRpc(
    "host.remove_path",
    hostRemovePathCommandSchema,
    hostPathMutationResultSchema,
  ),
  "host.browse_directory": onlineRpc(
    "host.browse_directory",
    hostBrowseDirectoryCommandSchema,
    directoryListingSchema,
    true,
  ),
  "host.paths_exist": onlineRpc(
    "host.paths_exist",
    hostPathsExistCommandSchema,
    pathsExistResponseSchema,
    true,
  ),
  "host.rtk_status": onlineRpc(
    "host.rtk_status",
    z.object({ type: z.literal("host.rtk_status") }).strict(),
    z
      .object({
        installed: z.boolean(),
        version: z.string().nullable().optional(),
        binaryPath: z.string().nullable().optional(),
      })
      .strict(),
    true,
  ),
  "host.rtk_install": onlineRpc(
    "host.rtk_install",
    z
      .object({
        type: z.literal("host.rtk_install"),
        configureHooks: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        installed: z.boolean(),
        version: z.string().nullable(),
        binaryPath: z.string().nullable(),
        hooksConfigured: z.boolean(),
        method: z.enum(["homebrew", "script", "winget", "existing"]),
        output: z.string(),
        error: z.string().optional(),
      })
      .strict(),
    false,
  ),
  "host.macos_permissions": onlineRpc(
    "host.macos_permissions",
    z.object({ type: z.literal("host.macos_permissions") }).strict(),
    macosPermissionsStatusSchema,
    true,
  ),
  "host.macos_permissions.repair_launch_agent": onlineRpc(
    "host.macos_permissions.repair_launch_agent",
    z
      .object({
        type: z.literal("host.macos_permissions.repair_launch_agent"),
        restart: z.boolean().default(true),
      })
      .strict(),
    macosLaunchAgentRepairResultSchema,
    false,
  ),
  "host.macos_permissions.open_settings": onlineRpc(
    "host.macos_permissions.open_settings",
    z
      .object({
        type: z.literal("host.macos_permissions.open_settings"),
        permission: z.union([
          macosPermissionKindSchema,
          z.literal("workerSetup"),
        ]),
      })
      .strict(),
    macosOpenPrivacySettingsResultSchema,
    false,
  ),
  "host.macos_spotlight": onlineRpc(
    "host.macos_spotlight",
    z
      .object({
        type: z.literal("host.macos_spotlight"),
        onboarding: z.literal(true).optional(),
      })
      .strict(),
    macosSpotlightStatusSchema,
    true,
  ),
  "host.macos_spotlight.apply": onlineRpc(
    "host.macos_spotlight.apply",
    z
      .object({
        type: z.literal("host.macos_spotlight.apply"),
        paths: z.array(z.string().min(1)).max(256).nullable(),
        enableIndexing: z.boolean().default(true),
        rebuildIndex: z.boolean().default(false),
      })
      .strict(),
    macosSpotlightApplyResultSchema,
    false,
  ),
  "host.macos_spotlight.restore": onlineRpc(
    "host.macos_spotlight.restore",
    z
      .object({
        type: z.literal("host.macos_spotlight.restore"),
        backupPath: z.string().min(1).nullable(),
      })
      .strict(),
    macosSpotlightRestoreResultSchema,
    false,
  ),
  "host.macos_spotlight.open_settings": onlineRpc(
    "host.macos_spotlight.open_settings",
    z
      .object({ type: z.literal("host.macos_spotlight.open_settings") })
      .strict(),
    macosOpenSpotlightSettingsResultSchema,
    false,
  ),
  "host.capabilities_v1": onlineRpc(
    "host.capabilities_v1",
    z
      .object({
        type: z.literal("host.capabilities_v1"),
        workspaceContext: workspaceContextSchema,
        providers: z
          .array(
            z
              .object({
                provider: inventoryProvider,
                bridgeLaunch: hostDaemonBridgeLaunchSchema,
              })
              .strict(),
          )
          .max(2),
        acp: z
          .array(
            z
              .object({
                command: z.string().min(1),
                cwd: z.string().optional(),
              })
              .strict(),
          )
          .max(128),
        profiles: z.boolean(),
      })
      .strict(),
    inventoryResultSchema,
    false,
  ),
  "host.detect_provider_clis": onlineRpc(
    "host.detect_provider_clis",
    z
      .object({
        type: z.literal("host.detect_provider_clis"),
        customAgents: z.array(acpDetectionAgentSchema).max(128).default([]),
      })
      .strict(),
    providerCliDetectionResponseSchema,
    true,
  ),
  "host.agent_processes.terminate": onlineRpc(
    "host.agent_processes.terminate",
    hostAgentProcessesTerminateCommandSchema,
    hostAgentProcessesTerminateResultSchema,
    true,
  ),
  "host.prepare_workspace_identity_v1": onlineRpc(
    "host.prepare_workspace_identity_v1",
    prepareWorkspaceIdentityV1CommandSchema,
    prepareWorkspaceIdentityV1ResultSchema,
    true,
  ),
  "project.inspect_checkout": onlineRpc(
    "project.inspect_checkout",
    checkoutInspectionCommandSchema,
    checkoutInspectionSchema,
    true,
  ),
  "project.checkout_claim": onlineRpc(
    "project.checkout_claim",
    checkoutClaimCommandSchema,
    z.strictObject({ ok: z.boolean() }),
  ),
  "project.inspect": onlineRpc(
    "project.inspect",
    projectInspectCommandSchema,
    projectInspectResultSchema,
    true,
  ),
  "project.clone_default_path": onlineRpc(
    "project.clone_default_path",
    projectCloneDefaultPathCommandSchema,
    projectPathResultSchema,
    true,
  ),
  "host.pick_folder": onlineRpc(
    "host.pick_folder",
    hostPickFolderCommandSchema,
    pickFolderResponseSchema,
  ),
  "environment.hook.run": onlineRpc(
    "environment.hook.run",
    environmentHookRunCommandSchema,
    emptyCommandResultSchema,
  ),
  "environment.hook.cancel": onlineRpc(
    "environment.hook.cancel",
    environmentHookCancelCommandSchema,
    z.object({ status: z.enum(["unknown", "terminated"]) }).strict(),
    true,
  ),
  "plugin.host.call": onlineRpc(
    "plugin.host.call",
    pluginHostCallCommandSchema,
    pluginHostCallResultSchema,
  ),
  "plugin.host.cancel": onlineRpc(
    "plugin.host.cancel",
    pluginHostCancelCommandSchema,
    pluginHostCancelResultSchema,
    true,
  ),
  "plugin.host.dispose": onlineRpc(
    "plugin.host.dispose",
    pluginHostDisposeCommandSchema,
    pluginHostDisposeResultSchema,
    true,
  ),
  "connect-tunnel.ensure-identity": onlineRpc(
    "connect-tunnel.ensure-identity",
    connectTunnelEnsureIdentityCommandSchema,
    hostDaemonConnectTunnelIdentitySchema,
    true,
  ),
  "host.list_commands": onlineRpc(
    "host.list_commands",
    hostListCommandsCommandSchema,
    commandListResultSchema,
    true,
  ),
  "host.list_command_metadata": onlineRpc(
    "host.list_command_metadata",
    hostListCommandMetadataCommandSchema,
    commandMetadataResultSchema,
    true,
  ),
  "host.device_skills": onlineRpc(
    "host.device_skills",
    z.object({ type: z.literal("host.device_skills") }).strict(),
    z.object({
      skills: z
        .array(
          discoveredSkillSchema.pick({
            id: true,
            name: true,
            description: true,
          }),
        )
        .max(1000),
    }),
    true,
  ),
  "host.export_device_skill": onlineRpc(
    "host.export_device_skill",
    z
      .object({
        type: z.literal("host.export_device_skill"),
        id: discoveredSkillSchema.shape.id,
        name: z.string().min(1).max(64),
      })
      .strict(),
    hostDaemonSkillTreeSchema,
    true,
  ),
  "host.stage_managed_file": onlineRpc(
    "host.stage_managed_file",
    z
      .object({
        type: z.literal("host.stage_managed_file"),
        threadId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u),
        id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u),
        name: z.string().min(1).max(1024),
        sizeBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        sha256: z.string().regex(/^[a-f0-9]{64}$/u),
        grant: z.string().min(1).max(4096),
        endpoint: z
          .object({
            version: z.literal(1),
            origins: z.array(z.string().max(512)).min(1).max(64),
            certificate: z.string().min(1).max(16384),
            challenge: z.string().min(1).max(256),
            receipt: z.string().min(1).max(256),
            expiresAt: z.number().int().positive(),
          })
          .strict(),
      })
      .strict(),
    z.object({ path: z.string().min(1) }).strict(),
  ),
  "host.attach_device_skill": onlineRpc(
    "host.attach_device_skill",
    z
      .object({
        type: z.literal("host.attach_device_skill"),
        threadId: z.string().min(1),
        tree: hostDaemonSkillTreeSchema,
      })
      .strict(),
    z.object({ basePath: z.string().min(1) }),
    true,
  ),
  "host.list_skills": onlineRpc(
    "host.list_skills",
    hostListSkillsCommandSchema,
    skillListResultSchema,
    true,
  ),
  "host.read_workspace_agent_context": onlineRpc(
    "host.read_workspace_agent_context",
    hostReadWorkspaceAgentContextCommandSchema,
    hostReadWorkspaceAgentContextResultSchema,
    true,
  ),
  "host.delete_skill": onlineRpc(
    "host.delete_skill",
    hostDeleteSkillCommandSchema,
    deleteSkillResultSchema,
  ),
  "host.write_skill": onlineRpc(
    "host.write_skill",
    hostWriteSkillCommandSchema,
    writeSkillResultSchema,
  ),
  "host.install_global_skills": onlineRpc(
    "host.install_global_skills",
    hostInstallGlobalSkillsCommandSchema,
    installGlobalSkillsResultSchema,
  ),
  "host.housekeeping.status": onlineRpc(
    "host.housekeeping.status",
    z.object({ type: z.literal("host.housekeeping.status") }).strict(),
    hostHousekeepingStatusSchema,
    true,
  ),
  "host.global_skills_status": onlineRpc(
    "host.global_skills_status",
    hostGlobalSkillsStatusCommandSchema,
    globalSkillsStatusResultSchema,
    true,
  ),
  "host.inspect_git_source": onlineRpc(
    "host.inspect_git_source",
    hostInspectGitSourceCommandSchema,
    gitSourceInspectionSchema,
    true,
  ),
  "host.list_branch_options": onlineRpc(
    "host.list_branch_options",
    hostListBranchOptionsCommandSchema,
    gitBranchOptionsSchema,
    true,
  ),
  "host.read_file": onlineRpc(
    "host.read_file",
    hostReadFileCommandSchema,
    hostReadFileResultSchema,
    true,
  ),
  "host.read_file_chunk": onlineRpc(
    "host.read_file_chunk",
    hostReadFileChunkCommandSchema,
    hostReadFileChunkResultSchema,
    true,
  ),
  "host.read_image_thumbnail": onlineRpc(
    "host.read_image_thumbnail",
    hostReadImageThumbnailCommandSchema,
    hostReadImageThumbnailResultSchema,
    true,
  ),
  "host.read_file_relative": onlineRpc(
    "host.read_file_relative",
    hostReadFileRelativeCommandSchema,
    fileReadResultSchema,
    true,
  ),
  "host.write_file": onlineRpc(
    "host.write_file",
    hostWriteFileCommandSchema,
    fileWriteResultSchema,
  ),
  "claude-profile/manage": onlineRpc(
    "claude-profile/manage",
    claudeProfileManageCommandSchema,
    claudeProfileManagementResultSchema,
  ),
  "provider.list_models": onlineRpc(
    "provider.list_models",
    providerListModelsCommandSchema,
    providerListModelsResultSchema,
    true,
  ),
  "provider.health": onlineRpc(
    "provider.health",
    providerHealthCommandSchema,
    providerHealthResultSchema,
    true,
  ),
  "provider.antigravity_login": onlineRpc(
    "provider.antigravity_login",
    providerAntigravityLoginCommandSchema,
    antigravityLoginResultSchema,
  ),
  "provider.installation.status": onlineRpc(
    "provider.installation.status",
    providerInstallationStatusCommandSchema,
    providerInstallationStatusSchema,
    true,
  ),
  "provider.installation.run": onlineRpc(
    "provider.installation.run",
    providerInstallationRunCommandSchema,
    providerCliInstallResultSchema,
  ),
  "provider.installation.start": onlineRpc(
    "provider.installation.start",
    providerInstallationStartCommandSchema,
    providerInstallationOperationSchema,
  ),
  "provider.installation.get": onlineRpc(
    "provider.installation.get",
    providerInstallationGetCommandSchema,
    z
      .object({
        operation: providerInstallationOperationSchema.nullable(),
        held: z.boolean(),
        holdOwner: z.string().nullable(),
      })
      .strict(),
    true,
  ),
  "runtime_update.acquire": onlineRpc(
    "runtime_update.acquire",
    z
      .object({
        type: z.literal("runtime_update.acquire"),
        ownerId: z.string().min(1).max(128),
        closePluginLeases: z.array(z.string().min(1).max(128)).max(32),
      })
      .strict(),
    z.object({ held: z.literal(true) }).strict(),
  ),
  "runtime_update.release": onlineRpc(
    "runtime_update.release",
    z
      .object({
        type: z.literal("runtime_update.release"),
        ownerId: z.string().min(1).max(128),
      })
      .strict(),
    z.object({ released: z.literal(true) }).strict(),
  ),
  "provider.usage": onlineRpc(
    "provider.usage",
    providerUsageCommandSchema,
    providerUsageResultSchema,
    true,
  ),
  "host.discover_repos": onlineRpc(
    "host.discover_repos",
    discoverReposCommandSchema,
    discoverReposResultSchema,
    true,
  ),
  "workspace.status": onlineRpc(
    "workspace.status",
    workspaceStatusCommandSchema,
    workspaceStatusResultSchema,
    true,
    "read",
  ),
  "workspace.diff": onlineRpc(
    "workspace.diff",
    workspaceDiffCommandSchema,
    workspaceDiffResultSchema,
    true,
    "read",
  ),
  "workspace.diffFiles": onlineRpc(
    "workspace.diffFiles",
    workspaceDiffFilesCommandSchema,
    workspaceDiffFilesResultSchema,
    true,
    "read",
  ),
  "workspace.diffPatch": onlineRpc(
    "workspace.diffPatch",
    workspaceDiffPatchCommandSchema,
    workspaceDiffPatchResultSchema,
    true,
    "read",
  ),
  "workspace.gitActivity": onlineRpc(
    "workspace.gitActivity",
    workspaceGitActivityCommandSchema,
    workspaceGitActivityResultSchema,
    true,
    "read",
  ),
  "workspace.pull_request": onlineRpc(
    "workspace.pull_request",
    workspacePullRequestCommandSchema,
    workspacePullRequestResultSchema,
    true,
  ),
  ...registerCommandGroup(serverMoveCommandSchemas, serverMoveResultSchemas, [
    "server_move.inspect",
    "server_move.probe",
  ]),
};

type HostDaemonCommandRegistry = typeof hostDaemonCommandRegistry;

type AnyHostDaemonCommandDescriptor =
  HostDaemonCommandRegistry[keyof HostDaemonCommandRegistry];

type HostDaemonCommandDescriptorForTransport<
  Transport extends HostDaemonCommandTransport,
> = Extract<AnyHostDaemonCommandDescriptor, { transport: Transport }>;

type HostDaemonRetryableOnlineRpcCommandDescriptor = Extract<
  HostDaemonCommandDescriptorForTransport<"onlineRpc">,
  { retryable: true }
>;

type HostDaemonCommandTypeForTransport<
  Transport extends HostDaemonCommandTransport,
> = HostDaemonCommandDescriptorForTransport<Transport>["type"];

type HostDaemonSchemaForTransport<
  Transport extends HostDaemonCommandTransport,
> = HostDaemonCommandDescriptorForTransport<Transport>["schema"];

type HostDaemonRetryableOnlineRpcCommandSchema =
  HostDaemonRetryableOnlineRpcCommandDescriptor["schema"];

type HostDaemonResultSchemaMapForTransport<
  Transport extends HostDaemonCommandTransport,
> = {
  [
    Descriptor in HostDaemonCommandDescriptorForTransport<Transport> as Descriptor["type"]
  ]: Descriptor["resultSchema"];
};

type HostDaemonCommandResultSchemaMap =
  HostDaemonResultSchemaMapForTransport<"settled">;

type HostDaemonOnlineRpcResultSchemaMap =
  HostDaemonResultSchemaMapForTransport<"onlineRpc">;

export type HostDaemonSettledCommandType =
  HostDaemonCommandTypeForTransport<"settled">;

export type HostDaemonOnlineRpcCommandType =
  HostDaemonCommandTypeForTransport<"onlineRpc">;

export type HostDaemonRpcCommandType =
  | HostDaemonSettledCommandType
  | HostDaemonOnlineRpcCommandType;

export type HostDaemonCommand = z.infer<
  HostDaemonSchemaForTransport<"settled">
>;

export type HostDaemonOnlineRpcCommand = z.infer<
  HostDaemonSchemaForTransport<"onlineRpc">
>;

export type HostDaemonRetryableOnlineRpcCommand =
  z.infer<HostDaemonRetryableOnlineRpcCommandSchema>;

export type HostDaemonRpcCommand =
  | HostDaemonCommand
  | HostDaemonOnlineRpcCommand;

function hostDaemonCommandDescriptorsForTransport<
  const Transport extends HostDaemonCommandTransport,
>(transport: Transport): HostDaemonCommandDescriptorForTransport<Transport>[] {
  return Object.values(hostDaemonCommandRegistry).filter(
    (
      descriptor,
    ): descriptor is HostDaemonCommandDescriptorForTransport<Transport> =>
      descriptor.transport === transport,
  );
}

function hostDaemonCommandTypesForTransport<
  const Transport extends HostDaemonCommandTransport,
>(transport: Transport): HostDaemonCommandTypeForTransport<Transport>[] {
  return hostDaemonCommandDescriptorsForTransport(transport).map(
    (descriptor) => descriptor.type,
  ) as HostDaemonCommandTypeForTransport<Transport>[];
}

function hostDaemonCommandSchemaForTransport<
  const Transport extends HostDaemonCommandTransport,
>(
  transport: Transport,
): z.ZodType<z.infer<HostDaemonSchemaForTransport<Transport>>> {
  const schemas = hostDaemonCommandDescriptorsForTransport(transport).map(
    (descriptor) => descriptor.schema,
  );

  return z.discriminatedUnion(
    "type",
    schemas as [
      HostDaemonSchemaForTransport<Transport>,
      HostDaemonSchemaForTransport<Transport>,
      ...HostDaemonSchemaForTransport<Transport>[],
    ],
  );
}

function hostDaemonResultSchemaByTypeForTransport<
  const Transport extends HostDaemonCommandTransport,
>(transport: Transport): HostDaemonResultSchemaMapForTransport<Transport> {
  return Object.fromEntries(
    hostDaemonCommandDescriptorsForTransport(transport).map((descriptor) => [
      descriptor.type,
      descriptor.resultSchema,
    ]),
  ) as HostDaemonResultSchemaMapForTransport<Transport>;
}

export const HOST_DAEMON_SETTLED_COMMAND_TYPES =
  hostDaemonCommandTypesForTransport("settled");

export const HOST_DAEMON_ONLINE_RPC_COMMAND_TYPES =
  hostDaemonCommandTypesForTransport("onlineRpc");

const hostDaemonSettledCommandTypes = new Set<string>(
  HOST_DAEMON_SETTLED_COMMAND_TYPES,
);

const hostDaemonOnlineRpcCommandTypes = new Set<string>(
  HOST_DAEMON_ONLINE_RPC_COMMAND_TYPES,
);

function isHostDaemonSettledCommandType(
  type: string,
): type is HostDaemonSettledCommandType {
  return hostDaemonSettledCommandTypes.has(type);
}

function isHostDaemonOnlineRpcCommandType(
  type: string,
): type is HostDaemonOnlineRpcCommandType {
  return hostDaemonOnlineRpcCommandTypes.has(type);
}

function isHostDaemonSettledCommandTypeValue(
  value: unknown,
): value is HostDaemonSettledCommandType {
  return typeof value === "string" && isHostDaemonSettledCommandType(value);
}

function isHostDaemonOnlineRpcCommandTypeValue(
  value: unknown,
): value is HostDaemonOnlineRpcCommandType {
  return typeof value === "string" && isHostDaemonOnlineRpcCommandType(value);
}

export const hostDaemonSettledCommandTypeSchema =
  z.custom<HostDaemonSettledCommandType>(isHostDaemonSettledCommandTypeValue);

const hostDaemonOnlineRpcCommandTypeSchema =
  z.custom<HostDaemonOnlineRpcCommandType>(
    isHostDaemonOnlineRpcCommandTypeValue,
  );

export const hostDaemonCommandSchema =
  hostDaemonCommandSchemaForTransport("settled");

export const hostDaemonOnlineRpcCommandSchema =
  hostDaemonCommandSchemaForTransport("onlineRpc");

export const hostDaemonRpcCommandSchema = z.union([
  hostDaemonOnlineRpcCommandSchema,
  hostDaemonCommandSchema,
]);

export const hostDaemonRpcCommandTypeSchema = z.union([
  hostDaemonOnlineRpcCommandTypeSchema,
  hostDaemonSettledCommandTypeSchema,
]);

export function isHostDaemonCommand(
  command: HostDaemonRpcCommand,
): command is HostDaemonCommand {
  return isHostDaemonSettledCommandType(command.type);
}

export const hostDaemonCommandResultSchemaByType =
  hostDaemonResultSchemaByTypeForTransport("settled");

export const hostDaemonOnlineRpcResultSchemaByType =
  hostDaemonResultSchemaByTypeForTransport("onlineRpc");

type HostDaemonCommandResultByType = {
  [K in keyof HostDaemonCommandResultSchemaMap]: z.infer<
    HostDaemonCommandResultSchemaMap[K]
  >;
};

export type HostDaemonCommandResult<
  TType extends HostDaemonSettledCommandType = HostDaemonSettledCommandType,
> = HostDaemonCommandResultByType[TType];

export type HostDaemonOnlineRpcResultByType = {
  [K in keyof HostDaemonOnlineRpcResultSchemaMap]: z.infer<
    HostDaemonOnlineRpcResultSchemaMap[K]
  >;
};

export type HostDaemonOnlineRpcResult<
  TType extends HostDaemonOnlineRpcCommandType = HostDaemonOnlineRpcCommandType,
> = HostDaemonOnlineRpcResultByType[TType];

export function hostDaemonEnvironmentLaneForCommand(
  command: HostDaemonRpcCommand,
): HostDaemonCommandEnvironmentLane | null {
  return hostDaemonCommandRegistry[command.type].envLane;
}

export function shouldFlushEventsBeforeReportingCommandResult(
  command: HostDaemonCommand,
): boolean {
  const policy =
    hostDaemonCommandRegistry[command.type].flushEventsBeforeResult;

  if (policy === "when-initiated") {
    return "initiator" in command && command.initiator !== null;
  }

  return policy;
}

export type HostDaemonOnlineRpcResultForCommand<
  TCommand extends HostDaemonOnlineRpcCommand = HostDaemonOnlineRpcCommand,
> = TCommand extends { type: infer TType }
  ? TType extends keyof HostDaemonOnlineRpcResultByType
    ? HostDaemonOnlineRpcResultByType[TType]
    : never
  : never;

export type HostDaemonCommandResultForCommand<
  TCommand extends HostDaemonCommand = HostDaemonCommand,
> = TCommand extends { type: infer TType }
  ? TType extends keyof HostDaemonCommandResultByType
    ? HostDaemonCommandResultByType[TType]
    : never
  : never;

export type HostDaemonRpcResultForCommand<
  TCommand extends HostDaemonRpcCommand = HostDaemonRpcCommand,
> = TCommand extends HostDaemonOnlineRpcCommand
  ? HostDaemonOnlineRpcResultForCommand<TCommand>
  : TCommand extends HostDaemonCommand
    ? HostDaemonCommandResultForCommand<TCommand>
    : never;

export function parseHostDaemonCommandResultForCommand<
  TCommand extends HostDaemonCommand,
>(
  command: TCommand,
  value: unknown,
): HostDaemonCommandResultForCommand<TCommand>;
export function parseHostDaemonCommandResultForCommand(
  command: HostDaemonCommand,
  value: unknown,
): HostDaemonCommandResultForCommand {
  return hostDaemonCommandResultSchemaByType[command.type].parse(value);
}

export function parseHostDaemonOnlineRpcResultForCommand<
  TCommand extends HostDaemonOnlineRpcCommand,
>(
  command: TCommand,
  value: unknown,
): HostDaemonOnlineRpcResultForCommand<TCommand>;
export function parseHostDaemonOnlineRpcResultForCommand(
  command: HostDaemonOnlineRpcCommand,
  value: unknown,
): HostDaemonOnlineRpcResultForCommand {
  return hostDaemonOnlineRpcResultSchemaByType[command.type].parse(value);
}

export function parseHostDaemonRpcResultForCommand<
  TCommand extends HostDaemonRpcCommand,
>(command: TCommand, value: unknown): HostDaemonRpcResultForCommand<TCommand>;
export function parseHostDaemonRpcResultForCommand(
  command: HostDaemonRpcCommand,
  value: unknown,
): HostDaemonRpcResultForCommand {
  if (isHostDaemonCommand(command)) {
    return parseHostDaemonCommandResultForCommand(command, value);
  }

  return parseHostDaemonOnlineRpcResultForCommand(command, value);
}

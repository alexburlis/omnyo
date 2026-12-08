import { z } from "zod";
import {
  canonicalizeHostPath,
  contextSnapshotSchema,
  BRANCH_LIST_QUERY_MAX_LENGTH,
  changedMessageLenientSchema,
  changedMessageSchema,
  gitBranchNameSchema,
  threadUsageCostSchema,
  gitBranchSelectionSchema,
  jsonValueSchema,
} from "@omnyo/domain";

export {
  BRANCH_LIST_LIMIT_MAX,
  FILE_LIST_LIMIT_MAX,
  FILE_LIST_QUERY_MAX_LENGTH,
} from "@omnyo/domain";

interface IncludeQueryValidationArgs {
  allowedValues: readonly string[];
  value: string;
}

export function isCommaSeparatedIncludeQueryValue(
  args: IncludeQueryValidationArgs,
): boolean {
  const requestedValues = args.value.split(",");

  return requestedValues.every(
    (value) => value.length > 0 && args.allowedValues.includes(value),
  );
}

export const threadContextWindowUsageSchema = z.object({
  snapshot: contextSnapshotSchema.optional(),
  usedTokens: z.number(),
  modelContextWindow: z.number(),
  estimated: z.boolean(),
  cost: threadUsageCostSchema.optional(),

  compactionOfferAt: z.iso.datetime().optional(),

  autoCompactionAt: z.iso.datetime().optional(),

  autoCompactionOptedOut: z.literal(true).optional(),
});

export type ThreadContextWindowUsage = z.infer<
  typeof threadContextWindowUsageSchema
>;

export const threadAutoCompactionStateValues = [
  "scheduled",
  "skipped",
  "disabled",
  "done",
  "failed",
  "stopped",
] as const;

export const threadAutoCompactionStateSchema = z.enum(
  threadAutoCompactionStateValues,
);

export type ThreadAutoCompactionStateKind = z.infer<
  typeof threadAutoCompactionStateSchema
>;

export const threadAutoCompactionSchema = z.object({
  state: threadAutoCompactionStateSchema,
  at: z.iso.datetime().nullable(),
  reason: z.string().nullable(),
  cacheReadShare: z.number().min(0).max(1).nullable(),
});

export type ThreadAutoCompaction = z.infer<typeof threadAutoCompactionSchema>;

export const threadContextResponseSchema = z.object({
  usage: threadContextWindowUsageSchema.nullable(),
  autoCompaction: threadAutoCompactionSchema,
});

export type ThreadContextResponse = z.infer<typeof threadContextResponseSchema>;

export const updateThreadAutoCompactionRequestSchema = z
  .object({
    enabled: z.boolean(),
  })
  .strict();

export type UpdateThreadAutoCompactionRequest = z.infer<
  typeof updateThreadAutoCompactionRequestSchema
>;

export const threadAutoCompactionSettingResponseSchema = z.object({
  enabled: z.boolean(),
});

export type ThreadAutoCompactionSettingResponse = z.infer<
  typeof threadAutoCompactionSettingResponseSchema
>;

export { gitBranchNameSchema };

export const unmanagedBranchSpecSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("existing"),
      name: gitBranchNameSchema,
    })
    .strict(),
  z
    .object({ kind: z.literal("new"), baseBranch: gitBranchNameSchema })
    .strict(),
]);

export type UnmanagedBranchSpec = z.infer<typeof unmanagedBranchSpecSchema>;

export const unmanagedWorkspaceSchema = z.object({
  type: z.literal("unmanaged"),
  path: z.string().min(1).transform(canonicalizeHostPath).nullable(),
  branch: unmanagedBranchSpecSchema.optional(),
});

export const managedWorktreeWorkspaceSchema = z.object({
  type: z.literal("managed-worktree"),
  baseBranch: gitBranchSelectionSchema,
});

export const personalWorkspaceSchema = z.object({
  type: z.literal("personal"),
});

export const workspaceArgsSchema = z.discriminatedUnion("type", [
  unmanagedWorkspaceSchema,
  managedWorktreeWorkspaceSchema,
  personalWorkspaceSchema,
]);

export type WorkspaceArgs = z.infer<typeof workspaceArgsSchema>;

export const reuseEnvironmentSchema = z.object({
  type: z.literal("reuse"),
  environmentId: z.string().min(1),
});

export const machineChoiceSchema = z.enum(["explicit", "default"]);

export type MachineChoice = z.infer<typeof machineChoiceSchema>;

export const hostEnvironmentSchema = z
  .object({
    type: z.literal("host"),
    hostId: z.string().min(1).optional(),
    workspace: workspaceArgsSchema,
    machineChoice: machineChoiceSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.workspace.type !== "personal" && value.hostId === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "hostId is required unless workspace.type is personal",
        path: ["hostId"],
      });
    }
  });

export const environmentArgsSchema = z.discriminatedUnion("type", [
  reuseEnvironmentSchema,
  hostEnvironmentSchema,
]);

export type EnvironmentArgs = z.infer<typeof environmentArgsSchema>;

export const projectDefaultEnvironmentSchema = z.object({
  type: z.literal("project-default"),
});

export const providerEnvironmentSchema = z.object({
  type: z.literal("provider"),
  environmentProviderId: z.string().min(1),
  machine: z
    .discriminatedUnion("type", [
      z.object({ type: z.literal("existing"), hostId: z.string().min(1) }),
      z.object({
        type: z.literal("new"),
        machineProviderId: z.string().min(1),
        inputs: jsonValueSchema.nullable().default(null),
      }),
    ])
    .optional(),
  inputs: jsonValueSchema.nullable().default(null),
  machineChoice: machineChoiceSchema.optional(),
});

export type ProviderEnvironmentArgs = z.infer<typeof providerEnvironmentSchema>;

export const environmentProviderInstanceKeySchema = z.string().min(1).max(128);

export const providerReadyEnvironmentSchema = z.discriminatedUnion("type", [
  reuseEnvironmentSchema,
  z.object({
    type: z.literal("host"),
    hostId: z.string().min(1),
    path: z.string().min(1),
    mergeBaseBranch: gitBranchNameSchema.optional(),
    ownsPath: z.boolean().default(true),
  }),
]);

export type ProviderReadyEnvironmentInput = z.input<
  typeof providerReadyEnvironmentSchema
>;

export const createThreadEnvironmentArgsSchema = z.discriminatedUnion("type", [
  reuseEnvironmentSchema,
  hostEnvironmentSchema,
  projectDefaultEnvironmentSchema,
  providerEnvironmentSchema,
]);

export type CreateThreadEnvironmentArgs = z.infer<
  typeof createThreadEnvironmentArgsSchema
>;

export const pathListIncludeQueryValueSchema = z.enum(["true", "false"]);

export type PathListIncludeQueryValue = z.infer<
  typeof pathListIncludeQueryValueSchema
>;

export const branchListQuerySchema = z.object({
  query: z.string().min(1).max(BRANCH_LIST_QUERY_MAX_LENGTH).optional(),
  limit: z.string().regex(/^\d+$/).optional(),
});

export const serverMessageSchema = changedMessageSchema;

export const serverMessageLenientSchema = changedMessageLenientSchema;

export const pluginSignalSchema = z
  .object({
    type: z.literal("plugin-signal"),
    pluginId: z.string().min(1),
    channel: z.string().min(1),
    payload: z.unknown(),
  })
  .strict();

export type PluginSignal = z.infer<typeof pluginSignalSchema>;

export const pluginSignalLenientSchema = z.object({
  type: z.literal("plugin-signal"),
  pluginId: z.string().min(1),
  channel: z.string().min(1),
  payload: z.unknown(),
});

export const workspaceFileSchema = z.object({
  path: z.string(),
  name: z.string(),
});

export type WorkspaceFile = z.infer<typeof workspaceFileSchema>;

export const workspacePathEntryKindSchema = z.enum(["file", "directory"]);

export const workspacePathEntrySchema = z.object({
  kind: workspacePathEntryKindSchema,
  path: z.string(),
  name: z.string(),
  score: z.number(),
  positions: z.array(z.number().int().nonnegative()),
});

export type WorkspacePathEntry = z.infer<typeof workspacePathEntrySchema>;

export const workspaceFileListResponseSchema = z.object({
  files: z.array(workspaceFileSchema),
  truncated: z.boolean(),
});

export type WorkspaceFileListResponse = z.infer<
  typeof workspaceFileListResponseSchema
>;

export const workspacePathListResponseSchema = z.object({
  paths: z.array(workspacePathEntrySchema),
  truncated: z.boolean(),
});

export type WorkspacePathListResponse = z.infer<
  typeof workspacePathListResponseSchema
>;

export function rejectMultipleWorkspaceSelectors(
  query: { environmentId?: string; hostId?: string },
  context: z.RefinementCtx,
): void {
  if (query.environmentId !== undefined && query.hostId !== undefined) {
    context.addIssue({
      code: "custom",
      message: "hostId and environmentId are mutually exclusive",
    });
  }
}

export const fileThumbnailWidthSchema = z.enum([
  "160",
  "320",
  "640",
  "960",
  "1280",
  "2048",
]);

export type FileThumbnailWidth = z.infer<typeof fileThumbnailWidthSchema>;

export const fileThumbnailModeSchema = z.enum(["lossless", "fast"]);

export type FileThumbnailMode = z.infer<typeof fileThumbnailModeSchema>;

export const fileThumbnailQuerySchema = z.object({
  thumbnailWidth: fileThumbnailWidthSchema.optional(),
  thumbnailMode: fileThumbnailModeSchema.optional(),
});

export type FileThumbnailQuery = z.infer<typeof fileThumbnailQuerySchema>;

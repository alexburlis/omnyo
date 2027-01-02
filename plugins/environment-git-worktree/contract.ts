import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { environmentHostProgressSchema } from "omnyo-environment-provider-host/progress";
import {
  cowBackendKindSchema,
  cowWorkspaceSummarySchema,
} from "omnyo-environment-provider-host/cow-workspace";

const safeGitRefSchema = z
  .string()
  .min(1)
  .refine(
    (value) =>
      !value.trimStart().startsWith("-") &&
      !/[\u0000-\u001f\u007f]/u.test(value),
    {
      message: "Git branch or ref name cannot start with '-'",
    },
  );

export const worktreeBaseBranchSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("named"), name: safeGitRefSchema }).strict(),
  z.object({ kind: z.literal("default") }).strict(),
]);

export type WorktreeBaseBranch = z.infer<typeof worktreeBaseBranchSchema>;

export const discoveredWorktreeSchema = z
  .object({
    path: z.string().min(1),
    branch: z.string().nullable(),
    locked: z.boolean(),
    prunable: z.boolean(),
  })
  .strict();

export type DiscoveredWorktree = z.infer<typeof discoveredWorktreeSchema>;

export const storageWorktreeSchema = z
  .object({ sourcePath: z.string().min(1), path: z.string().min(1) })
  .strict();

export const storageSharingResultSchema = z
  .object({
    status: z.enum(["completed", "unsupported", "disabled", "cancelled"]),
    sharedFiles: z.number().int().nonnegative(),
    privateBytesReleased: z.number().nonnegative(),
    volumeFreeBytesChange: z.number().safe().nullable().optional(),
    skippedFiles: z.number().int().nonnegative(),
    skippedWorktrees: z.array(
      z.object({ path: z.string(), reason: z.string() }).strict(),
    ),
  })
  .strict();

export type StorageWorktree = z.infer<typeof storageWorktreeSchema>;

export type StorageSharingResult = z.infer<typeof storageSharingResultSchema>;

const missingRegistrationInput = z.object({
  sourcePath: z.string().min(1),
  path: z.string().min(1),
  ref: z.string().min(1),
});

const missingRegistrationProof = z.object({
  head: z.string(),
  identity: z.string(),
  registration: z.string(),
});

import {
  pinnedRepositorySchema,
  repositoryRequestSchema,
  repositoryResultSchema,
} from "@omnyo/plugin-sdk/environment-provider";

export { repositoryRequestSchema };

export const worktreeHostContract = defineRpcContract({
  repository: {
    input: z.union([
      repositoryRequestSchema,
      z.strictObject({
        kind: z.literal("prepare"),
        member: pinnedRepositorySchema,
        cowImageWorktrees: z.boolean(),
      }),
    ]),
    output: repositoryResultSchema,
  },
  reclaimWorktreeStorage: {
    input: z
      .object({
        operationId: z.string().min(1),
        worktrees: z.array(storageWorktreeSchema).max(256),
        protectedPaths: z.array(z.string().min(1)),
      })
      .strict(),
    output: storageSharingResultSchema,
  },
  cancelStorageSharing: {
    input: z.object({ operationId: z.string().min(1) }).strict(),
    output: z.object({ cancelled: z.boolean() }).strict(),
  },
  inspectMissingRegistration: {
    input: missingRegistrationInput.extend({ pathKey: z.string().min(1) }),
    output: missingRegistrationProof.extend({
      fileCount: z.number(),
      bytes: z.number(),
    }),
  },
  defaultBaseBranch: {
    input: z.object({ sourcePath: z.string().min(1) }).strict(),
    output: z.object({ branch: z.string().min(1).nullable() }).strict(),
  },
  listWorktrees: {
    input: z.object({ sourcePath: z.string().min(1) }).strict(),
    output: z.object({ worktrees: z.array(discoveredWorktreeSchema) }).strict(),
  },
  resolveExistingWorktree: {
    input: z
      .object({
        sourcePath: z.string().min(1),
        path: z.string().min(1),
      })
      .strict(),
    output: z.discriminatedUnion("status", [
      z
        .object({
          status: z.literal("resolved"),
          path: z.string().min(1),
          branch: z.string().nullable(),
        })
        .strict(),
      z
        .object({ status: z.literal("failed"), message: z.string().min(1) })
        .strict(),
    ]),
  },
  create: {
    input: z
      .object({
        operationId: z.string().min(1),
        sourcePath: z.string().min(1),
        pathKey: z.string().min(1),
        branchName: safeGitRefSchema,
        baseBranch: worktreeBaseBranchSchema,
        branchMode: z.enum(["reset", "reuse-existing"]),
        shareWorktreeStorage: z.boolean().optional(),
        cowImageWorktrees: z.boolean().optional(),
      })
      .strict(),
    output: z.discriminatedUnion("status", [
      z
        .object({
          status: z.literal("created"),
          path: z.string().min(1),
          baseBranch: z.string().min(1).nullable(),
          cowWorkspace: cowWorkspaceSummarySchema.optional(),
        })
        .strict(),
      z
        .object({ status: z.literal("failed"), message: z.string().min(1) })
        .strict(),
    ]),
  },
  cowStatus: {
    input: z.object({}).strict(),
    output: z
      .object({
        cowRoot: z.string().min(1),
        selectedBackend: z
          .object({
            kind: cowBackendKindSchema,
            supported: z.boolean(),
            reason: z.string(),
          })
          .strict(),
        backends: z.array(
          z
            .object({
              kind: cowBackendKindSchema,
              supported: z.boolean(),
              reason: z.string(),
            })
            .strict(),
        ),
        basesCount: z.number().int().nonnegative(),
        instancesCount: z.number().int().nonnegative(),
        corruptManifestsCount: z.number().int().nonnegative(),
        backingVolumeFreeBytes: z.number().int().nonnegative(),
        backingVolumeTotalBytes: z.number().int().nonnegative(),
      })
      .strict(),
  },
  cowPrepareBase: {
    input: z
      .object({
        sourcePath: z.string().min(1),
        ref: safeGitRefSchema.optional(),
        prepareDependencies: z.enum(["auto", "always", "never"]).optional(),
        virtualSizeBytes: z.number().int().positive().optional(),
      })
      .strict(),
    output: z
      .object({
        baseId: z.string().min(1),
        generation: z.number().int().positive(),
        backendKind: cowBackendKindSchema,
        sealedCommit: z.string().min(1),
        physicalBytes: z.number().int().nonnegative(),
        dependenciesPrepared: z.boolean(),
      })
      .strict(),
  },
  cowListBases: {
    input: z
      .object({
        sourcePath: z.string().min(1).optional(),
      })
      .strict(),
    output: z
      .object({
        bases: z.array(
          z
            .object({
              baseId: z.string().min(1),
              repoHash: z.string().min(1),
              generation: z.number().int().positive(),
              backendKind: cowBackendKindSchema,
              phase: z.string().min(1),
              sealedCommit: z.string().min(1),
              physicalBytes: z.number().int().nonnegative(),
              dependenciesPrepared: z.boolean(),
              createdAt: z.string().min(1),
            })
            .strict(),
        ),
        corruptManifestsCount: z.number().int().nonnegative(),
      })
      .strict(),
  },
  cowPruneBases: {
    input: z
      .object({
        sourcePath: z.string().min(1).optional(),
        keepCount: z.number().int().nonnegative().optional(),
      })
      .strict(),
    output: z
      .object({
        removed: z.array(z.string()),
        kept: z.array(z.string()),
        skippedInUse: z.array(z.string()),
      })
      .strict(),
  },
  cowVerify: {
    input: z.object({ targetOrId: z.string().min(1) }).strict(),
    output: z
      .object({
        ok: z.boolean(),
        instanceId: z.string().min(1),
        worktreePath: z.string().min(1),
        backendKind: cowBackendKindSchema,
        baseId: z.string().min(1),
        mounted: z.boolean(),
        gitRegistered: z.boolean(),
        relocationClean: z.boolean(),
        basePhysicalBytes: z.number().int().nonnegative(),
        privateBytes: z.number().int().nonnegative(),
        privateBytesSource: z.enum(["apfs-private-size", "allocated-blocks"]),
        issues: z.array(z.string()),
      })
      .strict(),
  },
  cowRecover: {
    input: z.object({}).strict(),
    output: z
      .object({
        remounted: z.array(z.string()),
        cleaned: z.array(z.string()),
        retired: z.array(z.string()),
        heldCount: z.number().int().nonnegative(),
        corruptManifestsCount: z.number().int().nonnegative(),
      })
      .strict(),
  },
  cowCreateStandalone: {
    input: z
      .object({
        sourcePath: z.string().min(1),
        targetPath: z.string().min(1),
        branchName: safeGitRefSchema,
        baseRef: safeGitRefSchema.optional(),
        prepareDependencies: z.enum(["auto", "always", "never"]).optional(),
      })
      .strict(),
    output: z
      .object({
        instanceId: z.string().min(1),
        worktreePath: z.string().min(1),
        baseId: z.string().min(1),
        backendKind: cowBackendKindSchema,
        setupSatisfied: z.boolean(),
      })
      .strict(),
  },
  cowRemoveStandalone: {
    input: z
      .object({
        targetOrId: z.string().min(1),
        force: z.boolean().optional(),
      })
      .strict(),
    output: z.object({ removed: z.literal(true) }).strict(),
  },
  remove: {
    input: z
      .object({
        operationId: z.string().min(1),
        pathKey: z.string().min(1),
        path: z.string().min(1).nullable(),
        recovery: missingRegistrationInput
          .omit({ path: true })
          .extend({
            proof: missingRegistrationProof,
          })
          .optional(),
      })
      .strict(),
    output: z.discriminatedUnion("status", [
      z.object({ status: z.literal("removed") }).strict(),
      z
        .object({ status: z.literal("failed"), message: z.string().min(1) })
        .strict(),
    ]),
  },
});

export const worktreeHostSignals = {
  progress: {
    payload: environmentHostProgressSchema,
  },
} as const;

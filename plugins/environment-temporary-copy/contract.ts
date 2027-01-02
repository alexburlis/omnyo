import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

export const MAX_CHUNK_BYTES = 4 * 1024 * 1024;

export const fileKeySchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u);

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

export const branchSelectionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("default") }).strict(),
  z.object({ kind: z.literal("named"), name: safeGitRefSchema }).strict(),
]);

export const shaSchema = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u);

export const copyRefSchema = z
  .object({ name: z.string().min(1).max(512), sha: shaSchema })
  .strict();

export type CopyRefPayload = z.infer<typeof copyRefSchema>;

const digestShape = {
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
};

const ok = z.object({ ok: z.literal(true) }).strict();

const workspaceSchema = z
  .object({
    indexTree: shaSchema,
    workTree: shaSchema,
    setup: z.boolean(),
  })
  .strict();

export type WorkspaceSnapshot = z.infer<typeof workspaceSchema>;

export const snapshotSchema = z.strictObject({
  commit: shaSchema,
  workspace: workspaceSchema.optional(),
  ...digestShape,
});

export const temporaryCopyHostContract = defineRpcContract({
  capabilities: {
    input: z.strictObject({
      simulator: z.boolean(),
      xcode: z.boolean(),
      agentWorkspace: z.literal(true).optional(),
    }),
    output: z
      .object({
        version: z.literal(2),
        platform: z.string().min(1),
        setupShell: z.string().min(1).nullable(),
        xcode: z.boolean(),
        iosSimulator: z.boolean(),
        agentWorkspace: z.literal(true).optional(),
      })
      .strict(),
  },
  createAgentWorkspace: {
    input: z.strictObject({ pathKey: fileKeySchema }),
    output: z.strictObject({
      path: z.string().min(1),
      identity: z.string().min(1),
    }),
  },
  removeAgentWorkspace: {
    input: z.strictObject({
      pathKey: fileKeySchema,
      path: z.string().min(1),
      identity: z.string().min(1),
    }),
    output: ok,
  },
  checkPrerequisites: {
    input: z
      .object({
        sourcePath: z.string().min(1),
        branch: branchSelectionSchema,
        includeLocalEdits: z.boolean(),
        reportCommit: z.literal(true).optional(),
      })
      .strict(),
    output: z
      .object({
        commit: shaSchema.optional(),
        ok: z.boolean(),
        hasSetupHook: z.boolean(),
        issues: z.array(z.string()),
      })
      .strict(),
  },
  createSnapshot: {
    input: z
      .object({
        snapshotId: fileKeySchema,
        sourcePath: z.string().min(1),
        branch: branchSelectionSchema,
        includeLocalEdits: z.boolean().optional(),
      })
      .strict(),
    output: snapshotSchema,
  },
  verifySnapshot: {
    input: z
      .object({
        sourcePath: z.string().min(1),
        branch: branchSelectionSchema,
        commit: shaSchema,
        includeLocalEdits: z.boolean(),
        workspace: workspaceSchema,
      })
      .strict(),
    output: ok,
  },
  relayDigest: {
    input: z.strictObject({
      snapshotId: fileKeySchema,
      length: z.number().int().positive().optional(),
    }),
    output: z.strictObject(digestShape).nullable(),
  },
  readRelay: {
    input: z
      .object({
        snapshotId: fileKeySchema,
        offset: z.number().int().nonnegative(),
        length: z.number().int().positive().max(MAX_CHUNK_BYTES),
      })
      .strict(),
    output: z
      .object({ dataBase64: z.string(), sha256: digestShape.sha256 })
      .strict(),
  },
  appendRelay: {
    input: z
      .object({
        snapshotId: fileKeySchema,
        offset: z.number().int().nonnegative(),
        dataBase64: z.string(),
        sha256: digestShape.sha256,
      })
      .strict(),
    output: ok,
  },
  deleteRelay: {
    input: z.object({ snapshotId: fileKeySchema }).strict(),
    output: ok,
  },
  materialize: {
    input: z
      .object({
        snapshotId: fileKeySchema,
        pathKey: fileKeySchema,
        branch: safeGitRefSchema,
        baseRef: safeGitRefSchema,
        baseCommit: shaSchema,
        workspace: workspaceSchema.optional(),
        ...digestShape,
      })
      .strict(),
    output: z
      .object({ path: z.string().min(1), verified: z.literal(true).optional() })
      .strict(),
  },
  prepareCopyBack: {
    input: z
      .object({
        snapshotId: fileKeySchema,
        path: z.string().min(1),
        baseCommit: shaSchema,
        baseRef: safeGitRefSchema,
        haves: z.array(shaSchema),
        recordUnsaved: z.boolean(),
      })
      .strict(),
    output: z
      .object({
        refs: z.array(copyRefSchema),
        unsaved: shaSchema.nullable(),
        ...digestShape,
      })
      .strict(),
  },
  prepareOriginCheckout: {
    input: z
      .object({
        sourcePath: z.string().min(1),
        threadId: fileKeySchema,
        head: shaSchema,
        unsaved: shaSchema.nullable(),
        baseCommit: shaSchema.optional(),
      })
      .strict(),
    output: z
      .object({ path: z.string().min(1), kept: z.string().min(1).nullable() })
      .strict(),
  },
  readOriginCheckout: {
    input: z
      .object({
        sourcePath: z.string().min(1),
        threadId: fileKeySchema,
        base: shaSchema,
      })
      .strict(),
    output: z
      .object({
        head: shaSchema,
        changes: z.array(z.string()),
        newCommits: z.boolean(),
        keptAt: z.string().min(1).nullable(),
      })
      .strict()
      .nullable(),
  },
  writeOriginPack: {
    input: z
      .object({
        snapshotId: fileKeySchema,
        sourcePath: z.string().min(1),
        tip: shaSchema,
        base: shaSchema,
      })
      .strict(),
    output: z.object(digestShape).strict(),
  },
  applyOriginPack: {
    input: z
      .object({
        snapshotId: fileKeySchema,
        path: z.string().min(1),
        tip: shaSchema,
        expectedHead: shaSchema,
        ...digestShape,
      })
      .strict(),
    output: z.object({ fastForwarded: z.boolean() }).strict(),
  },
  removeOriginCheckout: {
    input: z
      .object({ sourcePath: z.string().min(1), threadId: fileKeySchema })
      .strict(),
    output: z.object({ kept: z.string().min(1).nullable() }).strict(),
  },
  listSideRefs: {
    input: z
      .object({ sourcePath: z.string().min(1), threadId: fileKeySchema })
      .strict(),
    output: z.object({ shas: z.array(shaSchema) }).strict(),
  },
  applyCopyBack: {
    input: z
      .object({
        snapshotId: fileKeySchema,
        sourcePath: z.string().min(1),
        threadId: fileKeySchema,
        branch: safeGitRefSchema,
        baseCommit: shaSchema,
        refs: z.array(copyRefSchema),
        ...digestShape,
      })
      .strict(),
    output: z
      .object({ sideRefs: z.array(copyRefSchema), branchUpdated: z.boolean() })
      .strict(),
  },
  confirmCopyBack: {
    input: z
      .object({
        sourcePath: z.string().min(1),
        threadId: fileKeySchema,
        baseCommit: shaSchema,
        refs: z.array(copyRefSchema),
      })
      .strict(),
    output: z.object({ confirmed: z.boolean() }).strict(),
  },
  inspectCopy: {
    input: z.object({ path: z.string().min(1) }).strict(),
    output: z.object({ exists: z.boolean() }).strict(),
  },
  removeCopy: {
    input: z
      .object({
        path: z.string().min(1),
        confirmed: z
          .object({
            baseRef: safeGitRefSchema,
            baseCommit: shaSchema,
            refs: z.array(copyRefSchema),
            unsaved: shaSchema.nullable(),
          })
          .strict()
          .optional(),
      })
      .strict(),
    output: ok,
  },
});

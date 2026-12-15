import { defineRpcContract } from "./rpc-contract.js";
import { botIntentSchema } from "@omnyo/domain";
import { z } from "zod";

const id = z.string().min(1).max(256);

const protectedDirectoryKey = z.strictObject({
  operationId: z.uuid(),
  hostId: id,
  workspaceId: id,
  projectId: id,
  assignmentId: id,
  generation: z.int().positive(),
  audience: id,
});

const protectedDirectory = z.strictObject({
  path: z.string().min(1),
  identity: id,
});

export type ProtectedDirectoryKey = z.infer<typeof protectedDirectoryKey>;

export type ProtectedDirectory = z.infer<typeof protectedDirectory>;

export const experimental_privateWorkspaceHostContract = defineRpcContract({
  protectedEmpty: {
    input: z.strictObject({
      key: protectedDirectoryKey,
      previous: protectedDirectory.nullable(),
    }),
    output: protectedDirectory,
  },
  retireProtectedEmpty: {
    input: z.strictObject({
      key: protectedDirectoryKey,
      previous: protectedDirectory,
    }),
    output: z.strictObject({ removed: z.boolean() }),
  },
});

export const experimental_privateAskHostContract = defineRpcContract({
  preparePrivateTurn: {
    input: z.strictObject({
      id,
      deadline: z.int().positive(),
      intent: botIntentSchema,
      directory: protectedDirectory,
      text: z.string().max(200000),
    }),
    output: z.strictObject({
      id,
      instructions: z.string().max(24000),
      input: z.string().max(200000),
    }),
  },
});

const commit = z.string().regex(/^[a-f0-9]{40}$/);

const path = z.string().min(1).max(4096);

const file = path.refine(
  (value) =>
    !/[\\:\0-\x1f]/.test(value) &&
    value
      .split("/")
      .every((p) => !!p && ![".", "..", ".git"].includes(p.toLowerCase())),
);

const planned = z.strictObject({
  key: protectedDirectoryKey,
  sourcePath: path,
  head: commit,
  repository: id,
  file,
});

const worktree = planned.extend({
  parent: protectedDirectory,
  executionConfinement: botIntentSchema.shape.executionConfinement
    .unwrap()
    .extend({ kind: z.literal("approved-edit") }),
});

function effect<T extends z.ZodType>(value: T) {
  return z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("failed"), effectId: id }),
    z.strictObject({ kind: z.literal("completed"), effectId: id, value }),
  ]);
}

const command = z
  .tuple([path], z.string().max(1024))
  .refine((v) => v.length <= 64);

export const experimental_investigationHostContract = defineRpcContract({
  readPrivatePatch: {
    input: z.strictObject({
      key: protectedDirectoryKey,
      patchDigest: z.string().regex(/^[a-f0-9]{64}$/u),
    }),
    output: z
      .string()
      .min(1)
      .max(4 * 1024 * 1024),
  },
  planPrivateEdit: {
    input: planned,
    output: z.strictObject({ path, identity: id }),
  },
  preparePrivateEdit: { input: worktree, output: effect(protectedDirectory) },
  applyPrivateEdit: {
    input: worktree.extend({
      checkout: protectedDirectory,
      content: z.string().max(512 * 1024),
      test: command,
      deadline: z.int().positive(),
    }),
    output: effect(
      z.strictObject({
        outcome: z.enum(["completed", "failed", "stopped"]),
        result: z.strictObject({
          kind: z.literal("patch"),
          files: z.array(file),
          tree: commit,
          diffDigest: id,
          retained: path,
          tests: z.array(
            z.strictObject({
              argv: z.array(z.string()),
              tree: commit,
              outcome: z.enum(["passed", "failed", "unavailable", "cancelled"]),
            }),
          ),
        }),
      }),
    ),
  },
});

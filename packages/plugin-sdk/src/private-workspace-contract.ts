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

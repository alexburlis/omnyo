import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

export const COMMAND_TIMEOUT_MS = 20_000;

export const COMMAND_OUTPUT_MAX = 16_384;

const pathFactsSchema = z
  .object({
    exists: z.boolean(),
    kind: z.enum(["file", "directory", "other"]).nullable(),
    size: z.number().int().nonnegative().nullable(),
    modifiedAt: z.number().nullable(),
  })
  .strict();

const commandRunSchema = z
  .object({
    exitCode: z.number().int().nullable(),
    stdout: z.string(),
    timedOut: z.boolean(),
  })
  .strict();

const gitContainsSchema = z
  .object({
    status: z.enum(["contained", "pending", "problem"]),
    headCommit: z.string().nullable(),
    detail: z.string(),
  })
  .strict();

export type PathFacts = z.infer<typeof pathFactsSchema>;

export type CommandRun = z.infer<typeof commandRunSchema>;

export type GitContainsResult = z.infer<typeof gitContainsSchema>;

const grant = z.strictObject({
  id: z.string().min(1).max(256),
  revision: z.int().positive(),
});

export const promotedCondition = z.strictObject({
  receipt: z.string().regex(/^[0-9a-f]{64}$/u),
  expires: z.int().positive(),
  condition: z.discriminatedUnion("family", [
    z.strictObject({
      family: z.enum(["host", "file", "http"]),
      target: z.string().min(1).max(400),
      revision: z.int().positive(),
      grant,
    }),
    z.strictObject({
      family: z.literal("command"),
      target: z.string().min(1).max(256),
      revision: z.int().positive(),
      grant,
      scriptDigest: z.string().regex(/^[0-9a-f]{64}$/u),
      hostId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u),
    }),
  ]),
});

export type PromotedCondition = z.infer<typeof promotedCondition>;

export const conditionResult = z.enum([
  "met",
  "false",
  "failed",
  "expired",
  "unavailable",
]);

export type ConditionResult = z.infer<typeof conditionResult>;

export const conditionRpc = defineRpcContract({
  bot_condition: { input: promotedCondition, output: conditionResult },
});

export const waitSourcesHostContract = defineRpcContract({
  macCapacity: {
    input: z.strictObject({ path: z.string().startsWith("/") }),
    output: z
      .strictObject({
        pressure: z.enum(["normal", "warning", "critical"]),
        availableBytes: z.int().nonnegative(),
        totalBytes: z.int().positive(),
      })
      .refine((sample) => sample.availableBytes <= sample.totalBytes),
  },
  stat: {
    input: z.object({ path: z.string().min(1) }).strict(),
    output: pathFactsSchema,
  },
  runCheck: {
    input: z.object({ command: z.string().min(1) }).strict(),
    output: commandRunSchema,
  },
  gitContains: {
    input: z
      .object({
        repoPath: z.string().min(1),
        ref: z.string().min(1),
        commit: z.string().regex(/^[0-9a-f]{40}$/u),
      })
      .strict(),
    output: gitContainsSchema,
  },
});

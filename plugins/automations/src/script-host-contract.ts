import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  automationScriptInterpreterSchema,
  AUTOMATION_SCRIPT_TIMEOUT_MAX_MS,
} from "./rpc-types.js";
import {
  AUTOMATION_SCRIPT_MAX_LENGTH,
  AUTOMATION_SCRIPT_FILE_MAX_LENGTH,
  AUTOMATION_SCRIPT_WORKING_DIRECTORY_MAX_LENGTH,
  isPrintableWorkingDirectoryPath,
} from "./limits.js";

const storedSegment = z
  .string()
  .min(1)
  .max(AUTOMATION_SCRIPT_FILE_MAX_LENGTH)
  .regex(/^[a-zA-Z0-9._-]+$/u)
  .refine((value) => value !== "." && value !== "..");

export const automationScriptHostContract = defineRpcContract({
  executeStoredScript: {
    input: z
      .object({
        automationId: storedSegment,
        runId: z.string().min(1),
        projectId: z.string().min(1),
        scriptFile: storedSegment,
        content: z.string().min(1).max(AUTOMATION_SCRIPT_MAX_LENGTH),
        interpreter: automationScriptInterpreterSchema,
        timeoutMs: z
          .number()
          .int()
          .positive()
          .max(AUTOMATION_SCRIPT_TIMEOUT_MAX_MS),
        env: z.record(z.string(), z.string()),
        serverUrl: z.url(),
        workingDirectory: z.discriminatedUnion("type", [
          z.object({ type: z.literal("automation-storage") }).strict(),
          z
            .object({
              type: z.literal("path"),
              path: z
                .string()
                .min(1)
                .max(AUTOMATION_SCRIPT_WORKING_DIRECTORY_MAX_LENGTH)
                .refine(isPrintableWorkingDirectoryPath),
            })
            .strict(),
        ]),
      })
      .strict(),
    output: z
      .object({
        exitCode: z.number().int().nullable(),
        output: z.string(),
        stderr: z.string(),
        timedOut: z.boolean(),
      })
      .strict(),
  },
});

export const reviewedCheckSchema = z.strictObject({
  policy: z.literal("fixed-stdin-v1"),
  hostId: z.string().min(1),
  executable: z.literal("/usr/bin/grep"),
  executableDigest: z.string().regex(/^[a-f0-9]{64}$/),
  args: z.tuple([
    z.literal("-Fq"),
    z.literal("--"),
    z.string().min(1).max(512),
  ]),
  cwd: z.literal("/"),
  timeoutMs: z.int().min(1).max(10000),
  maxOutputBytes: z.literal(4096),
  inputId: z.string().min(1),
  automationId: storedSegment,
  scriptFile: storedSegment,
  scriptDigest: z.string().regex(/^[a-f0-9]{64}$/),
});

export type ReviewedCheck = z.infer<typeof reviewedCheckSchema>;

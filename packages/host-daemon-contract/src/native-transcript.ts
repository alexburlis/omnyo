import { z } from "zod";
import { inventoryVersion } from "./capability-inventory.js";

export const terminalWriterSchema = z
  .object({
    generation: z.number().int().positive(),
    operationId: z.uuid(),
  })
  .strict();

const digest = z.string().regex(/^[0-9a-f]{64}$/u);

export const nativeBoundarySchema = z
  .string()
  .regex(/^[1-9][0-9]{0,8}:[0-9a-f]{64}$/u);

export const nativeTranscriptResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unavailable") }).strict(),
  z
    .object({
      status: z.literal("verified"),
      accountDigest: digest,
      version: inventoryVersion,
      boundary: nativeBoundarySchema,
      turns: z
        .array(
          z
            .object({
              id: digest,
              userText: z.string().min(1).max(100000),
              assistantText: z.string().min(1).max(100000),
              startedAt: z.number().int().nonnegative(),
              completedAt: z.number().int().nonnegative(),
            })
            .strict(),
        )
        .max(256),
    })
    .strict(),
]);

export type VerifiedNativeTranscript = Extract<
  z.infer<typeof nativeTranscriptResultSchema>,
  { status: "verified" }
>;

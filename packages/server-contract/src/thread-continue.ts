import { z } from "zod";
import {
  claudeProfileSelectionSchema,
  permissionModeInputSchema,
  reasoningLevelSchema,
  serviceTierSchema,
  submissionIdSchema,
} from "@omnyo/domain";

export const continueThreadInOwnChatRequestSchema = z
  .object({
    submissionId: submissionIdSchema,
    environment: z.discriminatedUnion("type", [
      z
        .object({
          type: z.literal("reuse"),
          environmentId: z.string().min(1),
        })
        .strict(),
      z
        .object({
          type: z.literal("host"),
          hostId: z.string().min(1),
          workspace: z.object({ type: z.literal("personal") }).strict(),
        })
        .strict(),
    ]),
    providerId: z.string().min(1),
    claudeProfile: claudeProfileSelectionSchema.optional(),
    input: z
      .array(
        z
          .object({
            type: z.literal("text"),
            text: z
              .string()
              .refine(
                (text) => text.trim().length > 0,
                "Text must not be empty",
              ),
          })
          .strict(),
      )
      .min(1),
    title: z.string().trim().min(1).optional(),
    model: z.string().min(1).optional(),
    reasoningLevel: reasoningLevelSchema.optional(),
    serviceTier: serviceTierSchema.optional(),
    permissionMode: permissionModeInputSchema.optional(),
  })
  .strict();

export type ContinueThreadInOwnChatRequest = z.infer<
  typeof continueThreadInOwnChatRequestSchema
>;

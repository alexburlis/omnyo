import { z } from "zod";
import {
  chatRequestHandleSchema,
  clientTurnRequestIdSchema,
  threadQuestionInputSchema,
  userQuestionPendingInteractionResolutionSchema,
  type PendingInteraction,
  type ThreadAttentionResult,
  threadQuestionAnswerSchema,
} from "@omnyo/domain";

const threadId = z.string().trim().min(1).max(128);

export const chatRequestCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("request"),
    sourceThreadId: threadId,
    text: z.string().trim().min(1).max(32_768),
  }),
  z.strictObject({
    action: z.literal("attach"),
    sourceThreadId: threadId,
    producerRequestId: clientTurnRequestIdSchema,
  }),
  z.strictObject({ action: z.literal("inbound") }),
  z.strictObject({
    action: z.literal("reply"),
    threadId,
    handle: chatRequestHandleSchema,
    outcome: z.enum(["succeeded", "failed", "cancelled", "unknown"]),
    summary: z.string().trim().min(1).max(2_000),
  }),
]);

export type ChatRequestCommand = z.infer<typeof chatRequestCommandSchema>;

const delegation = z.object({
  ruleId: z.string().trim().min(1).max(120),
  reason: z.string().trim().min(1).max(200),
});

const identity = z.object({
  id: z.string().min(1),
  revision: z.number().int().positive(),
});

const answerBatch = z
  .array(identity.extend({ answer: threadQuestionAnswerSchema.nullable() }))
  .min(1)
  .max(20);

const linkedSource = z.strictObject({
  sourceThreadId: threadId,
  requestId: clientTurnRequestIdSchema,
});

export const linkedAnswerCommandSchema = z.discriminatedUnion("kind", [
  linkedSource.extend({ kind: z.literal("native"), answers: answerBatch }),
  linkedSource.extend({
    kind: z.literal("provider"),
    interactionId: threadId,
    resolution: userQuestionPendingInteractionResolutionSchema,
  }),
]);

export type LinkedAnswerCommand = z.infer<typeof linkedAnswerCommandSchema>;

export type LinkedAnswerResult =
  | { kind: "native"; result: ThreadAttentionResult }
  | { kind: "provider"; interaction: PendingInteraction };

export const attentionCommandSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("open"),
    questions: z.array(threadQuestionInputSchema).min(1).max(10),
  }),
  identity.extend({
    action: z.literal("update"),
    question: threadQuestionInputSchema,
  }),
  identity.extend({
    action: z.literal("answer"),
    answer: threadQuestionAnswerSchema,
    delegation: delegation.optional(),
  }),
  z.object({
    action: z.literal("answers"),
    answers: answerBatch,
    delegation: delegation.optional(),
  }),
  identity.extend({ action: z.literal("skip") }),
  identity.extend({ action: z.literal("withdraw") }),
  z.object({
    action: z.literal("wait"),
    sourceThreadId: z.string().min(1),
    reason: z.string().trim().min(1).max(500),
  }),
  z.object({ action: z.literal("clear"), id: z.string().min(1) }),
]);

export type AttentionCommand = z.infer<typeof attentionCommandSchema>;

import { z } from "zod";
import { TOO_FEW_OPTIONS_MESSAGE } from "./tool-definition.js";

export const ASK_USER_QUESTION_RENDERER_ID = "ask-user-question";

const MAX_QUESTIONS = 4;

export const MAX_OPTIONS = 4;

const MAX_SELECTED = MAX_OPTIONS;

const MAX_FREE_TEXT_LENGTH = 4096;

export const MAX_OPTION_PREVIEW_LENGTH = 4096;

/** Matches the domain limit for `question.context` in `@omnyo/domain` thread attention. */
export const MAX_QUESTION_CONTEXT_LENGTH = 32_768;

const nonBlank = (value: string) => value.trim().length > 0;

const interactionOptionSchema = z.object({
  value: z.string().min(1),
  label: z.string().min(1),
  description: z.string().min(1).optional(),
  preview: z.string().min(1).optional(),
});

const interactionQuestionSchema = z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  context: z.string().min(1).optional(),
  shortLabel: z.string().min(1),
  multiSelect: z.boolean(),
  options: z.array(interactionOptionSchema).max(MAX_OPTIONS),
  allowFreeText: z.boolean(),
});

export type InteractionQuestion = z.infer<typeof interactionQuestionSchema>;

export const interactionPayloadSchema = z.object({
  questions: z.array(interactionQuestionSchema).min(1).max(MAX_QUESTIONS),
});

export type InteractionPayload = z.infer<typeof interactionPayloadSchema>;

const interactionAnswerSchema = z.object({
  selected: z.array(z.string().min(1)).max(MAX_SELECTED),
  freeText: z
    .string()
    .min(1)
    .max(MAX_FREE_TEXT_LENGTH)
    .refine(nonBlank, "Free text cannot be blank")
    .optional(),
});

export type InteractionAnswer = z.infer<typeof interactionAnswerSchema>;

export const interactionResponseSchema = z.object({
  answers: z.record(z.string().min(1), interactionAnswerSchema),
});

export type InteractionResponse = z.infer<typeof interactionResponseSchema>;

const toolOptionSchema = z.strictObject({
  label: z
    .string()
    .min(1)
    .refine(nonBlank, "Option labels cannot be blank")
    .describe(
      "The display text for this option that the user will see and select. Should be concise (1-5 words) and clearly describe the choice.",
    ),
  description: z
    .string()
    .min(1)
    .refine(nonBlank, "Option descriptions cannot be blank")
    .describe(
      "What this option means or what happens if it is chosen, including any trade-offs.",
    ),
  preview: z
    .string()
    .max(MAX_OPTION_PREVIEW_LENGTH)
    .optional()
    .describe(
      "Single-select questions only. What this option looks like: a Markdown image, an HTML fragment starting with a tag, or preformatted text. All previews of a question are shown side by side, each labelled with its option, so the owner can compare them and click one. See the tool description for examples.",
    ),
});

const toolQuestionSchema = z.strictObject({
  question: z
    .string()
    .min(1)
    .refine(nonBlank, "Questions cannot be blank")
    .describe(
      'The complete question to ask the user. Should be clear, specific, and end with a question mark. Example: "Which library should we use for date formatting?" If multiSelect is true, phrase it accordingly, e.g. "Which features do you want to enable?"',
    ),
  header: z
    .string()
    .min(1)
    .refine(nonBlank, "Headers cannot be blank")
    .describe(
      'Very short label displayed as a chip/tag (max 12 chars). Examples: "Auth method", "Library", "Approach".',
    ),
  context: z
    .string()
    .max(MAX_QUESTION_CONTEXT_LENGTH)
    .optional()
    .describe(
      "Exhaustive, self-contained decision brief shown beside the options: all facts, trade-offs, recommendation, tables, fenced code blocks (with language tags), unified diff blocks, Markdown images, or HTML fragments needed to decide without reading the chat. Never refer to earlier messages and do not duplicate this brief in a chat message before asking.",
    ),
  options: z
    .array(toolOptionSchema)
    .min(2, TOO_FEW_OPTIONS_MESSAGE)
    .max(MAX_OPTIONS)
    .describe(
      "The available choices for this question. Must have 2-4 options. Each option should be a distinct, mutually exclusive choice (unless multiSelect is enabled). Do not add an 'Other' option: the owner can always add a note or write their own answer.",
    ),
  multiSelect: z
    .boolean()
    .default(false)
    .describe(
      "Set to true to allow the user to select multiple options instead of just one. Use when choices are not mutually exclusive.",
    ),
  delegable: z
    .boolean()
    .default(false)
    .describe(
      "Set to true only for a reversible choice within authority you already hold, so a rule the owner adopted may answer it on the owner's behalf. Never set it when the question asks the owner to approve an effect that needs the owner's authorization: pushing, publishing, deploying, releasing, submitting, sending, purchasing, deleting data, changing an external service, creating an account, or saving anything that outlives the chat.",
    ),
  obsoleteWhen: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(500)
        .refine(nonBlank, "Event keys cannot be blank"),
    )
    .max(5)
    .optional()
    .describe(
      "Optional approval-free event keys (for example coordinator-commit:<sha> or web-commit:<sha>) that automatically withdraw this question if satisfied before it is answered.",
    ),
});

export const toolInputSchema = z.strictObject({
  mode: z
    .enum(["required", "optional"])
    .default("required")
    .describe(
      "Required means the dependent action must wait for an answer; optional means continue with the stated reversible default.",
    ),
  questions: z
    .array(toolQuestionSchema)
    .min(1)
    .max(MAX_QUESTIONS)
    .describe("Questions to ask the user (1-4 questions)"),
});

export type ToolInput = z.infer<typeof toolInputSchema>;

interface ToolResultQuestion {
  question: string;
  header: string;
  options: Array<{ label: string; description: string; preview?: string }>;
  multiSelect: boolean;
}

export interface ToolResultAnnotation {
  preview?: string;
  notes?: string;
}

export interface ToolResult {
  questions: ToolResultQuestion[];
  answers: Record<string, string>;
  response?: string;
  annotations?: Record<string, ToolResultAnnotation>;
}

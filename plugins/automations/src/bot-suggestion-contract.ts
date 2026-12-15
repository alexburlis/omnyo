import { defineRpcContract, type WorkEvidenceOwner } from "@omnyo/plugin-sdk";
import { z } from "zod";

const id = z.string().min(1).max(256);

const digest = z.string().regex(/^[a-f0-9]{64}$/u);

const time = z.int().nonnegative();

export const target = z.strictObject({
  profileId: id,
  projectId: id,
  assignmentId: id,
  generation: z.int().positive(),
});

export const proof = z.object({ reference: digest, expiresAt: time });

export type EvidenceScope = Parameters<WorkEvidenceOwner["verify"]>[0];

export type WorkProof = z.infer<typeof proof>;

export type WorkSlice = NonNullable<ReturnType<WorkEvidenceOwner["verify"]>>;

const request = z.strictObject({ target, work: proof.strict().nullable() });

const pin = z.strictObject({
  key: digest,
  revision: z.int().positive(),
  binding: digest,
});

const path = z
  .string()
  .max(2048)
  .regex(/^\/(threads|plugins|needs-you|projects)(?:\/|\?|$)/u)
  .refine((p) => !p.includes("\\") && !p.includes(".."));

export const sourceLink = z.union([
  path,
  z.url({ protocol: /^https$/, hostname: /^github\.com$/ }).refine((value) => {
    const url = new URL(value);

    return !url.port && !url.username && !url.password;
  }),
]);

export const reasons = [
  "request",
  "failure",
  "unreviewed",
  "stale",
  "deployment",
] as const;

const card = z.strictObject({
  pin,
  title: z.string(),
  reason: z.enum(reasons),
  change: z.string(),
  observedAt: time,
  link: sourceLink,
  action: z.enum(["open", "investigate"]),
  hold: z.string().optional(),
  resetAt: time.optional(),
  usage: z.string().optional(),
  cost: z.string().optional(),
  quota: z.string().optional(),
  shareable: z.boolean().optional(),
});

const inbox = z.strictObject({
  ordering: z.literal("model").optional(),
  suggestions: z.array(card).max(5),
  decisions: z.array(card.omit({ pin: true }).extend({ key: digest })),
  expiresAt: time,
  problems: z.array(
    z.enum([
      "Work",
      "GitHub",
      "Bots",
      "Questions",
      "Reviews",
      "Deployments",
      "Projects",
    ]),
  ),
  omitted: z.int().nonnegative(),
  suppressed: z.int().nonnegative(),
});

const handoff = z.strictObject({
  state: z.literal("review"),
  action: z.enum(["investigate", "publish"]),
  check: z.strictObject({
    watchId: id,
    head: id,
    revision: id,
    epoch: z.int().positive(),
  }),
  destinations: z.array(z.strictObject({ id, name: z.string() })),
});

export type Handoff = z.infer<typeof handoff>;

export const suggestionContract = defineRpcContract({
  botSuggestionTargets: {
    input: z.strictObject({ projectId: id }),
    output: z.array(target.extend({ name: id, project: id })),
  },
  botSuggestions: { input: request, output: inbox },
  botSuggestionAction: {
    input: request.extend({
      pin,
      command: z.enum(["dismiss", "review", "publish"]),
    }),
    output: z.discriminatedUnion("state", [
      handoff,
      z.strictObject({ state: z.literal("dismissed") }),
    ]),
  },
});

export type Selection = z.infer<typeof target>;

export type Choice = Selection & { name: string; project: string };

export type SuggestionRequest = z.infer<typeof request>;

export type Card = z.infer<typeof card>;

export type Inbox = z.infer<typeof inbox>;

export type Problem = Inbox["problems"][number];

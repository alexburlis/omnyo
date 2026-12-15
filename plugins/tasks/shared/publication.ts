import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

const id = z.string().trim().min(1).max(256);

export function workTextError(s: string) {
  if (!s.trim()) return "Enter text before reviewing.";

  if (/(?:thr_|omnyo:\/\/|https?:\/\/)/i.test(s))
    return "Remove chat IDs and private links. Use a reviewed reference instead.";

  return null;
}

const authored = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (s) => workTextError(s) === null,
      "Remove chat IDs and private links. Use a reviewed reference instead.",
    );

const linearValue = z.string().trim().min(1).max(256);

export const linearReview = z
  .strictObject({
    request: z.uuid(),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    appProjectId: linearValue,
    assignmentId: linearValue,
    generation: z.int().positive(),
    bindingRevision: linearValue,
    organizationId: linearValue,
    audience: linearValue,
    issueId: linearValue,
    account: linearValue,
    evidence: z.strictObject({
      identifier: z.string().regex(/^[A-Za-z0-9_]+-\d+$/),
      url: z.url({ protocol: /^https$/, hostname: /^linear\.app$/ }),
      team: linearValue,
      previous: linearValue.nullable(),
      current: linearValue,
      assignee: linearValue,
      actor: linearValue,
      kind: z.enum(["created", "assigned", "entered", "mentioned"]),
      evidenceAt: z.iso.datetime({ offset: true }),
    }),
  })
  .nullable();

const source = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("linear"),
    request: z.uuid(),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    reference: authored(240),
  }),
  z.strictObject({ kind: z.literal("manual"), reference: authored(240) }),
  z.strictObject({
    kind: z.literal("finding"),
    watchId: id,
    head: id,
    epoch: z.int().positive(),
    selected: z.array(id).min(1).max(10),
    suggestion: z
      .strictObject({
        target: z.strictObject({
          profileId: id,
          projectId: id,
          assignmentId: id,
          generation: z.int().positive(),
        }),
        pin: z.strictObject({
          key: id,
          revision: z.int().positive(),
          binding: id,
        }),
        work: z.strictObject({ reference: id, expiresAt: z.int().positive() }),
      })
      .optional(),
  }),
]);

export const workIntent = z.strictObject({
  appProjectId: id,
  projectId: id,
  action: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("create"),
      source,
      title: authored(250),
      summary: authored(6000).nullable(),
      owner: id.nullable(),
      milestone: id.nullable(),
      proposal: id.nullable(),
    }),
    z.strictObject({ kind: z.literal("link"), taskId: id, source }),
    z.strictObject({ kind: z.literal("takeover"), taskId: id }),
    z.strictObject({ kind: z.literal("assign"), taskId: id, profileId: id }),
    z.strictObject({
      kind: z.literal("followup"),
      taskId: id,
      commentId: id,
      source,
    }),
  ]),
});

export const workFields = z.array(
  z.strictObject({
    label: z.string(),
    before: z.string().nullable(),
    after: z.string(),
  }),
);

export const workResult = z.strictObject({
  key: id,
  taskId: id,
  action: z.string(),
  generation: z.number(),
});

export const workPreview = z.strictObject({
  request: z.uuid(),
  project: z.string(),
  audience: z.array(z.string()),
  key: id,
  fields: workFields,
  assignee: z.string(),
  bot: z.string().nullable(),
  running: z.number(),
  questions: z.number(),
  generation: z.number(),
  hold: z.string().nullable(),
  label: z.string(),
});

const choices = z.strictObject({
  unavailable: z.array(id),
  profiles: z.array(z.strictObject({ id, name: id })),
  findings: z.array(
    z.strictObject({
      pull: z
        .strictObject({
          repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
          number: z.int().positive(),
        })
        .optional(),
      watchId: id,
      head: id,
      epoch: z.int().positive(),
      checks: z.array(z.strictObject({ revision: id, label: id })),
    }),
  ),
});

export type PublicationChoices = z.infer<typeof choices>;

export const publicationContract = defineRpcContract({
  workLinear: {
    input: z.strictObject({ request: z.uuid() }),
    output: linearReview,
  },
  workChoices: {
    input: z.strictObject({
      appProjectId: id,
      projectId: id,
      taskId: id.optional(),
    }),
    output: choices.nullable(),
  },
  workReview: { input: workIntent, output: workPreview },
  workAccept: {
    input: z.strictObject({ request: z.uuid() }),
    output: workResult,
  },
  workReceipt: {
    input: z.strictObject({
      request: z.uuid(),
      restore: z.boolean().optional(),
    }),
    output: z.discriminatedUnion("state", [
      z.strictObject({ state: z.literal("complete"), result: workResult }),
      z.strictObject({ state: z.literal("pending"), taskId: id }),
      z.strictObject({ state: z.literal("draft") }),
      z.strictObject({
        state: z.literal("review"),
        intent: workIntent,
        preview: workPreview,
      }),
    ]),
  },
  workResume: {
    input: z.strictObject({ taskId: id, request: z.uuid() }),
    output: workResult,
  },
});

export type WorkIntent = z.infer<typeof workIntent>;

export type WorkPreview = z.infer<typeof workPreview>;

export type WorkResult = z.infer<typeof workResult>;

export type WorkFields = z.infer<typeof workFields>;

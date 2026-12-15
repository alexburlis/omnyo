import { sourceKey } from "./luna-cards.js";
import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

export const lunaRole = {
  kind: "luna",
  revision: 1,
  name: "Luna",
  handle: null,
  role: "Report current status and point the owner to existing work. Never start, answer or publish.",
  delivery: "private-on-demand",
} as const;

const id = z.string().trim().min(1).max(200);

const revision = z.number().int().nonnegative();

export const lunaSource = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.enum(["jobs", "questions", "work", "github"]) }),
  z.strictObject({ kind: z.enum(["room", "canvas"]), id }),
  z.strictObject({ kind: z.literal("excerpt"), id, sequence: revision }),
]);

export type LunaSource = z.infer<typeof lunaSource>;

const selection = z.strictObject({
  projectId: id,
  sources: z
    .array(lunaSource)
    .min(1)
    .max(32)
    .refine((items) => new Set(items.map(sourceKey)).size === items.length),
});

const selections = z
  .array(selection)
  .max(32)
  .refine(
    (items) => new Set(items.map((x) => x.projectId)).size === items.length,
  );

export const lunaPolicy = z
  .strictObject({
    state: z.enum(["active", "paused", "disabled"]),
    level: z.enum(["observe", "advise"]),
    projects: selections,
  })
  .refine((value) =>
    value.state === "disabled"
      ? !value.projects.length
      : value.projects.length > 0,
  );

export type LunaPolicy = z.infer<typeof lunaPolicy>;

const settings = z.strictObject({
  revision,
  policy: lunaPolicy,
  canEdit: z.boolean(),
});

export type LunaSettings = z.infer<typeof settings>;

const obligation = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("check"),
    repositoryId: id,
    pr: z.number().int().positive(),
    head: id,
    checkId: id,
    attempt: z.number().int().positive(),
  }),
  z.strictObject({
    kind: z.literal("task"),
    assignmentId: id,
    generation: revision,
    workId: id,
  }),
  z.strictObject({ kind: z.literal("request"), rootId: id, requestId: id }),
  z.strictObject({ kind: z.literal("run"), issuer: id, runId: id }),
]);

export const lunaFact = z.strictObject({
  id,
  revision: id,
  observedAt: revision,
  title: z.string().min(1).max(512),
  actor: id,
  status: id,
  kind: z.enum(["decision", "blocked", "running", "opportunity"]),
  path: z
    .string()
    .max(2048)
    .regex(/^\/(?:projects|threads|plugins|needs-you)(?:\/|$|\?)/u)
    .refine((path) => !path.includes("\\") && !path.includes("..")),
  obligation,
  link: z.string().min(1).max(300),
  uncertainty: id.optional(),
  claim: z.enum(["ready", "not-ready"]).optional(),
  possibleOverlap: id.optional(),
  review: z
    .strictObject({
      repository: id,
      number: z.number().int().positive(),
      reviewer: id,
    })
    .optional(),
});

export type LunaFact = z.infer<typeof lunaFact>;

const evidence = lunaFact.extend({
  projectId: id,
  source: lunaSource,
  routingReference: id.optional(),
});

export type LunaEvidence = z.infer<typeof evidence>;

const problem = z.strictObject({
  projectId: id,
  source: lunaSource,
  reason: z.enum(["unavailable", "stale", "offline", "revoked"]),
});

export type LunaProblem = z.infer<typeof problem>;

const brief = z.strictObject({
  settings,
  expiresAt: revision,
  evidence: z.array(evidence),
  problems: z.array(problem),
});

export type LunaBrief = z.infer<typeof brief>;

const update = z.strictObject({ revision, policy: lunaPolicy });

const review = z.strictObject({
  digest: z.string().length(64),
  expiresAt: revision,
});

export type LunaReview = z.infer<typeof review>;

export const lunaContract = defineRpcContract({
  luna_open: {
    input: z.strictObject({ projectId: id.nullable() }),
    output: brief,
  },
  luna_review: { input: update, output: review },
  luna_confirm: { input: update.extend({ review }), output: settings },
});

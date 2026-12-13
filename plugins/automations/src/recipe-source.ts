import { z } from "zod";

const text = z.string().trim().min(1).max(2048);

const id = z.string().trim().min(1).max(256);

const count = z.int().nonnegative();

const time = count.max(8_640_000_000_000_000);

const strings = z.array(text).max(64);

export const assignment = z.strictObject({
  workspaceId: id,
  profileId: id,
  projectId: id,
  assignmentId: id,
  generation: z.int().positive(),
  assignmentRevision: z.int().positive(),
  roleRevision: z.int().positive(),
  audience: id,
  audienceEpoch: count.optional(),
  ownerId: id,
});

export type Assignment = z.infer<typeof assignment>;

const record = z.strictObject({
  projectId: id,
  assignmentId: id,
  generation: count,
  id,
  revision: id,
  subject: id,
  at: time,
  link: z
    .string()
    .max(2048)
    .regex(/^\/(?!\/)[^\\\s\u0000-\u001f]+$/u),
});

const status = z.enum(["passed", "failed", "pending", "unknown"]);

const review = z.enum([
  "approved",
  "requested",
  "unknown",
  "changes-requested",
]);

const proof = z.enum(["exact", "descendant", "unknown"]);

export const evidence = z.discriminatedUnion("source", [
  record
    .extend({
      source: z.literal("github.diff.read"),
      head: id,
      file: text,
      line: z.int().positive().nullable(),
      finding: text.nullable(),
      excerpt: text,
    })
    .refine((d) => d.finding === null || d.line !== null),
  record.extend({
    source: z.literal("github.checks.read"),
    head: id,
    name: text,
    attempt: count,
    status,
    detail: text,
  }),
  record.extend({
    source: z.literal("reviews"),
    head: id,
    status: review,
    notification: z.enum(["visible", "archived", "hidden"]),
  }),
  record.extend({
    source: z.literal("activity"),
    head: id,
    owner: text.nullable(),
  }),
  record.extend({ source: z.literal("manifests"), name: text, range: text }),
  record.extend({ source: z.literal("locks"), name: text, version: text }),
  record.extend({
    source: z.literal("updates"),
    name: text,
    version: text,
    group: text,
  }),
  record.extend({
    source: z.literal("retention"),
    path: text,
    bytes: count,
    holds: strings,
    owner: text.nullable(),
  }),
  record.extend({
    source: z.literal("audit"),
    name: text,
    status,
    scope: text,
  }),
  record.extend({
    source: z.literal("sentry.issues.summary"),
    observation: text,
    hypothesis: text.nullable(),
    open: z.boolean(),
  }),
  record.extend({
    source: z.literal("work"),
    key: id,
    title: text,
    status: z.enum(["completed", "active", "blocked", "merged", "open"]),
    owner: text.nullable(),
    dependencies: strings,
    head: id.nullable(),
  }),
  record.extend({
    source: z.literal("waits"),
    question: text,
    owedBy: id,
    state: z.enum(["open", "answered", "withdrawn"]),
  }),
  record.extend({
    source: z.literal("questions"),
    question: text,
    owedBy: id,
    state: z.enum(["open", "answered", "withdrawn"]),
  }),
  record.extend({
    source: z.literal("deployments"),
    merge: id,
    environment: text,
    proof,
    detail: text,
  }),
  record.extend({ source: z.literal("page"), path: text, anchor: text }),
  record.extend({
    source: z.literal("changes"),
    revisionRange: text,
    summary: text,
  }),
  record.extend({
    source: z.literal("requirements"),
    origin: z.enum(["work", "excerpt"]),
    requirement: text,
    decision: text.nullable(),
    acceptance: text.nullable(),
  }),
  record.extend({
    source: z.literal("range"),
    base: id,
    head: id,
    requiredChecks: strings,
  }),
  record.extend({
    source: z.literal("merges"),
    head: id.nullable(),
    merge: id,
  }),
  record.extend({
    source: z.literal("pulls"),
    number: count,
    category: text,
    effect: text,
  }),
  record.extend({
    source: z.literal("conversations"),
    theme: text,
    excerpt: text,
    blocking: z.boolean(),
  }),
  record.extend({
    source: z.literal("reports"),
    reporter: text,
    symptom: text,
    missing: strings,
  }),
  record.extend({ source: z.literal("reproduction"), observation: text }),
  record.extend({
    source: z.literal("issues"),
    number: count,
    title: text,
    labels: strings,
  }),
]);

export type Evidence = z.infer<typeof evidence>;

export type Source = Evidence["source"];

export type Fact<S extends Source> = Extract<Evidence, { source: S }>;

export const recipeWindow = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("selection"),
    subjects: z.array(id).min(1).max(100),
  }),
  z
    .strictObject({ kind: z.literal("period"), from: time, through: time })
    .refine((w) => w.from < w.through),
]);

export type RecipeWindow = z.infer<typeof recipeWindow>;

import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { MEMORY_KINDS } from "./memory-kinds.js";

const id = z.string().trim().min(1).max(256);

const count = z.int().nonnegative();

export const targetSchema = z.strictObject({
  projectId: id,
  assignmentId: id,
  generation: z.int().positive(),
});

export type MemoryTarget = z.infer<typeof targetSchema>;

export const scopeSchema = targetSchema.extend({
  workspaceId: id,
  botId: id,
  audience: id,
  audienceKind: z.enum(["owner", "member", "external", "room"]),
  epoch: count,
});

export type MemoryScope = z.infer<typeof scopeSchema>;

export const evidenceSchema = z.strictObject({
  issuer: id,
  object: id,
  revision: id,
  proof: id,
  authorization: id,
  digest: id,
});

export type Evidence = z.infer<typeof evidenceSchema>;

export const headSchema = z.strictObject({
  id,
  version: z.int().positive(),
  deletionGeneration: count,
});

export type Head = z.infer<typeof headSchema>;

export const relationSchema = headSchema.extend({
  relation: z.enum([
    "depends-on",
    "derived-from",
    "related",
    "supersedes",
    "contradicts",
  ]),
});

export type Link = z.infer<typeof relationSchema>;

export const factSchema = z.strictObject({
  subject: id,
  property: id,
  qualifier: z.string().trim().max(256).default(""),
  kind: z.enum(MEMORY_KINDS),
  summary: z.string().trim().min(1).max(400),
  value: z.string().trim().min(1).max(16000),
  details: z.string().trim().max(16000).default(""),
  conditions: z.string().trim().max(2000).default(""),
  exception: z.string().trim().max(2000).default(""),
  tags: z.array(id).max(20).default([]),
  anchors: z.array(id).max(20).default([]),
  pinned: z.boolean().default(false),
  observedAt: count,
  validFrom: count.default(0),
  expiresAt: count.nullable().default(null),
  evidence: z.array(evidenceSchema).min(1).max(20),
  links: z.array(relationSchema).max(40).default([]),
});

export type Fact = z.infer<typeof factSchema>;

const reason = z.string().trim().min(1).max(500);

export const learningSchema = z.strictObject({
  kind: z.literal("learn"),
  operation: z.enum(["save", "merge", "split"]),
  inputs: z.array(headSchema).max(20),
  outputs: z
    .array(
      z.strictObject({ expected: headSchema.nullable(), fact: factSchema }),
    )
    .min(1)
    .max(20),
  reason,
});

export type Learning = z.infer<typeof learningSchema>;

export const intentSchema = z.discriminatedUnion("kind", [
  learningSchema,
  z.strictObject({
    kind: z.enum(["revert", "reject", "restore"]),
    changeId: id,
  }),
  z.strictObject({ kind: z.literal("forget"), head: headSchema }),
  z.strictObject({
    kind: z.literal("decide"),
    candidateId: id,
    accept: z.boolean(),
    edited: z
      .array(z.string().trim().min(1).max(400))
      .min(1)
      .max(20)
      .optional(),
  }),
]);

export type Intent = z.infer<typeof intentSchema>;

const mode = z.enum(["explicit", "automatic", "reflection", "review"]);

export type Mode = z.infer<typeof mode>;

const lifecycle = z.enum(["active", "consumed", "withdrawn", "forgotten"]);

export type Lifecycle = z.infer<typeof lifecycle>;

export const usageSchema = z.strictObject({
  requestId: id,
  turnId: id.optional(),
  at: count,
  outcome: z.enum(["provided", "used"]),
});

export type Usage = z.infer<typeof usageSchema>;

const revision = headSchema.extend({
  status: lifecycle,
  fact: factSchema,
  changeId: id,
  mode,
  action: id,
  at: count,
  actor: id,
  reason,
  previous: factSchema.nullable(),
  uses: z.array(usageSchema).nullable(),
  reversible: z.boolean(),
});

export type Revision = z.infer<typeof revision>;

const effect = z.strictObject({
  id,
  before: factSchema.nullable(),
  now: factSchema.nullable(),
  after: factSchema.nullable(),
  status: lifecycle,
  version: count,
  conflict: z.boolean(),
});

export const previewSchema = z.strictObject({
  digest: id,
  effects: z.array(effect),
  unaffected: z.array(id),
  reason,
});

export type Preview = z.infer<typeof previewSchema>;

export const receiptSchema = z.strictObject({
  changeId: id,
  heads: z.array(headSchema),
  action: id,
});

export type Receipt = z.infer<typeof receiptSchema>;

export const querySchema = z.strictObject({
  search: z.string().trim().max(400).optional(),
  source: id.optional(),
  mode: mode.optional(),
  status: lifecycle.optional(),
  since: count.optional(),
  offset: count.optional(),
  limit: z.int().min(1).max(100).optional(),
});

export type Query = z.infer<typeof querySchema>;

export const candidateSchema = z.strictObject({
  id,
  learning: learningSchema,
  mode,
  expiresAt: count,
});

export const budgetSchema = z.strictObject({
  used: count,
  reserved: count,
  limit: count,
  databaseBytes: count,
  installationLimit: count.optional(),
});

export const pageSchema = z.strictObject({
  items: z.array(revision),
  total: count,
  pending: z.array(candidateSchema),
  reviewDraft: candidateSchema.optional(),
  rejected: z.array(candidateSchema.extend({ decision: id })),
  budget: budgetSchema,
});

export type MemoryPage = z.infer<typeof pageSchema>;

export const destinationSchema = z.strictObject({
  target: targetSchema,
  name: id,
  project: id,
});

export type Destination = z.infer<typeof destinationSchema>;

const access = z.strictObject({ target: targetSchema });

const request = access.extend({ intent: intentSchema });

const result = { output: receiptSchema };

export const confirmSchema = request.extend({
  operationKey: z.uuid(),
  digest: id,
  resolve: z.array(id).max(100).default([]),
});

export type Confirmation = z.infer<typeof confirmSchema>;

export const draftSchema = z.strictObject({
  subject: id,
  property: id,
  kind: z.enum(MEMORY_KINDS),
  summary: z.string().trim().min(1).max(400),
  value: z.string().trim().min(1).max(16000),
  conditions: z.string().max(2000),
  exception: z.string().max(2000),
  reason,
  expected: headSchema.nullable(),
});

export type MemoryDraft = z.infer<typeof draftSchema>;

export const selectionSchema = z.strictObject({
  threadId: id,
  messageId: z.string().regex(/^[1-9][0-9]{0,15}$/u),
  revision: z.string().regex(/^[0-9a-f]{64}$/u),
  start: z.int().nonnegative(),
  end: z.int().positive(),
  digest: z.string().regex(/^[0-9a-f]{64}$/u),
});

export type MemorySelection = z.infer<typeof selectionSchema>;

export const botMemoryContract = defineRpcContract({
  botMemorySelection: {
    input: access.extend({ selection: selectionSchema }),
    output: z.strictObject({ literal: z.string().min(1).max(400) }),
  },
  botMemoryRemember: {
    input: access.extend({
      selection: selectionSchema,
      draft: draftSchema,
      operationKey: z.uuid(),
    }),
    ...result,
  },
  botMemoryDiscardDraft: {
    input: access.extend({ id }),
    output: z.null(),
  },
  botMemoryDraft: {
    input: access.extend({
      draft: draftSchema,
      replace: id.nullable().optional(),
    }),
    output: learningSchema,
  },
  botMemoryAllowance: {
    input: access.extend({
      expected: z.int().positive(),
      bytes: z.int().positive(),
    }),
    output: budgetSchema,
  },
  botMemoryTargets: { input: z.null(), output: z.array(destinationSchema) },
  botMemoryList: {
    input: access.extend({ query: querySchema }),
    output: pageSchema,
  },
  botMemoryHistory: {
    input: access.extend({ query: querySchema, factId: id.optional() }),
    output: pageSchema,
  },
  botMemoryGet: {
    input: access.extend({ factId: id }),
    output: revision.nullable(),
  },
  botMemoryPreview: { input: request, output: previewSchema },
  botMemoryConfirm: { input: confirmSchema, ...result },
  botMemoryReceipt: {
    input: access.extend({ operationKey: z.uuid() }),
    output: receiptSchema.nullable(),
  },
});

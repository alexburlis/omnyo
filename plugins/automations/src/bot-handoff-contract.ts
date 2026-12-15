import { z } from "zod";

const id = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => value.trim() === value);

const revision = z.int().positive();

const count = z.int().nonnegative();

export const handoffRequest = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("peer"),
    target: id,
    purpose: id,
    selectionId: id,
  }),
  z.strictObject({
    kind: z.literal("broadcast"),
    targets: z.array(id).min(2).max(3),
    purpose: id,
    selectionId: id,
  }),
]);

export type HandoffRequest = z.infer<typeof handoffRequest>;

const audience = z.strictObject({
  workspaceId: id,
  projectId: id,
  principalId: id,
  membershipGeneration: count,
  audienceId: id,
  room: z
    .strictObject({
      channelId: id,
      generation: revision,

      membershipEpoch: z.string().regex(/^[0-9a-f]{32}$/u),
      name: id,
    })
    .nullable(),
});

const peer = z.strictObject({
  assignmentId: id,
  generation: revision,
  assignmentRevision: revision,
  roleRevision: revision,
  botId: id,
  name: id,
  hostId: id,
  model: id,
  grantId: id,
  grantRevision: revision,
  scope: audience,
  actions: z.array(id),
  maxCharacters: count,
  transfers: count,
  deadline: revision,
});

const edge = z.strictObject({
  source: id,
  target: id,
  audienceId: id,
  purpose: id,
  policyRevision: revision,
  actions: z.array(id),
  maxCharacters: count,
  approval: z.enum(["review", "preapproved"]),
});

export const handoffAuthority = z.strictObject({
  origin: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("root"),
      correlation: id,
      budgetId: id,
      startedAt: count,
    }),
    z.strictObject({
      kind: z.literal("child"),
      operationId: id,
      submissionId: id,
      invocationId: id,
    }),
  ]),
  source: peer,
  destination: id,
  selection: z.strictObject({
    id,
    revision,
    text: z.string().min(1).max(8000),
  }),
  recipients: z.array(z.strictObject({ peer, edge })).min(1).max(3),
});

export type HandoffAuthority = z.infer<typeof handoffAuthority>;

export const handoffPlan = z.strictObject({
  threadId: id,
  request: handoffRequest,
  authority: handoffAuthority,
  correlation: id,
  budgetId: id,
  parent: id,
  visited: z.array(id),
  permissions: z.array(z.array(id)),
  deadline: revision,
  allowance: count,
});

export type HandoffPlan = z.infer<typeof handoffPlan>;

export const handoffReply = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("answer"), text: z.string().min(1) }),
  z.strictObject({ kind: z.literal("decision"), text: z.string().min(1) }),
  z.strictObject({ kind: z.literal("declined") }),
]);

export type HandoffReply = z.infer<typeof handoffReply>;

const outcome = z.union([
  handoffReply,
  z.strictObject({
    kind: z.enum(["failed", "unavailable", "stopped", "timeout"]),
  }),
]);

const workerIdentity = z.strictObject({
  operationId: id,
  submissionId: id,
  invocationId: id,
  workerId: id,
});

export const workerReceipt = workerIdentity.extend({
  state: z.enum([
    "reserved",
    "running",
    "stopping",
    "unknown",
    "completed",
    "failed",
    "stopped",
    "unavailable",
  ]),
  pendingOperations: z.array(id),
  reply: handoffReply.nullable(),
});

export type WorkerReceipt = z.infer<typeof workerReceipt>;

export const handoffResult = z.strictObject({
  operationId: id,
  target: id,
  outcome,
});

export type HandoffResult = z.infer<typeof handoffResult>;

export const handoffPhase = z.enum([
  "review",
  "declined",
  "active",
  "returning",
  "delivered",
  "cancelled",
  "revoked",
  "expired",
]);

export const childPhase = z.enum([
  "pending",
  "reserved",
  "running",
  "stopping",
  "unknown",
  "completed",
  "failed",
  "stopped",
  "unavailable",
]);

export const handoffView = z.strictObject({
  id,
  projectId: id,
  audience: id,
  requester: id,
  destination: id,
  purpose: id,
  excerpt: z.string(),
  phase: handoffPhase,
  blocked: z.literal("loop").nullable(),
  deadline: revision,
  remaining: count,
  allowance: count,
  canDecide: z.boolean(),
  canStop: z.boolean(),
  recipients: z.array(
    z.strictObject({
      name: id,
      hostId: id,
      model: id,
      actions: z.array(id),
      state: childPhase,
      pendingOperations: count,
      result: outcome.nullable(),
      late: handoffReply.nullable(),
    }),
  ),
});

export type HandoffView = z.infer<typeof handoffView>;

export const handoffCommand = z.strictObject({
  id,
  action: z.enum(["read", "send", "decline", "stop"]),
});

export type HandoffCommand = z.infer<typeof handoffCommand>;

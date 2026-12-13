import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

const id = z.string().min(1).max(256);

const revision = z.int().positive();

const channel = z.strictObject({ channelId: id });

const target = z.strictObject({
  profileId: id,
  assignmentId: id,
  generation: revision,
  assignmentRevision: revision,
  roleRevision: revision,
  routeRevision: id,
});

const profile = target.extend({
  handle: id,
  project: id,
  routeLabel: z.string(),
  usage: z.string(),
});

const key = channel.extend({ grantId: id, revision });

const operations = z
  .array(z.enum(["ask", "read", "share", "schedule", "memory", "handoff"]))
  .min(1)
  .max(6);

const context = z.enum(["question", "selected"]);

const head = z.strictObject({
  id,
  version: revision,
  deletionGeneration: z.int().nonnegative(),
});

const literal = z.string().trim().min(1).max(400);

const fact = head.extend({ summary: literal });

export type BotFact = z.infer<typeof fact>;

const change = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("save"),
    reviewId: z.uuid(),
    literal,
    reviewedAt: z.int().positive(),
  }),
  z.strictObject({ kind: z.literal("forget"), reviewId: z.uuid(), head }),
]);

const slot = z.strictObject({
  requestId: id,
  messageId: id,
  question: z.string().min(1).max(12000),
  runAt: z.int().positive(),
  status: z.enum([
    "pending",
    "approved",
    "running",
    "skipped",
    "declined",
    "failed",
    "done",
  ]),
});

const grant = key.extend({
  slots: z.array(slot).optional(),
  profile,
  memberId: id,
  scope: z.enum(["personal", "room"]),
  operations,
  context,
  expiresAt: z.int(),
  issuedBy: id,
  lastUsedAt: z.int().nullable(),
  state: z.enum(["active", "held", "stopping", "unknown", "stopped"]),
});

const review = key.extend({
  handle: id,
  project: id,
  memberId: id,
  expiresAt: z.int(),
  requestId: id,
  reviewId: z.uuid(),
  excerpt: z.string().min(1).max(12000),
  roomName: id,
});

const entry = z.strictObject({
  requestId: id,
  reply: z.enum(["pending", "declined", "posted"]).nullable(),
  result: z.union([
    z.strictObject({
      state: z.enum(["queued", "running", "unknown", "failed"]),
    }),
    z.strictObject({
      state: z.literal("answered"),
      text: z.string(),
      revision: id,
    }),
  ]),
});

const view = z.strictObject({
  available: z.boolean(),
  admin: z.boolean(),
  reviewExpiresAt: z.int().optional(),
  profiles: z.array(profile),
  grants: z.array(grant),
  reviews: z.array(review),
  handoffs: z.array(z.strictObject({ id, phase: id })).optional(),
  roomName: id,
  members: z.array(
    z.strictObject({
      id,
      generation: z.int().nonnegative(),
      epoch: id.nullable(),
    }),
  ),
  generation: revision.nullable(),
});

const ok = z.strictObject({ ok: z.literal(true) });

export type BotView = z.infer<typeof view>;

export type BotGrant = z.infer<typeof grant>;

export type BotEntry = z.infer<typeof entry>;

export type BotReview = z.infer<typeof review>;

export const botContract = defineRpcContract({
  "bots.list": { input: channel, output: view },
  "bots.grant": {
    input: channel.extend({
      reviewId: z.uuid(),
      target,
      memberId: id,
      membershipGeneration: z.int().nonnegative(),
      room: z.strictObject({ generation: revision, epoch: id }).nullable(),
      operations,
      context,
      expiresAt: z.int(),
    }),
    output: ok,
  },
  "bots.withdraw": {
    input: key.extend({ reason: z.enum(["declined", "revoked"]) }),
    output: ok,
  },
  "bots.facts": {
    input: key.extend({ change: change.optional() }),
    output: z.array(fact),
  },
  "bots.reviewSlot": {
    input: key.extend({ slot, approve: z.boolean() }),
    output: ok,
  },
  "bots.ask": {
    input: key.extend({
      reviewId: z.uuid(),
      target,
      body: z.string().min(1).max(12000),
      fact: fact.optional(),
      runAt: z.int().positive().optional(),
      handoff: z
        .strictObject({
          targets: z.array(id).min(1).max(3),
          purpose: z.string().trim().min(1).max(512),
        })
        .optional(),
      excerpt: z
        .strictObject({ messageId: id, text: z.string().min(1).max(4000) })
        .nullable(),
    }),
    output: z.strictObject({ requestId: id }),
  },
  "bots.history": { input: key, output: z.array(entry) },
  "bots.release": {
    input: key.extend({
      requestId: id,
      answerRevision: id,
      excerpt: z.string().min(1).max(12000),
    }),
    output: ok,
  },
  "bots.decide": {
    input: review.extend({ decision: z.enum(["post", "decline"]) }),
    output: ok,
  },
});

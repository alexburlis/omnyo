import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

const id = z.string().min(1).max(512);

const count = z.int().nonnegative();

const link = z
  .string()
  .regex(/^\/(?:projects|threads|plugins|needs-you)(?:\/|$|\?)/u)
  .refine((path) => !path.includes("\\") && !path.includes(".."));

export const routingLevel = z.enum(["observe", "advise", "coordinate", "act"]);

export type RoutingLevel = z.infer<typeof routingLevel>;

const scope = z.strictObject({ projectId: id, reference: id });

export type RouteScope = z.infer<typeof scope>;

const review = z.strictObject({
  digest: z.string().length(64),
  expiresAt: count,
});

const change = z.strictObject({
  level: routingLevel,
  preferred: id.nullable(),
});

export type RoutingChange = z.infer<typeof change>;

const command = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("open") }),
  z.strictObject({ kind: z.literal("select"), target: id }),
  z.strictObject({ kind: z.literal("confirm"), target: id, review }),
  z.strictObject({ kind: z.literal("stop"), operation: id }),
  z.strictObject({ kind: z.literal("authority"), change }),
  z.strictObject({ kind: z.literal("save"), change, review }),
]);

export type RoutingCommand = z.infer<typeof command>;

const named = z.strictObject({ id, name: id });

const assignment = named.extend({ hostId: id, model: id });

export const routingRule = z.strictObject({
  id,
  revision: z.int().positive(),
  actionId: id,
  actionRevision: z.int().positive(),
  ceiling: z.enum(["notify", "investigate", "fix", "draft"]),
});

const authority = change.extend({
  sources: z.array(id),
  recipients: z.array(assignment),
  responsibility: id,
  destination: id,
  maxMinutes: z.int().positive().max(15),
  slot: id,
  rule: routingRule.nullable(),
});

export type RoutingAuthority = z.infer<typeof authority>;

export const routeState = z.enum([
  "reserving",
  "reserved",
  "submitting",
  "running",
  "unknown",
  "stopping",
  "stopped",
  "revoked",
  "returning",
  "delivered",
  "failed",
  "timeout",
  "takeover",
  "declined",
  "denied",
]);

export type RouteState = z.infer<typeof routeState>;

const result = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("follow"), actor: id, path: link }),
  z.strictObject({ kind: z.literal("hold"), reason: id }),
  z.strictObject({ kind: z.literal("resolved") }),
  z.strictObject({ kind: z.literal("observe") }),
  z.strictObject({ kind: z.literal("advise"), suggestion: id }),
  z.strictObject({
    kind: z.literal("choose"),
    recipients: z.array(assignment),
  }),
  z.strictObject({
    kind: z.literal("preview"),
    target: assignment,
    excerpt: z.string(),
    rule: authority.shape.rule,
    deadline: count,
    remaining: count,
    why: id,
    skipped: z.array(id),
    review,
  }),
  z.strictObject({
    kind: z.literal("progress"),
    operation: id,
    state: routeState,
    recipient: id,
    deadline: count,
    canStop: z.boolean(),
    charged: count.nullable(),
    next: link.nullable(),
    privateAnswer: z.string().optional(),
  }),
  z.strictObject({ kind: z.literal("authority"), proposed: authority, review }),
]);

export type RouteResult = z.infer<typeof result>;

const view = z.strictObject({
  project: id,
  expiresAt: count,
  authority,
  canEdit: z.boolean(),
  result,
  evidence: z.array(z.strictObject({ label: id, path: link })),
  question: link.nullable(),
});

export type RouteView = z.infer<typeof view>;

export const routingContract = defineRpcContract({
  luna_route: { input: z.strictObject({ scope, command }), output: view },
});

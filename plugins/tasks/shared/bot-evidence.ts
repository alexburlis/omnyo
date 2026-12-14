import { defineRpcContract, type WorkEvidenceOwner } from "@omnyo/plugin-sdk";
import { z } from "zod";

const id = z.string().min(1).max(256);

const target = z.strictObject({
  projectId: id,
  profileId: id,
  assignmentId: id,
  generation: z.int().positive(),
});

export type EvidenceTarget = z.infer<typeof target>;

export type EvidenceScope = Parameters<WorkEvidenceOwner["verify"]>[0];

const base = z.object({
  title: z.string(),
  observedAt: z.int(),
  changedAt: z.int(),
});

const pull = base.extend({ repo: id, number: z.int().positive(), head: id });

const fact = z.discriminatedUnion("kind", [
  pull.extend({ kind: z.literal("request"), reviewer: id }),
  pull.extend({ kind: z.literal("unreviewed") }),
  pull.extend({ kind: z.literal("deployment"), environment: id }),
  base.extend({
    kind: z.literal("stale"),
    taskId: id,
    taskKey: id,
    status: id,
  }),
]);

const slice = z.strictObject({
  reference: z.string().length(64),
  expiresAt: z.int(),
  facts: z.array(fact),
  destinations: z.array(z.object({ id, name: z.string() })),
  problems: z.array(z.enum(["reviews", "deployments", "links"])),
});

export type WorkSlice = z.infer<typeof slice>;

export type WorkProof = Pick<WorkSlice, "reference" | "expiresAt">;

export const botEvidenceContract = defineRpcContract({
  botEvidenceSlice: { input: target, output: slice },
});

import { z } from "zod";
import { permissionModeSchema } from "./shared-types.js";

const id = z.string().trim().min(1).max(512);

const count = z.int().nonnegative();

export const botIntentSchema = z.strictObject({
  storeId: id,
  operationKey: id,
  workspaceId: id,
  botId: id,
  projectId: id,
  assignmentId: id,
  generation: count,
  assignmentRevision: count,
  roleRevision: count,
  policyRevision: count,
  executionRevision: count,
  audience: id,
  destination: id,
  contextDigest: id,
  executionConfinement: z
    .strictObject({
      kind: z.enum(["read-only", "approved-edit"]),
      operationId: id,
      intentDigest: z.string().regex(/^[a-f0-9]{64}$/),
      head: z.string().regex(/^[a-f0-9]{40}$/),
      wallMs: z.int().positive().max(600000),
    })
    .optional(),
  operationDigest: id,
  purpose: z.enum(["private-ask", "source-read", "upkeep", "team-ask"]),
  kind: z.enum(["turn", "child", "check", "source", "text"]),
  mode: z.enum(["interactive", "unattended"]),
  rule: z.strictObject({ id, revision: count }).nullable(),
  parentId: id.nullable(),
  rootId: id.nullable(),
  attemptId: id,
  grants: z
    .array(
      z.strictObject({
        issuer: id,
        artifact: id,
        grantId: id,
        revision: count,
        connectionRevision: id,
        operation: id,
        resourceId: id,
        accountId: id,
        organizationId: id,
      }),
    )
    .min(1),
  route: z.strictObject({
    hostId: id,
    hostIdentity: id,
    environment: id,
    providerId: id,
    launcherRevision: id,
    profileId: id.nullable(),
    accountId: id,
    accountRevision: count,
    allowanceId: id,
    routeId: id,
    model: id,
    reasoningLevel: id,
    permissionMode: permissionModeSchema,
    tools: z.array(id),
    roots: z.array(id),
    destinations: z.array(id),
    credentialRefs: z.array(id),
  }),
});

export type BotIntent = z.infer<typeof botIntentSchema>;

export interface BotHostCommand {
  id: string;
  intent: BotIntent;
  deadline: number;
  message: {
    threadId: string;
    queuedMessageId: string;
    content: string;
  } | null;
}

export const botHostEventSchema = z.enum([
  "started",
  "answered",
  "completed",
  "failed",
  "stopped",
  "unstarted",
]);

export type BotHostEvent = z.infer<typeof botHostEventSchema>;

export type BotState =
  | { phase: "queued" }
  | { phase: "waiting"; reason: string }
  | { phase: "starting" | "running" | "stopping"; answeredAt?: number }
  | {
      phase: "terminal";
      answeredAt?: number;
      outcome: "completed" | "failed" | "stopped" | "unstarted";
    };

export interface BotReceipt {
  requestId: string;
  digest: string;
  threadId: string | null;
  queuedMessageId: string | null;
  state: BotState;
  lastContact: number | null;
}

export interface BotRunStatus {
  holdReason?: string;
  requestId: string;
  assignmentId: string;
  projectId: string;
  usage: BotUsage;
  state: BotState;
  lastContact: number | null;
  route: Pick<
    BotIntent["route"],
    | "hostId"
    | "environment"
    | "model"
    | "providerId"
    | "permissionMode"
    | "reasoningLevel"
    | "tools"
  >;
  mode: BotIntent["mode"];
}

export interface BotUsage {
  assignment: { used: number; limit: number };
  workspace: { used: number; limit: number };
  zone: string;
  resetAt: number;
  elapsedMs: number;
  reads: number;
  children: number;
  turns: number;
  upkeep: number;
  paused: boolean;
}

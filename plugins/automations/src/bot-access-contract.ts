import type { PluginRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { proposedReads } from "./bot-operations.js";

export const accessId = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) =>
      value.trim() === value &&
      !value.includes("*") &&
      !/[\u0000-\u001f]/u.test(value),
  );

const revision = z.int().positive();

const routeId = z.string().regex(/^[a-zA-Z0-9_:@-]{1,256}$/u);

const draftKey = z.strictObject({
  projectId: routeId,
  operationId: routeId,
  revision,
});

export const connectorOptions = z.strictObject({
  installationId: routeId,
  connectionId: routeId,
  credentialKey: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u),
  actors: z.array(routeId).min(1).max(64),
  events: z
    .array(z.string().regex(/^[A-Za-z0-9_:@.-]{1,256}$/u))
    .min(1)
    .max(32),
  details: z
    .partialRecord(
      z.enum([
        "objectId",
        "objectKind",
        "appId",
        "enterpriseId",
        "transport",
        "audience",
        "clientId",
        "assigneeId",
        "webhookId",
        "statusIds",
        "definition",
        "version",
      ]),
      z.string().max(8192),
    )
    .refine((details) =>
      Object.entries(details).every(
        ([key, value]) => key === "definition" || value.length <= 512,
      ),
    ),
});

export const requestedScope = z.strictObject({
  connector: connectorOptions.optional(),
  workspaceId: accessId,
  profileId: accessId,
  assignmentId: accessId,
  generation: revision,
  assignmentRevision: revision,
  audience: accessId,
  hostId: accessId,
  operation: accessId,
  resourceId: accessId,
  accountId: accessId,
  organizationId: accessId,
  purpose: z.string().trim().min(1).max(500),
  unattended: z.boolean(),
  rule: z.strictObject({ id: accessId, revision }).nullable(),
});

export const accessRequest = draftKey.extend({
  required: z.boolean(),
  scope: requestedScope,
});

export type AccessRequest = z.infer<typeof accessRequest>;

export type AccessKey = z.infer<typeof draftKey>;

const duration = z.enum(["once", "rule", "project"]);

const grant = z.strictObject({
  id: accessId,
  revision,
  duration,
  expiresAt: z.int().positive().nullable(),
  state: z.enum([
    "active",
    "reserved",
    "consumed",
    "revoked",
    "expired",
    "reconciling",
  ]),
  issuer: accessId,
  version: accessId,
  accountLabel: accessId,
  resourceLabel: accessId,
});

export type AccessGrant = z.infer<typeof grant>;

export const policyHold = z.enum([
  "assignment-changed",
  "workspace-policy",
  "host-policy",
  "action-ceiling",
  "rule-changed",
  "session-expired",
  "host-unavailable",
]);

export type PolicyHold = z.infer<typeof policyHold>;

const status = z.enum([
  ...policyHold.options,
  "unsupported",
  "catalog-offline",
  "missing",
  "disabled",
  "incompatible",
  "untrusted",
  "unavailable",
  "disconnected",
  "expired",
  "denied",
  "wrong-account",
  "wrong-resource",
  "stale",
  "review",
  "ready",
  "reserved",
]);

const connection = z.strictObject({
  accountLabel: accessId,
  resourceLabel: accessId,
  validatedAt: z.int().nonnegative(),
  validUntil: z.int().positive(),
  reviewId: accessId,
});

export const accessView = z.strictObject({
  version: z.literal(1),
  request: accessRequest,
  status,
  pluginId: accessId.nullable(),
  publisher: accessId.nullable(),
  connection: connection.nullable(),
  grant: grant.nullable(),
});

export type AccessView = z.infer<typeof accessView>;

const reviewed = draftKey.extend({ reviewId: accessId });

const allow = reviewed.extend({
  duration,
  expiresAt: z.int().positive().nullable(),
});

const revoke = draftKey.extend({ grantId: accessId, grantRevision: revision });

export type AccessApproval = z.infer<typeof allow>;

export type AccessRevoke = z.infer<typeof revoke>;

export const assignmentAccess = z.strictObject({
  requests: z.array(accessRequest),
  suggestions: proposedReads,
  rules: z.array(z.strictObject({ id: accessId, name: z.string(), revision })),
});

export type AssignmentAccess = z.infer<typeof assignmentAccess>;

export const botAccessContract = {
  bot_access_memories: {
    input: z.strictObject({ projectId: routeId, assignmentId: accessId }),
    output: z.array(z.strictObject({ id: accessId, name: accessId })),
  },
  bot_access_list: {
    input: z.strictObject({ projectId: routeId, assignmentId: accessId }),
    output: assignmentAccess,
  },
  bot_access_save: { input: accessRequest, output: draftKey },
  bot_access_review: { input: draftKey, output: accessView },
  bot_access_allow: { input: allow, output: accessView },
  bot_access_test: { input: reviewed, output: accessView },
  bot_access_revoke: {
    input: revoke,
    output: z.strictObject({ state: z.enum(["revoked", "reconciling"]) }),
  },
  bot_access_used_by: {
    input: z.strictObject({
      pluginId: accessId,
      accountId: accessId,
      organizationId: accessId,
      workspaceId: accessId,
    }),
    output: z.array(z.strictObject({ request: accessRequest, grant })),
  },
} satisfies PluginRpcContract;

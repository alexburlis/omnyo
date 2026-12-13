import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { sourceEvent } from "./bot-connector-contract.js";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u);

const hash = z.string().regex(/^[a-f0-9]{64}$/u);

const revision = z.union([id, z.iso.datetime({ offset: true })]);

const kind = z.enum(["entered", "assigned", "created", "mentioned"]);

const selector = z.union([
  z.strictObject({ connectionId: id }),
  z.strictObject({ organizationId: id, webhookId: id }),
]);

const binding = {
  connectionRevision: id,
  appUserId: id,
  projectId: id,
  assignmentId: id,
  generation: z.int().positive(),
  audience: id,
  bindingRevision: id,
};

export const linearInstallation = z.strictObject({
  ...binding,
  installationId: id,
  connectionId: id,
  organizationId: id,
  oauthClientId: id,
  credentialKey: id.max(64),
  webhookId: id.nullable(),
  poll: z.boolean(),
  teamIds: z.array(id).nonempty(),
  actorIds: z.array(id).nonempty(),
  assigneeId: id,
  triggers: z.strictObject({
    created: z.boolean(),
    assigned: z.boolean(),
    entered: z.array(id),
    mentioned: z.boolean(),
  }),
  enabledAt: z.int().nonnegative(),
  expiresAt: z.int().positive(),
});

const observation = z.strictObject({
  ...binding,
  teamId: id,
  source: sourceEvent.extend({
    connector: z.literal("linear"),
    revision,
    actorId: id,
    objectId: id,
    kind,
    reference: hash,
    eventId: hash,
    conversation: id,
  }),
});

export const linearInspection = z.union([
  z.strictObject({
    state: z.enum(["unavailable", "frozen", "history", "actor", "unchanged"]),
  }),
  z.strictObject({
    state: z.literal("verified"),
    issueId: id,
    identifier: z.string().regex(/^[A-Za-z0-9_]+-\d+$/u),
    url: z.url({ protocol: /^https$/, hostname: /^linear\.app$/ }),
    teamId: id,
    team: z.string(),
    previous: z.string().nullable(),
    current: z.string(),
    assignee: z.string(),
    actor: z.string(),
    actorId: id,
    kind,
    evidenceAt: z.iso.datetime({ offset: true }),
    revision,
    fingerprint: hash,
    objectId: id,
    untrusted: z.strictObject({
      title: z.string(),
      description: z.string().nullable(),
    }),
    comment: z.string().nullable(),
  }),
]);

export const linearSync = z.strictObject({
  state: z.enum([
    "unavailable",
    "baseline",
    "staged",
    "unchanged",
    "actor",
    "history",
    "frozen",
    "conflict",
  ]),
  count: z.int().nonnegative(),
});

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

export const linearContract = defineRpcContract({
  "botConnectors.linear.review": {
    input: z.strictObject({
      request: z.uuid(),
      workspaceId: linearValue,
      principalId: linearValue,
    }),
    output: linearReview,
  },
  "botConnectors.linear.transport": {
    input: selector,
    output: linearInstallation.nullable(),
  },
  "botConnectors.linear.stage": {
    input: observation,
    output: z.enum(["stored", "conflict", "unavailable"]),
  },
});

export type LinearInstallation = z.infer<typeof linearInstallation>;

export type LinearSelector = z.infer<typeof selector>;

export type LinearObservation = z.infer<typeof observation>;

export type VerifiedIssue = Extract<
  z.infer<typeof linearInspection>,
  { state: "verified" }
>;

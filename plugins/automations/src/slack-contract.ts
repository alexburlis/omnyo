import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  connectorId,
  type ConnectorRoute,
  type SourceEvent,
} from "./bot-connector-contract.js";
import { digest } from "./bot-connector-intake.js";

// INVARIANT: Independently shipped peers must validate both directions of the wire contract.
const key = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u);

const user = z.string().regex(/^[UW][A-Z0-9]+$/u);

const channel = z.string().regex(/^[DCG][A-Z0-9]+$/u);

const hash = z.string().regex(/^[a-f0-9]{64}$/u);

const timestamp = z.string().regex(/^\d{1,12}\.\d{1,6}$/u);

const audience = z.enum(["dm", "channel"]);

const identity = {
  installationId: connectorId,
  connectionRevision: connectorId,
  teamId: key,
  enterpriseId: key.nullable(),
  botUserId: user,
};

const installation = z.strictObject({
  ...identity,
  credentialKey: key,
  channels: z.array(
    z.strictObject({ id: channel, kind: audience, senders: z.array(user) }),
  ),
});

const transport = z.strictObject({
  appId: key,
  credentialKey: key,
  mode: z.enum(["socket", "http", "overlap"]),
  httpStatus: z.enum(["ready", "unavailable", "unverified"]),
  installations: z.array(installation),
});

export const slackBinding = transport.extend({
  installations: z.array(
    installation.extend({
      channelExpiry: z.record(channel, z.int().positive()).optional(),
      connectionId: connectorId,
      expiresAt: z.int().positive(),
    }),
  ),
});

export type SlackBinding = z.infer<typeof slackBinding>;

export function publicTransport(binding: SlackBinding) {
  return transport.parse({
    ...binding,
    installations: binding.installations.map(
      ({
        connectionId: _id,
        expiresAt: _expiry,
        channelExpiry: _channelExpiry,
        ...wire
      }) => wire,
    ),
  });
}

const origin = z.strictObject({
  ...identity,
  appId: key,
  channelId: channel,
  messageTs: timestamp,
  sourceKey: hash,
  eventId: key,
  revision: hash,
});

const request = origin.extend({
  kind: z.literal("request"),
  audience,
  rootTs: timestamp,
  senderId: user,
});

const observation = z.union([
  request,
  origin.extend({ kind: z.enum(["edited", "deleted"]) }),
]);

export type SlackRequest = z.infer<typeof request>;

type Observation = z.infer<typeof observation>;

const delivery = z.strictObject({
  sourceKey: hash,
  assignmentId: connectorId,
  generation: z.int().positive(),
  bindingRevision: connectorId,
  audienceId: connectorId,
  replyId: z.uuid(),
  attemptId: z.uuid(),
  audienceRevision: hash,
  intentDigest: hash,
  text: z
    .string()
    .min(1)
    .max(4000)
    .refine((value) => value.trim() !== "" && !value.includes("\0")),
});

export const claim = delivery.extend({
  source: request,
  conversationKey: hash,
});

export const slackContract = defineRpcContract({
  "botConnectors.slack.transport": {
    input: z.null(),
    output: transport.nullable(),
  },
  "botConnectors.slack.stage": {
    input: observation,
    output: z.enum(["stored", "conflict", "unavailable"]),
  },
  "botConnectors.slack.claim": {
    input: claim,
    output: z.strictObject({ attemptId: z.uuid(), claimed: z.boolean() }),
  },
});

export const slackStatus = z.strictObject({
  http: z.enum(["ready", "disabled", "unavailable", "unverified"]),
  lastRateLimit: z.int().positive().nullable(),
});

const refusal = {
  reason: z.enum([
    "permission",
    "membership",
    "thread",
    "message",
    "unavailable",
    "rate-limit",
  ]),
  retryAfterSeconds: z.int().positive().optional(),
};

const blocked = z.strictObject({ state: z.literal("blocked"), ...refusal });

export const slackReceipt = z.discriminatedUnion("state", [
  blocked,
  z.strictObject({ state: z.literal("known-failure"), ...refusal }),
  z.strictObject({ state: z.literal("delivered"), ts: timestamp }),
  z.strictObject({ state: z.literal("uncertain") }),
]);

export const slackInspection = z.union([
  z.strictObject({
    source: z.null(),
    conversationKey: z.null(),
    result: blocked,
  }),
  z.strictObject({
    source: request,
    conversationKey: hash,
    result: z.strictObject({
      state: z.literal("verified"),
      workspace: connectorId,
      sender: connectorId,
      bot: connectorId,
      channel: connectorId,
      visibility: z.enum(["dm", "public", "private"]),
      audienceRevision: hash,
      text: z.string().min(1),
    }),
  }),
]);

export type VerifiedSlack = Extract<
  z.infer<typeof slackInspection>,
  { source: SlackRequest }
>;

export function resolveInstallation(config: SlackBinding, item: Observation) {
  if (
    config.appId !== item.appId ||
    item.sourceKey !==
      digest([item.installationId, item.teamId, item.channelId, item.messageTs])
  )
    return null;

  const matches = config.installations.filter(
    (i) => i.installationId === item.installationId && i.teamId === item.teamId,
  );

  const target = matches[0];

  if (
    matches.length !== 1 ||
    !target ||
    target.botUserId !== item.botUserId ||
    target.enterpriseId !== item.enterpriseId ||
    target.connectionRevision !== item.connectionRevision
  )
    return null;
  const channels = target.channels.filter((c) => c.id === item.channelId);
  const authorized = channels[0];

  if (channels.length !== 1 || !authorized) return null;

  if (
    item.kind === "request" &&
    (item.senderId === item.botUserId ||
      authorized.kind !== item.audience ||
      (item.audience === "dm") !== item.channelId.startsWith("D") ||
      !authorized.senders.includes(item.senderId))
  )
    return null;

  return {
    ...target,
    expiresAt: target.channelExpiry?.[item.channelId] ?? target.expiresAt,
  };
}

export function asEvent(
  item: SlackRequest,
  target: SlackBinding["installations"][number],
): SourceEvent {
  const { eventId, ...content } = request.parse(item);

  return {
    connector: "slack",
    installationId: item.installationId,
    workspaceId: item.teamId,
    connectionId: target.connectionId,
    eventId,
    objectId: item.sourceKey,
    kind: item.audience === "dm" ? "dm" : "mention",
    revision: item.revision,
    actorId: item.senderId,
    conversation: item.channelId,
    reference: item.sourceKey,
    rootId: item.rootTs,
    digest: digest(content),
    expiresAt: target.expiresAt,
  };
}

export function slackRoute(source: SourceEvent, route: ConnectorRoute) {
  return {
    sourceKey: source.reference,
    assignmentId: route.assignmentId,
    generation: route.generation,
    bindingRevision: route.bindingRevision,
    audienceId: route.audience,
  };
}

export function conversationKey(item: SlackRequest, route: ConnectorRoute) {
  return digest([
    item.installationId,
    item.connectionRevision,
    item.enterpriseId,
    item.teamId,
    item.appId,
    item.botUserId,
    item.channelId,
    item.audience,
    item.senderId,
    item.rootTs,
    route.assignmentId,
    route.generation,
    route.audience,
    route.bindingRevision,
  ]);
}

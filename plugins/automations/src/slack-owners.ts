import type { PluginApi } from "@omnyo/plugin-sdk";
import {
  type Binding,
  type LiveConnectors,
  connectorBindingRevision,
  connectorGrantRef,
  routeFor,
} from "./connector-issuers.js";
import type { SlackOwners } from "./slack-connector.js";
import { slackBinding, type SlackBinding } from "./slack-contract.js";
import type { Destination, SourceEvent } from "./bot-connector-contract.js";

function transport(entries: Binding[]): SlackBinding | null {
  const first = entries[0]?.config;

  if (!first) return null;
  const installations: SlackBinding["installations"] = [];

  for (const { config, scope, grant } of entries) {
    if (
      config.details.appId !== first.details.appId ||
      config.credentialKey !== first.credentialKey ||
      config.details.transport !== first.details.transport ||
      !grant.expiresAt
    )
      return null;

    let installed = installations.find(
      (i) => i.teamId === scope.organizationId,
    );

    if (!installed) {
      installed = {
        installationId: config.installationId,
        connectionId: config.connectionId,
        connectionRevision: grant.connectionRevision,
        teamId: scope.organizationId,
        enterpriseId: config.details.enterpriseId ?? null,
        botUserId: scope.accountId,
        credentialKey: config.credentialKey,
        expiresAt: grant.expiresAt,
        channels: [],
        channelExpiry: {},
      };
      installations.push(installed);
    }

    if (
      installed.connectionRevision !== grant.connectionRevision ||
      installed.channels.some((c) => c.id === scope.resourceId)
    )
      return null;
    installed.channels.push({
      id: scope.resourceId,
      kind: scope.resourceId.startsWith("D") ? "dm" : "channel",
      senders: [...config.actors],
    });
    installed.expiresAt = Math.max(installed.expiresAt, grant.expiresAt);
    installed.channelExpiry![scope.resourceId] = grant.expiresAt;
  }

  return (
    slackBinding.safeParse({
      appId: first.details.appId,
      credentialKey: first.credentialKey,
      mode: first.details.transport,
      httpStatus: "unverified",
      installations,
    }).data ?? null
  );
}

function reply(
  bindings: Binding[],
  b: Binding,
  e: SourceEvent,
): Destination | null {
  if (!e.rootId) return null;
  const { scope } = b;

  const matches = bindings.filter(
    (row) =>
      row.grant.connectionRevision === b.grant.connectionRevision &&
      row.scope.resourceId === scope.resourceId &&
      row.scope.workspaceId === scope.workspaceId &&
      row.scope.assignmentId === scope.assignmentId &&
      row.scope.principalId === scope.principalId &&
      row.scope.rule?.id === scope.rule?.id &&
      row.scope.rule?.revision === scope.rule?.revision &&
      row.config.actors.includes(e.actorId) &&
      row.config.events.includes(e.kind),
  );

  const target = matches[0];

  if (!target || matches.length !== 1) return null;

  return {
    accountId: scope.accountId,
    organizationId: scope.organizationId,
    workspaceId: e.workspaceId,
    sender: scope.accountId,
    recipient: e.conversation,
    visibility: e.kind === "dm" ? "direct" : "channel",
    audience: e.kind === "dm" ? e.actorId : e.conversation,
    conversation: e.conversation,
    thread: e.rootId,
    revision: connectorBindingRevision(target),
    grant: connectorGrantRef(target),
  };
}

export function slackOwners(
  directory: NonNullable<PluginApi["experimental_botSources"]>,
  live: LiveConnectors,
): Omit<SlackOwners, "access"> {
  live.bind("slack");
  live.register("slack", (b, e) => {
    const { grant, config, scope } = b;

    if (
      e.workspaceId !== scope.organizationId ||
      e.conversation !== scope.resourceId ||
      !grant.expiresAt ||
      e.expiresAt !== grant.expiresAt ||
      !e.rootId ||
      e.actorId === scope.accountId
    )
      return null;

    return {
      status: "ready",
      validUntil: grant.expiresAt,
      route: routeFor(b, e.actorId),
      installationId: config.installationId,
      connectionId: config.connectionId,
      workspaceId: scope.organizationId,
      actors: config.actors,
      kinds: config.events,
      conversation: e.conversation,
      objectRevision: e.revision,
      execution: "read-only",
      destination: reply(live.list("slack.replies.send"), b, e),
    };
  });

  return {
    directory,
    transport: () => transport(live.list("slack.events.receive")),
    reserveSlackRequest(input) {
      live.reserve(input, input.text);
    },
    draftText: "Thanks for your message.",
  };
}

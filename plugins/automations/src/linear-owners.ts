import type { PluginApi } from "@omnyo/plugin-sdk";
import {
  type Binding,
  type LiveConnectors,
  connectorBindingRevision,
  routeFor,
} from "./connector-issuers.js";
import type { LinearOwners } from "./linear-connector.js";
import { linearInstallation } from "./linear-contract.js";

function installation(binding: Binding) {
  const { config, scope, grant } = binding;
  const { details, events } = config;

  return linearInstallation.safeParse({
    connectionRevision: grant.connectionRevision,
    appUserId: scope.accountId,
    projectId: scope.projectId,
    assignmentId: scope.assignmentId,
    generation: scope.generation,
    audience: scope.audience,
    bindingRevision: connectorBindingRevision(binding),
    installationId: config.installationId,
    connectionId: config.connectionId,
    organizationId: scope.organizationId,
    oauthClientId: details.clientId,
    credentialKey: config.credentialKey,
    webhookId: details.webhookId ?? null,
    poll: details.transport === "poll" || details.transport === "both",
    teamIds: [scope.resourceId],
    actorIds: config.actors,
    assigneeId: details.assigneeId,
    triggers: {
      created: events.includes("created"),
      assigned: events.includes("assigned"),
      mentioned: events.includes("mentioned"),
      entered: events.includes("entered")
        ? details.statusIds?.split(/[\s,]+/u)
        : [],
    },
    enabledAt: binding.since,
    expiresAt: grant.expiresAt,
  }).data;
}

export function linearOwners(
  directory: NonNullable<PluginApi["experimental_botSources"]>,
  live: LiveConnectors,
): Omit<LinearOwners, "access"> {
  live.bind("linear");
  live.register("linear", (b, e) => {
    const c = installation(b);

    if (
      !c ||
      e.workspaceId !== c.organizationId ||
      e.expiresAt !== c.expiresAt ||
      e.actorId === c.appUserId
    )
      return null;

    return {
      status: "ready",
      validUntil: c.expiresAt,
      route: routeFor(b, e.actorId),
      installationId: c.installationId,
      connectionId: c.connectionId,
      workspaceId: c.organizationId,
      conversation: e.conversation,
      objectRevision: e.revision,
      actors: c.actorIds,
      kinds: b.config.events,
      execution: "read-only",
      destination: null,
    };
  });

  return {
    directory,
    installations: () =>
      live.list("linear.events.receive").flatMap((entry) => {
        const c = installation(entry);

        return c ? [c] : [];
      }),
    reserveLinearRequest(input) {
      const { issue } = input;

      const change = issue.previous
        ? [issue.previous, issue.current].join(" → ")
        : issue.current;

      live.reserve(
        input,
        [
          issue.identifier + " · " + issue.team + " · " + change,
          issue.actor + " · " + issue.evidenceAt + " · " + issue.assignee,
          issue.url,
        ].join("\n"),
      );
    },
  };
}

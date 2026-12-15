import { createHash } from "node:crypto";
import type {
  PluginApi,
  ExperimentalPluginRpcHandlerContext as Context,
} from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import type {
  ConnectorRoute,
  SourceEvent,
  Attempt,
  Destination,
  ReplyCommand,
} from "./bot-connector-contract.js";
import type { ConnectorBoundary, DeliveryEvidence } from "./bot-connectors.js";
import type {
  ResolvedRoute,
  StoredConnectorGrant,
} from "./bot-connector-access.js";
import { connectorIds } from "./bot-connector-contract.js";
import {
  createBotConnectors,
  registerBotConnectors,
} from "./bot-connectors.js";
import { connectorMigration } from "./bot-connector-intake.js";

export { createFakePluginHost } from "@omnyo/plugin-sdk/testing";

export function connectorFixture() {
  let time = 100;
  const calls: Attempt[] = [];
  const starts: string[] = [];
  const stops: string[] = [];

  const context: Context = {
    experimental_caller: { kind: "client" },
    callerSurface: "app",
    experimental_signal: new AbortController().signal,
    experimental_callerUser: { userId: "owner", role: "owner" },
    experimental_humanActionContext: {
      sessionId: "session",
      ownerKey: "workspace",
      ownerInteractive: true,
      ownerAdminInteractive: false,
      expiresAt: 2000,
    },
  };

  const event: SourceEvent = {
    connector: "slack",
    workspaceId: "team",
    installationId: "install",
    connectionId: "connection",
    eventId: "delivery",
    kind: "mention",
    objectId: "message",
    revision: "r1",
    actorId: "mia",
    conversation: "releases",
    reference: "private-ref",
    digest: createHash("sha256").update("ask").digest("hex"),
    expiresAt: 900,
  };

  const route: ConnectorRoute = {
    workspaceId: "workspace",
    profileId: "reviewer",
    assignmentId: "assignment",
    assignmentRevision: 1,
    generation: 1,
    projectId: "web",
    principalId: "owner",
    roleRevision: 1,
    accountId: "account",
    organizationId: "acme",
    actorId: "mia",
    audience: "private",
    connectionRevision: "c1",
    bindingRevision: "b1",
    rule: { id: "rule", revision: 1 },
    intake: {
      id: "read",
      revision: 1,
      operation: "slack.events.receive",
      resourceId: "releases",
      expiresAt: 800,
      artifact: "artifact",
      contract: "scoped-read-v1",
      version: "1.0.0",
    },
  };

  const target: Destination = {
    workspaceId: "team",
    accountId: "account",
    organizationId: "acme",
    sender: "Reviewer",
    recipient: "#releases",
    visibility: "channel",
    audience: "Everyone in #releases",
    conversation: "releases",
    thread: "root",
    revision: "1",
    grant: {
      ...route.intake,
      id: "send",
      operation: "slack.replies.send",
      expiresAt: 700,
    },
  };

  const current: ResolvedRoute = {
    route,
    installationId: "install",
    connectionId: "connection",
    workspaceId: "team",
    actors: ["mia"],
    kinds: ["mention"],
    conversation: "releases",
    objectRevision: "r1",
    status: "ready",
    validUntil: 1000,
    execution: "read-only",
    destination: target,
  };

  const revoked = new Set<string>();
  const routes = [current];
  const outcomes: DeliveryEvidence[] = [];

  const evidence = (
    index: number,
    outcome: "known-failure" | "delivered",
  ): DeliveryEvidence => ({
    key: calls[index]!.key,
    receipt: "receipt-" + index,
    outcome,
  });

  const access: ConnectorBoundary = {
    verifiedInstallation(source) {
      return source.installationId === "install" &&
        source.workspaceId === "team" &&
        current.status === "ready"
        ? { selection: "unique", routes: routes.map((r) => r.route) }
        : null;
    },
    resolve: (_, reviewed) =>
      routes.filter((r) => r.route.assignmentId === reviewed.assignmentId),
    liveGrant(id): StoredConnectorGrant | undefined {
      for (const r of routes) {
        const { route, destination } = r;

        const grant =
          id === route.intake.id ? route.intake : destination?.grant;

        if (!grant || grant.id !== id) continue;

        return {
          ...grant,
          state: revoked.has(id) ? "revoked" : "active",
          duration: "rule",
          principal: route.principalId,
          issuer: connectorIds[event.connector],
          connectionRevision: route.connectionRevision,
          request: {
            projectId: route.projectId,
            scope: {
              ...route,
              operation: grant.operation,
              resourceId: grant.resourceId,
            },
          },
        };
      }

      return undefined;
    },
    canRead: (reviewed) =>
      routes.some(
        (r) =>
          r.route.assignmentId === reviewed.assignmentId &&
          r.route.generation === reviewed.generation &&
          r.route.actorId === reviewed.actorId &&
          r.route.audience === reviewed.audience,
      ),
    reserveRequest({ requestId }) {
      starts.push(requestId);
    },
    stopRequest(id) {
      stops.push(id);
    },
    async send(attempt, authorize) {
      authorize();
      calls.push(attempt);
      const result = outcomes.shift();

      if (!result) throw new Error("private provider error");

      return result;
    },
    async reconcile() {
      return outcomes.shift() ?? { outcome: "unknown" };
    },
  };

  const host = { ready: true };

  function open(db: Db, live = () => host.ready) {
    return withClient(createBotConnectors(db, access, live, () => time));
  }

  function withClient(service: ReturnType<typeof createBotConnectors>) {
    function seed() {
      service.stage(event);
      const request = service.pending()[0]!;
      service.dispatch(request);

      return service.draft(request, "Check failed.\nNo changes.");
    }

    const read = (replyId: string) =>
      service.handlers.bot_reply_read({ replyId }, context);

    const change = (input: ReplyCommand) =>
      service.handlers.bot_reply_change(input, context);

    return { ...service, seed, read, change };
  }

  function attach(api: PluginApi) {
    const database = api.storage.database();
    api.storage.migrate(database, [connectorMigration]);

    return withClient(registerBotConnectors(api, database, access, () => time));
  }

  return {
    attach,
    access,
    calls,
    starts,
    stops,
    context,
    outcomes,
    host,
    event,
    route,
    current,
    revoked,
    target,
    routes,
    open,
    evidence,
    advance: (to: number) => {
      time = to;
    },
    connectorMigration,
  };
}

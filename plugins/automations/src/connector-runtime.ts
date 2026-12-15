import type { PluginApi } from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import type { ConnectorIntake } from "./bot-connector-intake.js";
import {
  registerBotConnectors,
  type ConnectorBoundary,
} from "./bot-connectors.js";
import {
  registerSlackConnectors,
  type SlackOwners,
} from "./slack-connector.js";
import {
  registerLinearConnector,
  type LinearOwners,
} from "./linear-connector.js";
import { registerBotWebhooks, type WebhookAuthority } from "./bot-webhooks.js";

export interface ConnectorOwners {
  access: ConnectorBoundary;
  attach?(runtime: ReturnType<typeof registerConnectorRuntime>): () => void;
  slack?: Omit<SlackOwners, "access">;
  linear?: Omit<LinearOwners, "access">;
  webhooks?: Pick<
    WebhookAuthority,
    "reviewed" | "canInspect" | "reserveAction" | "credentialSlot"
  >;
}

/** One outbox and one durable request list. Resume each row through its issuer. */
export function registerConnectorRuntime(
  api: PluginApi,
  db: Db,
  owners: ConnectorOwners,
  now = Date.now,
) {
  const { access, webhooks, linear, slack } = owners;
  let closed = false;
  api.onDispose(() => {
    closed = true;
  });

  const common = {
    resolve: (...args: Parameters<ConnectorIntake["resolve"]>) =>
      access.resolve(...args),
    liveGrant: (id: string) => access.liveGrant(id),
    stopRequest: (id: string) => access.stopRequest(id),
  };

  const boundary: ConnectorBoundary = {
    ...access,
    ...common,
    canRead: (...args) => access.canRead(...args),
    verifiedInstallation(source) {
      if (source.connector === "github" && source.kind !== "check") return null;

      return access.verifiedInstallation(source);
    },
    reserveRequest(input) {
      if (
        input.source.connector !== "github" &&
        input.source.connector !== "slack"
      )
        throw new Error("Connector inspection required.");
      access.reserveRequest(input);
    },
  };

  const replies = slack
    ? registerSlackConnectors(api, db, { ...slack, access: boundary }, now)
    : registerBotConnectors(api, db, boundary, now);

  const issues = linear
    ? registerLinearConnector(api, db, { ...linear, access }, now)
    : null;

  const hooks = webhooks
    ? registerBotWebhooks(
        api,
        db,
        {
          ...common,
          ...(webhooks.credentialSlot
            ? { credentialSlot: webhooks.credentialSlot }
            : {}),
          reviewed: (id) => webhooks.reviewed(id),
          canInspect: (...args) => webhooks.canInspect(...args),
          reserveAction: (...args) => webhooks.reserveAction(...args),
        },
        now,
        true,
      )
    : null;

  async function dispatch(requestId: string) {
    if (closed || !db.open || !api.experimental_connectorReady?.())
      return "held";

    const { source } = replies.request(requestId);

    switch (source.connector) {
      case "linear":
        return issues ? issues.dispatch(requestId) : "held";
      case "webhook":
        return hooks ? hooks.dispatch(requestId) : "held";
      case "slack":
        return replies.dispatch(requestId);
      case "github":
        return source.kind === "check" ? replies.dispatch(requestId) : "held";
    }
  }

  return {
    dispatch,
    stage: replies.stage,
    pending: replies.pending,
    draft: replies.draft,
    withdraw: replies.withdraw,
    settle: replies.settle,
    handlers: replies.handlers,
    issues,
    hooks,
  };
}

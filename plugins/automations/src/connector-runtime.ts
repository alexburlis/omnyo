import type { PluginApi } from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import {
  registerBotConnectors,
  type ConnectorBoundary,
} from "./bot-connectors.js";

import { registerBotWebhooks, type WebhookAuthority } from "./bot-webhooks.js";

export interface ConnectorOwners {
  access: ConnectorBoundary;
  attach?(runtime: ReturnType<typeof registerConnectorRuntime>): () => void;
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
  const { access, webhooks } = owners;
  let closed = false;
  api.onDispose(() => {
    closed = true;
  });
  const replies = registerBotConnectors(api, db, access, now);

  const hooks = webhooks
    ? registerBotWebhooks(
        api,
        db,
        {
          resolve: (...args) => access.resolve(...args),
          liveGrant: (id) => access.liveGrant(id),
          stopRequest: (id) => access.stopRequest(id),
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

    if (source.connector === "webhook")
      return hooks ? hooks.dispatch(requestId) : "held";

    return replies.dispatch(requestId);
  }

  return {
    dispatch,
    hooks,
    stage: replies.stage,
    pending: replies.pending,
    draft: replies.draft,
    withdraw: replies.withdraw,
    settle: replies.settle,
    handlers: replies.handlers,
  };
}

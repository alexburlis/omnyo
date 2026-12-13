import type { PluginApi } from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import {
  registerBotConnectors,
  type ConnectorBoundary,
} from "./bot-connectors.js";

import {
  registerLinearConnector,
  type LinearOwners,
} from "./linear-connector.js";

export interface ConnectorOwners {
  access: ConnectorBoundary;
  attach?(runtime: ReturnType<typeof registerConnectorRuntime>): () => void;
  linear?: Omit<LinearOwners, "access">;
}

/** One outbox and one durable request list. Resume each row through its issuer. */
export function registerConnectorRuntime(
  api: PluginApi,
  db: Db,
  owners: ConnectorOwners,
  now = Date.now,
) {
  const { access, linear } = owners;
  let closed = false;
  api.onDispose(() => {
    closed = true;
  });
  const replies = registerBotConnectors(api, db, access, now);

  const issues = linear
    ? registerLinearConnector(api, db, { ...linear, access }, now)
    : null;

  async function dispatch(requestId: string) {
    if (closed || !db.open || !api.experimental_connectorReady?.())
      return "held";
    const { source } = replies.request(requestId);

    if (source.connector === "linear")
      return issues ? issues.dispatch(requestId) : "held";

    return replies.dispatch(requestId);
  }

  return {
    dispatch,
    issues,
    stage: replies.stage,
    pending: replies.pending,
    draft: replies.draft,
    withdraw: replies.withdraw,
    settle: replies.settle,
    handlers: replies.handlers,
  };
}

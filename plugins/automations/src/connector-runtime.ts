import type { PluginApi } from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import {
  registerBotConnectors,
  type ConnectorBoundary,
} from "./bot-connectors.js";

import {
  registerSlackConnectors,
  type SlackOwners,
} from "./slack-connector.js";

export interface ConnectorOwners {
  access: ConnectorBoundary;
  attach?(runtime: ReturnType<typeof registerConnectorRuntime>): () => void;
  slack?: Omit<SlackOwners, "access">;
}

/** One outbox and one durable request list. Resume each row through its issuer. */
export function registerConnectorRuntime(
  api: PluginApi,
  db: Db,
  owners: ConnectorOwners,
  now = Date.now,
) {
  const replies = owners.slack
    ? registerSlackConnectors(
        api,
        db,
        { ...owners.slack, access: owners.access },
        now,
      )
    : registerBotConnectors(api, db, owners.access, now);

  return {
    dispatch: replies.dispatch,
    stage: replies.stage,
    pending: replies.pending,
    draft: replies.draft,
    withdraw: replies.withdraw,
    settle: replies.settle,
    handlers: replies.handlers,
  };
}

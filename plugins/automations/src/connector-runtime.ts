import type { PluginApi } from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import {
  registerBotConnectors,
  type ConnectorBoundary,
} from "./bot-connectors.js";

export interface ConnectorOwners {
  access: ConnectorBoundary;
  attach?(runtime: ReturnType<typeof registerConnectorRuntime>): () => void;
}

/** One outbox and one durable request list. Resume each row through its issuer. */
export function registerConnectorRuntime(
  api: PluginApi,
  db: Db,
  owners: ConnectorOwners,
  now = Date.now,
) {
  const { access } = owners;

  const replies = registerBotConnectors(
    api,
    db,
    {
      ...access,
      resolve(source, route) {
        return source.connector === "github" && source.kind !== "check"
          ? []
          : access.resolve(source, route);
      },
      verifiedInstallation(source) {
        return source.connector === "github" && source.kind !== "check"
          ? null
          : access.verifiedInstallation(source);
      },
    },
    now,
  );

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

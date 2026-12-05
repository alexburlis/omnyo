import type { RelayConfig } from "../config.js";
import type { TunnelRegistry } from "../contracts.js";
import type { RelayDatabase } from "../db.js";
import {
  type AccountRevocation,
  type Deps,
  resolveServerUrlTemplate,
} from "./api.js";

export const OWNER_REVOKED_CLOSE_REASON = "revoked by owner";

export type AccountTunnels = Pick<TunnelRegistry, "has" | "close">;

export interface AccountRevocations {
  record(revocation: AccountRevocation): void | Promise<void>;
}

export function serverUrlTemplateFor(
  config: Pick<RelayConfig, "appUrl" | "baseDomain">,
): string {
  const appUrl = new URL(config.appUrl);
  const port = appUrl.port === "" ? "" : `:${appUrl.port}`;

  return resolveServerUrlTemplate(
    `${appUrl.protocol}//{label}.${config.baseDomain}${port}`,
    config.baseDomain,
  );
}

export function accountDepsFrom(input: {
  config: Pick<RelayConfig, "appUrl" | "baseDomain"> &
    Partial<Pick<RelayConfig, "github">> & {
      allowedEmails?: readonly string[];
    };
  database: Pick<RelayDatabase, "db">;
  tunnels: AccountTunnels;
  revocations: AccountRevocations;
}): Deps {
  const { tunnels, config } = input;

  const allowedGitHubUserIds =
    config.github === undefined
      ? undefined
      : config.github.openSignUp === true ||
          config.github.allowedUserIds === undefined
        ? null
        : new Set(config.github.allowedUserIds);

  return {
    db: input.database.db,
    appUrl: config.appUrl,
    serverUrlTemplate: serverUrlTemplateFor(config),
    allowedGitHubUserIds,
    ...(config.allowedEmails === undefined
      ? {}
      : {
          allowedEmails: new Set(
            config.allowedEmails.map((email) => email.trim().toLowerCase()),
          ),
        }),
    closeTunnel: async (routingKey) => {
      tunnels.close(routingKey, OWNER_REVOKED_CLOSE_REASON);
    },
    recordRevocation: (revocation) => input.revocations.record(revocation),
    tunnelConnected: async (routingKey) => tunnels.has(routingKey),
  };
}

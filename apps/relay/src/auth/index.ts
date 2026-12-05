import type { RelayConfig } from "../config.js";
import type { RelayDatabase } from "../db.js";
import { createRelayBetterAuth, type RelayBetterAuth } from "./better-auth.js";
import { createAuthService, type RelayAuthService } from "./auth-service.js";
import { deriveRelayKeys, type RelayKeys } from "./keys.js";
import { isReservedTestDomain } from "../config.js";
import {
  createLocalEmailSender,
  createMailwerkEmailSender,
  type RelayEmailSender,
} from "./mailwerk.js";
import {
  parseRelayAuthEnvironment,
  type RelayAuthEnvironment,
} from "./environment.js";
import { createOtpRateLimiter } from "./verified-email.js";

export type RelayAuthConfig = Pick<
  RelayConfig,
  "appUrl" | "betterAuthSecret" | "github"
> &
  RelayAuthEnvironment;

export interface RelayAuth {
  keys: RelayKeys;
  betterAuth: RelayBetterAuth;
  service: RelayAuthService;
}

export function createRelayAuth(
  baseConfig: RelayAuthConfig,
  database: Pick<RelayDatabase, "db">,
  adapters: { emailSender?: RelayEmailSender } = {},
): RelayAuth {
  const config = {
    ...parseRelayAuthEnvironment(process.env, baseConfig.appUrl),
    ...baseConfig,
  };

  const keys = deriveRelayKeys(config.betterAuthSecret);

  if (
    config.emailProvider?.kind === "local" &&
    !isReservedTestDomain(new URL(config.appUrl).hostname)
  )
    throw new Error("Local email delivery requires a reserved test host");

  const emailSender =
    adapters.emailSender ??
    (config.emailProvider?.kind === "mailwerk"
      ? createMailwerkEmailSender({
          db: database.db,
          config: config.emailProvider,
        })
      : config.emailProvider?.kind === "local"
        ? createLocalEmailSender()
        : undefined);

  const otpRateLimit = createOtpRateLimiter();

  const auth = createRelayBetterAuth({
    appUrl: config.appUrl,
    secret: keys.betterAuthSecret,
    github: config.github,
    db: database.db,
    ...(config.google === undefined ? {} : { google: config.google }),
    ...(config.allowedEmails === undefined
      ? {}
      : { allowedEmails: config.allowedEmails }),
    ...(emailSender === undefined ? {} : { emailSender }),
  });

  return {
    keys,
    betterAuth: auth,
    service: {
      googleEnabled: config.google !== undefined,
      ...(config.allowedEmails ? { allowedEmails: config.allowedEmails } : {}),
      ...createAuthService({
        auth,
        db: database.db,
        appUrl: config.appUrl,
        secret: keys.betterAuthSecret,
        otpRateLimit,
        ...(emailSender === undefined ? {} : { emailSender }),
      }),
    },
  };
}

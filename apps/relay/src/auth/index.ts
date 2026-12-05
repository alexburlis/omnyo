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
import { createOtpRateLimiter } from "./verified-email.js";

export type RelayAuthConfig = Pick<
  RelayConfig,
  | "appUrl"
  | "betterAuthSecret"
  | "github"
  | "emailProvider"
  | "google"
  | "allowedEmails"
>;

export interface RelayAuth {
  keys: RelayKeys;
  betterAuth: RelayBetterAuth;
  service: RelayAuthService;
}

export function createRelayAuth(
  config: RelayAuthConfig,
  database: Pick<RelayDatabase, "db">,
  adapters: { emailSender?: RelayEmailSender } = {},
): RelayAuth {
  const keys = deriveRelayKeys(config.betterAuthSecret);

  const local = isReservedTestDomain(new URL(config.appUrl).hostname);

  if (config.emailProvider?.kind === "local" && !local)
    throw new Error("Local email delivery requires a reserved test host");

  const emailSender =
    adapters.emailSender ??
    (config.emailProvider?.kind === "mailwerk"
      ? createMailwerkEmailSender({
          db: database.db,
          config: config.emailProvider,
        })
      : local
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

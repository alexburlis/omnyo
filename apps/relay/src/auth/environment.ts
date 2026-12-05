import { isReservedTestDomain } from "../config.js";
import type { RelayEmailProviderConfig } from "./mailwerk.js";
import { normalizeVerifiedEmail } from "./verified-email.js";

export interface RelayAuthEnvironment {
  allowedEmails?: readonly string[];
  google?: { clientId: string; clientSecret: string };
  emailProvider?: RelayEmailProviderConfig;
}

export function parseRelayAuthEnvironment(
  env: Readonly<Record<string, string | undefined>>,
  appUrl: string,
): RelayAuthEnvironment {
  function setting(name: string): string | undefined {
    const value = env[name]?.trim();

    if (value?.startsWith("op://")) throw new Error(`${name} is unresolved`);

    return value || undefined;
  }

  const result: RelayAuthEnvironment = {};
  const emails = setting("RELAY_ALLOWED_EMAILS");

  if (emails !== undefined) {
    const normalized = emails.split(",").map(normalizeVerifiedEmail);

    if (!normalized.every((address) => address !== null)) {
      throw new Error(
        "RELAY_ALLOWED_EMAILS requires real email addresses separated by commas",
      );
    }

    result.allowedEmails = [...new Set(normalized)];
  }

  const clientId = setting("GOOGLE_CLIENT_ID");
  const clientSecret = setting("GOOGLE_CLIENT_SECRET");

  if (clientId || clientSecret) {
    if (!clientId || !clientSecret)
      throw new Error(
        "Google sign-in requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET",
      );
    result.google = { clientId, clientSecret };
  }

  const url = setting("MAILWERK_URL");
  const apiKey = setting("MAILWERK_API_KEY");
  const projectSlug = setting("MAILWERK_PROJECT_SLUG");

  if (url || apiKey || projectSlug) {
    if (!url || !apiKey)
      throw new Error(
        "Email delivery requires MAILWERK_URL and MAILWERK_API_KEY",
      );
    const base = URL.parse(url);

    if (
      !base ||
      base.protocol !== "https:" ||
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      base.pathname !== "/"
    )
      throw new Error("MAILWERK_URL requires an HTTPS origin");
    result.emailProvider = {
      kind: "mailwerk",
      url: base.origin,
      apiKey,
      projectSlug: projectSlug ?? "omnyo",
    };
  } else if (isReservedTestDomain(new URL(appUrl).hostname)) {
    result.emailProvider = { kind: "local" };
  }

  return result;
}

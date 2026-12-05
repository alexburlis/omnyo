import { randomBytes } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { parseRelayAuthEnvironment } from "../auth/environment.js";
import { createLocalEmailSender } from "../auth/mailwerk.js";
import { createRelayAuth } from "../auth/index.js";
import { parseRelayConfig } from "../config.js";
import { CLIENT_IP_HEADER } from "../contracts.js";
import { openRelayDatabase } from "../db.js";
import { sourceMigrationDirectories } from "../migrations.js";
import { createRelayRateLimiters } from "../rate-limit.js";
import { createAccountApp } from "./routes.js";

const origin = "https://relay.example";

const opened: ReturnType<typeof openRelayDatabase>[] = [];

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

it("loads a private Mailwerk transport and normalizes the creator email list", () => {
  const apiKey = randomBytes(32).toString("hex");

  const mail = {
    MAILWERK_URL: "https://mail.example",
    MAILWERK_API_KEY: apiKey,
  };

  expect(
    parseRelayAuthEnvironment({
      ...mail,
      RELAY_ALLOWED_EMAILS: " First@example.com,first@example.com ",
    }),
  ).toEqual({
    allowedEmails: ["first@example.com"],
    emailProvider: {
      kind: "mailwerk",
      url: "https://mail.example",
      apiKey,
      projectSlug: "omnyo",
    },
  });
  expect(() =>
    parseRelayAuthEnvironment({ MAILWERK_URL: mail.MAILWERK_URL }),
  ).toThrow("MAILWERK_API_KEY");
  expect(() => parseRelayAuthEnvironment({ GOOGLE_CLIENT_ID: "test" })).toThrow(
    "GOOGLE_CLIENT_SECRET",
  );
  expect(() =>
    parseRelayAuthEnvironment({ RELAY_ALLOWED_EMAILS: "incomplete" }),
  ).toThrow("RELAY_ALLOWED_EMAILS");
});

it("returns an OTP browser session to the requested page and offers Google when configured", async () => {
  const config = parseRelayConfig({
    BASE_DOMAIN: "relay.example",
    APP_URL: origin,
    RELAY_ALLOWED_EMAILS: "teammate@example.com",
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    GITHUB_CLIENT_ID: "test",
    GITHUB_CLIENT_SECRET: randomBytes(16).toString("hex"),
    GOOGLE_CLIENT_ID: "test",
    GOOGLE_CLIENT_SECRET: randomBytes(16).toString("hex"),
    DATABASE_PATH: ":memory:",
    PORT: "0",
    HEALTH_PORT: "0",
    RELAY_CLIENT_IP_SOURCE: "xff-rightmost",
  });

  const database = openRelayDatabase(
    ":memory:",
    sourceMigrationDirectories(),
    Date.now,
  );

  opened.push(database);
  const sender = createLocalEmailSender();

  const auth = createRelayAuth(config, database, {
    emailSender: sender,
  }).service;

  const app = createAccountApp({
    config,
    database,
    tunnels: { has: () => false, close: () => {} },
    revocations: { record() {} },
    rateLimits: createRelayRateLimiters(Date.now),
    auth,
    log: { info() {}, warn() {}, error() {} },
    now: Date.now,
  });

  const headers = { origin, [CLIENT_IP_HEADER]: "127.0.0.1" };
  const next = "/dashboard";
  const email = "teammate@example.com";
  const page = await app.request(origin + "/sign-in", { headers });
  const body = await page.text();
  expect(body).toContain("Continue with Google");
  expect(body).toContain("Email me a code");

  const start = await app.request(origin + "/sign-in", {
    method: "POST",
    headers,
    body: new URLSearchParams({ method: "email", next, email }),
  });

  expect(start.status).toBe(200);
  expect(await start.text()).toContain('autocomplete="one-time-code"');
  const message = sender.messages[0];

  if (!message || !("code" in message))
    throw new Error("Expected a sign-in code");

  const verify = await app.request(origin + "/sign-in", {
    method: "POST",
    headers,
    body: new URLSearchParams({
      method: "verify",
      next,
      email,
      otp: message.code,
    }),
  });

  expect(verify.status).toBe(303);
  expect(verify.headers.get("location")).toBe(next);
  expect(
    verify.headers.getSetCookie().some((cookie) => cookie.includes("HttpOnly")),
  ).toBe(true);

  const cookie = verify.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");

  const claimed = await app.request(origin + "/dashboard/claim-handle", {
    method: "POST",
    headers: { ...headers, cookie },
    body: new URLSearchParams({ handle: "email-teammate" }),
  });

  expect(claimed.headers.get("location")).toBe(
    "/dashboard?notice=server-claimed",
  );
});

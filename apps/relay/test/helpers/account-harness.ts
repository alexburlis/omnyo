import { randomBytes } from "node:crypto";
import { vi } from "vitest";
import { user } from "../../src/connect-db/index.js";
import type { AccountRevocation, Deps } from "../../src/account/api.js";
import { createAccountApp } from "../../src/account/routes.js";
import type { RelayAuthService } from "../../src/auth/auth-service.js";
import { createRelayAuth } from "../../src/auth/index.js";
import { parseRelayConfig, type RelayConfig } from "../../src/config.js";
import {
  CLIENT_IP_HEADER,
  type LogFieldValue,
  type RelayLogger,
} from "../../src/contracts.js";
import {
  openRelayDatabase,
  type RelayDatabase,
  type RelayDb,
} from "../../src/db.js";
import { sourceMigrationDirectories } from "../../src/migrations.js";
import { createRelayRateLimiters } from "../../src/rate-limit.js";
import { createTunnelRegistry } from "../../src/tunnel/registry.js";
import {
  createGitHubOAuthStub,
  type GitHubOAuthStub,
  isExpiredSetCookie,
  parseSetCookie,
} from "../github-oauth-stub.js";

export interface AccountDepsHarness {
  database: RelayDatabase;
  db: RelayDb;
  revocations: AccountRevocation[];
  closeTunnel: ReturnType<typeof vi.fn<(label: string) => Promise<void>>>;
  deps: Deps;
  seedUser: (
    id: string,
    over?: { githubLogin?: string; image?: string; name?: string },
  ) => void;
  close: () => void;
}

export function createAccountDepsHarness(): AccountDepsHarness {
  const database = openRelayDatabase(":memory:", sourceMigrationDirectories());
  const db = database.db;
  const revocations: AccountRevocation[] = [];
  const closeTunnel = vi.fn<(label: string) => Promise<void>>(async () => {});

  const deps: Deps = {
    db,
    appUrl: "https://relay.example",
    serverUrlTemplate: "https://{label}.relay.example",
    closeTunnel,
    recordRevocation: (revocation) => {
      revocations.push(revocation);
    },
    tunnelConnected: null,
  };

  const seedUser: AccountDepsHarness["seedUser"] = (id, over = {}) => {
    const now = new Date();
    db.insert(user)
      .values({
        id,
        name: over.name ?? `Name ${id}`,
        email: `${id}@example.com`,
        emailVerified: true,
        image: over.image ?? null,
        githubLogin: over.githubLogin ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  };

  return {
    database,
    db,
    revocations,
    closeTunnel,
    deps,
    seedUser,
    close: () => database.close(),
  };
}

export interface AccountSiteLogEntry {
  level: string;
  event: string;
  fields: Readonly<Record<string, LogFieldValue>> | undefined;
}

export interface AccountSiteHarness {
  database: RelayDatabase;
  config: RelayConfig;
  app: ReturnType<typeof createAccountApp>;
  github: GitHubOAuthStub;
  logs: AccountSiteLogEntry[];
  now: () => number;
  advanceClock: (ms: number) => void;
  buildApp: (
    wrap?: (service: RelayAuthService) => RelayAuthService,
  ) => ReturnType<typeof createAccountApp>;
  hit: (
    path: string,
    init?: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      ip?: string;
    },
  ) => Promise<Response>;
  close: () => void;
}

export function createAccountSiteHarness(options: {
  appUrl?: string;
  baseDomain?: string;
  defaultIp?: string;
  profile: { id: number; login: string; name: string; email: string };
}): AccountSiteHarness {
  const appUrl = options.appUrl ?? "https://relay.test";
  const baseDomain = options.baseDomain ?? "relay.test";
  const defaultIp = options.defaultIp ?? "198.51.100.30";
  let clock = Date.now();

  const config = parseRelayConfig({
    BASE_DOMAIN: baseDomain,
    APP_URL: appUrl,
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    GITHUB_CLIENT_ID: "test-client",
    GITHUB_CLIENT_SECRET: randomBytes(16).toString("hex"),
    DATABASE_PATH: ":memory:",
    PORT: "0",
    HEALTH_PORT: "0",
    RELAY_CLIENT_IP_SOURCE: "xff-rightmost",
  });

  const database = openRelayDatabase(":memory:", sourceMigrationDirectories());
  const github = createGitHubOAuthStub(options.profile);
  vi.stubGlobal("fetch", github.fetch);
  const logs: AccountSiteLogEntry[] = [];

  const capture =
    (level: string) =>
    (event: string, fields?: Readonly<Record<string, LogFieldValue>>) => {
      logs.push({ level, event, fields });
    };

  const log: RelayLogger = {
    info: capture("info"),
    warn: capture("warn"),
    error: capture("error"),
  };

  const now = () => clock;

  const makeApp = (
    cfg: RelayConfig,
    wrap: (service: RelayAuthService) => RelayAuthService = (s) => s,
  ) =>
    createAccountApp({
      config: cfg,
      database,
      tunnels: createTunnelRegistry({
        database,
        log,
        maxBufferedBytes: cfg.maxBufferedBytes,
        now,
      }),
      revocations: { record() {} },
      rateLimits: createRelayRateLimiters(now),
      auth: wrap(createRelayAuth(cfg, database).service),
      log,
      now,
    });

  const harness: AccountSiteHarness = {
    database,
    config,
    app: makeApp(config),
    github,
    logs,
    now,
    advanceClock: (ms) => {
      clock += ms;
    },
    buildApp: (wrap = (s) => s) => {
      harness.app = makeApp(harness.config, wrap);

      return harness.app;
    },
    hit: async (path, init = {}) =>
      harness.app.fetch(
        new Request(`${appUrl}${path}`, {
          method: init.method ?? "GET",
          headers: new Headers({
            [CLIENT_IP_HEADER]: init.ip ?? defaultIp,
            ...init.headers,
          }),
          body: init.body,
        }),
      ),
    close: () => {
      vi.unstubAllGlobals();
      database.close();
    },
  };

  return harness;
}

export function cookieJarFrom(responses: Response[]): string {
  const cookies = new Map<string, string>();

  for (const response of responses) {
    for (const raw of response.headers.getSetCookie()) {
      const parsed = parseSetCookie(raw);

      if (isExpiredSetCookie(parsed)) cookies.delete(parsed.name);
      else cookies.set(parsed.name, parsed.value);
    }
  }

  return [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
}

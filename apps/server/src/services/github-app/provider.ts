import { createPrivateKey, randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { isAllowedBaseUrl } from "@omnyo/connect-client";
import { listTeamMembers, LOCAL_OWNER_USER_ID } from "@omnyo/db";
import {
  gitHubWakeCursorSchema,
  gitHubWakePageSchema,
  type GitHubWakeCursor,
  type GitHubWakePage,
  gitHubAppRelayStatusSchema,
  gitHubAppTokenRequestSchema,
  gitHubAppTokenSchema,
  gitHubCustomAppSchema,
  type GitHubAppOperation,
  type GitHubAppTokenRequest,
  type GitHubAppStatus,
  type GitHubCustomApp,
  type GitHubAppToken,
} from "@omnyo/server-contract/github-app";
import {
  githubRetryAt,
  GitHubAppClient,
  GitHubAppError,
  OPERATION_PERMISSIONS,
} from "@omnyo/server-contract/github-app-issuer";
import { createKeyedLock } from "../lib/async-deduper.js";
import { createAsyncTtlMemo } from "../lib/async-ttl-memo.js";
import type { AppDeps } from "../../types.js";
import { createPluginSecretStore } from "../plugins/plugin-secrets.js";
import {
  readSecretFile,
  writeSecretFile,
  deleteSecretFile,
} from "../secret-storage/index.js";

export interface GitHubAppTokenProvider {
  status(): Promise<GitHubAppStatus>;
  events?(cursor: GitHubWakeCursor | null): Promise<GitHubWakePage>;
  issue(request: GitHubAppTokenRequest): Promise<GitHubAppToken>;
}

const credentialSchema = z.object({
  baseUrl: z.url(),
  serverId: z.string().min(1),
  credential: z.string().min(1),
});

const storedCustomApp = gitHubCustomAppSchema.extend({
  repositoryIds: z.record(z.string(), z.number().int().positive()),
});

type Credential = z.infer<typeof credentialSchema>;

interface IntegrationStorage {
  custom(): Promise<string | undefined>;
  save(value: string): Promise<void>;
  remove(): Promise<void>;
  credential(): Promise<string | undefined>;
  personal(): Promise<boolean>;
  audit(plugin: string, request: GitHubAppTokenRequest): void;
}

function clientFor(app: GitHubCustomApp, transport: typeof fetch) {
  try {
    const privateKey = createPrivateKey(app.privateKey);

    if (
      privateKey.asymmetricKeyType !== "rsa" ||
      (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
    )
      throw new Error();

    return new GitHubAppClient(
      { appId: app.appId, appSlug: app.appSlug, privateKey },
      Date.now,
      transport,
    );
  } catch {
    throw new GitHubAppError("invalid-github-app-signing-key", 400);
  }
}

export const BROKER_GITHUB_OPERATIONS: ReadonlySet<GitHubAppOperation> =
  new Set([
    "clone",
    "pr-read",
    "git-retention-read",
    "deployments-read",
    "bot-branch",
    "bot-draft",
    "publish",
  ]);

const TOKEN_CACHE_EXPIRY_BUFFER_MS = 5 * 60_000;

const STATUS_CACHE_TTL_MS = 300_000;

const STORAGE_CACHE_TTL_MS = 60_000;

type MemoizedSecret<T> = {
  raw: string | undefined;
  value: T;
};

export function createIntegration(
  storage: IntegrationStorage,
  transport: typeof fetch = fetch,
) {
  const withCustomLock = createKeyedLock<"custom">();

  const tokenCache = new Map<
    string,
    { token: GitHubAppToken; refreshBeforeMs: number }
  >();

  const tokenInFlight = new Map<string, Promise<GitHubAppToken>>();

  const statusMemo = createAsyncTtlMemo<string, GitHubAppStatus>({
    ttlMs: STATUS_CACHE_TTL_MS,
    maxEntries: 8,
  });

  const customMemo = createAsyncTtlMemo<
    string,
    MemoizedSecret<z.infer<typeof storedCustomApp> | null>
  >({
    ttlMs: STORAGE_CACHE_TTL_MS,
    maxEntries: 1,
  });

  const credentialMemo = createAsyncTtlMemo<
    string,
    MemoizedSecret<Credential | null>
  >({
    ttlMs: STORAGE_CACHE_TTL_MS,
    maxEntries: 1,
  });

  let lastCustomRaw: { known: boolean; raw: string | undefined } = {
    known: false,
    raw: undefined,
  };

  let lastCredentialRaw: { known: boolean; raw: string | undefined } = {
    known: false,
    raw: undefined,
  };

  function clearTokenCache(): void {
    tokenCache.clear();
    tokenInFlight.clear();
    statusMemo.clear();
    customMemo.clear();
    credentialMemo.clear();
    lastCustomRaw = { known: false, raw: undefined };
    lastCredentialRaw = { known: false, raw: undefined };
  }

  function parseCredential(raw: string | undefined): Credential | null {
    if (raw === undefined) return null;
    const value = credentialSchema.parse(JSON.parse(raw));
    const url = new URL(value.baseUrl);

    if (
      url.protocol !== "https:" ||
      !isAllowedBaseUrl(url.origin, process.env) ||
      url.href !== url.origin + "/"
    )
      throw new GitHubAppError("untrusted-relay-origin", 403);

    return value;
  }

  function parseCustom(
    raw: string | undefined,
  ): z.infer<typeof storedCustomApp> | null {
    return raw === undefined ? null : storedCustomApp.parse(JSON.parse(raw));
  }

  async function readCredential(fresh = false): Promise<Credential | null> {
    if (fresh) {
      const raw = await storage.credential();

      if (lastCredentialRaw.known && lastCredentialRaw.raw !== raw) {
        clearTokenCache();
      }

      const value = parseCredential(raw);
      lastCredentialRaw = { known: true, raw };

      return value;
    }

    const entry = await credentialMemo.run("credential", async () => {
      const raw = await storage.credential();
      lastCredentialRaw = { known: true, raw };

      return { raw, value: parseCredential(raw) };
    });

    return entry.value;
  }

  const credential = () => readCredential(false);

  async function relay(
    account: Credential,
    action: "status" | "token" | "reconcile" | "events",
    body?: GitHubAppTokenRequest,
    cursor?: GitHubWakeCursor | null,
  ) {
    const url = new URL("/api/v1/github-app/" + action, account.baseUrl);

    if (cursor)
      for (const [name, value] of Object.entries(
        gitHubWakeCursorSchema.parse(cursor),
      ))
        url.searchParams.set(name, String(value));

    const response = await transport(url, {
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      method: action === "status" || action === "events" ? "GET" : "POST",
      headers: {
        "x-omnyo-connect-machine": account.credential,
        "content-type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    if (response.status === 429)
      throw new GitHubAppError(
        "github-rate-limited",
        429,
        githubRetryAt(response.headers, Date.now()),
      );

    if (!response.ok)
      throw new GitHubAppError(
        "github-app-relay-request-failed",
        response.status === 403 ? 403 : 502,
      );

    return response.json() as Promise<unknown>;
  }

  async function readCustom(
    fresh = false,
  ): Promise<z.infer<typeof storedCustomApp> | null> {
    if (fresh) {
      const raw = await storage.custom();

      if (lastCustomRaw.known && lastCustomRaw.raw !== raw) {
        clearTokenCache();
      }

      const value = parseCustom(raw);
      lastCustomRaw = { known: true, raw };

      return value;
    }

    const entry = await customMemo.run("custom", async () => {
      const raw = await storage.custom();
      lastCustomRaw = { known: true, raw };

      return { raw, value: parseCustom(raw) };
    });

    return entry.value;
  }

  const custom = () => readCustom(false);

  async function status(reconcile = false): Promise<GitHubAppStatus> {
    if (reconcile) {
      return loadStatus(true);
    }

    return statusMemo.run("status", () => loadStatus(false));
  }

  async function loadStatus(reconcile: boolean): Promise<GitHubAppStatus> {
    const config = await readCustom(reconcile);

    if (config) {
      if (reconcile) {
        const client = clientFor(config, transport);
        await client.installation(config.installationId);

        for (const repository of config.repositories) {
          if (
            (await client.identifyRepository(
              config.installationId,
              repository,
            )) !== config.repositoryIds[repository]
          )
            throw new GitHubAppError("github-repository-identity-changed", 403);
        }
      }

      return {
        mode: "custom",
        connected: true,
        appSlug: config.appSlug,
        repositories: config.repositories,
        personalFallbackAllowed: false,
      };
    }

    const account = await readCredential(reconcile);

    if (account) {
      const info = gitHubAppRelayStatusSchema.parse(
        await relay(account, reconcile ? "reconcile" : "status"),
      );

      return { ...info, mode: "relay", personalFallbackAllowed: false };
    }

    return {
      mode: "none",
      connected: false,
      appSlug: null,
      repositories: [],
      personalFallbackAllowed: await storage.personal(),
    };
  }

  async function assertCurrent(account: Credential) {
    const [current, override] = await Promise.all([
      readCredential(true),
      readCustom(true),
    ]);

    if (
      current?.serverId !== account.serverId ||
      current.credential !== account.credential ||
      current.baseUrl !== account.baseUrl ||
      override !== null
    )
      throw new GitHubAppError("github-app-configuration-changed", 409);
  }

  async function events(cursor: GitHubWakeCursor | null) {
    if (await custom())
      throw new GitHubAppError("github-relay-unavailable", 409);
    const account = await credential();

    if (!account) throw new GitHubAppError("github-app-disconnected", 409);

    const page = gitHubWakePageSchema.parse(
      await relay(account, "events", undefined, cursor),
    );

    await assertCurrent(account);
    const same = cursor && cursor.streamId === page.streamId;

    if (
      page.verifiedUntil <= Date.now() ||
      (!page.reconcileRequired && (!same || cursor.scopeId !== page.scopeId)) ||
      (same &&
        (page.nextCursor < cursor.after ||
          page.highWater < cursor.highWater ||
          page.events.some((event) => event.sequence <= cursor.after)))
    )
      throw new GitHubAppError("github-stream-unavailable", 503);

    return page;
  }

  async function issue(
    input: GitHubAppTokenRequest,
  ): Promise<{ token: GitHubAppToken; cacheHit: boolean }> {
    const request = gitHubAppTokenRequestSchema.parse(input);
    const config = await custom();
    const account = config ? null : await credential();

    if (!config && !account)
      throw new GitHubAppError("github-app-disconnected", 409);

    const normalizedRepo = request.repository.toLowerCase();

    const configFingerprint = config
      ? `custom:${config.appId}:${config.installationId}:${JSON.stringify(config.repositories)}`
      : `relay:${account!.serverId}:${account!.baseUrl}:${account!.credential}`;

    const repoCachePrefix = `${configFingerprint}\0${normalizedRepo}\0`;
    const cacheKey = `${repoCachePrefix}${request.operation}`;
    const nowMs = Date.now();
    const cached = tokenCache.get(cacheKey);

    if (cached !== undefined && cached.refreshBeforeMs > nowMs) {
      return { token: cached.token, cacheHit: true };
    }

    if (request.operation === "git-retention-read") {
      const required = OPERATION_PERMISSIONS["git-retention-read"];

      for (const [key, entry] of tokenCache) {
        if (!key.startsWith(repoCachePrefix) || entry.refreshBeforeMs <= nowMs)
          continue;

        const candidateOp = key.slice(
          repoCachePrefix.length,
        ) as GitHubAppOperation;

        const perms = OPERATION_PERMISSIONS[candidateOp];

        if (
          perms !== undefined &&
          Object.values(perms).every((level) => level === "read") &&
          Object.entries(required).every(
            ([scope, level]) => perms[scope] === level,
          )
        ) {
          return { token: entry.token, cacheHit: true };
        }
      }
    }

    const pending = tokenInFlight.get(cacheKey);

    if (pending !== undefined) {
      return { token: await pending, cacheHit: true };
    }

    const flight = (async () => {
      let token: GitHubAppToken;

      if (config) {
        const pin = config.repositoryIds[normalizedRepo];

        if (!config.repositories.includes(normalizedRepo) || !pin)
          throw new GitHubAppError("github-repository-denied", 403);
        const client = clientFor(config, transport);
        await client.repository(config.installationId, normalizedRepo);
        token = await client.issue(
          config.installationId,
          normalizedRepo,
          request.operation,
          pin,
        );

        if (JSON.stringify(config) !== JSON.stringify(await readCustom(true)))
          throw new GitHubAppError("github-app-configuration-changed", 409);
      } else {
        token = gitHubAppTokenSchema.parse(
          await relay(account!, "token", request),
        );
        await assertCurrent(account!);
      }

      const expires = Date.parse(token.expiresAt);

      if (
        !Number.isFinite(expires) ||
        expires <= Date.now() ||
        expires > Date.now() + 65 * 60_000
      )
        throw new GitHubAppError("github-token-expiry-invalid", 502);

      const refreshBeforeMs = expires - TOKEN_CACHE_EXPIRY_BUFFER_MS;

      if (refreshBeforeMs > Date.now()) {
        tokenCache.set(cacheKey, { token, refreshBeforeMs });
      }

      return token;
    })().finally(() => {
      if (tokenInFlight.get(cacheKey) === flight) {
        tokenInFlight.delete(cacheKey);
      }
    });

    tokenInFlight.set(cacheKey, flight);

    return { token: await flight, cacheHit: false };
  }

  return {
    status,
    clearTokenCache,
    async issueReadToken(repository: string) {
      const request = {
        repository,
        operation: "clone",
        runId: randomUUID(),
      } as const;

      const grant = await issue(request);

      if (!grant.cacheHit) storage.audit("machine-git", request);

      return grant.token.token;
    },
    async issueScopedToken(input: {
      repository: string;
      operation: GitHubAppOperation;
      runId?: string;
    }) {
      if (!BROKER_GITHUB_OPERATIONS.has(input.operation)) {
        throw new GitHubAppError("github-operation-denied", 403);
      }

      const request = {
        repository: input.repository,
        operation: input.operation,
        runId: input.runId ?? randomUUID(),
      } as const;

      const grant = await issue(request);

      if (!grant.cacheHit) storage.audit("broker-github-token", request);

      return { token: grant.token.token, expiresAt: grant.token.expiresAt };
    },
    async installUrl(repositories: string[]) {
      const account = await credential();

      if (!account) throw new GitHubAppError("connect-account-required", 409);
      const url = new URL("/api/v1/github-app/install", account.baseUrl);
      url.searchParams.set("serverId", account.serverId);
      url.searchParams.set("repositories", repositories.join(","));

      return url.href;
    },
    configure(config: GitHubCustomApp) {
      return withCustomLock("custom", async () => {
        const client = clientFor(config, transport);
        await client.installation(config.installationId);

        const repositories = [
          ...new Set(config.repositories.map((r) => r.toLowerCase())),
        ];

        const repositoryIds: Record<string, number> = {};

        for (const repository of repositories)
          repositoryIds[repository] = await client.identifyRepository(
            config.installationId,
            repository,
          );
        await storage.save(
          JSON.stringify({ ...config, repositories, repositoryIds }),
        );
        clearTokenCache();
      });
    },
    remove: () =>
      withCustomLock("custom", async () => {
        await storage.remove();
        clearTokenCache();
      }),
    forPlugin(id: string, source: string): GitHubAppTokenProvider | undefined {
      if (
        (id !== "tasks" && id !== "workspace-github") ||
        source !== "builtin:" + id
      )
        return undefined;

      return {
        status,
        ...(id === "workspace-github" && { events }),
        async issue(input) {
          if (
            id === "tasks" &&
            input.operation !== "pr-read" &&
            input.operation !== "deployments-read"
          )
            throw new GitHubAppError("github-operation-denied", 403);
          const grant = await issue(input);

          if (!grant.cacheHit) storage.audit(id, input);

          return grant.token;
        },
      };
    },
  };
}

export type GitHubAppIntegration = ReturnType<typeof createIntegration>;

export function createServerGitHubAppIntegration(
  deps: Pick<AppDeps, "db" | "vault" | "logger">,
) {
  const path = join(deps.vault.dataDir, "github-custom-app.sealed");

  const account = createPluginSecretStore({
    ...deps,
    pluginId: "omnyo-account",
  });

  const connect = createPluginSecretStore({ ...deps, pluginId: "connect" });

  return createIntegration({
    custom: () => readSecretFile(deps.vault, path),
    save: (value) => writeSecretFile(deps.vault, path, value),
    remove: () => deleteSecretFile(path),
    credential: () => account.get("credential"),
    personal: async () =>
      !(await connect.has("credential")) &&
      listTeamMembers(deps.db).every(
        (m) => m.userId === LOCAL_OWNER_USER_ID && !m.relayUserId,
      ),
    audit: (plugin, request) => {
      deps.logger.info(
        {
          servicePrincipal: plugin,
          runId: request.runId,
          repository: request.repository,
          operation: request.operation,
        },
        "Issued GitHub App installation token",
      );
    },
  });
}

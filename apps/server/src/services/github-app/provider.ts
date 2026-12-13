import { createPrivateKey, randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { isAllowedBaseUrl } from "@omnyo/connect-client";
import { listTeamMembers, LOCAL_OWNER_USER_ID } from "@omnyo/db";
import {
  gitHubAppRelayStatusSchema,
  gitHubAppTokenRequestSchema,
  gitHubAppTokenSchema,
  gitHubCustomAppSchema,
  type GitHubAppTokenRequest,
  type GitHubAppStatus,
  type GitHubCustomApp,
  type GitHubAppToken,
} from "@omnyo/server-contract/github-app";
import {
  GitHubAppClient,
  GitHubAppError,
} from "@omnyo/server-contract/github-app-issuer";
import { createKeyedLock } from "../lib/async-deduper.js";
import type { AppDeps } from "../../types.js";
import { createPluginSecretStore } from "../plugins/plugin-secrets.js";
import {
  readSecretFile,
  writeSecretFile,
  deleteSecretFile,
} from "../secret-storage/index.js";

export interface GitHubAppTokenProvider {
  status(): Promise<GitHubAppStatus>;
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

export function createIntegration(
  storage: IntegrationStorage,
  transport: typeof fetch = fetch,
) {
  const withCustomLock = createKeyedLock<"custom">();

  async function credential() {
    const raw = await storage.credential();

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

  async function relay(
    account: Credential,
    action: "status" | "token" | "reconcile",
    body?: GitHubAppTokenRequest,
  ) {
    const response = await transport(
      new URL("/api/v1/github-app/" + action, account.baseUrl),
      {
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        method: action === "status" ? "GET" : "POST",
        headers: {
          "x-omnyo-connect-machine": account.credential,
          "content-type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
    );

    if (!response.ok)
      throw new GitHubAppError(
        "github-app-relay-request-failed",
        response.status === 403 ? 403 : 502,
      );

    return response.json() as Promise<unknown>;
  }

  async function custom() {
    const raw = await storage.custom();

    return raw === undefined ? null : storedCustomApp.parse(JSON.parse(raw));
  }

  async function status(reconcile = false): Promise<GitHubAppStatus> {
    const config = await custom();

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

    const account = await credential();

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

  async function issue(input: GitHubAppTokenRequest) {
    const request = gitHubAppTokenRequestSchema.parse(input);
    const config = await custom();
    let token: GitHubAppToken;

    if (config) {
      const name = request.repository.toLowerCase();
      const pin = config.repositoryIds[name];

      if (!config.repositories.includes(name) || !pin)
        throw new GitHubAppError("github-repository-denied", 403);
      const client = clientFor(config, transport);
      await client.repository(config.installationId, name);
      token = await client.issue(
        config.installationId,
        name,
        request.operation,
        pin,
      );

      if (JSON.stringify(config) !== JSON.stringify(await custom()))
        throw new GitHubAppError("github-app-configuration-changed", 409);
    } else {
      const account = await credential();

      if (!account) throw new GitHubAppError("github-app-disconnected", 409);
      token = gitHubAppTokenSchema.parse(
        await relay(account, "token", request),
      );
      const current = await credential();

      if (
        current?.serverId !== account.serverId ||
        current.credential !== account.credential ||
        current.baseUrl !== account.baseUrl ||
        (await storage.custom()) !== undefined
      )
        throw new GitHubAppError("github-app-configuration-changed", 409);
    }

    const expires = Date.parse(token.expiresAt);

    if (
      !Number.isFinite(expires) ||
      expires <= Date.now() ||
      expires > Date.now() + 65 * 60_000
    )
      throw new GitHubAppError("github-token-expiry-invalid", 502);

    return token;
  }

  return {
    status,
    async issueReadToken(repository: string) {
      const request = {
        repository,
        operation: "clone",
        runId: randomUUID(),
      } as const;

      const grant = await issue(request);
      storage.audit("machine-git", request);

      return grant.token;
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
      });
    },
    remove: () => withCustomLock("custom", () => storage.remove()),
    forPlugin(id: string, source: string): GitHubAppTokenProvider | undefined {
      if (
        (id !== "tasks" && id !== "workspace-github") ||
        source !== "builtin:" + id
      )
        return undefined;

      return {
        status,
        async issue(input) {
          if (
            id === "tasks" &&
            input.operation !== "pr-read" &&
            input.operation !== "deployments-read"
          )
            throw new GitHubAppError("github-operation-denied", 403);
          const token = await issue(input);
          storage.audit(id, input);

          return token;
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

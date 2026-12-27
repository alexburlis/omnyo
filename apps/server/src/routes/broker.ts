import { join } from "node:path";
import {
  getAppSettings,
  getHost,
  getProject,
  getProjectSourceByHost,
  getSessionById,
  getThread,
} from "@omnyo/db";
import {
  gitHubAppRepositorySchema,
  type GitHubAppOperation,
} from "@omnyo/server-contract/github-app";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { ApiError } from "../errors.js";
import {
  getCallerHostScope,
  getRequestAuthSource,
  getRequestPrincipal,
  getVerifiedCallerThreadId,
  isWorkspaceOwner,
} from "../request-context.js";
import type { AppDeps } from "../types.js";
import type { GitHubAppIntegration } from "../services/github-app/provider.js";
import { activeUseGrants } from "../services/hosts/host-sharing.js";
import { canHostReceiveBrokerGitHubToken } from "../services/hosts/host-environment.js";
import {
  BROKER_ALLOWED_GITHUB_OPERATIONS,
  githubRepositoryIdentity,
  machineGitProvider,
  resolveBrokerGitHubToken,
} from "../services/machines/git-credentials.js";
import { readSecretFile } from "../services/secret-storage/index.js";

export const OP_CONNECT_BROKER_CONFIG_FILE = "op-connect-broker.sealed";

const OP_CONNECT_TIMEOUT_MS = 15_000;

const BROKER_GITHUB_WRITE_OPERATIONS: ReadonlySet<GitHubAppOperation> = new Set(
  ["publish", "bot-branch", "bot-draft"],
);

const ALLOWED_BROKER_AUTH_SOURCES = new Set([
  "local-owner",
  "gate-machine",
  "daemon-machine",
  "gate-session",
]);

function isMachineAuthSource(authSource: string): boolean {
  return authSource === "gate-machine" || authSource === "daemon-machine";
}

const brokerGitHubOperationSchema = z
  .string()
  .refine(
    (value): value is GitHubAppOperation =>
      BROKER_ALLOWED_GITHUB_OPERATIONS.has(value as GitHubAppOperation),
    { message: "Operation is not allowed on the GitHub token broker." },
  );

const brokerGitHubTokenRequestSchema = z
  .object({
    repository: gitHubAppRepositorySchema,
    operation: brokerGitHubOperationSchema,
    projectId: z.string().min(1).max(200).optional(),
    runId: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[a-z\d_:/.-]+$/iu)
      .optional(),
  })
  .strict();

export const opConnectBrokerConfigSchema = z
  .object({
    enabled: z.boolean(),
    connectUrl: z.url(),
    connectToken: z.string().min(1),
    allowedVaultIds: z.array(z.string().min(1).max(128)).min(1),
    allowedThreadIds: z.array(z.string().min(1).max(200)).optional(),
    allowAllOwnerThreads: z.boolean().optional(),
  })
  .strict();

export type OpConnectBrokerConfig = z.infer<typeof opConnectBrokerConfigSchema>;

export type OpBrokerState =
  | { readonly kind: "disabled" }
  | {
      readonly kind: "enabled";
      readonly connectUrl: URL;
      readonly connectToken: string;
      readonly allowedVaultIds: ReadonlySet<string>;
      readonly allowedThreadIds: ReadonlySet<string> | null;
    };

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();

  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/u.test(normalized)
  );
}

function parseOpConnectUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);

    if (
      url.username.length > 0 ||
      url.password.length > 0 ||
      url.search.length > 0 ||
      url.hash.length > 0
    )
      return null;

    if (
      url.protocol !== "https:" &&
      !(url.protocol === "http:" && isLoopbackHostname(url.hostname))
    )
      return null;

    return url;
  } catch {
    return null;
  }
}

async function loadOpBrokerState(
  deps: Pick<AppDeps, "vault">,
): Promise<OpBrokerState> {
  const path = join(deps.vault.dataDir, OP_CONNECT_BROKER_CONFIG_FILE);
  let raw: string | undefined;

  try {
    raw = await readSecretFile(deps.vault, path);
  } catch {
    return { kind: "disabled" };
  }

  if (raw === undefined) return { kind: "disabled" };

  let parsedJson: unknown;

  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return { kind: "disabled" };
  }

  const parsed = opConnectBrokerConfigSchema.safeParse(parsedJson);

  if (!parsed.success || !parsed.data.enabled) return { kind: "disabled" };

  const connectUrl = parseOpConnectUrl(parsed.data.connectUrl);

  if (connectUrl === null) return { kind: "disabled" };

  if (
    parsed.data.allowedThreadIds === undefined &&
    parsed.data.allowAllOwnerThreads !== true
  )
    return { kind: "disabled" };

  return {
    kind: "enabled",
    connectUrl,
    connectToken: parsed.data.connectToken,
    allowedVaultIds: new Set(parsed.data.allowedVaultIds),
    allowedThreadIds:
      parsed.data.allowedThreadIds !== undefined
        ? new Set(parsed.data.allowedThreadIds)
        : null,
  };
}

const OP_ID_SEGMENT = /^[a-zA-Z0-9_-]{1,128}$/u;

type OpProxyTarget =
  | { readonly kind: "list-vaults"; readonly upstreamPath: "/v1/vaults" }
  | {
      readonly kind: "vault-resource";
      readonly vaultId: string;
      readonly itemId: string | null;
      readonly upstreamPath: string;
    };

function resolveOpProxyTarget(subPath: string): OpProxyTarget | null {
  if (
    subPath.includes("..") ||
    subPath.includes("\\") ||
    subPath.includes("\0") ||
    /%2f|%5c/iu.test(subPath)
  )
    return null;

  const normalized = subPath.startsWith("/") ? subPath : `/${subPath}`;

  if (normalized === "/v1/vaults") {
    return { kind: "list-vaults", upstreamPath: "/v1/vaults" };
  }

  const vaultMatch = /^\/v1\/vaults\/([^/]+)$/u.exec(normalized);

  if (vaultMatch?.[1] && OP_ID_SEGMENT.test(vaultMatch[1])) {
    return {
      kind: "vault-resource",
      vaultId: vaultMatch[1],
      itemId: null,
      upstreamPath: `/v1/vaults/${vaultMatch[1]}`,
    };
  }

  const itemsMatch = /^\/v1\/vaults\/([^/]+)\/items$/u.exec(normalized);

  if (itemsMatch?.[1] && OP_ID_SEGMENT.test(itemsMatch[1])) {
    return {
      kind: "vault-resource",
      vaultId: itemsMatch[1],
      itemId: null,
      upstreamPath: `/v1/vaults/${itemsMatch[1]}/items`,
    };
  }

  const itemMatch = /^\/v1\/vaults\/([^/]+)\/items\/([^/]+)$/u.exec(normalized);

  if (
    itemMatch?.[1] &&
    itemMatch[2] &&
    OP_ID_SEGMENT.test(itemMatch[1]) &&
    OP_ID_SEGMENT.test(itemMatch[2])
  ) {
    return {
      kind: "vault-resource",
      vaultId: itemMatch[1],
      itemId: itemMatch[2],
      upstreamPath: `/v1/vaults/${itemMatch[1]}/items/${itemMatch[2]}`,
    };
  }

  return null;
}

function assertAuthorizedActiveMachineHosts(
  deps: Pick<AppDeps, "db" | "hub">,
  callerHostIds: ReadonlySet<string>,
  options?: { forbidSharedUse?: boolean },
): void {
  if (callerHostIds.size === 0) {
    throw new ApiError(
      403,
      "broker_host_forbidden",
      "An enrolled active host session is required to access coordinator credential brokers.",
    );
  }

  for (const hostId of callerHostIds) {
    const host = getHost(deps.db, hostId);

    if (host?.ownerUserId !== "local-owner" || host.destroyedAt !== null) {
      throw new ApiError(
        403,
        "broker_host_forbidden",
        "Only active owner machines can access coordinator credential brokers.",
      );
    }

    if (
      options?.forbidSharedUse === true &&
      activeUseGrants(deps.db, [hostId]).length !== 0
    ) {
      throw new ApiError(
        403,
        "broker_host_forbidden",
        "Shared machines cannot access coordinator credential brokers.",
      );
    }

    const session = deps.hub.getDaemonSessionIdForHost(hostId);

    if (session === null) {
      throw new ApiError(
        403,
        "broker_sandbox_forbidden",
        "An active verified host session is required to access coordinator credential brokers.",
      );
    }

    const isolation = deps.hub.getVerifiedDaemonIsolation(session);

    if (isolation !== null) {
      throw new ApiError(
        403,
        "broker_sandbox_forbidden",
        "Sandboxed hosts cannot access coordinator credential brokers.",
      );
    }

    const lease = getSessionById(deps.db, { sessionId: session });

    if (
      lease?.hostId !== hostId ||
      lease.status !== "active" ||
      lease.leaseExpiresAt <= Date.now()
    ) {
      throw new ApiError(
        403,
        "broker_sandbox_forbidden",
        "An active non-expired host session lease is required to access coordinator credential brokers.",
      );
    }
  }
}

export function registerBrokerRoutes(
  parent: Hono,
  deps: Pick<AppDeps, "db" | "hub" | "vault" | "config" | "logger">,
  githubApp: GitHubAppIntegration,
  options?: { fetchImpl?: typeof fetch },
): void {
  const transport = options?.fetchImpl ?? fetch;
  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof ApiError) return err.toResponse();

    return c.json(
      {
        code: "broker_unavailable",
        message: "Coordinator credential broker is unavailable.",
      },
      502,
    );
  });

  app.use("*", bodyLimit({ maxSize: 64 * 1024 }));
  app.use("*", async (c, next) => {
    c.header("cache-control", "no-store");
    const principal = getRequestPrincipal(c);
    const authSource = getRequestAuthSource(c);

    if (
      !isWorkspaceOwner(principal) ||
      authSource === undefined ||
      !ALLOWED_BROKER_AUTH_SOURCES.has(authSource)
    ) {
      throw new ApiError(
        403,
        "forbidden",
        "Only owner-scoped callers can access coordinator credential brokers.",
      );
    }

    const scope = getCallerHostScope(c);

    if (scope !== undefined || isMachineAuthSource(authSource)) {
      assertAuthorizedActiveMachineHosts(
        deps,
        scope?.allowedHostIds ?? new Set(),
        { forbidSharedUse: true },
      );
    }

    await next();
  });

  app.post("/github-token", async (c) => {
    const input = brokerGitHubTokenRequestSchema.safeParse(
      await c.req.json().catch(() => null),
    );

    if (!input.success) {
      throw new ApiError(
        400,
        "invalid_broker_request",
        "Invalid GitHub token broker request.",
      );
    }

    if (!getAppSettings(deps.db).machineGitCredentialsEnabled) {
      throw new ApiError(
        403,
        "github_broker_disabled",
        "Machine Git credentials are disabled in workspace settings.",
      );
    }

    const authSource = getRequestAuthSource(c) ?? "";
    const scope = getCallerHostScope(c);
    const callerHostIds = scope ? [...scope.allowedHostIds] : [];
    const { repository, operation, projectId, runId } = input.data;
    const isWriteOperation = BROKER_GITHUB_WRITE_OPERATIONS.has(operation);
    const isMachineCaller = isMachineAuthSource(authSource);

    if (isMachineCaller && callerHostIds.length === 0) {
      throw new ApiError(
        403,
        "github_broker_forbidden",
        "An enrolled host is required to request a brokered GitHub token.",
      );
    }

    if (isMachineCaller && isWriteOperation && projectId === undefined) {
      throw new ApiError(
        403,
        "github_broker_forbidden",
        "Write GitHub operations require an enrolled projectId matching the repository.",
      );
    }

    if (projectId !== undefined) {
      const project = getProject(deps.db, projectId);

      if (
        project === null ||
        project.ownerUserId !== getRequestPrincipal(c).userId ||
        project.deletedAt !== null ||
        project.gitRemoteUrl === null ||
        githubRepositoryIdentity(project.gitRemoteUrl) !==
          repository.toLowerCase()
      ) {
        throw new ApiError(
          403,
          "github_broker_forbidden",
          "This project is not authorized for the requested GitHub repository.",
        );
      }

      if (
        isMachineCaller &&
        isWriteOperation &&
        !callerHostIds.some(
          (hostId) =>
            getProjectSourceByHost(deps.db, projectId, hostId) !== null,
        )
      ) {
        throw new ApiError(
          403,
          "github_broker_forbidden",
          "This project is not enrolled on the calling host.",
        );
      }
    }

    if (callerHostIds.length > 0) {
      const authorizedHost = callerHostIds.some((hostId) =>
        canHostReceiveBrokerGitHubToken(deps, {
          hostId,
          projectId: projectId ?? null,
          repo: repository,
          allowPrimaryHost: true,
          requireProject: isWriteOperation,
          requireActiveSession: true,
        }),
      );

      if (!authorizedHost) {
        throw new ApiError(
          403,
          "github_broker_forbidden",
          "This host or project is not authorized to receive a brokered GitHub token.",
        );
      }
    }

    const provider = machineGitProvider(deps.db) ?? githubApp;

    const grant = await resolveBrokerGitHubToken(
      {
        principalKey: getRequestPrincipal(c).userId,
        repo: repository,
        operation,
        ...(runId !== undefined ? { runId } : {}),
      },
      provider,
    );

    if (!grant.ok) {
      if (grant.reason === "provider_unavailable") {
        throw new ApiError(
          503,
          "github_app_unavailable",
          "GitHub App integration is not configured on this coordinator.",
        );
      }

      if (grant.reason === "forbidden" || grant.reason === "operation_denied") {
        throw new ApiError(
          403,
          "github_broker_forbidden",
          "Requested GitHub operation is not permitted.",
        );
      }

      if (grant.reason === "invalid_repository") {
        throw new ApiError(
          400,
          "invalid_broker_request",
          "Invalid GitHub repository identifier.",
        );
      }

      throw new ApiError(
        502,
        "github_token_issue_failed",
        "Could not issue a short-lived GitHub App token.",
      );
    }

    deps.logger.info(
      {
        servicePrincipal: "broker-github-token",
        repository: grant.repository,
        operation: grant.operation,
        ...(runId !== undefined ? { runId } : {}),
        ...(callerHostIds[0] !== undefined ? { hostId: callerHostIds[0] } : {}),
      },
      "Brokered short-lived GitHub App token",
    );

    return c.json({
      token: grant.token,
      expiresAt: grant.expiresAt,
      repository: grant.repository,
      operation: grant.operation,
    });
  });

  app.all("/op/*", async (c) => {
    const state = await loadOpBrokerState(deps);

    if (state.kind !== "enabled") {
      throw new ApiError(
        403,
        "op_broker_disabled",
        "1Password Connect broker is disabled or not configured on this coordinator.",
      );
    }

    if (c.req.method !== "GET") {
      throw new ApiError(
        405,
        "op_broker_method_not_allowed",
        "Only read-only GET requests are supported on the 1Password Connect broker.",
      );
    }

    const authSource = getRequestAuthSource(c) ?? "";
    const threadId = getVerifiedCallerThreadId(c)?.trim() || null;

    if (isMachineAuthSource(authSource) && threadId === null) {
      throw new ApiError(
        403,
        "op_broker_thread_forbidden",
        "A verified active thread is required on machine requests to the 1Password Connect broker.",
      );
    }

    if (state.allowedThreadIds !== null) {
      if (threadId === null || !state.allowedThreadIds.has(threadId)) {
        throw new ApiError(
          403,
          "op_broker_thread_forbidden",
          "This thread is not allowlisted for the 1Password Connect broker.",
        );
      }
    }

    if (threadId !== null) {
      const thread = getThread(deps.db, threadId);
      const principal = getRequestPrincipal(c);

      if (
        thread === null ||
        thread.ownerUserId !== principal.userId ||
        thread.archivedAt !== null
      ) {
        throw new ApiError(
          403,
          "op_broker_thread_forbidden",
          "Caller thread must be active and belong to the workspace owner.",
        );
      }
    }

    const fullPath = c.req.path;
    const subPath = fullPath.replace(/^(?:\/api\/v1)?\/broker\/op|^\/op/u, "");

    const target = resolveOpProxyTarget(subPath);

    if (target === null) {
      throw new ApiError(
        403,
        "op_broker_path_forbidden",
        "Requested 1Password Connect path is not allowed.",
      );
    }

    if (
      target.kind === "vault-resource" &&
      !state.allowedVaultIds.has(target.vaultId)
    ) {
      throw new ApiError(
        403,
        "op_broker_vault_forbidden",
        "Requested 1Password vault is not allowlisted.",
      );
    }

    const basePath = state.connectUrl.pathname.replace(/\/+$/u, "");

    const upstreamUrl = new URL(
      `${basePath}${target.upstreamPath}`,
      state.connectUrl.origin,
    );

    const upstreamResponse = await transport(upstreamUrl, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(OP_CONNECT_TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${state.connectToken}`,
        accept: "application/json",
      },
    });

    const rawBody = await upstreamResponse.text();

    if (rawBody.includes(state.connectToken)) {
      throw new ApiError(
        502,
        "op_broker_response_rejected",
        "Upstream response unexpectedly contained broker credentials.",
      );
    }

    let responseBody = rawBody;

    if (target.kind === "list-vaults" && upstreamResponse.ok) {
      try {
        const vaults = JSON.parse(rawBody) as unknown;

        if (Array.isArray(vaults)) {
          responseBody = JSON.stringify(
            vaults.filter(
              (entry) =>
                entry !== null &&
                typeof entry === "object" &&
                "id" in entry &&
                typeof entry.id === "string" &&
                state.allowedVaultIds.has(entry.id),
            ),
          );
        }
      } catch {
        throw new ApiError(
          502,
          "op_broker_invalid_response",
          "Invalid JSON returned from 1Password Connect.",
        );
      }
    }

    deps.logger.info(
      {
        servicePrincipal: "broker-op-connect",
        ...(target.kind === "vault-resource"
          ? {
              vaultId: target.vaultId,
              ...(target.itemId !== null ? { itemId: target.itemId } : {}),
            }
          : { resource: "vaults" }),
        ...(threadId !== null ? { threadId } : {}),
        status: upstreamResponse.status,
      },
      "Proxied opt-in 1Password Connect broker request",
    );

    return new Response(responseBody, {
      status: upstreamResponse.status,
      headers: {
        "content-type":
          upstreamResponse.headers.get("content-type") ?? "application/json",
        "cache-control": "no-store",
      },
    });
  });

  parent.route("/broker", app);
}

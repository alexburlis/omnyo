import { sign, type KeyObject } from "node:crypto";
import { z } from "zod";
import {
  gitHubAppRepositorySchema as repositorySchema,
  type GitHubAppOperation,
} from "./github-app.js";

export type Permissions = Record<string, "read" | "write">;

export const OPERATION_PERMISSIONS: Record<GitHubAppOperation, Permissions> = {
  "git-retention-read": {
    metadata: "read",
    contents: "read",
    pull_requests: "read",
  },
  "pr-read": {
    metadata: "read",
    pull_requests: "read",
    checks: "read",
    statuses: "read",
  },
  "deployments-read": {
    metadata: "read",
    deployments: "read",
    actions: "read",
    contents: "read",
  },
  discovery: {
    metadata: "read",
    issues: "read",
    pull_requests: "read",
    actions: "read",
    checks: "read",
    statuses: "read",
  },
  "bot-branch": { metadata: "read", contents: "write" },
  "bot-draft": { metadata: "read", pull_requests: "write" },
  publish: { metadata: "read", contents: "write", pull_requests: "write" },
  merge: {
    metadata: "read",
    contents: "write",
    pull_requests: "read",
    checks: "read",
    statuses: "read",
  },
  clone: { metadata: "read", contents: "read" },
};

export interface GitHubAppIssuerConfig {
  appId: string;
  appSlug: string;
  privateKey: KeyObject;
}

export class GitHubAppError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 502 | 503,
    readonly retryAt?: number,
  ) {
    super(code);
    this.name = "GitHubAppError";
  }
}

export function createAppJwt(
  config: GitHubAppIssuerConfig,
  now: number,
): string {
  const head = Buffer.from(
    JSON.stringify({ alg: "RS256", typ: "JWT" }),
  ).toString("base64url");

  const body = Buffer.from(
    JSON.stringify({
      iat: Math.floor(now / 1000) - 60,
      exp: Math.floor(now / 1000) + 540,
      iss: config.appId,
    }),
  ).toString("base64url");

  const input = `${head}.${body}`;

  return `${input}.${sign("RSA-SHA256", Buffer.from(input), config.privateKey).toString("base64url")}`;
}

const id = z.number().int().positive().safe();

export const installationSchema = z.object({
  id,
  app_id: id,
  app_slug: z.string().min(1),
  account: z.object({
    id,
    login: z.string().min(1).max(100),
    type: z.enum(["User", "Organization"]),
  }),
  suspended_at: z.string().nullable(),
});

const repoSchema = z.object({ id, full_name: repositorySchema });

const tokenSchema = z.object({
  token: z.string().min(1),
  expires_at: z.iso.datetime({ offset: true }),
  permissions: z.record(z.string(), z.enum(["read", "write", "admin"])),
  repositories: z.array(repoSchema),
});

export function githubRetryAt(headers: Headers, now: number) {
  const wait = headers.get("retry-after");
  const reset = Number(headers.get("x-ratelimit-reset")) * 1000;

  const retry =
    wait && !Number.isFinite(Number(wait))
      ? Date.parse(wait)
      : now + Number(wait) * 1000;

  return Math.max(
    Number.isSafeInteger(retry) && retry > now ? retry : now + 60_000,
    Number.isSafeInteger(reset) ? reset : 0,
  );
}

export class GitHubAppClient {
  constructor(
    readonly config: GitHubAppIssuerConfig,
    private readonly now: () => number,
    private readonly request: typeof fetch = fetch,
  ) {}

  private async api(
    path: string,
    token: string,
    method = "GET",
    body?: unknown,
  ): Promise<unknown> {
    let response: Response;

    try {
      response = await this.request(`https://api.github.com${path}`, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(8_000),
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2026-03-10",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new GitHubAppError("github-unavailable", 502);
    }

    if (!response.ok) {
      if (
        response.status === 429 ||
        response.headers.get("x-ratelimit-remaining") === "0" ||
        response.headers.has("retry-after")
      )
        throw new GitHubAppError(
          "github-rate-limited",
          429,
          githubRetryAt(response.headers, this.now()),
        );

      if (response.status === 404)
        throw new GitHubAppError("github-not-found", 404);

      if (response.status === 401 || response.status === 403)
        throw new GitHubAppError("github-access-denied", 403);
      throw new GitHubAppError("github-unavailable", 502);
    }

    try {
      return await response.json();
    } catch {
      throw new GitHubAppError("github-invalid-response", 502);
    }
  }

  async verifyUser(accessToken: string, expectedId: number): Promise<void> {
    const user = z
      .object({ id })
      .safeParse(await this.api("/user", accessToken));

    if (!user.success || user.data.id !== expectedId)
      throw new GitHubAppError("github-identity-mismatch", 403);
  }

  async verifyInstallationAdministrator(
    installation: z.infer<typeof installationSchema>,
    accessToken: string,
    userId: number,
  ): Promise<void> {
    if (installation.account.type === "User") {
      if (installation.account.id !== userId)
        throw new GitHubAppError("github-installation-admin-required", 403);

      return;
    }

    const membership = z
      .object({
        state: z.literal("active"),
        role: z.literal("admin"),
        organization: z.object({ id }),
      })
      .safeParse(
        await this.api(
          `/user/memberships/orgs/${encodeURIComponent(installation.account.login)}`,
          accessToken,
        ),
      );

    if (
      !membership.success ||
      membership.data.organization.id !== installation.account.id
    )
      throw new GitHubAppError("github-installation-admin-required", 403);
  }

  async installation(installationId: number) {
    const parsed = installationSchema.safeParse(
      await this.api(
        `/app/installations/${installationId}`,
        createAppJwt(this.config, this.now()),
      ),
    );

    if (
      !parsed.success ||
      parsed.data.id !== installationId ||
      String(parsed.data.app_id) !== this.config.appId ||
      parsed.data.app_slug !== this.config.appSlug
    )
      throw new GitHubAppError("github-installation-mismatch", 403);

    if (parsed.data.suspended_at !== null)
      throw new GitHubAppError("github-installation-suspended", 403);

    return parsed.data;
  }

  async repository(installationId: number, fullName: string) {
    const parsed = installationSchema.safeParse(
      await this.api(
        `/repos/${fullName}/installation`,
        createAppJwt(this.config, this.now()),
      ),
    );

    if (
      !parsed.success ||
      parsed.data.id !== installationId ||
      String(parsed.data.app_id) !== this.config.appId ||
      parsed.data.app_slug !== this.config.appSlug ||
      parsed.data.suspended_at !== null
    )
      throw new GitHubAppError("github-repository-denied", 403);
  }

  async issue(
    installationId: number,
    repository: string,
    operation: GitHubAppOperation,
    expectedRepositoryId?: number,
  ) {
    const permissions = OPERATION_PERMISSIONS[operation];

    const result = await this.mint(
      installationId,
      repository,
      permissions,
      expectedRepositoryId,
    );

    return {
      token: result.token,
      expiresAt: result.expiresAt,
      appId: this.config.appId,
      appSlug: this.config.appSlug,
      installationId,
      repositoryId: result.repositoryId,
    };
  }

  async identifyRepository(
    installationId: number,
    repository: string,
  ): Promise<number> {
    const result = await this.mint(installationId, repository, {
      metadata: "read",
    });

    return result.repositoryId;
  }

  private async mint(
    installationId: number,
    repository: string,
    permissions: Permissions,
    expectedRepositoryId?: number,
  ) {
    repositorySchema.parse(repository);
    const repo = repository.split("/")[1];

    const parsed = tokenSchema.safeParse(
      await this.api(
        `/app/installations/${installationId}/access_tokens`,
        createAppJwt(this.config, this.now()),
        "POST",
        { repositories: [repo], permissions },
      ),
    );

    if (!parsed.success)
      throw new GitHubAppError("github-invalid-response", 502);
    const value = parsed.data;

    if (
      value.repositories.length !== 1 ||
      value.repositories[0]?.full_name.toLowerCase() !==
        repository.toLowerCase() ||
      (expectedRepositoryId !== undefined &&
        value.repositories[0]?.id !== expectedRepositoryId) ||
      Object.entries(value.permissions).some(
        ([permission, level]) => permissions[permission] !== level,
      ) ||
      Object.entries(permissions).some(
        ([permission, level]) => value.permissions[permission] !== level,
      )
    )
      throw new GitHubAppError("github-token-scope-mismatch", 502);
    const expiresAt = Date.parse(value.expires_at);

    if (
      !Number.isFinite(expiresAt) ||
      expiresAt <= this.now() ||
      expiresAt > this.now() + 65 * 60_000
    )
      throw new GitHubAppError("github-token-expiry-invalid", 502);
    const repositoryId = value.repositories[0]?.id;

    if (repositoryId === undefined)
      throw new GitHubAppError("github-token-scope-mismatch", 502);

    return {
      token: value.token,
      expiresAt: new Date(expiresAt).toISOString(),
      repositoryId,
    };
  }
}

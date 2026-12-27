import type { DbConnection } from "@omnyo/db";
import type { HostDaemonContributedEnvEntry } from "@omnyo/host-daemon-contract";
import {
  gitHubAppRepositorySchema,
  type GitHubAppOperation,
} from "@omnyo/server-contract/github-app";

export const BROKER_ALLOWED_GITHUB_OPERATIONS: ReadonlySet<GitHubAppOperation> =
  new Set([
    "clone",
    "pr-read",
    "git-retention-read",
    "deployments-read",
    "bot-branch",
    "bot-draft",
    "publish",
  ]);

export interface MachineGitProvider {
  status(): Promise<{ connected: boolean; repositories: string[] }>;
  issueReadToken(repository: string): Promise<string>;
  issueScopedToken?(input: {
    repository: string;
    operation: GitHubAppOperation;
    runId?: string;
  }): Promise<{ token: string; expiresAt: string }>;
}

const providers = new WeakMap<DbConnection, MachineGitProvider>();

export function registerMachineGitProvider(
  db: DbConnection,
  provider: MachineGitProvider,
) {
  providers.set(db, {
    status: () => provider.status(),
    issueReadToken: (repo) => provider.issueReadToken(repo),
    ...(provider.issueScopedToken
      ? {
          issueScopedToken: (input) => provider.issueScopedToken!(input),
        }
      : {}),
  });
}

export function machineGitProvider(db: DbConnection) {
  return providers.get(db);
}

export { githubRepositoryIdentity } from "@omnyo/host-daemon-contract";

export function githubGitConfiguration(
  repo?: string,
): HostDaemonContributedEnvEntry[] {
  if (repo !== undefined && !gitHubAppRepositorySchema.safeParse(repo).success)
    return [];

  const pathCheck =
    repo === undefined
      ? ""
      : 'case "$(printf %s "$path" | LC_ALL=C tr A-Z a-z)" in "' +
        repo +
        '"|"' +
        repo +
        '.git") ;; *) exit 0 ;; esac; ';

  const helper =
    '!f() { test "$1" = get || exit 0; protocol=; host=; path=; while IFS= read -r line && test -n "$line"; do case "$line" in protocol=*) protocol=${line#protocol=} ;; host=*) host=${line#host=} ;; path=*) path=${line#path=} ;; esac; done; ' +
    pathCheck +
    'if test "$protocol" = https && test "$host" = github.com && test -n "$GH_TOKEN"; then printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"; fi; }; f';

  const config: [string, string][] = [
    ["credential.https://github.com.helper", ""],
    ["credential.https://github.com.helper", helper],
    ["url.https://github.com/.insteadOf", "git@github.com:"],
    ["url.https://github.com/.insteadOf", "ssh://git@github.com/"],
  ];

  if (repo !== undefined)
    config.push(
      ["credential.https://github.com.useHttpPath", "true"],
      ["http.https://github.com.followRedirects", "false"],
      ["credential.https://github.com.interactive", "false"],
    );

  const env: Record<string, string> = {
    GIT_CONFIG_COUNT: String(config.length),
  };

  config.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });

  return Object.entries(env).map(([name, value]) => ({
    name,
    value,
    source: { core: "machine-git" },
    reason: "GitHub HTTPS authentication",
  }));
}

export interface GitCredentialScope {
  readonly principalKey: string;
  readonly repo: string;
}

export interface BrokerGitHubTokenScope {
  readonly principalKey: string;
  readonly repo: string;
  readonly operation: GitHubAppOperation;
  readonly runId?: string;
}

export type BrokerGitHubTokenResult =
  | {
      readonly ok: true;
      readonly token: string;
      readonly expiresAt: string | null;
      readonly repository: string;
      readonly operation: GitHubAppOperation;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "provider_unavailable"
        | "forbidden"
        | "invalid_repository"
        | "operation_denied"
        | "invalid_token"
        | "issue_failed";
    };

export async function resolveBrokerGitHubToken(
  scope: BrokerGitHubTokenScope | undefined,
  provider?: MachineGitProvider,
): Promise<BrokerGitHubTokenResult> {
  if (!provider) return { ok: false, reason: "provider_unavailable" };

  if (scope?.principalKey !== "local-owner")
    return { ok: false, reason: "forbidden" };

  if (!gitHubAppRepositorySchema.safeParse(scope.repo).success)
    return { ok: false, reason: "invalid_repository" };

  if (!BROKER_ALLOWED_GITHUB_OPERATIONS.has(scope.operation))
    return { ok: false, reason: "operation_denied" };

  const repository = scope.repo.toLowerCase();

  try {
    if (provider.issueScopedToken) {
      const grant = await provider.issueScopedToken({
        repository,
        operation: scope.operation,
        ...(scope.runId !== undefined ? { runId: scope.runId } : {}),
      });

      if (!/^[!-~]+$/u.test(grant.token))
        return { ok: false, reason: "invalid_token" };

      return {
        ok: true,
        token: grant.token,
        expiresAt: grant.expiresAt,
        repository,
        operation: scope.operation,
      };
    }

    if (scope.operation !== "clone")
      return { ok: false, reason: "operation_denied" };

    const token = await provider.issueReadToken(repository);

    if (!/^[!-~]+$/u.test(token)) return { ok: false, reason: "invalid_token" };

    return {
      ok: true,
      token,
      expiresAt: null,
      repository,
      operation: scope.operation,
    };
  } catch {
    return { ok: false, reason: "issue_failed" };
  }
}

export async function resolveGitCredentials(
  scope?: GitCredentialScope,
  provider?: MachineGitProvider,
): Promise<HostDaemonContributedEnvEntry[]> {
  if (
    !provider ||
    scope?.principalKey !== "local-owner" ||
    !gitHubAppRepositorySchema.safeParse(scope.repo).success
  )
    return [];

  try {
    const token = await provider.issueReadToken(scope.repo);

    if (!/^[!-~]+$/u.test(token)) return [];

    return [
      ...githubGitConfiguration(scope.repo),
      {
        name: "GH_TOKEN",
        value: token,
        source: { core: "machine-git" },
        reason: "Read-only GitHub App access to a single repository",
      },
    ];
  } catch {
    return [];
  }
}

export async function machineGitHealth(
  provider?: MachineGitProvider,
  repo?: string | null,
) {
  const unavailable = (statusMessage: string) => ({
    status: "not configured" as const,
    statusMessage,
  });

  if (!provider) return unavailable("GitHub App integration is unavailable.");

  if (repo === null)
    return unavailable("This project has no supported GitHub remote.");

  try {
    const { connected, repositories } = await provider.status();

    if (!connected)
      return unavailable(
        "Connect a GitHub App and grant access to the repository.",
      );

    if (
      !repositories.length ||
      (repo && !repositories.some((name) => name.toLowerCase() === repo))
    )
      return unavailable("Grant the GitHub App access to this repository.");

    return {
      status: "ready" as const,
      statusMessage:
        "Remote clones use a read-only GitHub App token for one repository. Shells and pushes use local authentication.",
    };
  } catch {
    return unavailable(
      "Could not verify GitHub App access. Check the connection and try again.",
    );
  }
}

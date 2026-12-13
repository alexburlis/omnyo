import type { DbConnection } from "@omnyo/db";
import type { HostDaemonContributedEnvEntry } from "@omnyo/host-daemon-contract";
import { gitHubAppRepositorySchema } from "@omnyo/server-contract/github-app";

export interface MachineGitProvider {
  status(): Promise<{ connected: boolean; repositories: string[] }>;
  issueReadToken(repository: string): Promise<string>;
}

const providers = new WeakMap<DbConnection, MachineGitProvider>();

export function registerMachineGitProvider(
  db: DbConnection,
  provider: MachineGitProvider,
) {
  providers.set(db, {
    status: () => provider.status(),
    issueReadToken: (repo) => provider.issueReadToken(repo),
  });
}

export function machineGitProvider(db: DbConnection) {
  return providers.get(db);
}

export function githubRepositoryIdentity(remote: string | null): string | null {
  if (!remote) return null;

  const path =
    /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([a-z0-9._-]+\/[a-z0-9._-]+)\/?$/i.exec(
      remote,
    )?.[1];

  if (!path) return null;
  const repo = path.replace(/\.git$/i, "").toLowerCase();

  return gitHubAppRepositorySchema.safeParse(repo).success ? repo : null;
}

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

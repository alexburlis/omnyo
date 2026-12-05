import {
  createAsyncTtlMemo,
  type AsyncTtlMemo,
} from "../lib/async-ttl-memo.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { HostDaemonContributedEnvEntry } from "@omnyo/host-daemon-contract";
import { z } from "zod";

const exec = promisify(execFile);

const githubCredentialHelper =
  '!f() { test "$1" = get || exit 0; protocol=; host=; while IFS= read -r line && test -n "$line"; do case "$line" in protocol=*) protocol=${line#protocol=} ;; host=*) host=${line#host=} ;; esac; done; if test "$protocol" = https && test "$host" = github.com && test -n "$GH_TOKEN"; then printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"; fi; }; f';

const gitConfig = [
  ["credential.https://github.com.helper", ""],
  ["credential.https://github.com.helper", githubCredentialHelper],
  ["url.https://github.com/.insteadOf", "git@github.com:"],
  ["url.https://github.com/.insteadOf", "ssh://git@github.com/"],
] as const;

const identitySchema = z.object({
  login: z.string().regex(/^[a-zA-Z0-9-]+$/u),
  id: z.number().int().positive(),
  email: z.email().nullable(),
});

async function runGh(args: string[]): Promise<string> {
  const { stdout } = await exec("gh", args, {
    timeout: 15_000,
    maxBuffer: 1024 * 1024,
  });

  return stdout;
}

export function githubGitConfiguration(): HostDaemonContributedEnvEntry[] {
  const configEnv: Record<string, string> = {
    GIT_CONFIG_COUNT: String(gitConfig.length),
  };

  gitConfig.forEach(([key, value], index) => {
    configEnv[`GIT_CONFIG_KEY_${index}`] = key;
    configEnv[`GIT_CONFIG_VALUE_${index}`] = value;
  });

  return Object.entries(configEnv).map<HostDaemonContributedEnvEntry>(
    ([name, value]) => ({
      name,
      value,
      source: { core: "machine-git" },
      reason: "GitHub HTTPS authentication",
    }),
  );
}

async function loadGitCredentials(
  run = runGh,
): Promise<HostDaemonContributedEnvEntry[]> {
  try {
    const [rawToken, rawUser] = await Promise.all([
      run(["auth", "token", "--hostname", "github.com"]),
      run(["api", "--hostname", "github.com", "user"]),
    ]);

    const token = z
      .string()
      .trim()
      .min(1)
      .regex(/^[^\s\x00]+$/u)
      .parse(rawToken);

    const user = identitySchema.parse(JSON.parse(rawUser));

    const email =
      user.email ?? `${user.id}+${user.login}@users.noreply.github.com`;

    return [
      ...githubGitConfiguration(),
      ...Object.entries({
        GH_TOKEN: token,
        GIT_AUTHOR_NAME: user.login,
        GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_NAME: user.login,
        GIT_COMMITTER_EMAIL: email,
      }).map<HostDaemonContributedEnvEntry>(([name, value]) => ({
        name,
        value,
        source: { core: "machine-git" },
        reason: "GitHub credentials from the server gh login",
      })),
    ];
  } catch {
    return [];
  }
}

export interface GitCredentialScope {
  readonly principalKey: string;
  readonly connectionId: string;
  readonly repo: string;
}

export function githubRepositoryIdentity(remote: string | null): string | null {
  if (remote === null) return null;
  let path: string;
  const scp = /^git@github\.com:([^?#]+)$/iu.exec(remote);

  if (scp?.[1]) path = scp[1];
  else {
    try {
      const url = new URL(remote);

      if (
        url.hostname.toLowerCase() !== "github.com" ||
        url.password ||
        url.search ||
        url.hash ||
        url.port ||
        (url.protocol !== "https:" && url.protocol !== "ssh:") ||
        (url.username && (url.protocol !== "ssh:" || url.username !== "git"))
      )
        return null;
      path = url.pathname.slice(1);
    } catch {
      return null;
    }
  }

  const repo = path.replace(/\.git$/iu, "").replace(/\/$/u, "");

  return /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/u.test(
    repo,
  )
    ? repo.toLowerCase()
    : null;
}

const ownerHealthScope: GitCredentialScope = {
  principalKey: "local-owner",
  connectionId: "server-gh",
  repo: "health",
};

type GitEntries = HostDaemonContributedEnvEntry[];

const credentialCaches = new WeakMap<
  typeof runGh,
  AsyncTtlMemo<string, GitEntries>
>();

async function cachedGitCredentials(
  scope: GitCredentialScope,
  run: typeof runGh,
  refresh: boolean,
) {
  if (
    scope.principalKey !== "local-owner" ||
    scope.connectionId !== "server-gh" ||
    (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/u.test(
      scope.repo,
    ) &&
      !(refresh && scope === ownerHealthScope))
  )
    return [];

  let cache = credentialCaches.get(run);

  if (!cache) {
    cache = createAsyncTtlMemo({
      maxEntries: 1_024,
      ttlMs: (entries) => (entries.length ? 60_000 : 5_000),
      staleWhileRevalidate: true,
    });
    credentialCaches.set(run, cache);
  }

  const key = JSON.stringify([
    scope.principalKey,
    scope.connectionId,
    scope.repo,
  ]);

  return structuredClone(
    await cache.run(key, () => loadGitCredentials(run), refresh),
  );
}

export async function resolveGitCredentials(
  scope?: GitCredentialScope,
  run = runGh,
): Promise<GitEntries> {
  return scope ? cachedGitCredentials(scope, run, false) : [];
}

export async function machineGitHealth(run = runGh) {
  credentialCaches.get(run)?.clear();
  const entries = await cachedGitCredentials(ownerHealthScope, run, true);

  return {
    status: entries.length ? ("ready" as const) : ("not configured" as const),
    statusMessage: entries.length
      ? "Generated using gh auth token --hostname github.com."
      : "gh is not logged in on the server",
  };
}

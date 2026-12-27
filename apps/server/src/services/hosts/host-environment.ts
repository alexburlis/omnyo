import { getAppSettings, getHost, getProject, getSessionById } from "@omnyo/db";
import type { GitHubAppOperation } from "@omnyo/server-contract/github-app";
import { resolveUserMachineEnvironment } from "../machines/environment-settings.js";
import type { AppDeps } from "../../types.js";
import type { HostDaemonContributedEnvEntry } from "@omnyo/host-daemon-contract";
import {
  githubGitConfiguration,
  githubRepositoryIdentity,
  resolveBrokerGitHubToken,
  resolveGitCredentials,
  machineGitProvider,
} from "../machines/git-credentials.js";
import { readPrimaryHostIdFromDataDir } from "./primary-host-id.js";
import { activeUseGrants } from "./host-sharing.js";

type HostEnvironmentContext = {
  hostId: string;
  projectId: string | null;
  run?: {
    actorUserId: string;
    cloneRemote?: string;
    operation?: GitHubAppOperation;
  };
};

export function canHostReceiveBrokerGitHubToken(
  deps: Pick<AppDeps, "db"> & {
    config: Pick<AppDeps["config"], "dataDir">;
    hub?: Pick<
      AppDeps["hub"],
      "getDaemonSessionIdForHost" | "getVerifiedDaemonIsolation"
    >;
  },
  args: {
    hostId: string;
    projectId: string | null;
    repo: string | null;
    allowPrimaryHost?: boolean;
    requireProject?: boolean;
    requireActiveSession?: boolean;
    expectedSessionId?: string | null;
  },
): boolean {
  const { db, hub } = deps;
  const { hostId, projectId, repo } = args;
  const requireActiveSession = args.requireActiveSession ?? true;

  if (!repo || !getAppSettings(db).machineGitCredentialsEnabled) return false;

  if (
    args.allowPrimaryHost !== true &&
    readPrimaryHostIdFromDataDir(deps.config) === hostId
  )
    return false;

  if (activeUseGrants(db, [hostId]).length !== 0) return false;

  const session = hub?.getDaemonSessionIdForHost(hostId) ?? null;

  if (
    args.expectedSessionId !== undefined &&
    session !== args.expectedSessionId
  )
    return false;

  if (requireActiveSession || session !== null) {
    if (!hub || !session || hub.getVerifiedDaemonIsolation(session) !== null)
      return false;

    const lease = getSessionById(db, { sessionId: session });

    if (
      lease?.hostId !== hostId ||
      lease.status !== "active" ||
      lease.leaseExpiresAt <= Date.now()
    )
      return false;
  }

  const currentHost = getHost(db, hostId);

  if (
    currentHost?.ownerUserId !== "local-owner" ||
    currentHost.destroyedAt !== null
  )
    return false;

  if (projectId !== null) {
    const project = getProject(db, projectId);

    if (
      project === null ||
      project.ownerUserId !== "local-owner" ||
      project.deletedAt !== null ||
      project.gitRemoteUrl === null ||
      githubRepositoryIdentity(project.gitRemoteUrl) !== repo.toLowerCase()
    )
      return false;
  } else if (args.requireProject !== false) {
    return false;
  }

  return true;
}

export async function resolveHostEnvironment(
  deps: Pick<AppDeps, "db" | "vault"> & {
    config: Pick<AppDeps["config"], "dataDir">;
    hub?: Pick<
      AppDeps["hub"],
      "getDaemonSessionIdForHost" | "getVerifiedDaemonIsolation"
    >;
  },
  context: HostEnvironmentContext,
): Promise<HostDaemonContributedEnvEntry[]> {
  const host = getHost(deps.db, context.hostId);

  if (!host || host.destroyedAt !== null) return [];

  if (
    context.run?.actorUserId !== "local-owner" ||
    host.ownerUserId !== "local-owner"
  )
    return [];
  const session = deps.hub?.getDaemonSessionIdForHost(host.id) ?? null;

  if (session && deps.hub?.getVerifiedDaemonIsolation(session) === "sandboxed")
    return [];

  const repo = githubRepositoryIdentity(context.run.cloneRemote ?? null);
  const { db } = deps;
  const { hostId, projectId } = context;

  const canReceiveGrant = () =>
    canHostReceiveBrokerGitHubToken(deps, {
      hostId,
      projectId,
      repo,
      allowPrimaryHost: false,
      requireProject: true,
      requireActiveSession: true,
      expectedSessionId: session,
    });

  const [global, project] = await Promise.all([
    resolveUserMachineEnvironment(db, deps.vault),
    projectId === null
      ? []
      : resolveUserMachineEnvironment(db, deps.vault, projectId),
  ]);

  const user = mergeHostAndProviderEnvironment(global, project);

  if (user.some((entry) => entry.name === "GH_TOKEN"))
    return mergeHostAndProviderEnvironment(githubGitConfiguration(), user);

  if (!repo || !canReceiveGrant()) return user;

  const operation = context.run.operation;
  const provider = machineGitProvider(db);

  let builtIn: HostDaemonContributedEnvEntry[] = [];

  if (operation !== undefined && operation !== "clone") {
    const grant = await resolveBrokerGitHubToken(
      { principalKey: context.run.actorUserId, repo, operation },
      provider,
    );

    if (grant.ok) {
      builtIn = [
        ...githubGitConfiguration(repo),
        {
          name: "GH_TOKEN",
          value: grant.token,
          source: { core: "machine-git" },
          reason: `Short-lived GitHub App access (${operation}) for a single repository`,
        },
      ];
    }
  } else {
    builtIn = await resolveGitCredentials(
      { principalKey: context.run.actorUserId, repo },
      provider,
    );
  }

  if (!builtIn.length || !canReceiveGrant()) return user;

  return mergeHostAndProviderEnvironment(builtIn, user);
}

export function mergeHostAndProviderEnvironment(
  host: readonly HostDaemonContributedEnvEntry[],
  provider: readonly HostDaemonContributedEnvEntry[],
): HostDaemonContributedEnvEntry[] {
  const providerNames = new Set(provider.map((entry) => entry.name));

  return [
    ...host.filter((entry) => !providerNames.has(entry.name)),
    ...provider,
  ];
}

import { getAppSettings, getHost, getProject, getSessionById } from "@omnyo/db";
import { resolveUserMachineEnvironment } from "../machines/environment-settings.js";
import type { AppDeps } from "../../types.js";
import type { HostDaemonContributedEnvEntry } from "@omnyo/host-daemon-contract";
import {
  githubGitConfiguration,
  githubRepositoryIdentity,
  resolveGitCredentials,
  machineGitProvider,
} from "../machines/git-credentials.js";
import { readPrimaryHostIdFromDataDir } from "./primary-host-id.js";
import { activeUseGrants } from "./host-sharing.js";

type HostEnvironmentContext = {
  hostId: string;
  projectId: string | null;
  run?: { actorUserId: string; cloneRemote?: string };
};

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
  const session = deps.hub?.getDaemonSessionIdForHost(host.id);

  if (session && deps.hub?.getVerifiedDaemonIsolation(session) === "sandboxed")
    return [];

  const repo = githubRepositoryIdentity(context.run.cloneRemote ?? null);
  const { db, hub } = deps;
  const { hostId, projectId } = context;

  function canReceiveGrant() {
    if (
      !session ||
      !hub ||
      !projectId ||
      !repo ||
      hub.getDaemonSessionIdForHost(hostId) !== session ||
      hub.getVerifiedDaemonIsolation(session) !== null ||
      !getAppSettings(db).machineGitCredentialsEnabled ||
      readPrimaryHostIdFromDataDir(deps.config) === hostId ||
      activeUseGrants(db, [hostId]).length !== 0
    )
      return false;
    const currentHost = getHost(db, hostId);
    const project = getProject(db, projectId);
    const lease = getSessionById(db, { sessionId: session });

    return (
      currentHost?.ownerUserId === "local-owner" &&
      currentHost.destroyedAt === null &&
      lease?.hostId === hostId &&
      lease.status === "active" &&
      lease.leaseExpiresAt > Date.now() &&
      project !== null &&
      (project.gitRemoteUrl === null ||
        githubRepositoryIdentity(project.gitRemoteUrl) === repo)
    );
  }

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

  const builtIn = await resolveGitCredentials(
    { principalKey: context.run.actorUserId, repo },
    machineGitProvider(db),
  );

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

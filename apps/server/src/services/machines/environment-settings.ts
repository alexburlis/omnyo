import {
  githubRepositoryIdentity,
  machineGitHealth,
  machineGitProvider,
} from "./git-credentials.js";
import { getAppSettings, getProject, type DbConnection } from "@omnyo/db";
import type { SecretVault } from "../secret-storage/index.js";
import {
  readMachineEnvironment,
  decryptMachineEnvironment,
} from "./environment-storage.js";
import type { HostDaemonContributedEnvEntry } from "@omnyo/host-daemon-contract";

export { replaceMachineEnvironment } from "./environment-storage.js";

export async function resolveUserMachineEnvironment(
  db: DbConnection,
  vault: SecretVault,
  projectId: string | null = null,
): Promise<HostDaemonContributedEnvEntry[]> {
  const rows = readMachineEnvironment(db, projectId);

  return Promise.all(
    rows.map(async (row) => ({
      name: row.name,
      value: await decryptMachineEnvironment(vault, row),
      reason:
        row.note ??
        (projectId === null
          ? "Global machine environment setting"
          : "Project machine environment setting"),
      source: {
        core:
          projectId === null ? "machine-environment" : "project-environment",
      },
    })),
  );
}

function maskedVariables(db: DbConnection, projectId: string | null = null) {
  return readMachineEnvironment(db, projectId).map(({ name, note }) => ({
    name,
    note,
    value: null,
    secret: true as const,
  }));
}

async function gitStatus(
  db: DbConnection,
  variables: readonly { name: string }[],
  projectId?: string,
) {
  if (variables.some((row) => row.name === "GH_TOKEN"))
    return {
      status: "overridden" as const,
      statusMessage: "A custom GH_TOKEN overrides automatic access.",
    };

  if (!getAppSettings(db).machineGitCredentialsEnabled)
    return {
      status: "disabled" as const,
      statusMessage: "Automatic GitHub credentials are disabled.",
    };

  const repo =
    projectId === undefined
      ? undefined
      : githubRepositoryIdentity(
          getProject(db, projectId)?.gitRemoteUrl ?? null,
        );

  const health = await machineGitHealth(machineGitProvider(db), repo);

  return {
    status:
      health.status === "ready"
        ? ("logged in" as const)
        : ("not logged in" as const),
    statusMessage: health.statusMessage,
  };
}

export async function machineEnvironmentView(db: DbConnection) {
  const variables = maskedVariables(db);

  return { variables, builtInGit: await gitStatus(db, variables) };
}

export async function projectMachineEnvironmentView(
  db: DbConnection,
  projectId: string,
) {
  const variables = maskedVariables(db, projectId);
  const inheritedVariables = maskedVariables(db);

  return {
    variables,
    inheritedVariables,
    builtInGit: await gitStatus(
      db,
      [...variables, ...inheritedVariables],
      projectId,
    ),
  };
}

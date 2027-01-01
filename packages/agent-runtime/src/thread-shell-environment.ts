import { SESSION_CONTEXT_KEYS } from "@omnyo/provider-bridge-protocol/bridge-kit";
import { redactCredentialText } from "@omnyo/domain";
import type {
  AgentRuntimeContributedEnvEntry,
  AgentRuntimeShellEnvironment,
} from "./types.js";

const reserved = new Set<string>([...SESSION_CONTEXT_KEYS, "OMNYO_THREAD_ID"]);

interface ThreadShellEnvironmentArgs {
  environmentId: string;
  projectId?: string;
  threadStoragePath?: string;
  threadId: string;
}

interface BuildThreadShellEnvironmentArgs extends ThreadShellEnvironmentArgs {
  baseShellEnv: AgentRuntimeShellEnvironment | undefined;
}

export function buildThreadShellEnvironment(
  args: BuildThreadShellEnvironmentArgs,
): Record<string, string> {
  return {
    ...(args.baseShellEnv ?? {}),
    ...(args.projectId ? { OMNYO_PROJECT_ID: args.projectId } : {}),
    ...(args.threadStoragePath
      ? { OMNYO_THREAD_STORAGE: args.threadStoragePath }
      : {}),
    OMNYO_THREAD_ID: args.threadId,
    OMNYO_ENVIRONMENT_ID: args.environmentId,
  };
}

export interface ResolvedThreadEnvironmentEntry {
  name: string;
  source:
    | "shell"
    | { plugin: string }
    | { core: "machine-git" | "machine-environment" | "project-environment" };
  value: string | { masked: true };
  reason?: string;
}

export interface DroppedThreadEnvironmentContribution {
  name: string;
  plugin: string;
}

interface ResolveThreadEnvironmentArgs extends ThreadShellEnvironmentArgs {
  baseShellEnv: AgentRuntimeShellEnvironment | undefined;
  contributedEnv: readonly AgentRuntimeContributedEnvEntry[];
}

export function resolveContributedEnvValue(
  entry: Pick<AgentRuntimeContributedEnvEntry, "name" | "value">,
  serverUrl: string | undefined,
): string | null {
  if (typeof entry.value === "string") {
    return entry.value;
  }

  if (serverUrl === undefined) {
    return null;
  }

  return `${serverUrl}${entry.value.serverPath}`;
}

export function resolveThreadEnvironment(args: ResolveThreadEnvironmentArgs): {
  droppedContributions: DroppedThreadEnvironmentContribution[];
  envVars: Record<string, string>;
  entries: ResolvedThreadEnvironmentEntry[];
} {
  const envVars = buildThreadShellEnvironment(args);
  const droppedContributions: DroppedThreadEnvironmentContribution[] = [];

  const entries: ResolvedThreadEnvironmentEntry[] = Object.entries(envVars).map(
    ([name]) => ({ name, source: "shell", value: { masked: true } }),
  );

  for (const contribution of args.contributedEnv) {
    if (reserved.has(contribution.name.toUpperCase())) continue;

    const resolvedValue = resolveContributedEnvValue(
      contribution,
      args.baseShellEnv?.OMNYO_SERVER_URL,
    );

    if (resolvedValue === null) {
      entries.push({
        name: contribution.name,
        source: contribution.source,
        value: { masked: true },
        reason: `${redactCredentialText(contribution.reason, Object.values(envVars))} (dropped: no OMNYO_SERVER_URL)`,
      });
      droppedContributions.push({
        name: contribution.name,
        plugin:
          "plugin" in contribution.source
            ? contribution.source.plugin
            : contribution.source.core,
      });
      continue;
    }

    envVars[contribution.name] = resolvedValue;

    const existingIndex = entries.findIndex(
      (entry) => entry.name === contribution.name,
    );

    if (existingIndex !== -1) entries.splice(existingIndex, 1);
    entries.push({
      name: contribution.name,
      source: contribution.source,
      value: { masked: true },
      reason: redactCredentialText(contribution.reason, Object.values(envVars)),
    });
  }

  return { droppedContributions, envVars, entries };
}

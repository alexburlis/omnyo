import { createHash } from "node:crypto";
import type {
  AgentRuntimeBridgeLaunch,
  AgentRuntimeSkillRoot,
} from "./types.js";

type StableJsonValue =
  | string
  | number
  | boolean
  | null
  | StableJsonValue[]
  | { [key: string]: StableJsonValue };

function toStableJsonValue(value: unknown): StableJsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => toStableJsonValue(item));
  }

  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter((entry) => entry[1] !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entryValue]) => [key, toStableJsonValue(entryValue)]),
    );
  }

  throw new Error(`Cannot fingerprint value of type ${typeof value}.`);
}

function fingerprintStableJson(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(toStableJsonValue(value)))
    .digest("hex")
    .slice(0, 16);
}

type BridgeLaunchProcessKeyInput = Pick<
  AgentRuntimeBridgeLaunch,
  "capabilities" | "providerOptions"
> & { source: Pick<AgentRuntimeBridgeLaunch["source"], "digest"> };

export function bridgeLaunchProcessKey(
  bridgeLaunch: BridgeLaunchProcessKeyInput,
): string {
  return `${bridgeLaunch.source.digest.slice(0, 16)}.${fingerprintStableJson({
    capabilities: bridgeLaunch.capabilities,
    providerOptions: bridgeLaunch.providerOptions,
  })}`;
}

interface ProviderProcessKeyArgs {
  bridgeLaunchKey: string;
  providerId: string;
  skillRoots: readonly AgentRuntimeSkillRoot[];
}

export function providerProcessKey(args: ProviderProcessKeyArgs): string {
  const catalogKey =
    args.skillRoots.length === 0
      ? ""
      : `#skills:${createHash("sha256").update(JSON.stringify(args.skillRoots)).digest("hex")}`;

  return `${args.providerId}#bridge:${args.bridgeLaunchKey}${catalogKey}`;
}

const ACP_POOLED_PLUGIN_ID = "omnyo--provider-acp-next";

export const HOST_POOLED_BRIDGE_PLUGIN_IDS = new Set<string>([
  "provider-codex",
  "provider-claude-code",
  ACP_POOLED_PLUGIN_ID,
  "provider-pi",
]);

export const HOST_POOLED_SKILLS_RECONFIGURE_PLUGIN_IDS = new Set<string>([
  "provider-codex",
  "provider-claude-code",
  ACP_POOLED_PLUGIN_ID,
  "provider-pi",
]);

export function canPoolBridgeLaunchOnHost(
  bridgeLaunch: Pick<AgentRuntimeBridgeLaunch, "pluginId">,
): boolean {
  return HOST_POOLED_BRIDGE_PLUGIN_IDS.has(bridgeLaunch.pluginId);
}

export function canReconfigurePooledSkillRoots(
  bridgeLaunch: Pick<AgentRuntimeBridgeLaunch, "pluginId">,
): boolean {
  return HOST_POOLED_SKILLS_RECONFIGURE_PLUGIN_IDS.has(bridgeLaunch.pluginId);
}

interface HostBridgePoolKeyArgs {
  bridgeBundleDir: string | undefined;
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  bridgeNodeEnv?: Record<string, string>;
  bridgeNodeExecutablePath?: string;
  confinementKey: string;
  env: Record<string, string> | undefined;
  providerId: string;
  resolvedEnvPassthrough: Record<string, string>;
  shellEnvGeneration: number;
  skillRoots: readonly AgentRuntimeSkillRoot[];
}

export function hostBridgePoolKey(args: HostBridgePoolKeyArgs): string {
  const poolAcrossProviders =
    args.bridgeLaunch.pluginId === ACP_POOLED_PLUGIN_ID;

  const baseKey = providerProcessKey({
    bridgeLaunchKey: bridgeLaunchProcessKey(
      poolAcrossProviders
        ? { ...args.bridgeLaunch, providerOptions: {} }
        : args.bridgeLaunch,
    ),
    providerId: poolAcrossProviders
      ? args.bridgeLaunch.pluginId
      : args.providerId,
    skillRoots: canReconfigurePooledSkillRoots(args.bridgeLaunch)
      ? []
      : args.skillRoots,
  });

  const hostFingerprint = fingerprintStableJson({
    artifactPath: args.bridgeLaunch.source.artifactPath,
    bridgeBundleDir: args.bridgeBundleDir ?? null,
    bridgeNodeEnv: args.bridgeNodeEnv ?? null,
    bridgeNodeExecutablePath: args.bridgeNodeExecutablePath ?? null,
    confinementKey: args.confinementKey,
    dataDir: args.bridgeLaunch.dataDir,
    env: args.env ?? null,
    pluginId: args.bridgeLaunch.pluginId,
    resolvedEnvPassthrough: args.resolvedEnvPassthrough,
    shellEnvGeneration: args.shellEnvGeneration,
  });

  return `${baseKey}#pool:${hostFingerprint}`;
}

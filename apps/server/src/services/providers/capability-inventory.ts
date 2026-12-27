import {
  getHost,
  getNativeClaudeProfileDefault,
  getNativeClaudeProfilesOwnerPilot,
  getSessionById,
} from "@omnyo/db";
import type {
  CapabilityRow,
  EnvironmentCapabilities,
} from "@omnyo/server-contract";
import type { HostInventory } from "@omnyo/host-daemon-contract";
import { z } from "zod";
import type { AppDeps } from "../../types.js";
import { assertUsableHostId } from "../hosts/primary-host.js";
import { callHostOnlineRpc } from "../hosts/online-rpc.js";
import {
  requireReadyEnvironment,
  requireProject,
} from "../lib/entity-lookup.js";
import {
  listPluginAgentTools,
  resolvePluginProviderEnvHealth,
} from "../plugins/plugin-agent-contributions.js";
import { resolveBridgeLaunchForProviderId } from "../system/provider-bridge-launch.js";
import { hostSupportStatus } from "./claude-profiles.js";

const launch = z.object({
  command: z.string().min(1),
  cwd: z.string().optional(),
});

const names = { codex: "Codex", "claude-code": "Claude Code" };

const sources = {
  "claude-user": "Claude user",
  "claude-local": "Claude project",
  workspace: "Workspace · Claude / ACP",
  "codex-user": "Codex user",
  "codex-project": "Codex project",
};

const unknown = {
  account: "Unverified",
  version: null,
  installed: "unknown",
  configured: "unknown",
  authorized: "unknown",
  interactive: "unknown",
  unattended: "unknown",
  observed: "unknown",
} as const;

function scope(deps: AppDeps, id: string, userId: string) {
  const env = requireReadyEnvironment(deps.db, id, userId);
  requireProject(deps.db, env.projectId, userId);
  const hostId = env.hostId;
  assertUsableHostId(deps, { hostId, ownerUserId: userId });
  const host = getHost(deps.db, hostId)!;
  const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);

  const session =
    sessionId === null ? null : getSessionById(deps.db, { sessionId });

  const profiles = getNativeClaudeProfilesOwnerPilot(deps.db)
    ? hostSupportStatus(deps, hostId)
    : "disabled";

  const registry = deps.providerRegistry;
  const disabled = registry.disabledProviderIds();
  const tools = listPluginAgentTools();

  const fingerprint = JSON.stringify([
    hostId,
    host.maxPermissionMode,
    host.executionEnabled,
    host.phase,
    host.availability,
    env.projectId,
    env.path,
    env.updatedAt,
    sessionId,
    session?.status,
    session?.protocolVersion,
    profiles,
    ...[null, env.projectId].map((projectId) =>
      getNativeClaudeProfileDefault(deps.db, { hostId, projectId }),
    ),
    registry.getRegistrationRevision(),
    registry
      .list()
      .filter((p) => p.pluginId === "omnyo--provider-acp-next")
      .map((p) => [p.info.id, p.bridgeOptions.acpLaunchSpec]),
    [...disabled],
    tools.map((t) => [t.pluginId, t.tool.name]),
  ]);

  return {
    env,
    hostId,
    host,
    sessionId,
    session,
    profiles,
    disabled,
    tools,
    fingerprint,
    registry,
  };
}

function rows(
  result: HostInventory,
  context: ReturnType<typeof scope>,
  acp: { label: string; enabled: boolean }[],
  providers: { provider: keyof typeof names }[],
  contributedHealth: ReadonlyMap<
    string,
    { label: string; statusMessage: string }
  >,
) {
  const rows: CapabilityRow[] = [];

  for (const provider of Object.keys(names) as (keyof typeof names)[]) {
    const enabled = providers.some((p) => p.provider === provider);

    const entry = enabled
      ? result.providers.find((p) => p.provider === provider)
      : undefined;

    const status = entry?.status ?? "unknown";
    const missing = status === "not_installed";
    const rawNeedsLogin = status === "unauthenticated" || status === "expired";

    const contributed = rawNeedsLogin
      ? contributedHealth.get(provider)
      : undefined;

    const needsLogin = rawNeedsLogin && contributed === undefined;

    const ready =
      (status === "ready" && entry?.version != null) ||
      contributed !== undefined;

    const denied =
      !enabled ||
      context.disabled.has(provider) ||
      !context.host.executionEnabled ||
      context.host.phase !== "active";

    rows.push({
      ...unknown,
      label: names[provider],
      source: "Host · structured chat",
      account: contributed?.label ?? "Default CLI account",
      version: entry?.version ?? null,
      installed: missing
        ? "no"
        : entry?.version || status === "ready"
          ? "yes"
          : "unknown",
      configured: enabled ? "yes" : "no",
      authorized: needsLogin
        ? "no"
        : status === "ready" || contributed !== undefined
          ? "yes"
          : "unknown",
      interactive:
        denied || missing || needsLogin || status === "unsupported_version"
          ? "no"
          : ready
            ? "yes"
            : "unknown",
      unattended:
        denied ||
        context.registry.isInteractiveOnly(provider) ||
        context.host.availability === "away" ||
        needsLogin ||
        missing
          ? "no"
          : "unknown",
      next: denied
        ? "Check provider and machine settings."
        : missing
          ? "Install the CLI in Providers."
          : needsLogin
            ? "Sign in through Providers."
            : status === "unsupported_version"
              ? "Update the CLI."
              : contributed !== undefined
                ? contributed.statusMessage
                : ready
                  ? "Interactive health check passed. A job needs its own access check."
                  : "Check the CLI version and sign-in.",
    });
  }

  for (const [index, entry] of acp.entries()) {
    const present = result.acp[index];
    rows.push({
      ...unknown,
      label: entry.label,
      source: "Active ACP declaration",
      account: "Launcher account",
      configured: "yes",
      installed: present === undefined ? "unknown" : present ? "yes" : "no",
      interactive: entry.enabled && present ? "unknown" : "no",
      unattended: entry.enabled && present ? "unknown" : "no",
      next: !entry.enabled
        ? "Enable in Providers."
        : present
          ? "Launcher found. Authorization and agent support need a separate check."
          : "Check the configured executable.",
    });
  }

  if (result.profiles && context.profiles === "supported") {
    result.profiles.forEach((state, index) => {
      const disabled =
        state === "disabled" ||
        context.disabled.has("claude-code") ||
        !context.host.executionEnabled;

      const version =
        rows.find((r) => r.label === "Claude Code" && r.installed === "yes")
          ?.version ?? null;

      rows.push({
        ...unknown,
        label: "Claude profile " + (index + 1),
        account: "Machine profile",
        source: "Claude Code · native profile",
        version,
        configured: "yes",
        authorized:
          state === "login" ? "no" : state === "ready" ? "yes" : "unknown",
        installed: state === "ready" ? "yes" : "unknown",
        interactive:
          disabled || state === "login"
            ? "no"
            : state === "ready" && version
              ? "yes"
              : "unknown",
        unattended: disabled ? "no" : "unknown",
        next: disabled
          ? "Profile disabled. Review Claude profiles."
          : state === "login"
            ? "Sign in to this profile."
            : "Verify this profile at launch.",
      });
    });
  } else
    rows.push({
      ...unknown,
      label: "Claude profiles",
      account: "Machine profiles",
      source: "Host policy",
      interactive: "no",
      unattended: "no",
      next:
        context.profiles === "disabled"
          ? "Native profiles are disabled."
          : context.profiles === "supported"
            ? "Profile check unavailable."
            : "Native profiles are unsupported on this machine.",
    });
  const groups = new Map<number, typeof result.mcp>();

  for (const entry of result.mcp) {
    const group = groups.get(entry.group) ?? [];
    group.push(entry);
    groups.set(entry.group, group);
  }

  for (const [group, entries] of groups)
    for (const e of entries) {
      rows.push({
        ...unknown,
        label: "MCP " + group,
        source: sources[e.source] + " · " + e.transport,
        configured: e.transport === "unknown" ? "unknown" : "yes",
        interactive: e.disabled ? "no" : "unknown",
        unattended: e.disabled ? "no" : "unknown",
        next:
          (entries.length > 1 ? "Multiple definitions. " : "") +
          (e.disabled
            ? "Disabled in settings."
            : "Verify connection and tools with the owning provider."),
      });
    }

  for (const source of result.unreadable)
    rows.push({
      ...unknown,
      label: "MCP settings",
      source: sources[source],
      next: "Check settings format, size and readability.",
    });
  const owners = new Map<string, number>();
  const numbers = new Map<string, number>();

  for (const { pluginId } of context.tools) {
    if (!owners.has(pluginId)) owners.set(pluginId, owners.size + 1);
    const n = (numbers.get(pluginId) ?? 0) + 1;
    numbers.set(pluginId, n);
    rows.push({
      ...unknown,
      label: "Plugin " + owners.get(pluginId) + " · tool " + n,
      source: "Omnyo server registration",
      account: "Workspace",
      installed: "yes",
      configured: "yes",
      next: "Check access for the current task before use.",
    });
  }

  return rows;
}

export async function readEnvironmentCapabilities(
  deps: AppDeps,
  id: string,
  userId: string,
  signal: AbortSignal,
): Promise<EnvironmentCapabilities> {
  const current = scope(deps, id, userId);
  const { sessionId, session, host, hostId, env } = current;

  if (
    sessionId === null ||
    session?.status !== "active" ||
    session.hostId !== hostId ||
    session.leaseExpiresAt <= Date.now()
  )
    return {
      state:
        host.lastRejectedProtocolVersion !== null ? "unsupported" : "offline",
    };

  if (session.protocolVersion < 272) return { state: "unsupported" };

  const providers = (["codex", "claude-code"] as const).flatMap((provider) => {
    const bridge = resolveBridgeLaunchForProviderId(deps, provider);

    if (!bridge || bridge.pluginId !== "provider-" + provider) return [];

    return [
      {
        provider,
        bridgeLaunch: { ...bridge, providerOptions: {}, envPassthrough: [] },
      },
    ];
  });

  const acp = deps.providerRegistry
    .list()
    .filter((p) => p.pluginId === "omnyo--provider-acp-next")
    .flatMap((p, index) => {
      const spec = launch.safeParse(p.bridgeOptions.acpLaunchSpec);

      return spec.success
        ? [
            {
              label:
                p.info.id === "acp-antigravity"
                  ? "Antigravity · ACP"
                  : "ACP launcher " + (index + 1),
              enabled: !current.disabled.has(p.info.id),
              spec: spec.data,
            },
          ]
        : [];
    });

  if (acp.length > 128) return { state: "unsupported" };

  let invalidated = false;

  const unsubscribe = deps.hub.onChangedMessage((message) => {
    if (
      (message.entity === "system" &&
        message.changes.some((change) =>
          [
            "config-changed",
            "provider-registrations-changed",
            "plugins-changed",
            "team-changed",
          ].includes(change),
        )) ||
      (message.entity === "host" &&
        message.id === hostId &&
        message.changes.some(
          (change) =>
            change === "host-connected" || change === "host-disconnected",
        ))
    )
      invalidated = true;
  });

  const result = await callHostOnlineRpc(deps, {
    hostId,
    expectedSessionId: sessionId,
    timeoutMs: 30_000,
    signal,
    command: {
      type: "host.capabilities_v1",
      workspaceContext: { workspacePath: env.path },
      providers,
      acp: acp.map((p) => p.spec),
      profiles: current.profiles === "supported",
    },
  })
    .catch(() => null)
    .finally(unsubscribe);

  const latest = scope(deps, id, userId);

  if (
    invalidated ||
    current.fingerprint !== latest.fingerprint ||
    !latest.session ||
    latest.session.leaseExpiresAt <= Date.now()
  )
    return { state: "changed" };

  if (
    !result ||
    result.providers.length !== providers.length ||
    result.acp.length !== acp.length ||
    result.providers.some((p, i) => p.provider !== providers[i]?.provider)
  )
    return { state: "unavailable" };

  const contributedHealth = new Map<
    string,
    { label: string; statusMessage: string }
  >();

  await Promise.all(
    result.providers
      .filter(
        (entry) =>
          entry.status === "unauthenticated" || entry.status === "expired",
      )
      .map(async (entry) => {
        const contributed = await resolvePluginProviderEnvHealth({
          providerId: entry.provider,
          hostId,
          actorUserId: userId,
        }).catch(() => null);

        if (contributed !== null) {
          contributedHealth.set(entry.provider, contributed);
        }
      }),
  );

  return {
    state: "current",
    observedAt: Date.now(),
    maximumPermission: host.maxPermissionMode,
    rows: rows(result, current, acp, providers, contributedHealth),
  };
}

import { open, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "smol-toml";
import { resolveExecutable } from "@omnyo/process-utils";
import {
  inventoryResultSchema,
  inventoryVersion,
  type HostInventory,
} from "@omnyo/host-daemon-contract";
import { manageClaudeProfiles } from "../claude-profiles.js";
import {
  type CommandOf,
  type CommandDispatchOptions,
  resolveRuntimeBridgeLaunch,
} from "../command-dispatch-support.js";

type Source = HostInventory["unreadable"][number];

type Probe = CommandOf<"host.capabilities_v1">;

function record(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};

  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Malformed settings");

  return value as Record<string, unknown>;
}

async function entries(source: Source, path: string, cwd: string) {
  const toml = source.startsWith("codex");

  const absolute = resolve(path);

  if ((await realpath(path)) !== absolute) throw new Error("Linked config");

  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );

  let settings: Record<string, unknown>;

  try {
    const stat = await file.stat();

    if (!stat.isFile() || stat.size > 1024 * 1024)
      throw new Error("Invalid config file");
    const buffer = Buffer.alloc(1024 * 1024 + 1);
    const { bytesRead } = await file.read(buffer);

    if (bytesRead !== stat.size) throw new Error("Changed config");
    const content = buffer.toString("utf8", 0, bytesRead);
    settings = record(toml ? parse(content) : JSON.parse(content));
  } finally {
    await file.close();
  }

  if (source === "claude-local")
    settings = record(record(settings.projects)[cwd]);

  const servers = Object.entries(
    record(toml ? settings.mcp_servers : settings.mcpServers),
  );

  if (servers.length > 256) throw new Error("Too many entries");

  return servers.map(([name, value]) => {
    const item = record(value);

    const transport: HostInventory["mcp"][number]["transport"] =
      typeof item.command === "string" && item.command.trim()
        ? "stdio"
        : typeof item.url === "string" && item.url.trim()
          ? item.type === "sse"
            ? "sse"
            : "http"
          : "unknown";

    return {
      source,
      name,
      transport,
      disabled: item.enabled === false || item.disabled === true,
    };
  });
}

export async function inspectMcp(
  cwd: string,
  home: string,
  codexHome = join(home, ".codex"),
  claudeConfig = home,
) {
  const paths: [Source, string][] = [
    ["workspace", join(cwd, ".mcp.json")],
    ["claude-user", join(claudeConfig, ".claude.json")],
    ["claude-local", join(claudeConfig, ".claude.json")],
    ["codex-user", join(codexHome, "config.toml")],
    ["codex-project", join(cwd, ".codex", "config.toml")],
  ];

  const lists = await Promise.allSettled(
    paths.map(([source, path]) => entries(source, path, cwd)),
  );

  const unreadable: Source[] = [];
  const groups = new Map<string, number>();
  const mcp: HostInventory["mcp"] = [];

  for (const [index, list] of lists.entries()) {
    if (list.status === "rejected") {
      if (list.reason?.code !== "ENOENT") unreadable.push(paths[index]![0]);
      continue;
    }

    for (const { name, ...entry } of list.value) {
      if (!groups.has(name)) groups.set(name, groups.size + 1);
      mcp.push({ ...entry, group: groups.get(name)! });
    }
  }

  return { mcp, unreadable };
}

async function probeHealth(
  { provider, bridgeLaunch }: Probe["providers"][number],
  options: CommandDispatchOptions,
): Promise<HostInventory["providers"][number]> {
  const unavailable = { provider, status: "unknown" as const, version: null };

  if (bridgeLaunch.pluginId !== "provider-" + provider) return unavailable;

  try {
    const result = await options.providerHealth({
      providerId: provider,
      bridgeLaunch: await resolveRuntimeBridgeLaunch(bridgeLaunch, options),
    });

    if (!result.supported) return unavailable;

    return {
      provider,
      status: result.health.status,
      version:
        inventoryVersion.safeParse(result.health.installedVersion).data ?? null,
    };
  } catch {
    return unavailable;
  }
}

async function probeProfiles(
  options: CommandDispatchOptions,
): Promise<HostInventory["profiles"]> {
  try {
    const list = await manageClaudeProfiles({ action: "list" }, options);

    if (list.action !== "list" || !list.supported || list.profiles.length > 128)
      return null;

    return list.profiles.map((p) =>
      p.disabledAt
        ? "disabled"
        : p.status === "ready"
          ? "ready"
          : p.status === "sign-in-required"
            ? "login"
            : "unknown",
    );
  } catch {
    return null;
  }
}

export async function inspectCapabilities(
  command: Probe,
  options: CommandDispatchOptions,
) {
  const env = options.runtimeManager.getShellEnv();
  const home = env.HOME || env.USERPROFILE || homedir();

  const [configs, providers, profiles] = await Promise.all([
    inspectMcp(
      command.workspaceContext.workspacePath,
      home,
      env.CODEX_HOME || undefined,
      env.CLAUDE_CONFIG_DIR || undefined,
    ),
    Promise.all(command.providers.map((p) => probeHealth(p, options))),
    command.profiles ? probeProfiles(options) : null,
  ]);

  return inventoryResultSchema.parse({
    ...configs,
    providers,
    profiles,
    acp: command.acp.map(
      (candidate) =>
        resolveExecutable(candidate.command, {
          cwd: candidate.cwd ?? process.cwd(),
          env,
        }) !== undefined,
    ),
  });
}

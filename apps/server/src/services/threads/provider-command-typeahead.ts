import {
  providerCommandSectionRank,
  type CommandListResponse,
  type ProviderCommand,
} from "@omnyo/server-contract";
import type { HostProviderCommand } from "@omnyo/host-daemon-contract";
import type { ProviderRegistration } from "../providers/provider-registry.js";
import type {
  ResolvedSkillCatalogEntry,
  SkillMetadataSource,
} from "../skills/injected-skills.js";

const BUILT_IN_PROVIDER_COMMANDS: ProviderCommand[] = [
  {
    name: "clear",
    source: "command",
    origin: "builtin",
    description: "Start fresh context in this thread",
    argumentHint: null,
  },
  {
    name: "compact",
    source: "command",
    origin: "builtin",
    description: "Compact context",
    argumentHint: null,
  },
];

export function builtinProviderCommands(
  includeCompact: boolean,
): ProviderCommand[] {
  return BUILT_IN_PROVIDER_COMMANDS.filter(
    (command) => command.name !== "compact" || includeCompact,
  );
}

function providerComposerHasSkillsAction(
  composerActions: readonly { kind: string }[],
): boolean {
  return composerActions.some((action) => action.kind === "skills");
}

export function providerHasCommandSurface(
  registration: ProviderRegistration,
): boolean {
  return providerComposerHasSkillsAction(registration.info.composerActions);
}

function toProviderCommand(command: HostProviderCommand): ProviderCommand {
  return {
    name: command.name,
    source: command.source,
    origin: command.origin,
    description: command.description,
    argumentHint: command.argumentHint,
    ...(command.authors && command.authors.length > 0
      ? { authors: command.authors }
      : {}),
    ...(command.source === "skill" && command.installedAt !== undefined
      ? { installedAt: command.installedAt }
      : {}),
  };
}

type CommandSkillEntry =
  | ResolvedSkillCatalogEntry
  | ResolvedSkillCatalogEntry<SkillMetadataSource>;

function toSkillCommand(entry: CommandSkillEntry): ProviderCommand {
  const { provenance, runtimeSource } = entry;

  const authors =
    "authors" in runtimeSource ? runtimeSource.authors : undefined;

  const installedAt =
    provenance.kind !== "builtin" &&
    provenance.kind !== "plugin" &&
    "installedAt" in runtimeSource
      ? runtimeSource.installedAt
      : undefined;

  return {
    name: runtimeSource.name,
    source: "skill",
    origin: provenance.kind === "project" ? "project" : "user",
    description: runtimeSource.description,
    argumentHint: null,
    ...(provenance.kind === "plugin" ? { pluginId: provenance.pluginId } : {}),
    ...(authors && authors.length > 0 ? { authors: [...authors] } : {}),
    ...(installedAt !== undefined ? { installedAt } : {}),
  };
}

function dedupeBySourceAndName(commands: ProviderCommand[]): ProviderCommand[] {
  const byKey = new Map<string, ProviderCommand>();

  for (const command of commands) {
    const key = `${command.source} ${command.name}`;
    const existing = byKey.get(key);

    if (!existing || commandOriginRank(command) > commandOriginRank(existing)) {
      byKey.set(key, command);
    }
  }

  return [...byKey.values()];
}

function commandOriginRank(command: ProviderCommand): number {
  switch (command.origin) {
    case "builtin":
      return 2;
    case "project":
      return 1;
    case "user":
      return 0;
  }
}

function compareCommands(a: ProviderCommand, b: ProviderCommand): number {
  const bySection =
    providerCommandSectionRank(a) - providerCommandSectionRank(b);

  if (bySection !== 0) {
    return bySection;
  }

  return a.name.localeCompare(b.name);
}

interface BuildCommandListResponseArgs {
  commands: HostProviderCommand[];
  includeBuiltinCompact: boolean;
  skillCatalog: readonly CommandSkillEntry[];
}

export function buildCommandListResponse(
  args: BuildCommandListResponseArgs,
): CommandListResponse {
  return {
    commands: dedupeBySourceAndName([
      ...builtinProviderCommands(args.includeBuiltinCompact),
      ...args.skillCatalog.map(toSkillCommand),
      ...args.commands.map(toProviderCommand),
    ]).sort(compareCommands),
  };
}

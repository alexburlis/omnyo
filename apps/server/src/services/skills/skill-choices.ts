import { createHash } from "node:crypto";
import { getHost } from "@omnyo/db";
import type {
  CommandCatalogResponse,
  ProviderCommand,
} from "@omnyo/server-contract";
import type { WorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  available,
  offlineSkills,
  readDeviceSkill,
  sourceLabel,
  type DeviceSkill,
} from "./device-skills.js";
import {
  readSkillTreeManifest,
  type SkillMetadataSource,
  type ResolvedSkillCatalogEntry,
  type SkillCatalogProvenance,
} from "./injected-skills.js";

export interface SkillScope {
  owner: string;
  target: string;
  project: string;
  provider: string;
  environmentId?: string;
  workspace?: string | null;
}

type Choice = NonNullable<ProviderCommand["skillChoices"]>[number];

type Metadata = ResolvedSkillCatalogEntry<SkillMetadataSource>;

export interface SkillSources {
  globals: Metadata[];
  devices: DeviceSkill[];
  blocked: string[];
  devicesIncomplete: boolean;
  globalUnavailable: boolean;
  pending: boolean;
}

export function selectionChanged(): ApiError {
  return new ApiError(
    409,
    "skill_selection_changed",
    "This skill changed or is unavailable. Reconnect its source or choose the skill again.",
  );
}

export function choiceId(
  scope: SkillScope,
  name: string,
  source: SkillCatalogProvenance | DeviceSkill,
) {
  const identity =
    "id" in source
      ? source.id
      : source.kind === "plugin"
        ? ["plugin", source.pluginId]
        : "global";

  return createHash("sha256")
    .update(
      JSON.stringify([
        scope.owner,
        scope.target,
        scope.project,
        scope.provider,
        scope.environmentId ?? null,
        scope.workspace ?? null,
        name,
        identity,
      ]),
    )
    .digest("hex");
}

export function projectChoices(
  deps: WorkSessionDeps,
  scope: SkillScope,
  sources: SkillSources,
  snapshot: CommandCatalogResponse,
): CommandCatalogResponse {
  const { target, owner } = scope;
  const blocked = new Set(sources.blocked);
  const groups = new Map<string, Choice[]>();

  const add = (name: string, item: Choice) => {
    if (blocked.has(name)) return;
    const items = groups.get(name) ?? [];
    items.push(item);
    groups.set(name, items);
  };

  const enabled = available(deps, getHost(deps.db, target), owner);
  const labels = new Map<string, string>();
  const localIds = new Set<string>();

  if (enabled) {
    for (const device of sources.devices) {
      if (labels.has(device.hostId)) continue;
      const host = getHost(deps.db, device.hostId);
      labels.set(
        device.hostId,
        available(deps, host, owner) &&
          device.sessionId === deps.hub.getDaemonSessionIdForHost(device.hostId)
          ? sourceLabel(host)
          : "",
      );
    }
  }

  for (const { runtimeSource: source, provenance } of sources.globals) {
    if (source.sourceType !== "data-dir") continue;
    const plugin = provenance.kind === "plugin";
    add(source.name, {
      id: choiceId(scope, source.name, provenance),
      kind: plugin ? "plugin" : "global",
      label: plugin ? provenance.pluginId.slice(0, 80) : "Global",
      description: source.description,
    });
  }

  for (const device of sources.devices) {
    const label = labels.get(device.hostId);

    if (!label) continue;

    const item: Choice = {
      id: choiceId(scope, device.name, device),
      label,
      kind: "device",
      description: device.description,
    };

    if (device.hostId === target) localIds.add(item.id);
    add(device.name, item);
  }

  const commands = [...snapshot.commands];

  const positions = new Map(
    commands.flatMap((cmd, i) =>
      cmd.source === "skill" ? [[cmd.name, i] as const] : [],
    ),
  );

  const rank = (item: Choice) =>
    localIds.has(item.id)
      ? 0
      : item.kind === "global"
        ? 1
        : item.kind === "plugin"
          ? 2
          : 3;

  for (const [name, items] of groups) {
    items.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
    const seen = new Set<string>();
    const repeated = new Set<string>();

    for (const item of items) {
      if (seen.has(item.label)) repeated.add(item.label);
      seen.add(item.label);
    }

    for (const item of items)
      if (repeated.has(item.label)) item.label += " · " + item.id.slice(0, 6);

    const index = positions.get(name);

    if (index !== undefined) {
      const command = commands[index]!;

      if (command.origin === "project") continue;
      commands[index] = { ...command, skillChoices: items };
    } else {
      commands.push({
        name,
        origin: "user",
        source: "skill",
        description: items[0]!.description,
        argumentHint: null,
        skillChoices: items,
      });
    }
  }

  return {
    ...snapshot,
    commands,
    skillStatus: {
      offline: offlineSkills(deps, target, owner),
      devicesIncomplete: sources.devicesIncomplete,
      globalUnavailable: sources.globalUnavailable,
      pending: sources.pending,
    },
  };
}

export async function verifyChoices(
  deps: WorkSessionDeps,
  scope: SkillScope,
  sources: SkillSources,
  snapshot: CommandCatalogResponse,
  name: string,
  selectedId?: string,
) {
  const command = snapshot.commands.find(
    (cmd) => cmd.source === "skill" && cmd.name === name,
  );

  if (!command?.skillChoices?.length) throw selectionChanged();
  const choices = command.skillChoices;

  const unverified = choices.filter(
    (choice) => !selectedId || selectedId === choice.id,
  );

  if (!unverified.length) throw selectionChanged();

  const verify = async () => {
    for (let choice = unverified.shift(); choice; choice = unverified.shift()) {
      try {
        const device = sources.devices.find(
          (item) =>
            item.name === name && choiceId(scope, name, item) === choice.id,
        );

        if (device) {
          choice.revision = (
            await readDeviceSkill(deps, scope.target, scope.owner, device)
          ).treeHash;
        } else {
          const entry = sources.globals.find(
            (item) =>
              item.runtimeSource.name === name &&
              choiceId(scope, name, item.provenance) === choice.id,
          );

          if (!entry) throw selectionChanged();
          choice.revision = readSkillTreeManifest(
            entry.runtimeSource.sourceRootPath,
          ).treeHash;
        }
      } catch {
        choice.unavailable = true;
      }
    }
  };

  await Promise.all([verify(), verify()]);

  return { ...snapshot, commands: [command] };
}

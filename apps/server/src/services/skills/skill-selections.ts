import type { PromptInput, PromptMentionResource } from "@omnyo/domain";
import { getEnvironment } from "@omnyo/db";
import type { LoggedWorkSessionDeps } from "../../types.js";
import {
  choiceId,
  selectionChanged,
  type SkillScope,
} from "./skill-choices.js";
import {
  readDeviceSkill,
  resolveDeviceCandidates,
  type DeviceSkill,
} from "./device-skills.js";
import { resolveSkillCatalog } from "./skill-catalog.js";
import type { ResolvedSkillCatalogEntry } from "./injected-skills.js";

type Binding = NonNullable<
  Extract<PromptMentionResource, { kind: "command" }>["skillSelection"]
>;

export function skillSelections(input: readonly PromptInput[] | undefined) {
  const bindings = new Map<string, Binding>();

  for (const chunk of input ?? []) {
    if (chunk.type !== "text") continue;

    for (const { start, end, resource } of chunk.mentions) {
      if (resource.kind !== "command" || !resource.skillSelection) continue;
      const { name, skillSelection: choice } = resource;

      if (
        resource.source !== "skill" ||
        end > chunk.text.length ||
        chunk.text.slice(start, end) !== resource.trigger + name
      )
        throw selectionChanged();
      const existing = bindings.get(name);

      if (
        existing &&
        (existing.id !== choice.id || existing.revision !== choice.revision)
      )
        throw selectionChanged();
      bindings.set(name, choice);
    }
  }

  return bindings;
}

export function matchSelections(
  bindings: ReadonlyMap<string, Binding>,
  scope: SkillScope,
  catalog: ReadonlyMap<string, ResolvedSkillCatalogEntry>,
  devices: readonly DeviceSkill[],
) {
  const selected = new Map<string, DeviceSkill>();

  for (const [name, binding] of bindings) {
    if (binding.environmentId && binding.environmentId !== scope.environmentId)
      throw selectionChanged();

    const context = binding.environmentId
      ? scope
      : {
          owner: scope.owner,
          project: scope.project,
          target: scope.target,
          provider: scope.provider,
        };

    const local = catalog.get(name);

    if (local) {
      if (local.runtimeSource.kind !== "tree") throw selectionChanged();

      if (choiceId(context, name, local.provenance) === binding.id) {
        if (local.runtimeSource.treeHash !== binding.revision)
          throw selectionChanged();
        continue;
      }
    }

    const device = devices.find(
      (item) =>
        item.name === name && choiceId(context, name, item) === binding.id,
    );

    if (!device) throw selectionChanged();
    selected.set(name, device);
  }

  return selected;
}

export async function validateQueuedSkills(
  deps: LoggedWorkSessionDeps,
  input: readonly PromptInput[] | undefined,
  args: {
    owner: string | undefined;
    project: string;
    provider: string;
    target: string | null;
    environmentId: string | null;
  },
) {
  const bindings = skillSelections(input);

  if (!bindings.size) return;
  const { owner, project, provider, target, environmentId } = args;

  if (!owner || !target) throw selectionChanged();
  const scope: SkillScope = { owner, project, provider, target };

  if (environmentId) {
    scope.environmentId = environmentId;
    scope.workspace = getEnvironment(deps.db, environmentId)?.path ?? null;
  }

  const catalog = resolveSkillCatalog(deps);

  const local = new Map(
    catalog.map((entry) => [entry.runtimeSource.name, entry]),
  );

  const devices = await resolveDeviceCandidates(deps, target, owner, false);
  const selected = matchSelections(bindings, scope, local, devices);

  for (const [name, skill] of selected) {
    const tree = await readDeviceSkill(deps, target, owner, skill);

    if (tree.treeHash !== bindings.get(name)?.revision)
      throw selectionChanged();
  }
}

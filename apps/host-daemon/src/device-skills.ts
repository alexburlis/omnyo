export { releaseThreadSkillAttachments as releaseDeviceSkillAttachments } from "./injected-skills.js";

import os from "node:os";
import path from "node:path";
import { realpath } from "node:fs/promises";
import type {
  CommandOf,
  CommandDispatchOptions,
} from "./command-dispatch-support.js";
import { discoverSkills, type SkillScanRoot } from "./command-discovery.js";
import {
  collectDeviceSkillTree,
  storeAttachedTree,
} from "./injected-skills.js";
import { ExpectedCommandDispatchError } from "./command-errors.js";

async function deviceSources(home: string) {
  const base = await realpath(home);
  const roots: SkillScanRoot[] = [];

  for (const provider of [".agents", ".claude", ".codex"]) {
    const rootPath = path.join(base, provider, "skills");

    if ((await realpath(rootPath).catch(() => null)) !== rootPath) continue;
    roots.push({
      rootPath,
      shape: "skill",
      origin: "user",
      identitySeed: "device:" + provider,
      namePrefix: "",
      source: "skill",
      rootKind: "shared-user",
    });
  }

  const skills = await discoverSkills({ roots });

  return skills
    .filter(
      (skill) =>
        !skill.linked &&
        /^(?!.*--)[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u.test(skill.name),
    )
    .slice(0, 1000);
}

export async function listDeviceSkills(home = os.homedir()) {
  const sources = await deviceSources(home);

  return {
    skills: sources.map(({ id, name, description }) => ({
      id,
      name,
      description: description?.slice(0, 1024) ?? null,
    })),
  };
}

export async function exportDeviceSkill(
  command: CommandOf<"host.export_device_skill">,
  home = os.homedir(),
) {
  const skill = (await deviceSources(home)).find(
    (s) => s.id === command.id && s.name === command.name,
  );

  if (!skill || (await realpath(skill.filePath)) !== skill.filePath)
    throw new ExpectedCommandDispatchError(
      "skill_not_found",
      "Device skill unavailable or changed",
    );

  return collectDeviceSkillTree(skill.name, path.dirname(skill.filePath));
}

export function attachDeviceSkill(
  command: CommandOf<"host.attach_device_skill">,
  options: Pick<CommandDispatchOptions, "dataDir" | "logger">,
) {
  return storeAttachedTree(
    options.dataDir,
    command.threadId,
    command.tree,
    options.logger,
  );
}

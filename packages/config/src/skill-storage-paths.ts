import { lstatSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export const REGISTRY_SKILL_PROVENANCE_FILE_NAME = ".omnyo-registry-skill.json";

const nestedAgentRoots = new Set([
  ".astrbot/data",
  ".config/opencode",
  ".gemini/config",
  ".pi/agent",
  ".snowflake/cortex",
]);

export function skillPolicyPaths(directory: string): string[] {
  const paths = [
    join(directory, REGISTRY_SKILL_PROVENANCE_FILE_NAME),
    join(directory, "node_modules", "@tsconfig", "strictest", "index.js"),
  ];

  const collection = dirname(directory);

  if (basename(collection) !== "skills") return paths;

  const provider = dirname(collection);
  const parent = dirname(provider);
  const providerName = basename(provider);
  const direct = providerName.startsWith(".");
  const nested = nestedAgentRoots.has(basename(parent) + "/" + providerName);

  if (direct || nested || providerName === "agent" || providerName === "data") {
    const owner = nested ? dirname(parent) : parent;
    paths.push(join(owner, "skills-lock.json"));

    if (providerName !== ".omnyo" && (direct || nested))
      paths.push(join(owner, ".agents", ".skill-lock.json"));
  }

  return paths;
}

function blockedByLock(file: string, name: string): boolean {
  const stat = lstatSync(file, { throwIfNoEntry: false });

  if (!stat) return false;

  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return true;
  const lock: unknown = JSON.parse(readFileSync(file, "utf8"));

  if (!lock || typeof lock !== "object" || !("skills" in lock)) return true;
  const skills = lock.skills;

  return (
    !skills ||
    typeof skills !== "object" ||
    Array.isArray(skills) ||
    Object.hasOwn(skills, name)
  );
}

export function isBlockedSkillDirectory(directory: string): boolean {
  try {
    return skillPolicyPaths(directory).some((file) => {
      const name = basename(file);

      if (name === "skills-lock.json" || name === ".skill-lock.json")
        return blockedByLock(file, basename(directory));

      return lstatSync(file, { throwIfNoEntry: false }) !== undefined;
    });
  } catch {
    return true;
  }
}

export function resolveDataDirSkillsRootPath(dataDir: string): string {
  return join(dataDir, "skills");
}

export {
  assertCanonicalWorkspaceStateV1,
  legacyOwnedSkillIdentitySeedV1,
  workspaceStatePathsV1,
} from "./legacy-workspace-state-v1.js";

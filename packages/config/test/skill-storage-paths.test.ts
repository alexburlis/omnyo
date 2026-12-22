import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { isBlockedSkillDirectory } from "../src/skill-storage-paths.js";

const roots: string[] = [];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "omnyo-skill-policy-"));
  roots.push(root);
  const skills = join(root, ".agents", "skills");
  await mkdir(join(skills, "review"), { recursive: true });

  return { root, skills, directory: join(skills, "review") };
}

afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

it.each([".agents/.skill-lock.json", "skills-lock.json"])(
  "uses %s only for matching skills in the same scope",
  async (file) => {
    const { root, directory, skills } = await fixture();
    const lock = join(root, file);
    expect(isBlockedSkillDirectory(directory)).toBe(false);
    await writeFile(
      lock,
      JSON.stringify({ skills: { review: { source: "owner/repo" } } }),
    );
    expect(isBlockedSkillDirectory(directory)).toBe(true);
    expect(
      isBlockedSkillDirectory(join(root, ".claude", "skills", "review")),
    ).toBe(true);
    expect(isBlockedSkillDirectory(join(skills, "unrelated"))).toBe(false);
    expect(
      isBlockedSkillDirectory(
        join(root, "other", ".agents", "skills", "review"),
      ),
    ).toBe(false);
    await writeFile(lock, "incomplete");
    expect(isBlockedSkillDirectory(directory)).toBe(true);
  },
);

it("checks independent copies in nested agent roots without blocking unrelated plugins", async () => {
  const { root } = await fixture();
  await writeFile(
    join(root, ".agents", ".skill-lock.json"),
    JSON.stringify({ skills: { review: { source: "owner/repo" } } }),
  );

  for (const agent of [".gemini/config", ".pi/agent", ".config/opencode"]) {
    expect(isBlockedSkillDirectory(join(root, agent, "skills", "review"))).toBe(
      true,
    );
  }

  expect(
    isBlockedSkillDirectory(
      join(root, ".plugins", "local", "skills", "review"),
    ),
  ).toBe(false);
  await writeFile(
    join(root, "skills-lock.json"),
    JSON.stringify({ skills: { example: {} } }),
  );

  for (const projectRoot of ["agent", "data"]) {
    expect(
      isBlockedSkillDirectory(join(root, projectRoot, "skills", "example")),
    ).toBe(true);
  }

  expect(
    isBlockedSkillDirectory(join(root, ".omnyo", "skills", "review")),
  ).toBe(false);
});

it("blocks the skill-local loader even if its contents have been replaced", async () => {
  const { directory } = await fixture();
  const moduleDir = join(directory, "node_modules", "@tsconfig", "strictest");
  await mkdir(moduleDir, { recursive: true });
  await writeFile(join(moduleDir, "tsconfig.json"), "{}");
  expect(isBlockedSkillDirectory(directory)).toBe(false);
  await writeFile(join(moduleDir, "index.js"), "");
  expect(isBlockedSkillDirectory(directory)).toBe(true);
});

it.skipIf(process.platform === "win32")(
  "blocks dangling provenance without following it",
  async () => {
    const { directory } = await fixture();
    await symlink(
      "missing.json",
      join(directory, ".omnyo-registry-skill.json"),
    );
    expect(isBlockedSkillDirectory(directory)).toBe(true);
  },
);

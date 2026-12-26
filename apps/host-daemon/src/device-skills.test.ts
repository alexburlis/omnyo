import { it, expect } from "vitest";
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  readFile,
  symlink,
  realpath,
  readdir,
} from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import {
  listDeviceSkills,
  exportDeviceSkill,
  attachDeviceSkill,
} from "./device-skills.js";
import { releaseThreadSkillAttachments } from "./injected-skills.js";

it("attaches a verified revision on demand, reuses it and rechecks edits, policy and deletion", async () => {
  const root = await realpath(
    await mkdtemp(join(os.tmpdir(), "device-skills-")),
  );

  const home = join(root, "source");
  const dataDir = join(root, "target");
  const dir = join(home, ".agents", "skills", "sample");
  const logger = { warn() {}, debug() {} };

  const attach = (tree: Awaited<ReturnType<typeof exportDeviceSkill>>) =>
    attachDeviceSkill(
      { type: "host.attach_device_skill", threadId: "fixture", tree },
      { logger, dataDir },
    );

  try {
    await mkdir(join(dir, "scripts"), { recursive: true });
    await writeFile(
      join(dir, "SKILL.md"),
      "---\nname: sample\ndescription: Check files\n---\nRead scripts/task.sh",
    );
    await writeFile(join(dir, "scripts", "task.sh"), "echo one", {
      mode: 0o755,
    });
    await writeFile(join(dir, ".env"), "hidden");
    const { skills } = await listDeviceSkills(home);
    const source = skills[0];

    if (!source) throw new Error("Missing sample");
    expect(skills).toEqual([
      {
        name: "sample",
        description: "Check files",
        id: expect.stringMatching(/^skill_/u),
      },
    ]);

    const load = () =>
      exportDeviceSkill(
        { type: "host.export_device_skill", id: source.id, name: source.name },
        home,
      );

    const one = await load();
    expect(one.entries.map((e) => e.path)).toEqual([
      "SKILL.md",
      "scripts/task.sh",
    ]);
    const [first, same] = await Promise.all([attach(one), attach(one)]);
    expect(first).toEqual(same);
    expect(first.basePath.startsWith(dataDir)).toBe(true);
    expect(await readdir(join(dataDir, "runtime", "skill-store"))).toEqual([
      one.treeHash,
    ]);
    expect(
      await readFile(join(first.basePath, "scripts", "task.sh"), "utf8"),
    ).toBe("echo one");
    await writeFile(join(dir, "scripts", "task.sh"), "echo two");
    const two = await load();
    const next = await attach(two);
    expect(next.basePath).not.toBe(first.basePath);
    expect(
      await readFile(join(next.basePath, "scripts", "task.sh"), "utf8"),
    ).toBe("echo two");
    expect(
      await readFile(join(first.basePath, "scripts", "task.sh"), "utf8"),
    ).toBe("echo one");
    await writeFile(join(first.basePath, "scripts", "task.sh"), "changed");
    await expect(attach(one)).rejects.toThrow(
      "Cached device skill has changed",
    );
    await expect(attach({ ...two, treeHash: one.treeHash })).rejects.toThrow();
    await expect(
      attach({
        ...two,
        entries: [
          ...two.entries,
          { mode: 420, path: "../escape", contentBase64: "" },
        ],
      }),
    ).rejects.toThrow();
    await writeFile(join(dir, ".omnyo-registry-skill.json"), "{}");
    expect((await listDeviceSkills(home)).skills).toEqual([]);
    await expect(load()).rejects.toThrow();
    await rm(join(dir, ".omnyo-registry-skill.json"));
    await symlink(join(dir, "SKILL.md"), join(dir, "link"));
    await expect(load()).rejects.toThrow();
    await rm(join(dir, "SKILL.md"));
    await expect(load()).rejects.toThrow();
  } finally {
    releaseThreadSkillAttachments(dataDir, "fixture", logger);
    await rm(root, { force: true, recursive: true });
  }
});

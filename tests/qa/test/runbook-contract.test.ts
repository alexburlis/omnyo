import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { permissionModeValues } from "@omnyo/domain";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const publicPermissionModes = new Set<string>(permissionModeValues);

async function readDoc(relativePath: string): Promise<string> {
  return fs.readFile(path.join(repoRoot, relativePath), "utf8");
}

describe("CLI permission-mode documentation contracts", () => {
  it.each([
    "plugins/omnyo-guide/skills/omnyo-cli/references/thread-creation.md",
  ])("%s uses only public CLI permission modes", async (relativePath) => {
    const content = await readDoc(relativePath);

    const modes = [
      ...content.matchAll(/--permission-mode\s+([a-z0-9-]+)/g),
    ].map((match) => match[1]);

    expect(modes.length).toBeGreaterThan(0);
    expect(modes.filter((mode) => !publicPermissionModes.has(mode))).toEqual(
      [],
    );
  });
});

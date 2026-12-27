import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import {
  CORE_COMMAND_GROUPS,
  type CommandGroupDeps,
} from "../command-groups.js";

const COMMAND_INDEX_PATHS = [
  fileURLToPath(
    new URL(
      "../../../../plugins/omnyo-guide/skills/omnyo-cli/references/command-index.md",
      import.meta.url,
    ),
  ),
  fileURLToPath(
    new URL(
      "../../../../plugins/omnyo-guide/skills/omnyo-cli/references/thread-command-index.md",
      import.meta.url,
    ),
  ),
];

const OMNYO_CLI_SKILL_ROOT = fileURLToPath(
  new URL("../../../../plugins/omnyo-guide/skills/omnyo-cli", import.meta.url),
);

function commandPaths(command: Command, prefix: string[] = []): string[] {
  const visible = new Set(command.createHelp().visibleCommands(command));

  return command.commands
    .filter((child) => visible.has(child))
    .flatMap((child) => {
      const path = [...prefix, child.name()];

      const aliases = child
        .aliases()
        .map((alias) => [...prefix, alias].join(" "));

      return [path.join(" "), ...aliases, ...commandPaths(child, path)];
    });
}

function readMarkdownTree(directory: string): string {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const entryPath = path.join(directory, entry.name);

      if (entry.isDirectory()) return readMarkdownTree(entryPath);

      return entry.name.endsWith(".md") ? readFileSync(entryPath, "utf8") : [];
    })
    .join("\n");
}

describe("omnyo-cli skill command index", () => {
  it("routes to every shipped CLI reference without dangling paths", () => {
    const body = readFileSync(
      path.join(OMNYO_CLI_SKILL_ROOT, "SKILL.md"),
      "utf8",
    );

    const references = readdirSync(
      path.join(OMNYO_CLI_SKILL_ROOT, "references"),
    ).filter((name) => name.endsWith(".md"));

    const linked = [...body.matchAll(/references\/([a-z0-9-]+\.md)\b/gu)].map(
      (match) => match[1],
    );

    expect(new Set(linked)).toEqual(new Set(references));
  });

  it("lists every core command path", async () => {
    const program = new Command();

    const deps: CommandGroupDeps = {
      getUrl: () => "http://localhost",
      getContext: () => ({ serverUrl: "http://localhost" }),
    };

    for (const group of CORE_COMMAND_GROUPS) {
      const register = await group.load();
      register(program, deps);
    }

    const index = COMMAND_INDEX_PATHS.map((filePath) =>
      readFileSync(filePath, "utf8"),
    ).join("\n");

    const documented = new Set(
      [...index.matchAll(/^- `omnyo ([^`]+)`$/gm)].map((match) => match[1]),
    );

    expect(documented).toEqual(new Set(commandPaths(program)));
  }, 30_000);

  it("leaves shipped plugin commands to their plugin skills", () => {
    const skill = readMarkdownTree(OMNYO_CLI_SKILL_ROOT);
    expect(skill).not.toMatch(
      /\bomnyo (?:automation|connect|instructions|github|keep-awake|provider-retry|memory|secret|docs|tasks|workflows)\b/,
    );
    expect(skill).not.toMatch(/\b(?:built-in|builtin|official) plugins?\b/i);
  });
});

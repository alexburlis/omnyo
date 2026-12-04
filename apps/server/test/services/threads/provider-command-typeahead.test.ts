import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { HostProviderCommand } from "@omnyo/host-daemon-contract";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { ServerCommandMetadata } from "../../../src/services/skills/command-metadata.js";
import { buildCommandListResponse } from "../../../src/services/threads/provider-command-typeahead.js";

function skill(
  name: string,
  overrides: Partial<HostProviderCommand> = {},
): HostProviderCommand {
  return {
    name,
    source: "skill",
    origin: overrides.origin ?? "user",
    description: overrides.description ?? null,
    argumentHint: overrides.argumentHint ?? null,
  };
}

describe("buildCommandListResponse", () => {
  it("keeps canonical built-ins when project commands collide", () => {
    const response = buildCommandListResponse({
      commands: [
        {
          name: "clear",
          source: "command",
          origin: "project",
          description: "Project clear command",
          argumentHint: null,
        },
        {
          name: "compact",
          source: "command",
          origin: "project",
          description: "Project compact command",
          argumentHint: "<target>",
        },
      ],
      includeBuiltinCompact: true,
      skillCatalog: [],
    });

    expect(response.commands).toEqual([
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
    ]);
  });

  it("includes plugin provenance on canonical skill rows", () => {
    const response = buildCommandListResponse({
      commands: [],
      includeBuiltinCompact: true,
      skillCatalog: [
        {
          provenance: { kind: "plugin", pluginId: "ottonomous" },
          runtimeSource: {
            kind: "tree",
            sourceType: "data-dir",
            name: "review",
            description: "Review the current change",
            treeHash: "abc123",
            entryPath: "SKILL.md",
          },
        },
      ],
    });

    expect(response.commands).toContainEqual({
      name: "review",
      source: "skill",
      origin: "user",
      description: "Review the current change",
      argumentHint: null,
      pluginId: "ottonomous",
    });
  });

  it("keeps the first user-origin skill when global roots provide the same name", () => {
    const response = buildCommandListResponse({
      commands: [
        skill("omnyo-cli", { description: "Data-dir override" }),
        skill("omnyo-cli", { description: "Built-in default" }),
      ],
      includeBuiltinCompact: true,
      skillCatalog: [],
    });

    expect(
      response.commands.filter((command) => command.name === "omnyo-cli"),
    ).toEqual([
      {
        name: "omnyo-cli",
        source: "skill",
        origin: "user",
        description: "Data-dir override",
        argumentHint: null,
      },
    ]);
  });

  it("omits the built-in compact row for unsupported providers", () => {
    const response = buildCommandListResponse({
      commands: [],
      includeBuiltinCompact: false,
      skillCatalog: [],
    });

    expect(response.commands).toEqual([
      {
        name: "clear",
        source: "command",
        origin: "builtin",
        description: "Start fresh context in this thread",
        argumentHint: null,
      },
    ]);
  });

  it("forwards authors and installedAt on user skills while omitting installedAt on plugin, builtin, and command entries", async () => {
    const dataDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "omnyo-srv-cmd-meta-"),
    );

    try {
      const seoDir = path.join(dataDir, "skills", "seo-roast");
      await fs.mkdir(seoDir, { recursive: true });
      await fs.writeFile(
        path.join(seoDir, "SKILL.md"),
        "---\nname: seo-roast\ndescription: Roast SEO\nmetadata:\n  author: illyism\n---\nBody",
      );
      await fs.writeFile(
        path.join(seoDir, "LICENSE.md"),
        "MIT License\n\nCopyright (c) 2026 Ilias Ism\n",
      );

      const generatedDir = path.join(dataDir, "skills-generated", "gen-help");
      await fs.mkdir(generatedDir, { recursive: true });
      await fs.writeFile(
        path.join(generatedDir, "SKILL.md"),
        "---\nname: gen-help\ndescription: Generated skill\nauthor: omnyo\n---\nBody",
      );

      const metadata = new ServerCommandMetadata({
        config: { dataDir, inheritedSkillsRootPaths: [] },
        logger: pino({ level: "silent" }),
      });

      const resolved = await metadata.resolve({
        projectSources: [],
        sharedSources: [],
      });

      const response = buildCommandListResponse({
        commands: [
          {
            name: "cmd-with-time",
            source: "command",
            origin: "user",
            description: "Command",
            argumentHint: null,
            authors: ["alice"],
            installedAt: 123_456,
          },
          {
            name: "host-skill",
            source: "skill",
            origin: "user",
            description: "Host skill",
            argumentHint: null,
            authors: ["bob"],
            installedAt: 654_321,
          },
        ],
        includeBuiltinCompact: false,
        skillCatalog: [
          ...resolved,
          {
            provenance: { kind: "plugin", pluginId: "pstack" },
            runtimeSource: {
              kind: "metadata",
              sourceType: "data-dir",
              name: "pstack-skill",
              description: "Bundled plugin skill",
              sourceRootPath: "/tmp/pstack",
              authors: ["jeffrey"],
              installedAt: 999_999,
            },
          },
          {
            provenance: { kind: "builtin" },
            runtimeSource: {
              kind: "metadata",
              sourceType: "builtin",
              name: "builtin-skill",
              description: "Builtin skill",
              sourceRootPath: "/tmp/builtin",
              authors: ["omnyo"],
              installedAt: 888_888,
            },
          },
        ],
      });

      const seo = response.commands.find((c) => c.name === "seo-roast");
      expect(seo).toEqual({
        name: "seo-roast",
        source: "skill",
        origin: "user",
        description: "Roast SEO",
        argumentHint: null,
        authors: ["illyism", "Ilias Ism"],
        installedAt: expect.any(Number),
      });

      const gen = response.commands.find((c) => c.name === "gen-help");
      expect(gen?.authors).toEqual(["omnyo"]);
      expect(gen?.installedAt).toBeUndefined();

      const pluginRow = response.commands.find(
        (c) => c.name === "pstack-skill",
      );

      expect(pluginRow?.authors).toEqual(["jeffrey"]);
      expect(pluginRow?.installedAt).toBeUndefined();

      const builtinRow = response.commands.find(
        (c) => c.name === "builtin-skill",
      );

      expect(builtinRow?.authors).toEqual(["omnyo"]);
      expect(builtinRow?.installedAt).toBeUndefined();

      const cmdRow = response.commands.find((c) => c.name === "cmd-with-time");
      expect(cmdRow?.authors).toEqual(["alice"]);
      expect(cmdRow?.installedAt).toBeUndefined();

      const hostSkill = response.commands.find((c) => c.name === "host-skill");
      expect(hostSkill?.authors).toEqual(["bob"]);
      expect(hostSkill?.installedAt).toBe(654_321);

      await metadata.dispose();
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });
});

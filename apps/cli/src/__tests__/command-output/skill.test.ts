import { describe, expect, it, vi } from "vitest";
import {
  collectLogLines,
  getHelpOutput,
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
  type CommandRegistrar,
} from "../helpers/command-output-harness.js";
import { registerSkillCommands } from "../../commands/skill.js";

describe("omnyo skill commands", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerSkillCommands(
      program,
      () => "http://server",
      () => ({ projectId: "project-context", serverUrl: "http://server" }),
    );

  it("lists installed skills through the public SDK", async () => {
    vi.stubEnv("OMNYO_ENVIRONMENT_ID", undefined);

    const get = vi.fn(async () => ({
      skills: [
        {
          id: `skill_${"a".repeat(64)}`,
          name: "review",
          description: "Review the current diff",
          provider: "codex",
          scope: "codex-user",
          filePath: "/home/user/.agents/skills/review/SKILL.md",
          manageable: true,
          registrySkillId: null,
        },
      ],
    }));

    stubServerApi({ "v1.projects.:id.skills.$get": get });

    await runCommand(["skill", "list"], register);

    expect(get).toHaveBeenCalledWith({
      param: { id: "project-context" },
      query: { environmentId: "" },
    });
    expect(collectLogLines(vi.mocked(console.log)).join("\n")).toContain(
      "review",
    );
  });

  it("binds discovery to the active chat environment unless a workspace is selected", async () => {
    vi.stubEnv("OMNYO_ENVIRONMENT_ID", "env_here");
    const get = vi.fn(async () => ({ skills: [] }));
    stubServerApi({ "v1.projects.:id.skills.$get": get });
    await runCommand(["skill", "list"], register);
    await runCommand(["skill", "list", "--project", "another"], register);
    await runCommand(["skill", "list", "--environment", "env_there"], register);
    expect(get.mock.calls).toEqual([
      [
        {
          param: { id: "project-context" },
          query: { environmentId: "env_here" },
        },
      ],
      [{ param: { id: "another" }, query: { environmentId: "" } }],
      [
        {
          param: { id: "project-context" },
          query: { environmentId: "env_there" },
        },
      ],
    ]);
  });
  it("lists a skill that several providers read as shared", async () => {
    const get = vi.fn(async () => ({
      skills: [
        {
          id: `skill_${"b".repeat(64)}`,
          name: "common",
          description: null,
          provider: null,
          scope: "provider-user",
          pluginId: null,
          filePath: "/home/user/.agents/skills/common/SKILL.md",
          manageable: true,
          registrySkillId: null,
        },
        {
          id: `skill_${"c".repeat(64)}`,
          name: "own",
          description: null,
          provider: null,
          scope: "omnyo-user",
          pluginId: null,
          filePath: "/home/user/.omnyo/skills/own/SKILL.md",
          manageable: true,
          registrySkillId: null,
        },
      ],
    }));

    stubServerApi({ "v1.projects.:id.skills.$get": get });

    await runCommand(["skill", "list"], register);

    const lines = collectLogLines(vi.mocked(console.log));
    expect(lines.find((line) => line.includes("common"))).toContain("shared");
    expect(lines.find((line) => line.includes("own"))).toContain("Omnyo");
  });

  it("offers local skill management without registry commands", async () => {
    const help = await getHelpOutput(["skill"], register);
    expect(help).toContain("install-cli-skills");
    expect(help).not.toMatch(/^\s*(?:search|registry|install)\s/mu);
    expect(help).not.toContain("skills.sh");
  });
});

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  EMPTY_PROVIDER_NATIVE_ROOTS,
  normalizeProviderNativeRoots,
} from "@omnyo/domain";
import { afterEach, describe, expect, it } from "vitest";
import { readWorkspaceAgentContext } from "./workspace-agent-context.js";

const tempDirs: string[] = [];

const readOptions = {
  includeAgentInstructions: true,
  projectSkillRead: {
    limit: 1_000,
    maxFileBytes: 10 * 1024 * 1024,
    maxContentBytes: 32 * 1024 * 1024,
    excludeNames: ["venv"],
  },
};

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function makeWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-agent-context-"));
  tempDirs.push(dir);

  return fs.realpath(dir);
}

async function writeFile(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content);
}

function skillMarkdown(name: string): string {
  return `---\nname: ${name}\ndescription: ${name} skill\n---\n\nBody\n`;
}

describe("readWorkspaceAgentContext", () => {
  it("reads the instructions and each direct project skill the way the server listed them", async () => {
    const root = await makeWorkspace();
    const skillsRoot = path.join(root, ".omnyo", "skills");
    await writeFile(
      path.join(root, ".omnyo", "AGENTS.md"),
      "\n  Be terse.  \n",
    );
    await writeFile(
      path.join(skillsRoot, "beta", "SKILL.md"),
      skillMarkdown("beta"),
    );
    await writeFile(
      path.join(skillsRoot, "alpha", "SKILL.md"),
      skillMarkdown("alpha"),
    );
    await writeFile(
      path.join(skillsRoot, ".hidden", "SKILL.md"),
      skillMarkdown("hidden"),
    );
    await writeFile(path.join(skillsRoot, "no-skill", "README.md"), "nothing");
    await writeFile(
      path.join(skillsRoot, "nested", "deeper", "SKILL.md"),
      skillMarkdown("deeper"),
    );
    const outside = await makeWorkspace();
    await writeFile(
      path.join(outside, "linked", "SKILL.md"),
      skillMarkdown("linked"),
    );
    await fs.symlink(
      path.join(outside, "linked"),
      path.join(skillsRoot, "linked"),
    );
    await fs.mkdir(path.join(skillsRoot, "huge"));
    const huge = await fs.open(path.join(skillsRoot, "huge", "SKILL.md"), "w");
    await huge.truncate(10 * 1024 * 1024 + 1);
    await huge.close();

    const context = await readWorkspaceAgentContext({
      type: "host.read_workspace_agent_context",
      ...readOptions,
      rootPath: root,
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    });

    expect(context).toEqual({
      agentInstructions: "Be terse.",
      projectSkills: [
        {
          kind: "file",
          directoryName: "alpha",
          content: skillMarkdown("alpha"),
        },
        { kind: "file", directoryName: "beta", content: skillMarkdown("beta") },
        {
          kind: "oversized",
          directoryName: "huge",
          sizeBytes: 10 * 1024 * 1024 + 1,
        },
      ],
      projectSkillsTruncated: false,
      sharedSkills: [],
    });
  });

  it("returns an empty context for a workspace without .omnyo", async () => {
    const root = await makeWorkspace();
    await writeFile(path.join(root, ".omnyo-not", "AGENTS.md"), "ignored");

    await expect(
      readWorkspaceAgentContext({
        type: "host.read_workspace_agent_context",
        ...readOptions,
        rootPath: root,
        sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
      }),
    ).resolves.toEqual({
      agentInstructions: null,
      projectSkills: [],
      projectSkillsTruncated: false,
      sharedSkills: [],
    });
  });

  it("returns an empty context for a missing workspace", async () => {
    const root = path.join(await makeWorkspace(), "missing");

    await expect(
      readWorkspaceAgentContext({
        type: "host.read_workspace_agent_context",
        ...readOptions,
        rootPath: root,
        sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
      }),
    ).resolves.toEqual({
      agentInstructions: null,
      projectSkills: [],
      projectSkillsTruncated: false,
      sharedSkills: [],
    });
  });

  it("lists shared skills from the configured roots relative to the workspace", async () => {
    const root = await makeWorkspace();
    await writeFile(
      path.join(root, ".shared-skills", "lint", "SKILL.md"),
      skillMarkdown("lint"),
    );

    const context = await readWorkspaceAgentContext({
      type: "host.read_workspace_agent_context",
      ...readOptions,
      rootPath: root,
      sharedSkillRoots: normalizeProviderNativeRoots({
        project: [".shared-skills"],
      }),
    });

    expect(context.sharedSkills).toEqual([
      expect.objectContaining({
        name: "lint",
        rootKind: "shared-project",
        filePath: path.join(root, ".shared-skills", "lint", "SKILL.md"),
      }),
    ]);
  });

  it("omits registry installs from project files and shared skill discovery", async () => {
    const root = await makeWorkspace();
    const skills = path.join(root, ".omnyo", "skills");
    const shared = path.join(root, ".agents", "skills");
    await writeFile(
      path.join(skills, "blocked", "SKILL.md"),
      skillMarkdown("blocked"),
    );
    await writeFile(
      path.join(skills, "blocked", ".omnyo-registry-skill.json"),
      "{}",
    );
    await writeFile(
      path.join(skills, "local", "SKILL.md"),
      skillMarkdown("local"),
    );
    await writeFile(
      path.join(shared, "locked", "SKILL.md"),
      skillMarkdown("locked"),
    );
    await writeFile(
      path.join(root, "skills-lock.json"),
      JSON.stringify({
        skills: { locked: { source: "owner/repo", sourceType: "github" } },
      }),
    );

    const context = await readWorkspaceAgentContext({
      type: "host.read_workspace_agent_context",
      ...readOptions,
      rootPath: root,
      sharedSkillRoots: normalizeProviderNativeRoots({
        project: [".agents/skills"],
      }),
    });

    expect(context.projectSkills).toEqual([
      { kind: "file", directoryName: "local", content: skillMarkdown("local") },
    ]);
    expect(context.sharedSkills).toEqual([]);
  });

  it("excludes ignored directories and requires exact-case SKILL.md", async () => {
    const root = await makeWorkspace();

    for (const [directory, filename] of [
      ["venv", "SKILL.md"],
      ["lower", "skill.md"],
      ["kept", "SKILL.md"],
    ] as const) {
      await writeFile(
        path.join(root, ".omnyo", "skills", directory, filename),
        skillMarkdown(directory),
      );
    }

    const result = await readWorkspaceAgentContext({
      type: "host.read_workspace_agent_context",
      ...readOptions,
      rootPath: root,
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    });

    expect(result.projectSkills.map((skill) => skill.directoryName)).toEqual([
      "kept",
    ]);
  });

  it("budgets JSON-encoded content and still admits smaller later files", async () => {
    const root = await makeWorkspace();

    for (const [name, content] of [
      ["a", "\u0001".repeat(10)],
      ["b", "b".repeat(10)],
      ["c", "c"],
    ] as const) {
      await writeFile(
        path.join(root, ".omnyo", "skills", name, "SKILL.md"),
        content,
      );
    }

    const result = await readWorkspaceAgentContext({
      type: "host.read_workspace_agent_context",
      ...readOptions,
      projectSkillRead: {
        ...readOptions.projectSkillRead,
        maxContentBytes: 65,
      },
      rootPath: root,
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    });

    expect(result.projectSkills).toEqual([
      { kind: "file", directoryName: "a", content: "\u0001".repeat(10) },
      { kind: "budget-exceeded", directoryName: "b" },
      { kind: "file", directoryName: "c", content: "c" },
    ]);
  });

  it("rejects an escaping skills root even when it contains no files", async () => {
    const root = await makeWorkspace();
    const outside = await makeWorkspace();
    await fs.mkdir(path.join(outside, "skills"));
    await fs.symlink(outside, path.join(root, ".omnyo"));
    await expect(
      readWorkspaceAgentContext({
        type: "host.read_workspace_agent_context",
        ...readOptions,
        includeAgentInstructions: false,
        rootPath: root,
        sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
      }),
    ).rejects.toMatchObject({ code: "invalid_path" });
  });

  it("skips instructions for command lookup but reports invalid instructions for a turn", async () => {
    const root = await makeWorkspace();
    await fs.mkdir(path.join(root, ".omnyo", "AGENTS.md"), { recursive: true });

    const command = {
      type: "host.read_workspace_agent_context" as const,
      ...readOptions,
      rootPath: root,
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    };

    await expect(
      readWorkspaceAgentContext({
        ...command,
        includeAgentInstructions: false,
      }),
    ).resolves.toMatchObject({ agentInstructions: null });
    await expect(readWorkspaceAgentContext(command)).rejects.toMatchObject({
      code: "invalid_path",
    });
  });

  it.skipIf(process.platform === "win32")(
    "reads a symlinked workspace alias from its real workspace",
    async () => {
      const root = await makeWorkspace();
      await writeFile(path.join(root, ".omnyo", "AGENTS.md"), "Be terse.");
      await writeFile(
        path.join(root, ".omnyo", "skills", "alpha", "SKILL.md"),
        skillMarkdown("alpha"),
      );
      await writeFile(
        path.join(root, ".shared-skills", "lint", "SKILL.md"),
        skillMarkdown("lint"),
      );
      const alias = path.join(await makeWorkspace(), "workspace-alias");
      await fs.symlink(root, alias, "dir");

      await expect(
        readWorkspaceAgentContext({
          type: "host.read_workspace_agent_context",
          ...readOptions,
          rootPath: alias,
          sharedSkillRoots: normalizeProviderNativeRoots({
            project: [".shared-skills"],
          }),
        }),
      ).resolves.toEqual({
        agentInstructions: "Be terse.",
        projectSkills: [
          {
            kind: "file",
            directoryName: "alpha",
            content: skillMarkdown("alpha"),
          },
        ],
        projectSkillsTruncated: false,
        sharedSkills: [
          expect.objectContaining({
            name: "lint",
            filePath: path.join(alias, ".shared-skills", "lint", "SKILL.md"),
          }),
        ],
      });
    },
  );

  it.skipIf(process.platform === "win32")(
    "rejects descendants that escape a symlinked workspace alias",
    async () => {
      const root = await makeWorkspace();
      const outside = await makeWorkspace();
      await writeFile(path.join(outside, "AGENTS.md"), "Leaked.");
      await fs.mkdir(path.join(outside, "skills", "leaked"), {
        recursive: true,
      });
      await writeFile(
        path.join(outside, "skills", "leaked", "SKILL.md"),
        skillMarkdown("leaked"),
      );
      await fs.mkdir(path.join(root, ".omnyo"));
      await fs.symlink(
        path.join(outside, "AGENTS.md"),
        path.join(root, ".omnyo", "AGENTS.md"),
      );
      const alias = path.join(await makeWorkspace(), "workspace-alias");
      await fs.symlink(root, alias, "dir");

      const command = {
        type: "host.read_workspace_agent_context" as const,
        ...readOptions,
        rootPath: alias,
        sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
      };

      await expect(readWorkspaceAgentContext(command)).rejects.toMatchObject({
        code: "invalid_path",
        message: expect.stringContaining("escapes read root"),
      });

      await fs.rm(path.join(root, ".omnyo", "AGENTS.md"));
      await fs.symlink(
        path.join(outside, "skills"),
        path.join(root, ".omnyo", "skills"),
      );

      await expect(readWorkspaceAgentContext(command)).rejects.toMatchObject({
        code: "invalid_path",
        message: expect.stringContaining(
          `${path.join(".omnyo", "skills")}" must not be a symlink`,
        ),
      });
    },
  );

  it.skipIf(process.platform === "win32")(
    "rejects a workspace alias that points at a non-directory",
    async () => {
      const parent = await makeWorkspace();
      const file = path.join(parent, "not-a-workspace");
      await fs.writeFile(file, "file");
      const alias = path.join(parent, "workspace-alias");
      await fs.symlink(file, alias);

      for (const includeAgentInstructions of [true, false]) {
        await expect(
          readWorkspaceAgentContext({
            type: "host.read_workspace_agent_context",
            ...readOptions,
            includeAgentInstructions,
            rootPath: alias,
            sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
          }),
        ).rejects.toMatchObject({
          code: "invalid_path",
          message: expect.stringContaining("is not a directory"),
        });
      }
    },
  );

  it("skips linked files and reports the directory count limit", async () => {
    const root = await makeWorkspace();
    const skillsRoot = path.join(root, ".omnyo", "skills");
    await writeFile(path.join(root, "outside.md"), skillMarkdown("linked"));
    await fs.mkdir(path.join(skillsRoot, "a"), { recursive: true });
    await fs.symlink(
      path.join(root, "outside.md"),
      path.join(skillsRoot, "a", "SKILL.md"),
    );
    await writeFile(path.join(skillsRoot, "b", "SKILL.md"), skillMarkdown("b"));
    await writeFile(path.join(skillsRoot, "c", "SKILL.md"), skillMarkdown("c"));

    const result = await readWorkspaceAgentContext({
      type: "host.read_workspace_agent_context",
      ...readOptions,
      projectSkillRead: { ...readOptions.projectSkillRead, limit: 2 },
      rootPath: root,
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    });

    expect(result.projectSkills).toEqual([
      { kind: "file", directoryName: "b", content: skillMarkdown("b") },
    ]);
    expect(result.projectSkillsTruncated).toBe(true);
  });
});

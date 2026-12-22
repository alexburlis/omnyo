import type {
  DiscoveredSkill,
  HostDaemonOnlineRpcRequestMessage,
} from "@omnyo/host-daemon-contract";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setExperiments } from "@omnyo/db";
import { defaultExperiments } from "@omnyo/domain";
import {
  skillContentResponseSchema,
  skillFilesResponseSchema,
  skillListResponseSchema,
} from "@omnyo/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerHasNativeRootSurface } from "../../src/services/providers/native-roots.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { declaredNativeRootSet } from "../helpers/provider-registry.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHost,
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

interface SkillRpcStub {
  requests: HostDaemonOnlineRpcRequestMessage[];
}

function seedSkillFixture<
  TEnv extends string | undefined = undefined,
  TRpc extends
    | Omit<Parameters<typeof registerSkillRpc>[1], "hostId" | "sessionId">
    | undefined = undefined,
>(
  harness: Parameters<typeof registerHostRpcResponder>[0],
  args: {
    hostId: string;
    projectPath: string;
    envPath?: TEnv;
    primary?: boolean;
    rpc?: TRpc;
  },
): {
  host: ReturnType<typeof seedHostSession>["host"];
  session: ReturnType<typeof seedHostSession>["session"];
  project: ReturnType<typeof seedProjectWithSource>["project"];
  environment: TEnv extends string ? ReturnType<typeof seedEnvironment> : null;
  stub: TRpc extends object ? SkillRpcStub : null;
} {
  const { host, session } = seedHostSession(harness.deps, {
    id: args.hostId,
  });

  if (args.primary) seedPrimaryHost(harness.deps, host.id);

  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: args.projectPath,
  });

  const environment = (
    args.envPath === undefined
      ? null
      : seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
          path: args.envPath,
        })
  ) as TEnv extends string ? ReturnType<typeof seedEnvironment> : null;

  const stub = (
    args.rpc
      ? registerSkillRpc(harness, {
          hostId: host.id,
          sessionId: session.id,
          ...args.rpc,
        })
      : null
  ) as TRpc extends object ? SkillRpcStub : null;

  return { host, session, project, environment, stub };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function registerSkillRpc(
  harness: Parameters<typeof registerHostRpcResponder>[0],
  args: {
    hostId: string;
    sessionId: string;
    skillsByProvider?: Record<string, DiscoveredSkill[]>;
    deletedPath?: string;
    listedFiles?: string[];
    fileContents?: Record<string, string>;
    fileContentsByRoot?: Record<string, string>;
    writeConflicts?: boolean;
  },
): SkillRpcStub {
  const stub: SkillRpcStub = { requests: [] };

  const responder = registerHostRpcResponder(harness, {
    hostId: args.hostId,
    sessionId: args.sessionId,
    handle: (request) => {
      if (request.command.type === "host.list_skills") {
        return {
          ok: true,
          result: {
            skills: args.skillsByProvider?.[request.command.providerId] ?? [],
          },
        };
      }

      if (
        request.command.type === "plugin.host.call" &&
        request.command.method === "resolveNativeRoots"
      ) {
        return { ok: true, result: { output: { skills: [], commands: [] } } };
      }

      if (request.command.type === "host.delete_skill") {
        return {
          ok: true,
          result: { deletedPath: args.deletedPath ?? "/deleted" },
        };
      }

      if (request.command.type === "host.list_files") {
        const files = args.listedFiles ?? ["SKILL.md"];

        return {
          ok: true,
          result: {
            files: files.map((path) => ({
              path,
              name: path.split("/").at(-1) ?? path,
            })),
            truncated: false,
          },
        };
      }

      if (request.command.type === "host.read_file_relative") {
        return {
          ok: true,
          result: {
            path: request.command.path,
            content:
              args.fileContentsByRoot?.[request.command.rootPath] ??
              args.fileContents?.[request.command.path] ??
              "# Skill content",
            contentEncoding: "utf8" as const,
            sizeBytes: (
              args.fileContentsByRoot?.[request.command.rootPath] ??
              args.fileContents?.[request.command.path] ??
              "# Skill content"
            ).length,
            sha256: "0".repeat(64),
          },
        };
      }

      if (request.command.type === "host.write_file") {
        return {
          ok: true,
          result: args.writeConflicts
            ? {
                outcome: "conflict" as const,
                currentSha256: "2".repeat(64),
              }
            : {
                outcome: "written" as const,
                sha256: "1".repeat(64),
                sizeBytes: request.command.content.length,
              },
        };
      }

      if (request.command.type === "host.write_skill") {
        return {
          ok: true,
          result: args.writeConflicts
            ? {
                outcome: "conflict" as const,
                currentSha256: "2".repeat(64),
              }
            : {
                outcome: "written" as const,
                filePath: `/data/skills/${request.command.name}/SKILL.md`,
                sha256: "1".repeat(64),
              },
        };
      }

      throw new Error(`Unexpected RPC command ${request.command.type}`);
    },
  });

  stub.requests = responder.requests;

  return stub;
}

function discovered(
  name: string,
  rootKind: DiscoveredSkill["rootKind"],
  filePath: string,
): DiscoveredSkill {
  return {
    id: skillId(filePath),
    name,
    description: `${name} skill`,
    rootKind,
    filePath,
    linked: false,
  };
}

function skillId(filePath: string): string {
  return `skill_${createHash("sha256").update(filePath).digest("hex")}`;
}

async function writePluginSkillFixture(rootPath: string): Promise<{
  pluginRootPath: string;
  skillFilePath: string;
}> {
  const pluginRootPath = join(rootPath, "omnyo-plugin-skill-catalog-fixture");
  const skillRootPath = join(pluginRootPath, "skills", "plugin-notes");
  await mkdir(skillRootPath, { recursive: true });
  await writeFile(
    join(pluginRootPath, "package.json"),
    JSON.stringify({
      name: "omnyo-plugin-skill-catalog-fixture",
      version: "0.1.0",
      omnyo: {
        name: "Skill catalog fixture",
        description: "Contributes one readable skill.",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
    "utf8",
  );
  await writeFile(
    join(pluginRootPath, "server.ts"),
    "export default function plugin() {}\n",
    "utf8",
  );
  const skillFilePath = join(skillRootPath, "SKILL.md");
  await writeFile(
    skillFilePath,
    [
      "---",
      "name: plugin-notes",
      "description: Read notes contributed by the fixture plugin.",
      "---",
      "",
      "# Plugin notes",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(skillRootPath, "reference.md"),
    "# Plugin reference\n",
    "utf8",
  );

  return { pluginRootPath, skillFilePath };
}

describe("public project skills route", () => {
  it("lists configured shared roots as read-only provider-neutral skills", async () => {
    await withTestHarness(
      {
        sharedSkillRoots: {
          user: [".agents/skills"],
          project: [".agents/skills"],
        },
      },
      async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-shared-skill-list",
        });

        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
          path: "/tmp/shared-skill-list",
        });

        const environment = seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
          path: "/tmp/shared-skill-list",
        });

        registerSkillRpc(harness, {
          hostId: host.id,
          sessionId: session.id,
          skillsByProvider: {
            "omnyo-shared": [
              discovered(
                "portable-review",
                "shared-project",
                "/tmp/shared-skill-list/.agents/skills/portable-review/SKILL.md",
              ),
              discovered(
                "repo-omnyo-skill",
                "omnyo-project",
                "/tmp/shared-skill-list/.omnyo/skills/repo-omnyo-skill/SKILL.md",
              ),
            ],
          },
        });
        const warn = vi.spyOn(harness.deps.logger, "warn");

        const response = await harness.app.request(
          `/api/v1/projects/${project.id}/skills?environmentId=${environment.id}`,
        );

        expect(response.status).toBe(200);
        const body = skillListResponseSchema.parse(await readJson(response));

        expect(body.skills).toContainEqual({
          id: skillId(
            "/tmp/shared-skill-list/.agents/skills/portable-review/SKILL.md",
          ),
          name: "portable-review",
          description: "portable-review skill",
          provider: null,
          scope: "shared-project",
          pluginId: null,
          filePath:
            "/tmp/shared-skill-list/.agents/skills/portable-review/SKILL.md",
          manageable: false,
          registrySkillId: null,
        });
        expect(body.skills.map((skill) => skill.name)).not.toContain(
          "repo-omnyo-skill",
        );
        expect(warn).not.toHaveBeenCalledWith(
          expect.anything(),
          "Skipping invalid shared skill",
        );
      },
    );
  });

  it("rejects all registry entry points without contacting the registry or fetching skill files", async () => {
    await withTestHarness(async ({ app }) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);

      for (const [method, suffix] of [
        ["GET", ""],
        ["GET", "/entry"],
        ["GET", "/detail"],
        ["GET", "/repository-stars"],
        ["POST", "/entries"],
        ["POST", "/search"],
        ["POST", "/stage"],
        ["POST", "/stage/file"],
        ["POST", "/stage/discard"],
        ["POST", "/install"],
        ["POST", "/commit"],
      ] as const) {
        const response = await app.request("/api/v1/skills-registry" + suffix, {
          method,
          headers: { "content-type": "application/json" },
          ...(method === "POST"
            ? {
                body: JSON.stringify({ registrySkillId: "owner/repo/example" }),
              }
            : {}),
        });

        expect(response.status, suffix).toBe(403);
        expect(await readJson(response)).toMatchObject({
          code: "skills_registry_disabled",
        });
      }

      const installed = await app.request("/api/v1/skills-registry/installed", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          registrySkillId: "owner/repo/example",
          treeDigest: "a".repeat(64),
        }),
      });

      expect(await readJson(installed)).toEqual({ installed: false });
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  it("maps scope, de-dupes shared Omnyo skills, and sorts the listing", async () => {
    await withTestHarness(async (harness) => {
      const sharedSkill = discovered(
        "omnyo-helper",
        "omnyo-data-dir",
        "/data/skills/omnyo-helper/SKILL.md",
      );

      const { project, environment, stub } = seedSkillFixture(harness, {
        hostId: "host-skills",
        projectPath: "/tmp/skills-project",
        envPath: "/tmp/skills-env",
        rpc: {
          skillsByProvider: {
            "claude-code": [
              sharedSkill,
              discovered(
                "cp",
                "provider-project",
                "/cwd/.claude/skills/cp/SKILL.md",
              ),
              discovered(
                "cu",
                "provider-user",
                "/home/.claude/skills/cu/SKILL.md",
              ),
            ],
            codex: [
              sharedSkill,
              discovered(
                "cx",
                "provider-user",
                "/home/.codex/skills/cx/SKILL.md",
              ),
            ],
            "acp-cursor": [
              {
                ...discovered(
                  "impeccable",
                  "provider-project",
                  "/cwd/.cursor/skills/impeccable/SKILL.md",
                ),
                linked: true,
              },
            ],
          },
        },
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills?environmentId=${environment.id}`,
      );

      expect(response.status).toBe(200);
      const body = skillListResponseSchema.parse(await readJson(response));
      expect(body.skills).toEqual([
        {
          id: skillId("/data/skills/omnyo-helper/SKILL.md"),
          name: "omnyo-helper",
          description: "omnyo-helper skill",
          provider: null,
          scope: "omnyo-user",
          pluginId: null,
          filePath: "/data/skills/omnyo-helper/SKILL.md",
          manageable: true,
          registrySkillId: null,
        },
        {
          id: skillId("/cwd/.cursor/skills/impeccable/SKILL.md"),
          name: "impeccable",
          description: "impeccable skill",
          provider: "acp-cursor",
          scope: "provider-project",
          pluginId: null,
          filePath: "/cwd/.cursor/skills/impeccable/SKILL.md",
          manageable: false,
          registrySkillId: null,
        },
        {
          id: skillId("/cwd/.claude/skills/cp/SKILL.md"),
          name: "cp",
          description: "cp skill",
          provider: "claude-code",
          scope: "provider-project",
          pluginId: null,
          filePath: "/cwd/.claude/skills/cp/SKILL.md",
          manageable: true,
          registrySkillId: null,
        },
        {
          id: skillId("/home/.claude/skills/cu/SKILL.md"),
          name: "cu",
          description: "cu skill",
          provider: "claude-code",
          scope: "provider-user",
          pluginId: null,
          filePath: "/home/.claude/skills/cu/SKILL.md",
          manageable: true,
          registrySkillId: null,
        },
        {
          id: skillId("/home/.codex/skills/cx/SKILL.md"),
          name: "cx",
          description: "cx skill",
          provider: "codex",
          scope: "provider-user",
          pluginId: null,
          filePath: "/home/.codex/skills/cx/SKILL.md",
          manageable: true,
          registrySkillId: null,
        },
      ]);

      const listed = stub.requests
        .map((request) => request.command)
        .filter((command) => command.type === "host.list_skills");

      const surfaced = harness.deps.providerRegistry
        .list()
        .filter(providerHasNativeRootSurface)
        .map((registration) => registration.info.id)
        .sort();

      expect(surfaced).toEqual(
        expect.arrayContaining(["acp-cursor", "claude-code", "codex", "pi"]),
      );
      expect(listed.map((command) => command.providerId).sort()).toEqual(
        surfaced,
      );

      for (const command of listed) {
        expect(command).toEqual({
          type: "host.list_skills",
          providerId: command.providerId,
          cwd: "/tmp/skills-env",
          nativeRoots: declaredNativeRootSet(
            harness.deps.providerRegistry,
            command.providerId,
          ),
        });
      }
    });
  });

  it("excludes marked user skills from the catalog without dropping local skills", async () => {
    await withTestHarness(async (harness) => {
      const registrySkillDirectory = join(
        harness.deps.config.dataDir,
        "skills",
        "find-skills",
      );

      const builtinCollisionDirectory = join(
        harness.deps.config.builtinSkillsRootPath,
        "find-skills",
      );

      const manualSkillDirectory = join(
        harness.deps.config.dataDir,
        "skills",
        "manual-skill",
      );

      await Promise.all([
        mkdir(registrySkillDirectory, { recursive: true }),
        mkdir(builtinCollisionDirectory, { recursive: true }),
        mkdir(manualSkillDirectory, { recursive: true }),
      ]);

      const collidingSkillContent =
        "---\nname: find-skills\ndescription: Find skills.\n---\n";

      await Promise.all([
        writeFile(
          join(registrySkillDirectory, "SKILL.md"),
          collidingSkillContent,
        ),
        writeFile(
          join(builtinCollisionDirectory, "SKILL.md"),
          collidingSkillContent,
        ),
        writeFile(
          join(manualSkillDirectory, "SKILL.md"),
          "---\nname: manual-skill\ndescription: Manual skill.\n---\n",
        ),
        writeFile(
          join(registrySkillDirectory, ".omnyo-registry-skill.json"),
          JSON.stringify({
            version: 1,
            registrySkillId: "owner/repo/find-skills",
          }),
        ),
      ]);

      const { project } = seedSkillFixture(harness, {
        hostId: "host-registry-provenance",
        primary: true,
        projectPath: "/tmp/registry-provenance-project",
        rpc: {},
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills?environmentId=`,
      );

      expect(response.status).toBe(200);
      const listed = skillListResponseSchema.parse(await readJson(response));

      const collidingSkills = listed.skills
        .filter((skill) => skill.name === "find-skills")
        .map(({ filePath, registrySkillId, scope }) => ({
          filePath,
          registrySkillId,
          scope,
        }));

      expect(collidingSkills).toEqual([]);
      expect(
        listed.skills.find((skill) => skill.name === "manual-skill"),
      ).toMatchObject({ scope: "omnyo-user", registrySkillId: null });
      await writeFile(
        join(manualSkillDirectory, ".omnyo-registry-skill.json"),
        "invalid",
      );

      const cached = await harness.app.request(
        `/api/v1/projects/${project.id}/skills?environmentId=`,
      );

      expect(
        skillListResponseSchema
          .parse(await readJson(cached))
          .skills.some((skill) => skill.name === "manual-skill"),
      ).toBe(false);
    });
  });

  it("lists and reads an Omnyo plugin skill from the authoritative runtime catalog", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "omnyo-plugin-skill-route-"));

    try {
      await withTestHarness(async (harness) => {
        setExperiments(harness.db, {
          ...defaultExperiments,
        });

        const { pluginRootPath, skillFilePath } =
          await writePluginSkillFixture(workDir);

        const installed =
          await harness.pluginService.installPath(pluginRootPath);

        const { project, stub } = seedSkillFixture(harness, {
          hostId: "host-plugin-skill",
          primary: true,
          projectPath: "/tmp/plugin-skill-project",
          rpc: {},
        });

        const listResponse = await harness.app.request(
          `/api/v1/projects/${project.id}/skills?environmentId=`,
        );

        expect(listResponse.status).toBe(200);

        const listed = skillListResponseSchema.parse(
          await readJson(listResponse),
        );

        const matches = listed.skills.filter(
          (skill) => skill.name === "plugin-notes",
        );

        expect(matches).toHaveLength(1);
        expect(matches[0]).toMatchObject({
          name: "plugin-notes",
          description: "Read notes contributed by the fixture plugin.",
          provider: null,
          scope: "plugin",
          pluginId: installed.id,
          filePath: skillFilePath,
          manageable: false,
        });

        const skill = matches[0];

        if (skill === undefined) throw new Error("Expected plugin skill");

        const query = new URLSearchParams({
          skillId: skill.id,
          environmentId: "",
          path: "reference.md",
        });

        const contentResponse = await harness.app.request(
          `/api/v1/projects/${project.id}/skills/content?${query}`,
        );

        expect(contentResponse.status).toBe(200);
        expect(
          skillContentResponseSchema.parse(await readJson(contentResponse)),
        ).toMatchObject({ content: "# Plugin reference\n" });
        expect(
          stub.requests.some(
            (request) => request.command.type === "host.read_file_relative",
          ),
        ).toBe(false);
      });
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it("deletes an Omnyo skill via the confined daemon primitive", async () => {
    await withTestHarness(async (harness) => {
      const { project, environment, stub } = seedSkillFixture(harness, {
        hostId: "host-skill-delete",
        projectPath: "/tmp/skill-delete-project",
        envPath: "/tmp/skill-delete-env",
        rpc: {
          skillsByProvider: {
            "claude-code": [
              discovered(
                "omnyo-helper",
                "omnyo-data-dir",
                "/data/skills/omnyo-helper/SKILL.md",
              ),
            ],
          },
          deletedPath: "/data/skills/omnyo-helper",
        },
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            skillId: skillId("/data/skills/omnyo-helper/SKILL.md"),
            environmentId: environment.id,
          }),
        },
      );

      expect(response.status).toBe(200);
      expect(await readJson(response)).toEqual({
        deletedPath: "/data/skills/omnyo-helper",
      });

      const deleteCommand = stub.requests
        .map((request) => request.command)
        .find((command) => command.type === "host.delete_skill");

      expect(deleteCommand).toEqual({
        type: "host.delete_skill",
        scope: "omnyo-user",
        name: "omnyo-helper",
        cwd: "/tmp/skill-delete-env",
        rootPath: null,
      });
    });
  });

  it("deletes a user-owned provider skill through its resolved root", async () => {
    await withTestHarness(async (harness) => {
      const { project, environment, stub } = seedSkillFixture(harness, {
        hostId: "host-provider-skill-delete",
        projectPath: "/tmp/provider-skill-delete-project",
        envPath: "/tmp/provider-skill-delete-env",
        rpc: {
          skillsByProvider: {
            "claude-code": [
              discovered(
                "moss-notes",
                "provider-user",
                "/home/.claude/skills/moss-notes/SKILL.md",
              ),
            ],
            codex: [],
          },
          deletedPath: "/home/.claude/skills/moss-notes",
        },
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            skillId: skillId("/home/.claude/skills/moss-notes/SKILL.md"),
            environmentId: environment.id,
          }),
        },
      );

      expect(response.status).toBe(200);

      const deleteCommand = stub.requests
        .map((request) => request.command)
        .find((command) => command.type === "host.delete_skill");

      expect(deleteCommand).toEqual({
        type: "host.delete_skill",
        scope: "provider-user",
        name: "moss-notes",
        cwd: "/tmp/provider-skill-delete-env",
        rootPath: "/home/.claude/skills",
      });
    });
  });

  it("lists bundled skill files and reads the selected file relative to the skill root", async () => {
    await withTestHarness(async (harness) => {
      const { project, environment, stub } = seedSkillFixture(harness, {
        hostId: "host-skill-files",
        projectPath: "/tmp/skill-files-project",
        envPath: "/tmp/skill-files-env",
        rpc: {
          skillsByProvider: {
            codex: [
              discovered(
                "documents",
                "provider-user",
                "/home/.codex/skills/documents/SKILL.md",
              ),
            ],
          },
          listedFiles: ["references/layout.md", "SKILL.md"],
          fileContents: { "references/layout.md": "# Layout reference" },
        },
      });

      const query = new URLSearchParams({
        skillId: skillId("/home/.codex/skills/documents/SKILL.md"),
        environmentId: environment.id,
      });

      const filesResponse = await harness.app.request(
        `/api/v1/projects/${project.id}/skills/files?${query}`,
      );

      expect(filesResponse.status).toBe(200);
      expect(
        skillFilesResponseSchema.parse(await readJson(filesResponse)),
      ).toEqual({
        files: ["SKILL.md", "references/layout.md"],
        truncated: false,
      });

      query.set("path", "references/layout.md");

      const contentResponse = await harness.app.request(
        `/api/v1/projects/${project.id}/skills/content?${query}`,
      );

      expect(contentResponse.status).toBe(200);
      expect(
        skillContentResponseSchema.parse(await readJson(contentResponse)),
      ).toEqual({
        content: "# Layout reference",
        revision: "0".repeat(64),
      });
      expect(stub.requests.map((request) => request.command)).toContainEqual({
        type: "host.read_file_relative",
        followRootSymlink: true,
        rootPath: "/home/.codex/skills/documents",
        path: "references/layout.md",
        dotfiles: "deny",
      });
      expect(stub.requests.map((request) => request.command)).toContainEqual(
        expect.objectContaining({
          type: "host.list_files",
          followRootSymlink: true,
          path: "/home/.codex/skills/documents",
        }),
      );
    });
  });

  it("uses opaque IDs to read duplicate-name skills from distinct roots", async () => {
    await withTestHarness(async (harness) => {
      const claudePath = "/home/.claude/skills/review/SKILL.md";
      const codexPath = "/home/.codex/skills/review/SKILL.md";

      const { project } = seedSkillFixture(harness, {
        hostId: "host-duplicate-skills",
        primary: true,
        projectPath: "/tmp/duplicate-skills-project",
        rpc: {
          skillsByProvider: {
            "claude-code": [discovered("review", "provider-user", claudePath)],
            codex: [discovered("review", "provider-user", codexPath)],
          },
          fileContentsByRoot: {
            "/home/.claude/skills/review": "# Claude review",
            "/home/.codex/skills/review": "# Codex review",
          },
        },
      });

      const read = async (id: string) => {
        const query = new URLSearchParams({
          skillId: id,
          path: "SKILL.md",
          environmentId: "",
        });

        const response = await harness.app.request(
          `/api/v1/projects/${project.id}/skills/content?${query}`,
        );

        expect(response.status).toBe(200);

        return skillContentResponseSchema.parse(await readJson(response));
      };

      await expect(read(skillId(claudePath))).resolves.toMatchObject({
        content: "# Claude review",
      });
      await expect(read(skillId(codexPath))).resolves.toMatchObject({
        content: "# Codex review",
      });
    });
  });

  it("edits a Claude user skill through its authoritative local path", async () => {
    await withTestHarness(async (harness) => {
      const { project, stub } = seedSkillFixture(harness, {
        hostId: "host-claude-skill-edit",
        primary: true,
        projectPath: "/tmp/claude-skill-edit-project",
        rpc: {
          skillsByProvider: {
            "claude-code": [
              discovered(
                "moss-notes",
                "provider-user",
                "/home/.claude/skills/moss-notes/SKILL.md",
              ),
            ],
          },
        },
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills/content`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            skillId: skillId("/home/.claude/skills/moss-notes/SKILL.md"),
            environmentId: null,
            content: "# Updated Moss notes",
            revision: "0".repeat(64),
          }),
        },
      );

      expect(response.status).toBe(200);
      expect(await readJson(response)).toEqual({
        filePath: "/home/.claude/skills/moss-notes/SKILL.md",
        revision: "1".repeat(64),
      });
      expect(stub.requests.map((request) => request.command)).toContainEqual({
        type: "host.write_file",
        path: "/home/.claude/skills/moss-notes/SKILL.md",
        rootPath: "/home/.claude/skills/moss-notes",
        content: "# Updated Moss notes",
        contentEncoding: "utf8",
        createParents: false,
        expectedSha256: "0".repeat(64),
      });
    });
  });

  it("returns 409 for stale Omnyo and provider skill revisions", async () => {
    await withTestHarness(async (harness) => {
      const appSkillPath = "/data/skills/review/SKILL.md";
      const providerPath = "/home/.claude/skills/review/SKILL.md";

      const { project, stub } = seedSkillFixture(harness, {
        hostId: "host-stale-skill-edit",
        primary: true,
        projectPath: "/tmp/stale-skill-edit-project",
        rpc: {
          skillsByProvider: {
            "claude-code": [
              discovered("review", "omnyo-data-dir", appSkillPath),
              discovered("review", "provider-user", providerPath),
            ],
          },
          writeConflicts: true,
        },
      });

      for (const id of [skillId(appSkillPath), skillId(providerPath)]) {
        const response = await harness.app.request(
          `/api/v1/projects/${project.id}/skills/content`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              skillId: id,
              environmentId: null,
              content: "# Stale",
              revision: "0".repeat(64),
            }),
          },
        );

        expect(response.status).toBe(409);
      }

      expect(stub.requests.map((request) => request.command)).toContainEqual({
        type: "host.write_skill",
        scope: "omnyo-user",
        name: "review",
        cwd: "/tmp/stale-skill-edit-project",
        content: "# Stale",
        expectedSha256: "0".repeat(64),
      });
      expect(stub.requests.map((request) => request.command)).toContainEqual({
        type: "host.write_file",
        path: providerPath,
        rootPath: "/home/.claude/skills/review",
        content: "# Stale",
        contentEncoding: "utf8",
        createParents: false,
        expectedSha256: "0".repeat(64),
      });
    });
  });

  it("saves a server-owned omnyo user skill on the server's disk with a revision check", async () => {
    await withTestHarness(async (harness) => {
      const skillDirectory = join(
        harness.deps.config.dataDir,
        "skills",
        "notes",
      );

      const skillFilePath = join(skillDirectory, "SKILL.md");
      await mkdir(skillDirectory, { recursive: true });

      await writeFile(
        skillFilePath,
        "---\nname: notes\ndescription: Notes.\n---\n",
      );

      const { project, stub } = seedSkillFixture(harness, {
        hostId: "host-server-owned-skill-edit",
        primary: true,
        projectPath: "/tmp/server-owned-skill-edit-project",
        rpc: {},
      });

      const listed = skillListResponseSchema.parse(
        await readJson(
          await harness.app.request(
            `/api/v1/projects/${project.id}/skills?environmentId=`,
          ),
        ),
      );

      const skill = listed.skills.find((entry) => entry.name === "notes");

      if (skill === undefined) throw new Error("Expected server-owned skill");
      expect(skill).toMatchObject({ scope: "omnyo-user", manageable: true });

      const read = skillContentResponseSchema.parse(
        await readJson(
          await harness.app.request(
            `/api/v1/projects/${project.id}/skills/content?${new URLSearchParams(
              { skillId: skill.id, environmentId: "", path: "SKILL.md" },
            )}`,
          ),
        ),
      );

      const savedContent = "---\nname: notes\ndescription: Saved.\n---\n";

      const save = (revision: string) =>
        harness.app.request(`/api/v1/projects/${project.id}/skills/content`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            skillId: skill.id,
            environmentId: null,
            content: savedContent,
            revision,
          }),
        });

      const saved = await save(read.revision);

      expect(saved.status).toBe(200);
      expect(await readJson(saved)).toEqual({
        filePath: await realpath(skillFilePath),
        revision: createHash("sha256").update(savedContent).digest("hex"),
      });
      await expect(readFile(skillFilePath, "utf8")).resolves.toBe(savedContent);
      expect((await save(read.revision)).status).toBe(409);
      await expect(readFile(skillFilePath, "utf8")).resolves.toBe(savedContent);
      await expect(readdir(skillDirectory)).resolves.toEqual(["SKILL.md"]);
      expect(
        stub.requests.some((request) =>
          ["host.write_file", "host.write_skill"].includes(
            request.command.type,
          ),
        ),
      ).toBe(false);
    });
  });

  it("rejects an omnyo-project delete when no workspace resolves", async () => {
    await withTestHarness(async (harness) => {
      const { host: hostA, session } = seedHostSession(harness.deps, {
        id: "host-primary",
      });

      const hostB = seedHost(harness.deps, { id: "host-source" });
      seedPrimaryHost(harness.deps, hostA.id);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: hostB.id,
        path: "/tmp/other-host-project",
      });

      registerSkillRpc(harness, {
        hostId: hostA.id,
        sessionId: session.id,
        skillsByProvider: {
          "claude-code": [
            discovered(
              "omnyo-helper",
              "omnyo-project",
              "/missing/.omnyo/skills/omnyo-helper/SKILL.md",
            ),
          ],
        },
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            skillId: skillId("/missing/.omnyo/skills/omnyo-helper/SKILL.md"),
            environmentId: null,
          }),
        },
      );

      expect(response.status).toBe(409);
    });
  });
});

it.each([
  {
    pluginId: "omnyo-guide",
    previousId: "bb-guide",
    previousName: "bb-cli",
    currentName: "omnyo-cli",
    builtinName: "omnyo-guide",
  },
  {
    pluginId: "omnyo-guide",
    previousId: "bb-guide",
    previousName: "bb-plugin-authoring",
    currentName: "omnyo-plugin-authoring",
    builtinName: "omnyo-guide",
  },
  {
    pluginId: "omnyo-account",
    previousId: "bb-account",
    previousName: "bb-account",
    currentName: "omnyo-account",
    builtinName: "omnyo-account",
  },
  {
    pluginId: "theme-preview",
    previousId: "theme-preview",
    previousName: "bb-theme-authoring",
    currentName: "omnyo-theme-authoring",
    builtinName: "theme-preview",
  },
  {
    pluginId: "foreign-guide",
    previousId: "foreign-guide",
    previousName: "omnyo-cli",
    currentName: "omnyo-cli",
    builtinName: null,
  },
])(
  "keeps the stable plugin skill identity for $pluginId through owned source renames",
  async ({
    pluginId,
    previousId: _previousId,
    previousName: _previousName,
    currentName,
    builtinName,
  }) => {
    const workDir = await mkdtemp(join(tmpdir(), "omnyo-stable-plugin-skill-"));

    try {
      await withTestHarness(async (harness) => {
        const root = join(workDir, "fixture");
        const skillRoot = join(root, "skills", "omnyo-cli");
        await mkdir(skillRoot, { recursive: true });
        await writeFile(
          join(root, "package.json"),
          JSON.stringify({
            name: `omnyo-plugin-${pluginId}`,
            version: "0.1.0",
            omnyo: {
              name: "Owned skill identity fixture",
              description: "Stable skill catalog identity.",
              branding: { icon: "Zap" },
              server: "./server.ts",
            },
          }),
        );
        await writeFile(
          join(root, "server.ts"),
          "export default function plugin() {}\n",
        );
        await writeFile(
          join(skillRoot, "SKILL.md"),
          "---\nname: omnyo-cli\ndescription: Retains its existing identity.\n---\nOpaque user notes.\n",
        );

        const installed =
          builtinName !== null
            ? await harness.pluginService.install(`builtin:${builtinName}`, {
                kind: "root",
              })
            : await harness.pluginService.installPath(root);

        expect(installed.id).toBe(pluginId);

        const { project } = seedSkillFixture(harness, {
          hostId: "host-stable-skill",
          primary: true,
          projectPath: "/tmp/stable-skill-project",
          rpc: {},
        });

        const response = await harness.app.request(
          `/api/v1/projects/${project.id}/skills?environmentId=`,
        );

        expect(response.status).toBe(200);
        const listed = skillListResponseSchema.parse(await readJson(response));

        const skill = listed.skills.find(
          (row) => row.pluginId === pluginId && row.name === currentName,
        );

        expect(skill).toMatchObject({
          name: currentName,
          pluginId,
          scope: "plugin",
          manageable: false,
        });
        expect(skill?.id).toBe(
          `skill_${createHash("sha256").update(`plugin:${pluginId}\0${currentName}/SKILL.md`).digest("hex")}`,
        );
      });
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  },
);

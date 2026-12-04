import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  systemCliSkillsStatusResponseSchema,
  systemInstallCliSkillsResponseSchema,
} from "@omnyo/server-contract";
import { readJson } from "../helpers/json.js";
import {
  registerHostRpcResponder,
  type HostRpcHandlerResult,
} from "../helpers/host-rpc.js";
import { seedHost, seedHostSession } from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import {
  hashSkillTreeEntries,
  resolveServerOwnedSkillCatalogEntries,
} from "../../src/services/skills/injected-skills.js";
import {
  copyBuiltinSkills,
  resolveBuiltinSkillsRootPath,
} from "../../src/services/skills/builtin-skills-copy.js";

async function writeBuiltinCliSkill(harness: TestAppHarness): Promise<void> {
  await copyBuiltinSkills({
    skillsRootPath: join(resolveBuiltinSkillsRootPath(), "omnyo-cli"),
    targetPath: join(harness.deps.config.builtinSkillsRootPath, "omnyo-cli"),
  });
}

function expectedCliSkillTreeHash(harness: TestAppHarness): string {
  const entry = resolveServerOwnedSkillCatalogEntries({
    builtinSkillsRootPath: harness.deps.config.builtinSkillsRootPath,
    dataDir: harness.deps.config.dataDir,
    logger: harness.deps.logger,
    skillTreeRegistry: harness.deps.skillTreeRegistry,
  }).find(({ runtimeSource }) => runtimeSource.name === "omnyo-cli");

  if (entry?.runtimeSource.kind !== "tree") {
    throw new Error("The built-in omnyo-cli skill did not resolve to a tree");
  }

  return entry.runtimeSource.treeHash;
}

const CLI_SKILL_MD =
  "---\nname: omnyo-cli\ndescription: Control Omnyo from the CLI.\n---\n";

const CLI_SKILL_FILES = [
  { path: "SKILL.md", mode: 0o644, windowsMode: 0o666, content: CLI_SKILL_MD },
  {
    path: "scripts/run.sh",
    mode: 0o755,
    windowsMode: 0o666,
    content: "#!/bin/sh\necho omnyo\n",
  },
  {
    path: "references/locked.md",
    mode: 0o464,
    windowsMode: 0o444,
    content: "Read-only reference\n",
  },
];

async function writeCliSkillWithModes(
  harness: TestAppHarness,
): Promise<string> {
  const skillDirectory = join(
    harness.deps.config.builtinSkillsRootPath,
    "omnyo-cli",
  );

  for (const file of CLI_SKILL_FILES) {
    const filePath = join(skillDirectory, ...file.path.split("/"));
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, file.content);
    await chmod(filePath, file.mode);
  }

  return hashSkillTreeEntries(
    CLI_SKILL_FILES.map((file) => ({
      path: file.path,
      mode: file.windowsMode,
      bytes: Buffer.from(file.content),
    })),
  );
}

function statusResponse(
  hostId: string,
  treeHash: string | null,
): HostRpcHandlerResult {
  return {
    ok: true,
    result: {
      entries: [
        {
          name: "omnyo-cli",
          path: `/home/${hostId}/.agents/skills/omnyo-cli`,
          treeHash,
        },
      ],
    },
  };
}

async function readCliSkillStatuses(
  harness: TestAppHarness,
): Promise<Record<string, string>> {
  const response = await harness.app.request("/api/v1/system/cli-skills");
  expect(response.status).toBe(200);

  const body = systemCliSkillsStatusResponseSchema.parse(
    await readJson(response),
  );

  return Object.fromEntries(
    body.machines.map((machine) => [machine.hostId, machine.status]),
  );
}

function installRequest(hostIds: string[]): Request {
  return new Request("http://localhost/api/v1/system/cli-skills/install", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ hostIds }),
  });
}

describe("install cli skills", () => {
  it("installs the built-in omnyo-cli tree on every requested machine", async () => {
    await withTestHarness(async (harness) => {
      await writeBuiltinCliSkill(harness);
      const laptop = seedHostSession(harness.deps, { id: "host-laptop" });
      const studio = seedHostSession(harness.deps, { id: "host-studio" });

      const responders = [laptop, studio].map(({ host, session }) =>
        registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle: (request) => {
            expect(request.command).toMatchObject({
              type: "host.install_global_skills",
              skills: [{ name: "omnyo-cli", entryPath: "SKILL.md" }],
            });

            return {
              ok: true,
              result: {
                installations: [
                  {
                    name: "omnyo-cli",
                    path: `/home/${host.id}/.agents/skills`,
                  },
                ],
              },
            };
          },
        }),
      );

      const response = await harness.app.request(
        installRequest([laptop.host.id, studio.host.id]),
      );

      expect(response.status).toBe(200);

      const body = systemInstallCliSkillsResponseSchema.parse(
        await readJson(response),
      );

      expect(body.results.map((entry) => [entry.hostId, entry.ok])).toEqual([
        ["host-laptop", true],
        ["host-studio", true],
      ]);

      for (const responder of responders) {
        expect(responder.requests).toHaveLength(1);
      }
    });
  });

  it("selects only the canonical built-in CLI tree when a legacy-name tree is present", async () => {
    await withTestHarness(async (harness) => {
      await writeBuiltinCliSkill(harness);

      const legacyDirectory = join(
        harness.deps.config.builtinSkillsRootPath,
        "bb-cli",
      );

      await mkdir(legacyDirectory, { recursive: true });
      await writeFile(
        join(legacyDirectory, "SKILL.md"),
        "---\nname: bb-cli\ndescription: Legacy input must not be selected.\n---\n",
      );
      const machine = seedHostSession(harness.deps, { id: "host-canonical" });
      const expectedHash = expectedCliSkillTreeHash(harness);

      const responder = registerHostRpcResponder(harness, {
        hostId: machine.host.id,
        sessionId: machine.session.id,
        handle: (request) => {
          expect(request.command).toEqual({
            type: "host.install_global_skills",
            skills: [
              {
                name: "omnyo-cli",
                treeHash: expectedHash,
                entryPath: "SKILL.md",
              },
            ],
          });

          return {
            ok: true,
            result: {
              installations: [
                { name: "omnyo-cli", path: "/home/u/.agents/skills/omnyo-cli" },
              ],
            },
          };
        },
      });

      const response = await harness.app.request(
        installRequest([machine.host.id]),
      );

      expect(response.status).toBe(200);
      expect(responder.requests.map((request) => request.command)).toEqual([
        {
          type: "host.install_global_skills",
          skills: [
            {
              name: "omnyo-cli",
              treeHash: expectedHash,
              entryPath: "SKILL.md",
            },
          ],
        },
      ]);

      const body = systemInstallCliSkillsResponseSchema.parse(
        await readJson(response),
      );

      expect(body.results).toMatchObject([
        { hostId: machine.host.id, ok: true },
      ]);
      expect(responder.requests).toHaveLength(1);
    });
  });

  it("reports a failing machine without dropping the one that worked", async () => {
    await withTestHarness(async (harness) => {
      await writeBuiltinCliSkill(harness);
      const laptop = seedHostSession(harness.deps, { id: "host-laptop" });
      const studio = seedHostSession(harness.deps, { id: "host-studio" });
      registerHostRpcResponder(harness, {
        hostId: laptop.host.id,
        sessionId: laptop.session.id,
        handle: () => ({
          ok: true,
          result: {
            installations: [
              { name: "omnyo-cli", path: "/home/u/.agents/skills" },
            ],
          },
        }),
      });
      registerHostRpcResponder(harness, {
        hostId: studio.host.id,
        sessionId: studio.session.id,
        handle: () => ({
          ok: false,
          errorCode: "install_failed",
          errorMessage: "disk is full",
        }),
      });

      const response = await harness.app.request(
        installRequest([laptop.host.id, studio.host.id]),
      );

      expect(response.status).toBe(200);

      const body = systemInstallCliSkillsResponseSchema.parse(
        await readJson(response),
      );

      const [installed, failed] = body.results;
      expect(installed).toMatchObject({ hostId: "host-laptop", ok: true });
      expect(failed).toMatchObject({ hostId: "host-studio", ok: false });
    });
  });

  it("rejects an unknown machine", async () => {
    await withTestHarness(async (harness) => {
      await writeBuiltinCliSkill(harness);

      const response = await harness.app.request(installRequest(["host-gone"]));
      expect(response.status).toBe(404);
    });
  });

  it.skipIf(process.platform === "win32")(
    "accepts a Windows machine's tree, whose files report only 0o666 or 0o444",
    async () => {
      await withTestHarness(async (harness) => {
        const windowsTreeHash = await writeCliSkillWithModes(harness);

        const windows = seedHostSession(harness.deps, {
          id: "host-windows",
          platform: "win32",
        });

        const linux = seedHostSession(harness.deps, {
          id: "host-linux",
          platform: "linux",
        });

        for (const { host, session } of [windows, linux]) {
          registerHostRpcResponder(harness, {
            hostId: host.id,
            sessionId: session.id,
            handle: () => statusResponse(host.id, windowsTreeHash),
          });
        }

        expect(await readCliSkillStatuses(harness)).toEqual({
          "host-windows": "installed",
          "host-linux": "outdated",
        });
      });
    },
  );

  it.skipIf(process.platform === "win32")(
    "compares a Windows machine against the tree resolved before a rescan replaced it",
    async () => {
      await withTestHarness(async (harness) => {
        const windowsTreeHash = await writeCliSkillWithModes(harness);

        const skillDirectory = join(
          harness.deps.config.builtinSkillsRootPath,
          "omnyo-cli",
        );

        const { host, session } = seedHostSession(harness.deps, {
          id: "host-windows",
          platform: "win32",
        });

        registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle: async () => {
            await chmod(join(skillDirectory, "SKILL.md"), 0o600);
            resolveServerOwnedSkillCatalogEntries({
              builtinSkillsRootPath: harness.deps.config.builtinSkillsRootPath,
              dataDir: harness.deps.config.dataDir,
              logger: harness.deps.logger,
              skillTreeRegistry: harness.deps.skillTreeRegistry,
            });

            return statusResponse(host.id, windowsTreeHash);
          },
        });

        expect(await readCliSkillStatuses(harness)).toEqual({
          "host-windows": "installed",
        });
      });
    },
  );

  it("rejects an empty machine list", async () => {
    await withTestHarness(async (harness) => {
      await writeBuiltinCliSkill(harness);

      const response = await harness.app.request(installRequest([]));
      expect(response.status).toBe(400);
    });
  });

  it("maps each machine's reported hashes to a product status", async () => {
    await withTestHarness(async (harness) => {
      await writeBuiltinCliSkill(harness);
      const current = seedHostSession(harness.deps, { id: "host-current" });
      const stale = seedHostSession(harness.deps, { id: "host-stale" });
      const empty = seedHostSession(harness.deps, { id: "host-empty" });
      const expectedHash = expectedCliSkillTreeHash(harness);

      const hashByHostId: Record<string, string | null> = {
        "host-current": expectedHash,
        "host-stale": "b".repeat(64),
        "host-empty": null,
      };

      for (const { host, session } of [current, stale, empty]) {
        registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle: (request) => {
            expect(request.command).toMatchObject({
              type: "host.global_skills_status",
              names: ["omnyo-cli"],
            });

            return {
              ok: true,
              result: {
                entries: [
                  {
                    name: "omnyo-cli",
                    path: `/home/${host.id}/.agents/skills/omnyo-cli`,
                    treeHash: hashByHostId[host.id] ?? null,
                  },
                ],
              },
            };
          },
        });
      }

      const response = await harness.app.request("/api/v1/system/cli-skills");
      expect(response.status).toBe(200);

      const body = systemCliSkillsStatusResponseSchema.parse(
        await readJson(response),
      );

      expect(
        Object.fromEntries(
          body.machines.map((machine) => [machine.hostId, machine.status]),
        ),
      ).toEqual({
        "host-current": "installed",
        "host-stale": "outdated",
        "host-empty": "missing",
      });
    });
  });

  it("reports a machine with no daemon session as unknown", async () => {
    await withTestHarness(async (harness) => {
      await writeBuiltinCliSkill(harness);
      seedHost(harness.deps, { id: "host-offline" });

      const response = await harness.app.request("/api/v1/system/cli-skills");

      const body = systemCliSkillsStatusResponseSchema.parse(
        await readJson(response),
      );

      expect(body.machines).toEqual([
        { hostId: "host-offline", hostName: "Test Host", status: "unknown" },
      ]);
    });
  });
});

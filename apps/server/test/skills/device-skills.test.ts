import { it, expect, vi } from "vitest";
import { eq } from "drizzle-orm";
import { hosts, LOCAL_OWNER_USER_ID } from "@omnyo/db";
import {
  commandCatalogResponseSchema,
  skillListResponseSchema,
} from "@omnyo/server-contract";
import { withTestHarness } from "../helpers/test-app.js";
import {
  seedThreadFixture,
  seedHostSession,
  seedPrimaryHost,
} from "../helpers/seed.js";
import {
  registerHostRpcResponder,
  currentWorkspaceIdentity,
  EMPTY_WORKSPACE_AGENT_CONTEXT,
} from "../helpers/host-rpc.js";
import {
  clearThreadContextCatalogs,
  handleOmnyoLookupToolCall,
} from "../../src/services/threads/context-catalog.js";
import { resolveThreadRuntimeCommandConfig } from "../../src/services/threads/thread-runtime-config.js";
import { mkdir, readFile, realpath, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setHostSharing } from "../../src/services/hosts/host-sharing.js";
import { hashSkillTreeEntries } from "../../src/services/skills/injected-skills.js";
import {
  offlineSkills,
  readDeviceSkill,
  resolveDeviceCandidates,
  resolveDeviceSkills,
} from "../../src/services/skills/device-skills.js";
import { validateQueuedSkills } from "../../src/services/skills/skill-selections.js";
import { runWithCallerHostScope } from "../../src/services/hosts/caller-host-scope.js";
import { resolveProjectCommandWorkspace } from "../../src/services/projects/project-workspace.js";

it("resolves one owner across two machines and loads only selected skills into the execution environment", async () => {
  await withTestHarness(async (harness) => {
    const { deps } = harness;
    const target = seedThreadFixture(harness);
    const { host, session, thread, environment, project } = target;
    const source = seedHostSession(deps);
    seedPrimaryHost(deps, source.host.id);

    const workerModule = fileURLToPath(
      new URL("../../../host-daemon/src/device-skills.ts", import.meta.url),
    );

    const worker = await import(/* @vite-ignore */ workerModule);
    const root = await realpath(deps.config.dataDir);
    const home = join(root, "source-home");
    const dataDir = join(root, "target-data");
    const skill = { name: "sample-device" };
    const dir = join(home, ".agents", "skills", skill.name);
    await mkdir(dir, { recursive: true });

    const save = async (body: string) => {
      await writeFile(
        join(dir, "SKILL.md"),
        "---\nname: sample-device\ndescription: Check files\n---\n" + body,
      );
      await writeFile(join(dir, "helper.sh"), "echo " + body, { mode: 0o755 });
    };

    let body = "first revision";
    await save(body);
    let exportCount = 0;
    const installed: string[] = [];

    const sourceRpc = registerHostRpcResponder(harness, {
      hostId: source.host.id,
      sessionId: source.session.id,
      handle: async ({ command }) => {
        if (command.type === "host.device_skills")
          return { ok: true, result: await worker.listDeviceSkills(home) };

        if (command.type === "host.export_device_skill") {
          exportCount++;

          return {
            ok: true,
            result: await worker.exportDeviceSkill(command, home),
          };
        }

        throw new Error(command.type);
      },
    });

    const targetRpc = registerHostRpcResponder(harness, {
      hostId: host.id,
      sessionId: session.id,
      handle: async ({ command }) => {
        switch (command.type) {
          case "host.prepare_workspace_identity_v1":
            return {
              ok: true,
              result: currentWorkspaceIdentity(command.rootPath),
            };
          case "host.read_workspace_agent_context":
            return { ok: true, result: EMPTY_WORKSPACE_AGENT_CONTEXT };
          case "host.device_skills":
          case "host.list_skills":
            return { ok: true, result: { skills: [] } };
          case "host.list_command_metadata":
            return {
              ok: true,
              result: { commands: [], projectSkills: [], sharedSkills: [] },
            };
          case "host.attach_device_skill": {
            const result = await worker.attachDeviceSkill(command, {
              dataDir,
              logger: deps.logger,
            });

            installed.push(result.basePath);

            return { ok: true, result };
          }

          default:
            throw new Error(command.type);
        }
      },
    });

    try {
      const workspace = runWithCallerHostScope(
        { source: "machine", allowedHostIds: new Set([host.id]) },
        () => resolveProjectCommandWorkspace(deps, { projectId: project.id }),
      );

      expect(workspace.hostId).toBe(host.id);
      const api = "/api/v1/projects/" + project.id + "/skills";

      const response = await harness.app.request(
        api + "?environmentId=" + environment.id,
      );

      const result = skillListResponseSchema.parse(await response.json());
      const item = result.skills.find((s) => s.name === skill.name);
      expect(item).toMatchObject({
        scope: "shared-user",
        manageable: false,
        filePath: expect.stringMatching(/^device-skill:/u),
      });

      const commands = await harness.app.request(
        "/api/v1/projects/" +
          project.id +
          "/commands?provider=codex&environmentId=" +
          environment.id,
      );

      expect(await commands.json()).toMatchObject({
        commands: expect.arrayContaining([
          expect.objectContaining({ source: "skill", name: skill.name }),
        ]),
      });

      const runtime = (text: string) =>
        resolveThreadRuntimeCommandConfig(deps, {
          thread,
          environment,
          model: "gpt-test",
          contextMode: "compact",
          discoveryStrategy: "native-tool-search",
          input: [{ type: "text", text, mentions: [] }],
        });

      const config = await runtime("hello");
      expect(exportCount).toBe(0);
      expect(config.instructions).not.toContain(body);

      const lookup = () =>
        handleOmnyoLookupToolCall({
          threadId: thread.id,
          catalogRevision: config.catalogRevision,
          input: { id: "skill:" + skill.name },
        });

      const first = await lookup();
      expect(first.success).toBe(true);
      expect(JSON.stringify(first)).toContain(dataDir);
      expect(JSON.stringify(first)).toContain(body);
      expect(installed).toHaveLength(1);
      body = "second revision";
      await save(body);
      const update = await runtime("/sample-device");
      expect(update.instructions).toContain(body);
      expect(update.instructions).toContain(dataDir);
      expect(
        await readFile(join(installed[0] ?? "", "helper.sh"), "utf8"),
      ).toBe("echo first revision");
      expect(
        await readFile(join(installed[1] ?? "", "helper.sh"), "utf8"),
      ).toBe("echo second revision");
      expect(new Set(installed).size).toBe(2);

      const query = new URLSearchParams({
        environmentId: environment.id,
        skillId: item?.id ?? "",
        path: "SKILL.md",
      });

      const read = await harness.app.request(api + "/content?" + query);
      expect(await read.json()).toMatchObject({
        content: expect.stringContaining(body),
      });
      const files = await harness.app.request(api + "/files?" + query);
      expect(await files.json()).toMatchObject({
        files: ["SKILL.md", "helper.sh"],
      });
      expect(
        await resolveDeviceSkills(deps, host.id, LOCAL_OWNER_USER_ID, [
          skill.name,
        ]),
      ).toEqual([]);
      expect(
        await resolveDeviceSkills(deps, host.id, "other-owner", []),
      ).toEqual([]);

      const share = (hostId: string, audience: "personal" | "workspace") =>
        setHostSharing(deps, {
          hostId,
          audience,
          hostOwnerUserId: LOCAL_OWNER_USER_ID,
          allowedUserIds: [],
          principal: { userId: LOCAL_OWNER_USER_ID, role: "owner" },
        });

      const expectUnavailable = async () => {
        const before = exportCount;
        expect(
          await resolveDeviceSkills(
            deps,
            host.id,
            LOCAL_OWNER_USER_ID,
            [],
            false,
          ),
        ).toEqual([]);
        expect((await lookup()).success).toBe(false);
        expect(exportCount).toBe(before);
        expect(installed).toHaveLength(2);
      };

      for (const id of [source.host.id, host.id]) {
        share(id, "workspace");
        await expectUnavailable();
        share(id, "personal");
        expect(
          await resolveDeviceSkills(deps, host.id, LOCAL_OWNER_USER_ID, []),
        ).toHaveLength(1);
      }

      await rm(join(dir, "SKILL.md"));
      expect((await lookup()).success).toBe(false);
      expect(
        await resolveDeviceSkills(deps, host.id, LOCAL_OWNER_USER_ID, []),
      ).toEqual([]);
      await save(body);
      deps.db
        .update(hosts)
        .set({ executionEnabled: 0 })
        .where(eq(hosts.id, source.host.id))
        .run();
      expect((await lookup()).success).toBe(false);
      expect(installed).toHaveLength(2);
      deps.db
        .update(hosts)
        .set({ executionEnabled: 1 })
        .where(eq(hosts.id, source.host.id))
        .run();
      const global = join(root, "skills", skill.name);
      await mkdir(global, { recursive: true });
      await writeFile(
        join(global, "SKILL.md"),
        "---\nname: sample-device\ndescription: Check files\n---\nGlobal revision",
      );
      const base = "/api/v1/projects/" + project.id;
      const params = "?provider=codex&environmentId=" + environment.id;
      await harness.app.request(base + "/commands" + params);

      const verify = async () =>
        commandCatalogResponseSchema.parse(
          await (
            await harness.app.request(
              base + "/command-catalog" + params + "&verifySkill=" + skill.name,
            )
          ).json(),
        );

      const verified = await verify();
      const choices = verified.commands[0]?.skillChoices ?? [];
      expect(choices.map((c) => c.kind)).toEqual(["global", "device"]);
      expect(new Set(choices.map((c) => c.revision)).size).toBe(2);

      const selectedInput = (
        index: number,
      ): import("@omnyo/domain").PromptInput[] => [
        {
          type: "text",
          text: "/sample-device",
          mentions: [
            {
              start: 0,
              end: 14,
              resource: {
                kind: "command",
                source: "skill",
                origin: "user",
                trigger: "/",
                name: skill.name,
                label: skill.name,
                argumentHint: null,
                skillSelection: {
                  version: 1,
                  id: choices[index]!.id,
                  revision: choices[index]!.revision!,
                  environmentId: environment.id,
                  label: "untrusted",
                },
              },
            },
          ],
        },
      ];

      const bound = (index: number) =>
        resolveThreadRuntimeCommandConfig(deps, {
          thread,
          environment,
          model: "gpt-test",
          contextMode: "compact",
          discoveryStrategy: "native-tool-search",
          input: selectedInput(index),
        });

      const admission = {
        owner: LOCAL_OWNER_USER_ID,
        project: project.id,
        target: host.id,
        provider: "codex",
        environmentId: environment.id,
      };

      await validateQueuedSkills(deps, selectedInput(1), admission);
      await expect(
        validateQueuedSkills(deps, selectedInput(1), {
          ...admission,
          provider: "different",
        }),
      ).rejects.toThrow("unavailable");
      await expect(
        validateQueuedSkills(
          deps,
          [...selectedInput(0), ...selectedInput(1)],
          admission,
        ),
      ).rejects.toThrow("unavailable");
      const original = deps.hub.getDaemonSessionIdForHost.bind(deps.hub);

      const disconnected = vi
        .spyOn(deps.hub, "getDaemonSessionIdForHost")
        .mockImplementation((id) =>
          id === source.host.id ? null : original(id),
        );

      try {
        const offline = offlineSkills(deps, host.id, LOCAL_OWNER_USER_ID);
        expect(offline).toHaveLength(1);
        expect(offline[0]).toEqual({
          name: skill.name,
          label: source.host.name,
          expiresAt: expect.any(Number),
        });
        expect(offlineSkills(deps, host.id, "other-owner")).toEqual([]);
        expect(
          (await verify()).commands[0]?.skillChoices?.map((c) => c.kind),
        ).toEqual(["global"]);
        const before = installed.length;
        await expect(bound(1)).rejects.toThrow("unavailable");
        expect(
          (await bound(0)).injectedSkillSources.map((c) => c.name),
        ).toContain(skill.name);
        await expect(
          validateQueuedSkills(deps, selectedInput(1), admission),
        ).rejects.toThrow("unavailable");
        expect(installed).toHaveLength(before);

        const clock = vi
          .spyOn(Date, "now")
          .mockReturnValue(offline[0]!.expiresAt);

        try {
          expect(offlineSkills(deps, host.id, LOCAL_OWNER_USER_ID)).toEqual([]);
        } finally {
          clock.mockRestore();
        }
      } finally {
        disconnected.mockRestore();
      }

      await expect(runtime("/sample-device")).rejects.toThrow(
        "More than one source",
      );
      const remote = await bound(1);
      expect(remote.instructions).toContain(body);
      expect(remote.injectedSkillSources.map((c) => c.name)).not.toContain(
        skill.name,
      );
      const local = await bound(0);
      expect(local.injectedSkillSources.map((c) => c.name)).toContain(
        skill.name,
      );
      await writeFile(join(dir, "helper.sh"), "changed helper");
      await expect(bound(1)).rejects.toThrow("unavailable or changed");
      await expect(
        validateQueuedSkills(deps, selectedInput(1), admission),
      ).rejects.toThrow("changed or is unavailable");
      const count = installed.length;
      deps.hub.recordDaemonSeatbeltVerification(source.session.id);
      await expect(bound(1)).rejects.toThrow("changed or is unavailable");
      expect(installed).toHaveLength(count);
      expect(
        sourceRpc.requests.every(({ command }) =>
          ["host.device_skills", "host.export_device_skill"].includes(
            command.type,
          ),
        ),
      ).toBe(true);
    } finally {
      worker.releaseDeviceSkillAttachments(dataDir, thread.id, deps.logger);
      clearThreadContextCatalogs(thread.id);
      sourceRpc.unregister();
      targetRpc.unregister();
    }
  });
});

it("keeps fast and slow inventories while bounding a stalled machine to one scan", async () => {
  await withTestHarness(async (harness) => {
    const { deps } = harness;
    const target = seedHostSession(deps);

    const file = {
      path: "SKILL.md",
      mode: 0o644,
      bytes: Buffer.from("Slow skill"),
    };

    const tree = {
      treeHash: hashSkillTreeEntries([file]),
      entries: [
        {
          path: file.path,
          mode: file.mode,
          contentBase64: file.bytes.toString("base64"),
        },
      ],
    };

    function inventory(
      machine: ReturnType<typeof seedHostSession>,
      name: string,
      delayMs: number,
    ) {
      return registerHostRpcResponder(harness, {
        hostId: machine.host.id,
        sessionId: machine.session.id,
        handle: async ({ command }) => {
          await new Promise((resolve) => setTimeout(resolve, delayMs));

          if (command.type === "host.export_device_skill")
            return { ok: true, result: tree };

          if (command.type !== "host.device_skills")
            throw new Error(command.type);

          return {
            ok: true,
            result: {
              skills: [
                { id: "skill_" + "a".repeat(64), name, description: null },
              ],
            },
          };
        },
      });
    }

    const fast = inventory(target, "fast", 20);
    const slow = inventory(seedHostSession(deps), "slow", 5200);
    const stalled = inventory(seedHostSession(deps), "stalled", 15000);
    vi.useFakeTimers();

    try {
      const result = resolveDeviceSkills(
        deps,
        target.host.id,
        LOCAL_OWNER_USER_ID,
        [],
      );

      await vi.advanceTimersByTimeAsync(10000);

      const skills = await result;
      expect(skills.map((skill) => skill.name)).toEqual(["fast", "slow"]);

      for (const peer of [fast, slow, stalled])
        expect(peer.requests).toHaveLength(1);

      const selected = skills[1];

      if (!selected) throw new Error("Missing slow skill");

      const loaded = readDeviceSkill(
        deps,
        target.host.id,
        LOCAL_OWNER_USER_ID,
        selected,
      );

      await vi.advanceTimersByTimeAsync(5200);
      expect(await loaded).toEqual(tree);
      expect(slow.requests).toHaveLength(2);
    } finally {
      vi.useRealTimers();
      fast.unregister();
      slow.unregister();
      stalled.unregister();
    }
  });
});

it.each(["source", "target", "neither"] as const)(
  "honors access at completion when sharing changes during discovery on %s",
  async (side) => {
    await withTestHarness(async (harness) => {
      const { deps } = harness;
      const target = seedHostSession(deps);
      const source = seedHostSession(deps);
      const progress = vi.fn();
      let answered = false;

      const responder = registerHostRpcResponder(harness, {
        hostId: source.host.id,
        sessionId: source.session.id,
        handle: ({ command }) => {
          if (command.type !== "host.device_skills")
            throw new Error(command.type);

          if (side !== "neither")
            setHostSharing(deps, {
              hostId: (side === "source" ? source : target).host.id,
              hostOwnerUserId: LOCAL_OWNER_USER_ID,
              audience: "workspace",
              allowedUserIds: [],
              principal: { userId: LOCAL_OWNER_USER_ID, role: "owner" },
            });

          answered = true;

          return {
            ok: true,
            result: {
              skills: [
                {
                  id: "skill_" + "a".repeat(64),
                  name: "private-skill",
                  description: null,
                },
              ],
            },
          };
        },
      });

      try {
        const skills = await resolveDeviceCandidates(
          deps,
          target.host.id,
          LOCAL_OWNER_USER_ID,
          false,
          progress,
        );

        expect(responder.requests).toHaveLength(1);
        expect(answered).toBe(true);

        if (side === "neither") {
          expect(skills.map((skill) => skill.name)).toEqual(["private-skill"]);
          expect(progress).toHaveBeenCalledWith(skills, false);
          expect(progress).toHaveBeenCalledWith([], false);
        } else {
          expect(skills).toEqual([]);

          for (const [batch] of progress.mock.calls) expect(batch).toEqual([]);
        }
      } finally {
        responder.unregister();
      }
    });
  },
);

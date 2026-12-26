import { it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { hosts, LOCAL_OWNER_USER_ID } from "@omnyo/db";
import { skillListResponseSchema } from "@omnyo/server-contract";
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
import { resolveDeviceSkills } from "../../src/services/skills/device-skills.js";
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
      deps.hub.recordDaemonSeatbeltVerification(source.session.id);
      await expectUnavailable();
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

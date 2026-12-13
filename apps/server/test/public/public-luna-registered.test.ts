import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { threadScope } from "@omnyo/domain";
import {
  ensureLocalOwnerTeamMember,
  ensureCoordinatorStoreId,
  appSettingsValues,
  insertEvents,
  noopNotifier,
  threads,
  botReservations,
} from "@omnyo/db";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import {
  experimental_guardRpcHandlers,
  type PluginApi,
  type TeamBotOwner,
} from "@omnyo/plugin-sdk";
import { withTestHarness } from "../helpers/test-app.js";
import { seedInboxWorld, seedChat } from "../inbox/inbox-driver.js";
import { createBotSourceRegistry } from "../../src/services/plugins/bot-source-registry.js";
import { createTeamBotCoordinator } from "../../src/services/threads/team-bot-coordinator.js";
import { activeBotGrantSession } from "../../src/services/system/bot-access.js";

const source = (path: string) =>
  import(new URL("../../../../" + path, import.meta.url).href);

it.each(["disable", "revoke", "source"])(
  "protects the registered Luna brief through %s and a plugin restart",
  async (mode) => {
    const [
      { default: automations },
      { default: team },
      { default: canvas },
      { default: tasks },
      { createStore },
    ] = await Promise.all([
      source("plugins/automations/src/server.ts"),
      source("plugins/team-chat/server.ts"),
      source("standalone-plugins/canvas/server.ts"),
      source("plugins/tasks/server.ts"),
      source("plugins/tasks/api/index.ts"),
    ]);

    await withTestHarness(async (h) => {
      const { db } = h;
      const world = seedInboxWorld(h, "host-luna");
      const { projectId } = world;
      const { id: threadId } = seedChat(world);
      ensureCoordinatorStoreId(db);
      const owner = ensureLocalOwnerTeamMember(db);
      insertEvents(
        db,
        noopNotifier,
        ["Chosen text", "Unselected private text"].map((text, sequence) => ({
          threadId,
          sequence,
          scope: threadScope(),
          type: "system/manager/user_message" as const,
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          providerThreadId: "fixture",
          data: JSON.stringify({ text }),
        })),
      );
      const sessionId = randomUUID();
      const key = "botAccess:" + sessionId;
      const expiresAt = Date.now() + 60_000;
      db.insert(appSettingsValues)
        .values({
          key,
          updatedAt: Date.now(),
          value: JSON.stringify({
            id: sessionId,
            device: "test",
            expiresAt,
            account: owner.relayUserId ?? owner.userId,
            tier: "admin",
            binding: "test",
            tokenDigest: "fixture",
          }),
        })
        .run();

      const rows = [
        "automations",
        "team-chat",
        "tasks",
        "canvas",
        "account-pool",
        "provider-codex",
      ].map((id) => ({
        id,
        sourceKind: "builtin" as const,
        sourceBuiltinName: id,
        rootDir: "/bundled/" + id,
        activeArtifactId: null,
        version: "1.0.0",
        enabled: true,
        removedAt: null,
        installedAt: 1,
      }));

      const active = new Map<string, object>();

      const registry = createBotSourceRegistry({
        luna: { db, workspace: () => "workspace" },
        catalog: rows.map((r) => ({ name: r.id, pluginId: r.id })),
        checkScope: () => "allowed",
        activeGrantSession: (p, id) => activeBotGrantSession(db, p, id),
        installed: (id) => rows.find((r) => r.id === id),
        active: (id) => ({
          ...(active.has(id) && { handle: active.get(id)! }),
          status: "running",
        }),
      });

      const coordinator = createTeamBotCoordinator(
        h.deps,
        () => "workspace",
        () => "allowed",
        undefined,
        registry,
      );

      const profile = {
        id: projectId,
        name: "Editor",
        kind: "standard" as const,
        createdAt: 1,
        updatedAt: 1,
        gitRemoteUrl: null,
        sources: [],
      };

      function host(pluginId: string) {
        const h = createFakePluginHost({
          pluginId,
          sdk: {
            projects: { get: async () => profile, list: async () => [profile] },
            threads: {
              get: async () => makeThreadResponse({ id: threadId, projectId }),
              list: async () => [
                makeThreadResponse({ id: threadId, projectId }),
              ],
            },
          },
        });

        h.harness.experimental_setTeamMembers([owner]);
        h.harness.experimental_setThreadOwner(threadId, owner.userId);
        h.harness.sdk.stub("system.config", async () => ({
          primaryHostId: "host-luna",
        }));

        return h;
      }

      const chat = host("team-chat"),
        work = host("tasks"),
        board = host("canvas");

      let bots = host("automations");
      let ownerKey = "workspace";

      async function install(
        api: PluginApi,
        activate: (api: PluginApi) => unknown,
      ) {
        const row = rows.find((r) => r.id === api.pluginId)!;
        const registration = registry.candidate(row, row);
        Object.assign(api, { experimental_botSources: registration.directory });

        if (api.pluginId === "automations") {
          Object.assign(api.experimental_team!, {
            registerBotOwner: (owner: TeamBotOwner) =>
              coordinator.register(registration.verifiedBuild, owner),
          });
          const register = api.rpc.register;
          api.rpc.register = (contract, handlers, options) =>
            register(
              contract,
              experimental_guardRpcHandlers(handlers, (_, ctx) => {
                if (ctx.experimental_callerUser?.role === "owner")
                  Object.defineProperty(
                    ctx,
                    "experimental_humanActionContext",
                    {
                      get: () => ({
                        ownerAdminInteractive: true,
                        ownerInteractive: true,
                        sessionId,
                        ownerKey,
                        expiresAt,
                      }),
                    },
                  );
              }),
              options,
            );
        }

        if (api.pluginId === "team-chat")
          Object.assign(api.experimental_team!, {
            bots: coordinator.forChat(registration.verifiedBuild),
          });
        await activate(api);
        registration.bind(api, row.id);
        active.set(row.id, api);
      }

      const client = {
        callerSurface: "app",
        experimental_callerUser: { userId: owner.userId, role: "owner" },
      } as const;

      try {
        await Promise.all([
          install(chat.api, team),
          install(board.api, canvas),
          install(work.api, (api) =>
            tasks(api, {
              gh: {
                run: async () => {
                  throw new Error("no live source");
                },
              },
              now: () => new Date(),
            }),
          ),
          install(bots.api, automations),
        ]);
        const member = chat.harness;
        await member.callRpc("bootstrap", {}, client);

        const { channel } = (await member.callRpc(
          "channels.create",
          { name: "editor", kind: "public", memberUserIds: [], projectId },
          client,
        )) as { channel: { id: string } };

        await member.callRpc(
          "messages.send",
          {
            channelId: channel.id,
            body: "Room-only words @thread:" + threadId,
          },
          client,
        );
        await board.harness.callRpc(
          "project.section.create",
          { projectId, title: "Board-only words" },
          client,
        );

        const { sections } = (await board.harness.callRpc(
          "project.get",
          { projectId },
          client,
        )) as { sections: { id: string }[] };

        const sectionId = sections[0]!.id;
        await board.harness.callRpc(
          "project.chat.put",
          {
            projectId,
            threadId,
            regionId: sectionId,
            anchorKind: "section",
            anchorId: sectionId,
            x: 10,
            y: 15,
          },
          client,
        );
        const store = createStore(work.api);

        const project = store.tasks.createProject({
          name: "Linked",
          prefix: "LINK",
          color: "blue",
          linkedAppProjectId: projectId,
        });

        const task = store.tasks.createTask({
          projectId: project.id,
          title: "Reviewed work item",
          creatorUserId: owner.userId,
        });

        store.database
          .prepare("UPDATE tasks SET updated_at=? WHERE id=?")
          .run(new Date(Date.now() - 10 * 86400000).toISOString(), task.id);

        const policy = {
          state: "active",
          level: "advise",
          projects: [
            {
              projectId,
              sources: [
                { kind: "work" },
                { kind: "room", id: channel.id },
                { kind: "canvas", id: sectionId },
                { kind: "excerpt", id: threadId, sequence: 0 },
              ],
            },
          ],
        };

        const ask = (method: string, input: unknown) =>
          bots.harness.callRpc(method, input, client);

        const open = () =>
          ask("luna_open", { projectId }) as Promise<{
            evidence: { title: string; routingReference?: string }[];
            problems: unknown[];
          }>;

        const update = { revision: 0, policy };
        ownerKey = "foreign";
        await expect(ask("luna_review", update)).rejects.toThrow();
        ownerKey = "workspace";
        expect((await open()).evidence).toEqual([]);

        const save = async (input: unknown) => {
          const review = await ask("luna_review", input);

          return ask("luna_confirm", Object.assign({}, input, { review }));
        };

        await save(update);
        const brief = await open();
        expect(brief.problems).toEqual([]);
        expect(brief.evidence.map((f) => f.title).sort()).toEqual([
          "Canvas chat",
          "Chosen text",
          "Reviewed work item",
          "Room reference",
        ]);
        expect(JSON.stringify(brief)).not.toMatch(
          /Room-only|Board-only|Unselected private/,
        );
        expect(db.select().from(botReservations).all()).toEqual([]);

        if (mode === "disable")
          await save({
            revision: 1,
            policy: { state: "disabled", level: "advise", projects: [] },
          });

        if (mode === "revoke")
          db.delete(appSettingsValues)
            .where(eq(appSettingsValues.key, key))
            .run();

        if (mode === "source") {
          db.update(threads)
            .set({ visibility: "hidden" })
            .where(eq(threads.id, threadId))
            .run();
          chat.api.storage
            .database()
            .prepare(
              "UPDATE channel_members SET bot_epoch=lower(hex(randomblob(16))) WHERE channel_id=?",
            )
            .run(channel.id);
          store.database
            .prepare(
              "UPDATE projects SET linked_app_project_id=NULL WHERE id=?",
            )
            .run(project.id);
          rows[3]!.enabled = false;
        }

        expect((await open()).evidence).toEqual([]);
        bots = await bots.harness.reload((api) => install(api, automations));
        expect((await open()).evidence).toEqual([]);
      } finally {
        await Promise.all(
          [bots, chat, work, board].map((x) => x.harness.dispose()),
        );
      }
    });
  },
);

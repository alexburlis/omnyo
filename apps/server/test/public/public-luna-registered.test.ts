import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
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

it.each([
  "disable",
  "revoke",
  "source",
  "delegate",
  "stop",
  "withdraw",
  "lost",
  "changed",
])(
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

      const recorded: string[] = [];
      const closed = new WeakSet<object>();
      let lastCaller: object | undefined;
      let release!: () => void;

      const response = new Promise<void>((resolve) => {
        release = resolve;
      });

      const pool = registry.candidate(rows[4]!, rows[4]!);
      const signals: AbortSignal[] = [];
      pool.directory.registerPrivatePool!({
        async review() {
          throw new Error("No private Ask.");
        },
        async reviewMember(actor) {
          expect(actor).toBe(owner.userId);

          return {
            accountId: "account",
            revision: 1,
            upstream: "included",
            validUntil: expiresAt,
            accountIdentity: "owner-account",
            label: "Team fixture",
          };
        },
        async send(route, instructions, text, _reasoning, signal) {
          expect(coordinator.execution?.poolRoute?.(route.sessionId)).toEqual(
            route,
          );
          expect(route.actorUserId).toBe(owner.userId);
          expect(route.sessionId).toMatch(/^team:/u);
          expect(instructions).not.toMatch(
            /unselected private text|private-role|playbook/i,
          );
          recorded.push(text);
          signals.push(signal);

          if (mode === "delegate" || mode === "changed") await response;

          if (mode === "stop" || mode === "withdraw")
            await new Promise<void>((resolve) => {
              if (signal.aborted) resolve();
              else
                signal.addEventListener("abort", () => resolve(), {
                  once: true,
                });
            });

          return new Response(
            'data: {"type":"response.output_text.delta","delta":"For the owner."}\ndata: {"type":"response.completed","response":{"status":"completed"}}\n',
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      });

      const poolHandle = {},
        provider = {};

      active.set("account-pool", poolHandle);
      active.set("provider-codex", provider);
      pool.bind(poolHandle, "pool");
      registry.candidate(rows[5]!, rows[5]!).bind(provider, "codex");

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
          const source = registration.directory.luna!;
          const inspect = source.inspect;
          source.inspect = (project, request, ctx) => {
            if (closed.has(ctx))
              throw new Error("Caller-scoped SDK invocation has ended");
            lastCaller = ctx;

            return inspect(project, request, ctx);
          };

          Object.assign(api.experimental_team!, {
            registerBotOwner: (owner: TeamBotOwner) =>
              coordinator.register(registration.verifiedBuild, owner),
          });
        }

        if (api.pluginId === "automations" || api.pluginId === "team-chat") {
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

        const reference = brief.evidence.find(
          (x) => x.title === "Chosen text",
        )?.routingReference;

        expect(reference).toBeTruthy();
        expect(
          brief.evidence
            .filter(
              (x) => x.title === "Canvas chat" || x.title === "Room reference",
            )
            .every((x) => !x.routingReference),
        ).toBe(true);

        type View = {
          result: {
            kind: string;
            state?: string;
            review?: unknown;
            target?: { id: string };
            operation?: string;
            privateAnswer?: string;
          };
        };

        const route = (command: Record<string, unknown> = { kind: "open" }) =>
          ask("luna_route", {
            scope: { projectId, reference },
            command,
          }) as Promise<View>;

        db.update(threads)
          .set({ status: "active" })
          .where(eq(threads.id, threadId))
          .run();
        expect((await route()).result).toMatchObject({
          kind: "follow",
          actor: "Chat",
        });
        db.update(threads)
          .set({ status: "idle" })
          .where(eq(threads.id, threadId))
          .run();
        expect((await route()).result.kind).toBe("advise");

        if (
          ["delegate", "stop", "withdraw", "lost", "changed"].includes(mode)
        ) {
          const dbots = bots.api.storage.database();
          dbots
            .prepare(
              "INSERT INTO bot_profiles VALUES('p','workspace','active',1,1,'reviewer')",
            )
            .run();
          dbots.prepare("INSERT INTO bot_roles VALUES('p',1,?)").run(
            JSON.stringify({
              name: "Reviewer",
              handle: "reviewer",
              role: "private-role",
              playbook: "private-playbook",
              skills: [],
            }),
          );
          dbots
            .prepare(
              "INSERT INTO bot_assignments VALUES ('a','p',?,1,1,'active',NULL,NULL,?)",
            )
            .run(
              projectId,
              JSON.stringify({
                instructions: "private-project",
                hostId: "host-luna",
                providerId: "codex",
                model: "model",
                reasoning: null,
                pinned: false,
                ceiling: "interactive",
                backgroundLimit: 0,
              }),
            );
          await member.callRpc("bots.list", { channelId: channel.id }, client);
          const teamOwner = chat.api.experimental_team!.bots!;
          const assignment = teamOwner.assignments()[0]!;
          expect(assignment.assignmentId).toBe("a");
          await member.callRpc(
            "bots.grant",
            {
              channelId: channel.id,
              reviewId: randomUUID(),
              target: {
                profileId: "p",
                assignmentId: "a",
                generation: 1,
                assignmentRevision: 1,
                roleRevision: 1,
                routeRevision: assignment.routeRevision,
              },
              memberId: owner.userId,
              membershipGeneration: owner.membershipGeneration,
              room: null,
              operations: ["ask", "read"],
              context: "question",
              expiresAt,
            },
            client,
          );
          const change = { level: "coordinate", preferred: null };
          const review = (await route({ kind: "authority", change })).result;
          expect(review.kind).toBe("authority");

          const request = (
            await route({ kind: "save", change, review: review.review })
          ).result;

          expect(request).toMatchObject({
            kind: "preview",
            excerpt: "Chosen text",
            target: { name: "@reviewer" },
          });
          expect(recorded).toEqual([]);

          const confirm = {
            kind: "confirm",
            target: request.target!.id,
            review: request.review,
          };

          if (mode === "lost") {
            const g = teamOwner.grants(owner.userId)[0]!;
            teamOwner.withdraw(g, "revoked");
            expect((await route(confirm)).result.kind).toBe("hold");
            expect(recorded).toEqual([]);
          } else {
            const status = (await route(confirm)).result;
            expect(status.kind).toBe("progress");
            closed.add(lastCaller!);
            await vi.waitFor(() => expect(recorded).toHaveLength(1));
            expect(JSON.parse(recorded[0]!)).toEqual({
              question:
                "Read the selected excerpt and report findings privately",
              selected: "Chosen text",
            });
            expect((await route(confirm)).result.operation).toBe(
              status.operation,
            );

            if (mode === "changed") {
              db.update(threads)
                .set({ visibility: "hidden" })
                .where(eq(threads.id, threadId))
                .run();
              release();
              await vi.waitFor(() =>
                expect(
                  dbots.prepare("SELECT result FROM bot_team_runs").get(),
                ).toEqual({ result: JSON.stringify({ state: "unknown" }) }),
              );
              await expect(route()).rejects.toThrow();
            }

            if (mode === "delegate") {
              release();
              await vi.waitFor(async () =>
                expect((await route()).result).toMatchObject({
                  kind: "progress",
                  state: "delivered",
                  charged: 1,
                  privateAnswer: "For the owner.",
                }),
              );
              bots = await bots.harness.reload((api) =>
                install(api, automations),
              );
              expect((await route()).result).toMatchObject({
                kind: "progress",
                state: "delivered",
                privateAnswer: "For the owner.",
              });
              expect(recorded).toHaveLength(1);
            }

            if (mode === "stop") {
              const stopped = (
                await route({ kind: "stop", operation: status.operation })
              ).result;

              expect(stopped.state).toBe("stopping");
              expect(stopped.privateAnswer).toBeUndefined();
            }
          }
        }

        if (mode !== "source" && mode !== "revoke")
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

        if (mode === "withdraw" || mode === "stop")
          await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true));
        expect((await open()).evidence).toEqual([]);
        await expect(route()).rejects.toThrow();
        bots = await bots.harness.reload((api) => install(api, automations));
        expect((await open()).evidence).toEqual([]);
        await expect(route()).rejects.toThrow();
        expect(recorded).toHaveLength(
          ["delegate", "stop", "withdraw", "changed"].includes(mode) ? 1 : 0,
        );
      } finally {
        release();
        await Promise.all(
          [bots, chat, work, board].map((x) => x.harness.dispose()),
        );
      }
    });
  },
);

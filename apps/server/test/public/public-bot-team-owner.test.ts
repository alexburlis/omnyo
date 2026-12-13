import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { BotLedger } from "../../src/services/threads/bot-ledger.js";
import {
  ensureLocalOwnerTeamMember,
  syncRelayTeamRoster,
  appSettingsValues,
  botReservations,
  hostDaemonSessions,
  ensureCoordinatorStoreId,
  beginTeamMemberRemoval,
} from "@omnyo/db";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import {
  experimental_guardRpcHandlers,
  type TeamBotOwner,
  type PluginApi,
} from "@omnyo/plugin-sdk";
import { beforeAll, expect, it, vi } from "vitest";
import { seedInboxWorld } from "../inbox/inbox-driver.js";
import { withTestHarness } from "../helpers/test-app.js";
import {
  createTeamBotCoordinator,
  type TeamBotExecution,
} from "../../src/services/threads/team-bot-coordinator.js";
import { activeBotGrantSession } from "../../src/services/system/bot-access.js";
import { createBotSourceRegistry } from "../../src/services/plugins/bot-source-registry.js";

type HostPlugin = { default(api: PluginApi): void | Promise<void> };

let registerChat: HostPlugin["default"],
  registerBots: HostPlugin["default"],
  mount: HostPlugin["default"];

const chatModule = new URL(
  "../../../../plugins/team-chat/server.ts",
  import.meta.url,
);

const botModule = new URL(
  "../../../../plugins/automations/src/server.ts",
  import.meta.url,
);

beforeAll(async () => {
  const [chat, bots, memory] = await Promise.all([
    vi.importActual<HostPlugin>(chatModule.pathname),
    vi.importActual<HostPlugin>(botModule.pathname),
    vi.importActual<HostPlugin>(
      new URL("../../../../plugins/memory/server.ts", import.meta.url).pathname,
    ),
  ]);

  registerChat = chat.default;
  registerBots = bots.default;
  mount = memory.default;
}, 60000);

const transfers = [
  "peer",
  "peer-blocked",
  "peer-blocked-source",
  "peer-source-revoked",
  "peer-target-revoked",
  "peer-cancel",
  "peer-restart",
  "peer-offline",
  "peer-source",
  "broadcast",
];

const workerCases = [
  ...transfers,
  "facts",
  "fact-change",
  "slot",
  "slot-disabled",
  "slot-leave",
  "slot-edit",
  "slot-revoked",
  "slot-stale",
  "turn",
  "restart",
  "revoke",
  "source",
  "lost",
  "unavailable",
  "stale",
];

it.each([...workerCases, "room", "session", "workspace", "offline", "reload"])(
  "gates the registered Team Chat send and its result on current %s access",
  async (mode) => {
    await withTestHarness(async (h) => {
      const { db } = h;

      const { projectId, sessionId: daemon } = seedInboxWorld(
        h,
        "host-team-owner",
      );

      ensureCoordinatorStoreId(db);
      const real = workerCases.includes(mode);
      const transfer = transfers.includes(mode);

      const handles: Record<string, object> = {
        "account-pool": {},
        "provider-codex": {},
      };

      const recorded: string[] = [];
      let beforeSend = async () => {};

      let duringSend: (signal: AbortSignal) => Promise<void> = async () => {};

      let ownerBinding: TeamBotOwner | undefined;
      let unregisterOwner: (() => void) | undefined;
      const owner = ensureLocalOwnerTeamMember(db);

      const member = {
        userId: "mia",
        membershipGeneration: 4,
        role: "member" as const,
        displayName: "Mia",
        handle: "mia",
        githubLogin: null,
        avatarUrl: null,
      };

      const leo = {
        ...member,
        userId: "leo",
        handle: "leo",
        displayName: "Leo",
      };

      const members = mode.startsWith("fact") ? [member, leo] : [member];
      syncRelayTeamRoster(db, members);
      const sessionId = randomUUID();
      const expiresAt = Date.now() + 60000;
      const key = "botAccess:" + sessionId;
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
      const chat = createFakePluginHost({ pluginId: "team-chat" });
      const bots = createFakePluginHost({ pluginId: "automations" });
      const memory = createFakePluginHost({ pluginId: "memory" });

      const included = [
        "peer",
        "broadcast",
        "peer-cancel",
        "turn",
        "revoke",
      ].includes(mode)
        ? createFakePluginHost({ pluginId: "account-pool" })
        : null;

      let hub: ReturnType<typeof chat.harness.runService> | undefined;

      if (included) handles["account-pool"] = included.api;

      if (mode.startsWith("fact")) handles.memory = memory.api;

      try {
        const rows = ["team-chat", "automations", ...Object.keys(handles)].map(
          (id) => ({
            id,
            sourceKind: "builtin" as const,
            sourceBuiltinName: id,
            rootDir: "/bundled/" + id,
            activeArtifactId: null,
            version: "1.0.0",
            enabled: true,
            removedAt: null,
            installedAt: 1,
          }),
        );

        const registry = createBotSourceRegistry({
          catalog: rows.map((r) => ({ name: r.id, pluginId: r.id })),
          knowledgeCore: {
            project: (_actor, id) => (id === projectId ? "Team" : null),
            protectedThread: () => false,
            request: () => null,
            readerOwner: () => null,
          },
          checkScope: () => "allowed",
          activeGrantSession: (p, id) => activeBotGrantSession(db, p, id),
          installed: (id) => rows.find((r) => r.id === id),
          active: (id) => ({
            handle: handles[id] ?? (id === "automations" ? bots.api : chat.api),
            status: "running",
          }),
        });

        const automations = registry.candidate(rows[1]!, rows[1]!);
        const team = registry.candidate(rows[0]!, rows[0]!);
        const pool = registry.candidate(rows[2]!, rows[2]!);

        const account = {
          accountId: "account",
          revision: 1,
          upstream: "included",
          validUntil: expiresAt,
          accountIdentity: "member-account",
          label: "Team fixture",
        };

        const checked: string[] = [];
        const sessions = new Set<string>();

        if (included) {
          const { registerTeamPool } = await vi.importActual<{
            registerTeamPool(
              api: PluginApi,
              directory: string,
              accepted: (text: string, signal: AbortSignal) => Promise<void>,
            ): Promise<void>;
          }>(
            new URL(
              "../../../../plugins/account-pool/src/fixtures/team-host.ts",
              import.meta.url,
            ).pathname,
          );

          included.harness.sdk.stub("hosts.list", async () => [
            { id: "host-team-owner", name: "Team" },
          ]);
          Object.assign(included.api.experimental_team!, {
            listMembers: () => members,
            getThreadOwnerUserId: () => null,
          });
          Object.assign(included.api, {
            experimental_botSources: pool.directory,
            experimental_botRoute: (id: string) => {
              const route = coordinator.execution?.poolRoute?.(id) ?? null;

              if (route?.kind === "included" && !sessions.has(id)) {
                sessions.add(id);
                checked.push(route.actorUserId);
              }

              return route;
            },
          });
          await registerTeamPool(
            included.api,
            h.deps.config.dataDir,
            async (text, signal) => {
              recorded.push(text);
              await duringSend(signal);
            },
          );
          hub = included.harness.runService("hub");
        } else
          pool.directory.registerPrivatePool!({
            async review() {
              throw new Error("Member attempted a private review");
            },
            async reviewMember(actor) {
              checked.push(actor);
              await beforeSend();

              return account;
            },
            async send(route, instructions, text, _reasoning, signal) {
              expect(
                coordinator.execution?.poolRoute?.(route.sessionId),
              ).toEqual(route);
              expect(route.actorUserId).toBe(checked.at(-1));
              expect(route.sessionId).toMatch(/^team:/u);
              expect(instructions).not.toMatch(/private-|playbook|unrelated/);
              recorded.push(text);
              await duringSend(signal);

              return new Response(
                'data: {"type":"response.output_text.delta","delta":"Member only."}\ndata: {"type":"response.completed","response":{"status":"completed"}}\n',
                { headers: { "content-type": "text/event-stream" } },
              );
            },
          });
        pool.bind(handles["account-pool"]!, "pool");
        registry
          .candidate(rows[3]!, rows[3]!)
          .bind(handles["provider-codex"]!, "codex");
        const submitted: Parameters<TeamBotExecution["submit"]>[0][] = [];
        let stopped = 0;
        let host = true;
        let tools: string[] = [];

        const coordinator = createTeamBotCoordinator(
          h.deps,
          () => "workspace",
          () => (host ? "allowed" : "host-unavailable"),
          real
            ? undefined
            : {
                route: () => ({
                  revision: "v1",
                  isolation: "selected-inputs-only",
                  tools,
                  label: "Isolated",
                  usage: "One turn",
                }),
                jobs: {
                  fence() {
                    stopped++;

                    return { state: "stopped" };
                  },
                },
                async submit(input) {
                  submitted.push(input);
                },
                read: () => ({
                  state: "answered",
                  revision: "reply",
                  text: "Member only.",
                }),
                release: () => false,
                reviewedSlot: () => false,
              },
          registry,
        );

        Object.assign(bots.api, {
          experimental_botSources: automations.directory,
        });
        Object.assign(bots.api.experimental_team!, {
          registerBotOwner: (source: TeamBotOwner) => {
            ownerBinding = source;

            unregisterOwner = coordinator.register(
              automations.verifiedBuild,
              source,
            );

            return unregisterOwner;
          },
        });
        bots.harness.sdk.stub("system.config", async () => ({
          primaryHostId: "test",
        }));
        let ownerKey = "other";

        for (const api of [chat.api, bots.api]) {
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

        await registerBots(bots.api);
        const store = bots.api.storage.database();
        store
          .prepare(
            "INSERT INTO bot_profiles VALUES('p','workspace','active',1,1,'reviewer')",
          )
          .run();
        store.prepare("INSERT INTO bot_roles VALUES('p',1,?)").run(
          JSON.stringify({
            name: "Reviewer",
            handle: "reviewer",
            role: "private-role",
            playbook: "private-playbook",
            skills: [],
          }),
        );
        store
          .prepare(
            "INSERT INTO bot_assignments VALUES ('a','p',?,1,1,'active',NULL,NULL,?)",
          )
          .run(
            projectId,
            JSON.stringify({
              instructions: "private-project",
              hostId: real ? "host-team-owner" : "test",
              providerId: real ? "codex" : "provider",
              model: "model",
              reasoning: null,
              pinned: false,
              ceiling:
                mode.startsWith("slot") && mode !== "slot-disabled"
                  ? "schedule"
                  : "interactive",
              backgroundLimit:
                mode.startsWith("slot") && mode !== "slot-disabled" ? 2 : 0,
            }),
          );
        const channel = coordinator.forChat(team.verifiedBuild);
        Object.assign(chat.api.experimental_team!, { bots: channel });
        chat.harness.experimental_setTeamMembers([owner, ...members]);
        await registerChat(chat.api);
        expect(channel.available?.()).toBe(false);
        automations.bind(bots.api, "automations");
        team.bind(chat.api, "team-chat");

        const registered = mode.startsWith("fact")
          ? registry.candidate(rows[4]!, rows[4]!)
          : null;

        const learningSettings = () =>
          registered?.directory.knowledge?.assignments(
            "workspace",
            owner.userId,
            "a",
          );

        if (registered) {
          Object.assign(memory.api.experimental_team!, {
            registerBotMemory: (facts: import("@omnyo/plugin-sdk").TeamFacts) =>
              coordinator.registerMemory(registered.verifiedBuild, facts),
          });
          await mount({
            ...memory.api,
            experimental_botSources: registered.directory,
          });
          registered.bind(memory.api, "memory");
          expect(learningSettings()).toMatchObject([
            { assignmentId: "a", automaticLearning: false },
          ]);
        }

        const call = <T = unknown>(
          method: string,
          input: unknown,
          actor: { userId: string; role: "member" | "owner" | "admin" } = owner,
        ) =>
          chat.harness.callRpc(method, input, {
            callerSurface: "app",
            experimental_callerUser: { userId: actor.userId, role: actor.role },
          }) as Promise<T>;

        await call("bootstrap", {});

        const {
          channel: { id: channelId },
        } = await call<{ channel: { id: string } }>("channels.create", {
          name: "release",
          kind: "public",
          memberUserIds: members.map((m) => m.userId),
        });

        const list = () =>
          call<{
            generation: number;
            members: { id: string; epoch: string }[];
            profiles: unknown[];
          }>("bots.list", { channelId });

        host = false;
        expect((await list()).profiles).toEqual([]);
        host = true;
        tools = ["shell"];
        rows[2]!.enabled = false;
        expect((await list()).profiles).toEqual([]);
        tools = [];
        rows[2]!.enabled = true;
        const view = await list();
        expect(view.profiles).toHaveLength(1);

        const target = {
          profileId: "p",
          assignmentId: "a",
          generation: 1,
          assignmentRevision: 1,
          roleRevision: 1,
          routeRevision: channel.assignments()[0]!.routeRevision,
        };

        const review = {
          channelId,
          reviewId: randomUUID(),
          target,
          memberId: "mia",
          membershipGeneration: 4,
          room: {
            epoch: view.members.find((m) => m.id === "mia")!.epoch,
            generation: view.generation,
          },
          operations: [
            "ask",
            "read",
            ...((transfer && mode !== "peer-blocked-source") || !real
              ? ["handoff"]
              : []),
            ...(mode.startsWith("fact") ? ["memory"] : []),
            ...(mode.startsWith("slot") ? ["schedule"] : []),
          ],
          context: "selected",
          expiresAt,
        };

        await expect(call("bots.grant", review)).rejects.toThrow();
        ownerKey = "workspace";
        await call("bots.grant", review);
        await call("bots.grant", review);
        expect(
          store.prepare("SELECT count(*) AS n FROM bot_grants").get(),
        ).toEqual({ n: 1 });
        const grant = channel.grants("mia")[0]!;

        const receipt = {
          channelId,
          grantId: grant.id,
          revision: grant.revision,
        };

        const ask = {
          ...receipt,
          reviewId: randomUUID(),
          target,
          body: "@bot:reviewer check",
          excerpt: null,
        };

        if (mode === "facts" || mode === "fact-change") {
          const another = {
            ...review,
            memberId: "leo",
            reviewId: randomUUID(),
            room: {
              generation: view.generation,
              epoch: view.members.find((m) => m.id === "leo")!.epoch,
            },
          };

          await call("bots.grant", another);
          const theirGrant = channel.grants("leo")[0]!;

          const theirs = {
            ...receipt,
            grantId: theirGrant.id,
            revision: theirGrant.revision,
          };

          const facts = (
            target: typeof receipt,
            person: typeof member,
            literal?: string,
          ) =>
            call<import("@omnyo/plugin-sdk").TeamFact[]>(
              "bots.facts",
              {
                ...target,
                ...(literal && {
                  change: {
                    kind: "save",
                    reviewId: randomUUID(),
                    literal,
                    reviewedAt: Date.now(),
                  },
                }),
              },
              person,
            );

          const [mine] = await facts(receipt, member, "Calendar uses UTC.");
          const [other] = await facts(theirs, leo, "Calendar uses CET.");
          expect(mine?.summary).toBe("Calendar uses UTC.");
          expect(other?.summary).toBe("Calendar uses CET.");
          expect(await facts(receipt, member)).toEqual([mine]);
          expect(await facts(theirs, leo)).toEqual([other]);
          await expect(facts(receipt, leo)).rejects.toThrow();
          await expect(call("bots.facts", receipt, owner)).rejects.toThrow();
          await expect(
            call("bots.ask", { ...ask, fact: other }, member),
          ).rejects.toThrow();
          expect(checked).toEqual([]);

          const forget = async () => {
            const { id, version, deletionGeneration } = mine!;
            await call(
              "bots.facts",
              {
                ...receipt,
                change: {
                  kind: "forget",
                  reviewId: randomUUID(),
                  head: { id, version, deletionGeneration },
                },
              },
              member,
            );
          };

          const send = () => call("bots.ask", { ...ask, fact: mine }, member);

          if (mode === "fact-change") {
            beforeSend = forget;
            await expect(send()).rejects.toThrow();
            expect(recorded).toEqual([]);
          } else {
            await send();
            expect(recorded.map((r) => JSON.parse(r))).toEqual([
              { question: "check", selected: null, fact: "Calendar uses UTC." },
            ]);

            const second = {
              ...ask,
              ...theirs,
              reviewId: randomUUID(),
              fact: other,
            };

            await call("bots.ask", second, leo);
            expect(JSON.parse(recorded[1]!)).toEqual({
              question: "check",
              selected: null,
              fact: "Calendar uses CET.",
            });
            expect(checked).toEqual(["mia", "leo"]);
            const histories = db.select().from(botReservations).all();
            expect(
              new Set(histories.map((row) => row.intent.audience)).size,
            ).toBe(2);
            expect(histories.map((row) => row.actor)).toEqual(["mia", "leo"]);
            expect(await call("bots.history", receipt, member)).toHaveLength(1);
            expect(await call("bots.history", theirs, leo)).toHaveLength(1);
            await expect(
              call("bots.history", theirs, member),
            ).rejects.toThrow();
            await forget();
            expect(await call("bots.history", receipt, member)).toMatchObject([
              { result: { state: "failed" } },
            ]);
          }

          expect(await facts(receipt, member)).toEqual([]);
          expect(await facts(theirs, leo)).toEqual([other]);
          await expect(send()).rejects.toThrow();
          expect(learningSettings()).toMatchObject([
            { assignmentId: "a", automaticLearning: false },
          ]);
          rows[4]!.enabled = false;
          await expect(facts(theirs, leo)).rejects.toThrow();

          return;
        }

        if (mode.startsWith("slot")) {
          const runAt = Date.now() + 5000;
          const schedule = { ...ask, runAt };

          const sender = () =>
            call<{ requestId: string }>("bots.ask", schedule, member);

          if (mode === "slot-disabled") {
            await expect(sender()).rejects.toThrow();
            expect(
              store.prepare("SELECT COUNT(*) AS n FROM bot_team_slots").get(),
            ).toEqual({ n: 0 });

            return;
          }

          const posted = await sender();
          expect(await sender()).toEqual(posted);
          expect(
            store.prepare("SELECT COUNT(*) AS n FROM automations").get(),
          ).toEqual({ n: 0 });
          const [slot] = channel.slots!(grant);
          expect(slot).toMatchObject({
            status: "pending",
            question: "check",
            runAt,
            requestId: posted.requestId,
          });
          const approval = { ...receipt, slot, approve: true };
          await expect(
            call("bots.reviewSlot", approval, member),
          ).rejects.toThrow();
          await expect(
            call("bots.reviewSlot", {
              ...approval,
              slot: { ...slot, question: "changed" },
            }),
          ).rejects.toThrow();
          await call("bots.reviewSlot", approval, owner);
          expect(checked).toEqual([]);

          const readSlot = () =>
            store
              .prepare<[], { state: string; job: string; permission: string }>(
                "SELECT state,job,permission FROM bot_team_slots",
              )
              .get()!;

          const row = readSlot();
          expect(row.state).toBe("approved");
          expect(row.permission).not.toBe(grant.id);
          expect(
            store
              .prepare(
                "SELECT duration,state,contract FROM bot_grants WHERE id=?",
              )
              .get(row.permission),
          ).toMatchObject({
            duration: "rule",
            state: "active",
            contract: "team.schedule",
          });
          const slots = ownerBinding!.slots!;
          await slots.due(row.job, runAt - 1);
          expect(checked).toEqual([]);

          if (mode === "slot") {
            duringSend = async () => {
              slots.recover();
              await slots.due(row.job, Date.now());
              expect(readSlot().state).toBe("running");
            };
          }

          if (mode === "slot-leave") {
            await call("channels.leave", { channelId }, member);
            expect(readSlot().state).toBe("skipped");
            await slots.due(row.job, runAt);
            expect(checked).toEqual([]);

            return;
          }

          if (mode === "slot-stale")
            store.exec(
              "INSERT INTO bot_roles SELECT profile_id,2,role FROM bot_roles WHERE profile_id='p' AND revision=1; UPDATE bot_profiles SET role_revision=2,revision=revision+1 WHERE id='p'",
            );

          if (mode === "slot-revoked")
            store
              .prepare(
                "UPDATE bot_grants SET state='revoked',revision=revision+1 WHERE id=?",
              )
              .run(row.permission);

          if (mode === "slot-edit")
            await call(
              "messages.edit",
              { messageId: slot!.messageId, body: "changed" },
              member,
            );
          const clock = vi.spyOn(Date, "now").mockReturnValue(runAt + 1);

          try {
            const sweep = bots.harness.runService("automation-sweep");

            try {
              await vi.waitFor(
                () =>
                  expect(["skipped", "done", "failed"]).toContain(
                    readSlot().state,
                  ),
                { timeout: 3000 },
              );
            } finally {
              sweep.controller.abort();
              await sweep.done;
            }

            await slots.due(row.job, Date.now());
            slots.recover();

            if (mode === "slot") {
              expect(readSlot().state).toBe("done");
              expect(checked).toEqual(["mia"]);
              expect(recorded.map((r) => JSON.parse(r))).toEqual([
                { question: "check", selected: null },
              ]);
              expect(db.select().from(botReservations).all()).toMatchObject([
                {
                  actor: "mia",
                  intent: {
                    mode: "unattended",
                    rule: { id: posted.requestId },
                    grants: [
                      { grantId: row.permission, operation: "team.schedule" },
                    ],
                  },
                  state: { phase: "terminal", outcome: "completed" },
                },
              ]);
              await expect(
                call("bots.history", receipt, owner),
              ).rejects.toThrow();
              expect(await call("bots.history", receipt, member)).toMatchObject(
                [{ result: { state: "answered" } }],
              );
            } else {
              expect(readSlot().state).not.toBe("done");
              expect(checked).toEqual([]);
              expect(recorded).toEqual([]);
            }
          } finally {
            clock.mockRestore();
          }

          return;
        }

        if (real) {
          const { message } = await call<{ message: { id: string } }>(
            "messages.send",
            { channelId, body: "approved line. unrelated notes." },
          );

          const request = {
            ...ask,
            excerpt: { messageId: message.id, text: "approved line." },
          };

          if (transfer) {
            const targets =
              mode === "broadcast" ? ["copy", "editor", "triage"] : ["copy"];

            for (const id of targets) {
              store
                .prepare(
                  "INSERT INTO bot_profiles VALUES(?,'workspace','active',1,1,?)",
                )
                .run(id, id);
              store.prepare("INSERT INTO bot_roles VALUES(?,1,?)").run(
                id,
                JSON.stringify({
                  name: id,
                  handle: id,
                  role: "private-role",
                  playbook: "private-playbook",
                  skills: [],
                }),
              );
              store
                .prepare(
                  "INSERT INTO bot_assignments VALUES (?,?,?,1,1,'active',NULL,NULL,?)",
                )
                .run(
                  id,
                  id,
                  projectId,
                  JSON.stringify({
                    instructions: "private-project",
                    hostId: "host-team-owner",
                    providerId: "codex",
                    model: "model",
                    reasoning: null,
                    pinned: false,
                    ceiling: "interactive",
                    backgroundLimit: 0,
                  }),
                );

              const routeRevision = channel
                .assignments()
                .find((t) => t.assignmentId === id)!.routeRevision;

              await call("bots.grant", {
                ...review,
                operations:
                  mode === "peer-blocked"
                    ? ["ask", "read"]
                    : ["ask", "read", "handoff"],
                reviewId: randomUUID(),
                target: {
                  ...target,
                  assignmentId: id,
                  profileId: id,
                  routeRevision,
                },
              });
            }

            const askPeer = () =>
              call(
                "bots.ask",
                {
                  ...request,
                  handoff: { targets, purpose: "Explain the selected line." },
                },
                member,
              );

            if (mode.startsWith("peer-blocked")) {
              await expect(askPeer()).rejects.toThrow();
              expect(recorded).toEqual([]);

              return;
            }

            await askPeer();
            await askPeer();
            expect(recorded).toHaveLength(1);

            const { handoffs } = await call<{
              handoffs: { id: string; phase: string }[];
            }>("bots.list", { channelId });

            expect(handoffs).toMatchObject([{ phase: "review" }]);
            const id = handoffs[0]!.id;

            const command = (action: string, asMember = false) =>
              bots.harness.callRpc(
                "bot_handoff",
                { id, action },
                {
                  callerSurface: "app",
                  experimental_callerUser: asMember
                    ? { userId: member.userId, role: "member" }
                    : { userId: owner.userId, role: "owner" },
                },
              );

            await expect(command("send", true)).rejects.toThrow();
            ownerKey = "other";
            await expect(command("send")).rejects.toThrow();
            ownerKey = "workspace";

            if (
              mode === "peer-source-revoked" ||
              mode === "peer-target-revoked"
            ) {
              const revoked =
                mode === "peer-source-revoked"
                  ? grant
                  : channel
                      .grants("mia")
                      .find((peer) => peer.assignment.assignmentId === "copy")!;

              await call("bots.withdraw", {
                channelId,
                grantId: revoked.id,
                revision: revoked.revision,
                reason: "revoked",
              });
              await expect(command("send")).rejects.toThrow();
              expect(recorded).toHaveLength(1);

              return;
            }

            if (mode === "peer-offline" || mode === "peer-source") {
              if (mode === "peer-source")
                await call("messages.edit", {
                  messageId: message.id,
                  body: "changed",
                });
              else rows[2]!.enabled = false;
              await expect(command("send")).rejects.toThrow();
              expect(recorded).toHaveLength(1);

              return;
            }

            if (mode === "peer-cancel") {
              let ready!: () => void;

              const entered = new Promise<void>((resolve) => {
                ready = resolve;
              });

              let aborted = false;
              duringSend = async (signal) => {
                ready();
                await new Promise<void>((resolve) =>
                  signal.addEventListener(
                    "abort",
                    () => {
                      aborted = true;
                      resolve();
                    },
                    { once: true },
                  ),
                );
              };

              const sending = command("send");
              await Promise.race([entered, sending]);
              const stopping = command("stop", true);
              await Promise.allSettled([sending, stopping]);
              expect(aborted).toBe(true);
              expect(
                store.prepare("SELECT state FROM bot_team_callbacks").get(),
              ).toEqual({ state: "revoked" });

              return;
            }

            const sent = await command("send");
            expect(sent).toMatchObject({ phase: "delivered" });
            expect(JSON.stringify(sent)).not.toContain("Member only.");
            expect(recorded).toHaveLength(1 + targets.length);

            for (const text of recorded.slice(1))
              expect(JSON.parse(text)).toEqual({
                question: "Explain the selected line.",
                selected: "approved line.",
              });
            expect(checked.every((id) => id === "mia")).toBe(true);
            expect(
              store.prepare("SELECT state FROM bot_team_callbacks").all(),
            ).toEqual([{ state: "delivered" }]);
            const rowsByKey = db.select().from(botReservations).all();
            expect(
              rowsByKey.filter(
                (r) =>
                  r.intent.kind === "child" &&
                  r.intent.parentId === rowsByKey[0]!.id &&
                  r.state.phase === "terminal",
              ),
            ).toHaveLength(targets.length);

            if (mode === "peer-restart") {
              unregisterOwner!();

              const next = createTeamBotCoordinator(
                h.deps,
                () => "workspace",
                () => "allowed",
                undefined,
                registry,
              );

              const dispose = next.register(
                automations.verifiedBuild,
                ownerBinding!,
              );

              const memberChannel = next.forChat(team.verifiedBuild);

              const unbind = memberChannel.bind({
                current: () => grant.room,
                readable: () => false,
                selection: (_grant, _key, excerpt) =>
                  excerpt.text === "approved line.",
                invalidate: () => {},
              });

              expect(JSON.stringify(await command("read", true))).toContain(
                "Member only.",
              );
              await command("send");
              unbind();
              dispose();
            } else {
              expect(JSON.stringify(await command("read", true))).toContain(
                "Member only.",
              );
              await command("send");
            }

            expect(recorded).toHaveLength(1 + targets.length);

            return;
          }

          beforeSend = async () => {
            if (mode === "source")
              await call("messages.edit", {
                messageId: message.id,
                body: "other",
              });

            if (mode === "stale")
              db.update(hostDaemonSessions)
                .set({ leaseExpiresAt: 0 })
                .where(eq(hostDaemonSessions.id, daemon))
                .run();

            if (mode === "unavailable") rows[2]!.enabled = false;
          };

          let cancelled = false;
          duringSend = async (signal) => {
            if (mode === "revoke") {
              await call("channels.leave", { channelId }, member);
              cancelled = signal.aborted;
            }

            if (mode === "lost")
              throw new Error("Ambiguous worker acknowledgement.");
          };

          const send = () =>
            call<{ requestId: string }>("bots.ask", request, member);

          if (mode !== "turn" && mode !== "restart") {
            await expect(send()).rejects.toThrow();
            expect(checked).toEqual(["mia"]);
            expect(recorded).toHaveLength(
              mode === "lost" || mode === "revoke" ? 1 : 0,
            );

            if (mode === "revoke") {
              expect(cancelled).toBe(true);
              await expect(send()).rejects.toThrow();
              await expect(
                call("bots.history", receipt, member),
              ).rejects.toThrow();
              expect(recorded).toHaveLength(1);
              const row = db.select().from(botReservations).get()!;
              expect(
                coordinator.execution?.poolRoute?.("team:" + row.id),
              ).toMatchObject({ kind: "held" });

              const reconcile = () => {
                coordinator.fenceWorkspace("mia", 4);

                return channel.grants("mia").find((g) => g.id === grant.id)
                  ?.state;
              };

              expect(reconcile()).toBe("unknown");
              new BotLedger(db, () => ({
                kind: "held",
                reason: "Room revoked.",
              })).recordHost(
                row.id,
                "stopped",
                {
                  hostId: row.intent.route.hostId,
                  instanceId: row.intent.route.hostIdentity,
                },
                member.userId,
              );
              expect(reconcile()).toBe("stopped");
              expect(recorded).toHaveLength(1);
            }

            if (mode === "lost") {
              await send();
              await expect(
                call("bots.history", receipt, member),
              ).resolves.toMatchObject([{ result: { state: "unknown" } }]);
              expect(recorded).toHaveLength(1);
            }

            return;
          }

          const { requestId } = await send();
          await send();
          expect(checked).toEqual(["mia"]);
          expect(recorded.map((r) => JSON.parse(r))).toEqual([
            { question: "check", selected: "approved line." },
          ]);
          expect(db.select().from(botReservations).all()).toMatchObject([
            {
              actor: "mia",
              intent: {
                purpose: "team-ask",
                route: { tools: [], roots: [], environment: "team:selected" },
              },
              state: { phase: "terminal", outcome: "completed" },
            },
          ]);
          await expect(call("bots.history", receipt, owner)).rejects.toThrow();
          await expect(
            call("bots.history", receipt, member),
          ).resolves.toMatchObject([
            { result: { state: "answered", text: "Member only." } },
          ]);

          if (mode === "turn") {
            const resumed = await call<{ requestId: string }>(
              "bots.ask",
              {
                ...request,
                reviewId: randomUUID(),
                body: "@bot:reviewer continue",
              },
              member,
            );

            expect(resumed.requestId).not.toEqual(requestId);
            expect(sessions.size).toBe(2);
            expect(checked).toEqual(["mia", "mia"]);

            for (const id of sessions)
              expect(coordinator.execution?.poolRoute?.(id)).toMatchObject({
                kind: "held",
              });
            expect(recorded.map((r) => JSON.parse(r))).toEqual([
              { question: "check", selected: "approved line." },
              { question: "continue", selected: "approved line." },
            ]);
          }

          if (mode === "restart") {
            expect(() =>
              coordinator.register(automations.verifiedBuild, ownerBinding!),
            ).toThrow(/already registered/u);
            expect(channel.result(grant, requestId).state).toBe("answered");
            unregisterOwner!();
            expect(channel.available?.()).toBe(false);

            const next = createTeamBotCoordinator(
              h.deps,
              () => "workspace",
              () => "allowed",
              undefined,
              registry,
            );

            const end = next.register(automations.verifiedBuild, ownerBinding!);
            const memberChannel = next.forChat(team.verifiedBuild);

            const unbind = memberChannel.bind({
              current: () => grant.room,
              readable: () => false,
              invalidate: () => {},
            });

            expect(memberChannel.result(grant, requestId)).toMatchObject({
              state: "answered",
              text: "Member only.",
            });
            expect(memberChannel.result(grant, randomUUID())).toEqual({
              state: "unknown",
            });
            unbind();
            end();
          }

          return;
        }

        await call("bots.ask", ask, member);
        await call("bots.ask", ask, member);
        expect(submitted).toHaveLength(1);
        const entry = submitted[0]!;
        expect(entry.current()).toBe(true);
        expect(entry.admission).toEqual({
          memberId: "mia",
          membershipGeneration: 4,
          grantId: grant.id,
          grantRevision: 1,
          assignmentRevision: 1,
          roleRevision: 1,
        });
        expect(entry.question).toBe("check");
        expect(JSON.stringify(entry)).not.toMatch(
          /private-|sessionId|playbook/,
        );
        expect(coordinator.handoffPeer("mia", grant.id, 1)).not.toBeNull();
        await expect(
          call("bots.history", receipt, member),
        ).resolves.toMatchObject([{ result: { text: "Member only." } }]);

        if (mode === "reload") {
          await chat.harness.dispose();
          expect(entry.current()).toBe(false);
          expect(coordinator.handoffPeer("mia", grant.id, 1)).toBeNull();

          return;
        }

        if (mode === "session")
          db.delete(appSettingsValues)
            .where(eq(appSettingsValues.key, key))
            .run();
        else if (mode === "workspace") {
          beginTeamMemberRemoval(db, "mia");
          coordinator.fenceWorkspace("mia", 4);
        } else {
          if (mode === "offline") rows[1]!.enabled = false;
          await call("channels.leave", { channelId }, member);
          rows[1]!.enabled = true;
          await list();
        }

        expect(entry.current()).toBe(false);
        expect(coordinator.handoffPeer("mia", grant.id, 1)).toBeNull();
        await expect(call("bots.history", receipt, member)).rejects.toThrow();

        if (mode !== "session") {
          expect(stopped).toBe(1);
          expect(store.prepare("SELECT state FROM bot_grants").get()).toEqual({
            state: "revoked",
          });
        }
      } finally {
        hub?.controller.abort();
        await hub?.done;
        await chat.harness.dispose();
        await bots.harness.dispose();
        await memory.harness.dispose();
        await included?.harness.dispose();
      }
    });
  },
);

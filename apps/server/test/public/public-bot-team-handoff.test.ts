import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createQueuedThreadMessageInTransaction,
  listQueuedThreadMessages,
  beginTeamMemberRemoval,
  completeTeamMemberRemoval,
  ensureLocalOwnerTeamMember,
  syncRelayTeamRoster,
} from "@omnyo/db";
import { describe, expect, it } from "vitest";
import { startTestServer, withTestHarness } from "../helpers/test-app.js";
import { seedChat, seedInboxWorld } from "../inbox/inbox-driver.js";
import Database from "better-sqlite3";
import type { TeamBotAssignment, TeamBotRoom } from "@omnyo/plugin-sdk";
import { createTeamBotRuntime } from "../../src/services/threads/team-bot-runtime.js";
import type { returnHandoffOnce } from "../../src/services/interactions/bot-handoff-callback.js";
import { createTeamHandoffPort } from "../../src/services/interactions/team-handoff-port.js";

const fixtures = new URL(
  "../../../../plugins/automations/src/bot-handoff-fixture.ts",
  import.meta.url,
);

const enqueue: Parameters<typeof returnHandoffOnce>[3] = (tx, threadId, text) =>
  createQueuedThreadMessageInTransaction(tx, {
    threadId,
    content: [{ type: "text", text, mentions: [] }],
    model: "test-model",
    reasoningLevel: "medium",
    permissionMode: "full",
    serviceTier: "default",
    waitingOn: { kind: "thread-busy" },
    sendAt: null,
    payload: { kind: "inline" },
    systemNotice: null,
  });

const membership = new URL(
  "../../../../plugins/team-chat/server/membership.ts",
  import.meta.url,
);

const teamSchema = new URL(
  "../../../../plugins/team-chat/server/db.ts",
  import.meta.url,
);

const teamGrants = new URL(
  "../../../../plugins/automations/src/bot-team-grants.ts",
  import.meta.url,
);

describe("Team Chat and protected handoffs", () => {
  it("registers the Core bridge on the signed Automations tool without trusting the worker for peer identities", async () => {
    const { handoffFixture, ask } = await import(fixtures.href);
    const f = handoffFixture();

    const h = await startTestServer({
      teamBotExecution: {
        route: () => null,
        jobs: {
          fence: () => ({ state: "unknown" }),
          current: () => false,
          settle: () => {},
          outcome: () => "unknown",
        },
        async submit() {
          throw new Error("Unexpected submission");
        },
        read: () => ({ state: "unknown" }),
        release: () => false,
        reviewedSlot: () => false,
        handoffs: {
          ...f.core,
          enqueue,
          policy: () => ({
            kind: "held",
            reason: "No active team conversation.",
          }),
        },
      },
    });

    try {
      h.pluginService.bindSdk({ baseUrl: h.baseUrl });

      const result = await h.pluginService.install("builtin:automations", {
        kind: "root",
      });

      expect(result.status, result.statusDetail ?? undefined).toBe("running");
      const tool = h.pluginService.findAgentTool("omnyo_bot_handoff");
      expect(tool?.pluginId).toBe("automations");

      const ctx = {
        threadId: "A",
        projectId: "web",
        signal: new AbortController().signal,
      };

      const attempt = await h.pluginService.invokeAgentTool({
        ...tool!,
        input: ask("B"),
        ctx,
      });

      expect(attempt).toMatchObject({
        success: false,
        contentItems: [{ text: "A protected team conversation is required." }],
      });
      expect(f.charges.size).toBe(0);
      expect(f.started).toEqual([]);
      expect(f.messages).toEqual([]);
    } finally {
      f.close();
      await h.close();
    }
  }, 90000);
  it.each([
    "owner",
    "room",
    "workspace",
    "reservation",
    "return",
    "wrong audience",
    "no handoff A",
    "no handoff B",
  ])("checks real grants and room epochs at %s", async (mode) => {
    const [
      { handoffFixture, owner, member, ask },
      { roomMembership },
      { TEAM_CHAT_MIGRATIONS },
      { teamBotGrantMigration, teamBotGrants },
    ] = await Promise.all([
      import(fixtures.href),
      import(membership.href),
      import(teamSchema.href),
      import(teamGrants.href),
    ]);

    await withTestHarness(async (harness) => {
      const { db } = harness;
      const world = seedInboxWorld(harness, "host-team-handoff");
      const parent = seedChat(world);
      const other = seedChat(world);
      const original = ensureLocalOwnerTeamMember(db);
      expect(original.membershipGeneration).toBe(0);

      const joinMember = (n: number) =>
        syncRelayTeamRoster(db, [
          {
            userId: "mia",
            membershipGeneration: n,
            role: "member",
            displayName: "Mia",
            handle: "mia",
            githubLogin: null,
            avatarUrl: null,
          },
        ]).find((m) => m.userId === "mia")!;

      const { userId, membershipGeneration } =
        mode === "owner" ? original : joinMember(4);

      const admin = {
        ...owner,
        experimental_callerUser: { role: "owner", userId: original.userId },
        experimental_humanActionContext: {
          ...owner.experimental_humanActionContext,
          ownerAdminInteractive: true,
          ownerKey: "workspace",
        },
      };

      const reader = mode === "owner" ? admin : member;
      const dir = mkdtempSync(join(tmpdir(), "team-proof-"));
      const f = handoffFixture(join(dir, "handoffs.db"));
      const team = new Database(":memory:");
      const grantsDb = new Database(":memory:");
      let dispose: (() => void) | undefined;

      try {
        for (const migration of TEAM_CHAT_MIGRATIONS) team.exec(migration);
        team.exec(
          "INSERT INTO channels(id,kind,slug,created_by,created_at,updated_at) VALUES ('room','private','release','local-owner',1,1),('other','private','private-dev','local-owner',1,1)",
        );

        const joinRoom = (channel = "room") =>
          team
            .prepare(
              "INSERT INTO channel_members(channel_id,user_id,joined_at) VALUES (?,?,?)",
            )
            .run(channel, userId, Date.now());

        joinRoom();
        joinRoom("other");
        grantsDb.exec(
          "CREATE TABLE bot_grants(id TEXT PRIMARY KEY,revision INTEGER NOT NULL)",
        );
        grantsDb.exec(teamBotGrantMigration);

        const grants = teamBotGrants(grantsDb, {
          issue(_: unknown, id: string) {
            grantsDb.prepare("INSERT INTO bot_grants VALUES(?,1)").run(id);

            return { id, revision: 1 };
          },
          current: (id: string, revision: number) =>
            !!grantsDb
              .prepare("SELECT 1 FROM bot_grants WHERE id=? AND revision=?")
              .get(id, revision),
          revoke: (id: string) =>
            grantsDb
              .prepare("UPDATE bot_grants SET revision=revision+1 WHERE id=?")
              .run(id),
        });

        const assignments: TeamBotAssignment[] = ["A", "B"].map((name) => ({
          workspaceId: "workspace",
          projectId: world.projectId,
          project: "Web",
          profileId: name,
          handle: name,
          assignmentId: name,
          generation: 1,
          assignmentRevision: 1,
          roleRevision: 1,
          routeRevision: "v1",
          routeLabel: "local",
          usage: "One turn",
        }));

        const access = createTeamBotRuntime(
          harness.deps,
          {
            grants,
            assignments: () => assignments,
            route: () => ({
              revision: "v1",
              isolation: "selected-inputs-only",
              tools: [],
            }),
            submit: async () => {
              throw new Error("unexpected chat");
            },
            read: () => ({ state: "queued" }),
            release: () => false,
            reviewedSlot: () => false,
          },
          {
            fence: () => ({ state: "stopped" }),
            current: () => false,
            settle: () => {},
            outcome: () => "stopped",
          },
        );

        dispose = access.dispose;
        const { runtime, handoffPeer } = access;
        const rooms = roomMembership(team, runtime);
        runtime.bind({
          current: rooms.current,
          readable: () => true,
          invalidate: () => {},
        });
        const room: TeamBotRoom = rooms.current("room", userId);
        expect(room.epoch).toMatch(/^[a-f0-9]{32}$/);

        const issue = (
          scope: TeamBotRoom,
          id: string,
          assignment: TeamBotAssignment,
          generation = membershipGeneration,
        ) => {
          runtime.issue(
            {
              memberId: userId,
              membershipGeneration: generation,
              assignment,
              room: scope,
              operations:
                mode === "no handoff " + assignment.assignmentId
                  ? ["ask", "read"]
                  : ["ask", "read", "handoff"],
              context: "selected",
              expiresAt: Date.now() + 60000,
            },
            id,
            admin,
          );

          return handoffPeer(userId, id, 1)!;
        };

        const a = issue(room, "grant-A", assignments[0]!);

        const b = issue(
          mode === "wrong audience" ? rooms.current("other", userId) : room,
          "grant-B",
          assignments[1]!,
        );

        if (mode === "no handoff A" || mode === "no handoff B") {
          expect(mode === "no handoff A" ? a : b).toBeNull();
          expect(mode === "no handoff A" ? b : a).not.toBeNull();
          expect(f.charges.size).toBe(0);
          expect(f.started).toEqual([]);

          return;
        }

        expect(a.scope.membershipGeneration).toBe(membershipGeneration);
        expect(a.scope.room?.membershipEpoch).toBe(room.epoch);

        const conversations = runtime.grants(userId).map(
          (grant) =>
            access.authorize(
              {
                grant,
                operationKey: "ask",
                messageId: grant.room ? "message" : null,
                text: "question",
                excerpt: null,
              },
              "read",
            )!.memory.scope.audience,
        );

        expect(new Set(conversations).size).toBe(2);
        expect(conversations).not.toContain(a.scope.audienceId);

        if (mode === "wrong audience") expect(a.scope).not.toEqual(b.scope);
        else expect(a.scope).toEqual(b.scope);
        f.core.handoffPeer = handoffPeer;
        f.core.current = async () => "current";
        f.options.review = true;
        f.options.destination = parent.id;
        const resolve = f.core.resolve;
        f.core.resolve = async (thread: string, request: unknown) => {
          const authority = await resolve(thread, request);
          const target = authority.recipients[0];

          const scope = {
            ...a.scope,
            room: { ...a.scope.room, name: "#release" },
          };

          authority.source.scope = scope;
          target.peer.scope = scope;
          target.edge.audienceId = scope.audienceId;

          return authority;
        };

        const reserve = f.core.reserveBatchOnce;

        function revokeTarget() {
          runtime.withdraw(
            runtime.grants(userId).find((g) => g.id === "grant-B")!,
            "revoked",
          );
        }

        const controller = createTeamHandoffPort(
          db,
          {
            ...f.core,
            enqueue,
            async reserveBatchOnce(
              batch: Parameters<
                ReturnType<typeof createTeamHandoffPort>["reserveBatchOnce"]
              >[0],
            ) {
              const receipts = await reserve(batch);

              if (mode === "reservation") revokeTarget();

              return receipts;
            },
          },
          handoffPeer,
          () => "automations",
        );

        Object.assign(f.core, controller);
        f.core.deliverOnce = async (
          input: Parameters<typeof controller.deliverOnce>[0],
        ) => {
          expect(input.destination).toBe(parent.id);

          if (mode === "return") revokeTarget();
          expect(input.authorize(other.id, input.results)).toBe(false);

          const changed = input.results.map((row) => ({
            ...row,
            outcome: { kind: "answer", text: "different" },
          }));

          expect(input.authorize(parent.id, changed)).toBe(false);

          return controller.deliverOnce(input);
        };

        const service = f.service();
        const request = () => service.request("A", ask("B"));

        if (mode === "wrong audience") {
          await expect(request()).rejects.toThrow("unavailable");
          expect(f.decisions.size).toBe(0);
          expect(f.charges.size).toBe(0);
          expect(f.messages).toEqual([]);

          return;
        }

        const { id } = await request();
        const send = () => service.command({ id, action: "send" }, admin);

        if (mode === "room") {
          rooms.withdraw("room", userId, "leave", Date.now());
          joinRoom();
          const renewed = rooms.current("room", userId);
          expect(renewed.epoch).not.toBe(room.epoch);
          expect(
            issue(renewed, "grant-new", assignments[0]!).scope.audienceId,
          ).not.toBe(a.scope.audienceId);
          await expect(send()).rejects.toThrow();
          expect(f.charges.size).toBe(0);
          expect(f.messages).toEqual([]);
        } else if (mode === "reservation") {
          f.options.stop = "stopped";
          await expect(send()).rejects.toThrow();
          expect(f.charges.size).toBe(1);
          expect(f.messages).toEqual([]);
        } else {
          await send();
          expect(f.messages).toEqual([f.options.selection]);
          f.finish("B", "private reply");

          if (mode === "workspace") {
            beginTeamMemberRemoval(db, userId);
            expect(handoffPeer(userId, "grant-B", 1)).toBeNull();
            expect(
              completeTeamMemberRemoval(db, userId, membershipGeneration),
            ).toBe(true);
            expect(
              joinMember(membershipGeneration + 1).membershipGeneration,
            ).toBe(membershipGeneration + 1);
            expect(rooms.current("room", userId)).toEqual(room);
            expect(
              issue(
                room,
                "grant-new",
                assignments[1]!,
                membershipGeneration + 1,
              ).scope.audienceId,
            ).not.toBe(b.scope.audienceId);
          }
        }

        await f.reopen().recover();
        await f.reopen().recover();
        const history = f.service().command({ id, action: "read" }, reader);

        if (mode === "owner") {
          await expect(history).resolves.toMatchObject({ phase: "delivered" });
          expect(f.charges.size).toBe(1);
          expect(f.started).toEqual(["B"]);
          expect(listQueuedThreadMessages(db, parent.id)).toHaveLength(1);
          expect(
            JSON.stringify(listQueuedThreadMessages(db, parent.id)),
          ).toContain("private reply");
          await expect(controller.callbackStatus(id, parent.id)).resolves.toBe(
            "delivered",
          );
        } else {
          await expect(history).rejects.toThrow();
          expect(listQueuedThreadMessages(db, parent.id)).toHaveLength(0);

          if (mode !== "room")
            await expect(
              controller.callbackStatus(id, parent.id),
            ).resolves.toBe("revoked");
        }

        expect(listQueuedThreadMessages(db, other.id)).toHaveLength(0);
      } finally {
        dispose?.();
        f.close();
        team.close();
        grantsDb.close();
        rmSync(dir, { recursive: true });
      }
    });
  });
});

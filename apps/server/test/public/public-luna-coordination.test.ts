import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  createConnection,
  createProject,
  createThread,
  migrate,
  noopNotifier,
  upsertHost,
  threads,
  threadQuestions,
  listThreadCallbacks,
  listThreadQuestions,
} from "@omnyo/db";
import { getInboxThread } from "../../src/services/inbox/family.js";
import {
  insertConditions,
  insertWait,
  claimWaitStatus,
} from "../../src/services/inbox/store.js";

const fixtures = new URL(
  "../../../../plugins/automations/src/luna-routing-fixture.ts",
  import.meta.url,
);

function origin() {
  const db = createConnection(":memory:");
  migrate(db);
  const host = upsertHost(db, noopNotifier, { name: "Local" });

  const { project } = createProject(db, noopNotifier, {
    name: "Web",
    source: { type: "local_path", path: "/fixture", hostId: host.id },
  });

  const thread = createThread(db, noopNotifier, {
    projectId: project.id,
    ownerUserId: "owner",
    environmentId: null,
    providerId: "codex",
  });

  return { db, threadId: thread.id, projectId: project.id };
}

describe("Luna coordination and native ownership", () => {
  it("follows an existing callback and points to one open decision without answering it", async () => {
    const { routingFixture } = await import(fixtures.href);
    const { db, threadId, projectId } = origin();
    const f = routingFixture("coordinate", 1000, projectId);

    try {
      db.insert(threadQuestions)
        .values({
          id: "decision",
          threadId,
          mode: "required",
          revision: 1,
          question: JSON.stringify({
            prompt: "Private owner choice",
            mode: "required",
          }),
          state: "open",
          createdAt: 100,
          updatedAt: 100,
        })
        .run();

      const wait = insertWait(db, {
        threadId,
        key: "callback:worker",
        generation: 1,
        kind: "event",
        status: "live",
        readiness: "all",
        createdBy: "agent",
        automationId: null,
        ownerAccepted: false,
        forText: "Private wait",
        resumeText: null,
        marker: "private-marker",
        deadline: null,
        chainStartAt: 100,
        nextCheckAt: null,
        checkIntervalMs: null,
        reminderAt: null,
        questionId: null,
        questionRevision: null,
        coversReceiptIds: [],
        proposalKind: null,
        afterWaitId: null,
        now: 100,
      });

      insertConditions(db, wait.id, [
        {
          key: "worker",
          kind: "event",
          target: null,
          label: "Auto Solve",
          afterSeq: null,
        },
      ]);

      f.platform.project = () => {
        const [question] = listThreadQuestions(db, threadId, false, "owner");
        const [callback] = listThreadCallbacks(db, threadId);

        return {
          ...f.frame,
          ownership: callback
            ? {
                kind: "active",
                actor: callback.sourceTitle,
                path: "/threads/" + threadId,
              }
            : { kind: "unknown" },
          evidence: [
            {
              ...f.check,
              question: question ? "/needs-you?q=" + question.id : undefined,
            },
          ],
        };
      };

      for (const level of ["observe", "advise", "coordinate", "act"]) {
        f.frame.authority.level = level;
        const view = await f.call();
        expect(view.result).toMatchObject({
          kind: "follow",
          actor: "Auto Solve",
        });
        expect(view.question).toBe("/needs-you?q=decision");
        expect(JSON.stringify(view)).not.toMatch(
          /private-marker|Private owner choice|Private wait/,
        );
      }

      claimWaitStatus(db, {
        id: wait.id,
        generation: 1,
        from: ["live"],
        patch: { status: "closed" },
        now: 200,
      });
      expect((await f.call()).result.kind).toBe("hold");
      expect(listThreadQuestions(db, threadId)).toMatchObject([
        { state: "open", answer: null },
      ]);
      expect(f.charges.size).toBe(0);
    } finally {
      f.close();
      db.$client.close();
    }
  });

  it.each(["observe", "advise", "coordinate", "act"])(
    "uses a single private destination and claim in %s",
    async (level) => {
      const { routingFixture, confirm } = await import(fixtures.href);
      const { db, threadId, projectId } = origin();
      const f = routingFixture(level, 1000, projectId);

      try {
        f.frame.root.privateDestination = threadId;
        f.frame.authority.destination = threadId;
        f.frame.rule.privateThreadId = threadId;
        f.platform.current = () =>
          getInboxThread(db, threadId)?.projectId === projectId
            ? "current"
            : "revoked";
        f.frame.ownership = { kind: "unknown" };
        expect((await f.call()).result.kind).toBe("hold");
        f.frame.ownership = { kind: "free" };
        const view = await f.call();
        const actionable = level === "act" || level === "coordinate";

        if (actionable) {
          const command = confirm(view);
          await Promise.all([f.call(command), f.call(command)]);
          const request = f.sent[0];

          expect(request.kind).toBe(level === "act" ? "ci" : "peer");
          expect(
            JSON.parse(
              f.db.prepare("SELECT binding FROM luna_routes").get().binding,
            ).destination,
          ).toBe(threadId);
          f.finish(request.operation);
          await f.router.recover();
          f.restart();
          await f.router.recover();
        } else expect(view.result.kind).toBe(level);

        expect(f.deliveries.size).toBe(Number(actionable));
        expect(f.charges.size).toBe(Number(actionable));
        expect(f.sent).toHaveLength(Number(actionable));
        expect(listThreadQuestions(db, threadId)).toHaveLength(0);
      } finally {
        f.close();
        db.$client.close();
      }
    },
  );

  it("keeps a replied worker owned while the command is unresolved and fences a removed origin across restart", async () => {
    const { routingFixture, confirm } = await import(fixtures.href);
    const { db, threadId, projectId } = origin();
    const f = routingFixture("coordinate", 1000, projectId);

    const readable = () => {
      const live = getInboxThread(db, threadId);

      return (
        live?.ownerUserId === "owner" &&
        live.projectId === projectId &&
        live.visibility === "visible" &&
        live.deletedAt === null
      );
    };

    f.platform.project = () => (readable() ? f.frame : null);
    f.platform.current = () => (readable() ? "current" : "revoked");

    try {
      await f.call(confirm(await f.call()));
      const operation = f.sent[0].operation;
      f.finish(operation, ["host-operation"]);
      f.restart();
      await f.router.recover();
      expect((await f.call()).result).toMatchObject({
        state: "running",
        charged: 1,
      });
      expect(f.deliveries.size).toBe(0);

      db.update(threads)
        .set({ deletedAt: 2000 })
        .where(eq(threads.id, threadId))
        .run();
      f.restart();
      await f.router.recover();
      await expect(f.call()).rejects.toThrow("unavailable");
      expect([...f.stops]).toEqual([operation]);
      expect(f.db.prepare("SELECT phase FROM luna_routes").get()).toEqual({
        phase: "stopping",
      });
      f.finish(operation, [], "stopped");
      await f.router.recover();
      expect(f.db.prepare("SELECT phase FROM luna_routes").get()).toEqual({
        phase: "revoked",
      });
      expect(f.deliveries.size).toBe(0);
      expect(f.charges.size).toBe(1);
      expect(f.sent).toHaveLength(1);
    } finally {
      f.close();
      db.$client.close();
    }
  });
});

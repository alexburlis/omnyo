import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createQueuedThreadMessageInTransaction,
  listQueuedThreadMessages,
  listThreadCallbacks,
} from "@omnyo/db";
import { describe, expect, it } from "vitest";
import { withTestHarness } from "../helpers/test-app.js";
import { seedChat, seedInboxWorld } from "../inbox/inbox-driver.js";
import {
  applyDueDeadlines,
  storeChildCompletion,
} from "../../src/services/inbox/waits.js";
import {
  reserveHandoffCallback,
  returnHandoffOnce,
  withdrawHandoffCallback,
  createHandoffCallbacks,
  type CallbackAdmission,
} from "../../src/services/interactions/bot-handoff-callback.js";

const fixtures = new URL(
  "../../../../plugins/automations/src/bot-handoff-fixture.ts",
  import.meta.url,
);

const acp = new URL(
  "../../../../packages/provider-bridge-acp-next/src/bridge/background-execution.ts",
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

describe("bot handoff callback", () => {
  it("holds the original command through idle and restart, returning one unavailable outcome on timeout", async () => {
    const [{ handoffFixture, ask, member }, { consumeDetachedUpdate }] =
      await Promise.all([import(fixtures.href), import(acp.href)]);

    await withTestHarness(async (harness) => {
      const { db } = harness;
      const world = seedInboxWorld(harness, "host-handoff");
      const parent = seedChat(world);
      const child = seedChat(world, { parentThreadId: parent.id });
      const dir = mkdtempSync(join(tmpdir(), "handoff-server-"));
      const f = handoffFixture(join(dir, "plugin.db"));

      try {
        f.options.projectId = world.projectId;
        f.options.destination = parent.id;
        const service = f.service();
        const reserve = f.core.reserveBatchOnce;

        const callbacks = () =>
          createHandoffCallbacks(db, enqueue, () => f.options.now);

        f.core.reserveBatchOnce = async (
          batch: Parameters<ReturnType<typeof callbacks>["reserve"]>[0],
        ) => {
          callbacks().reserve(batch);

          return reserve(batch);
        };

        Object.assign(f.core, callbacks());

        const { id } = await service.request("A", ask("B"));
        expect(listThreadCallbacks(db, parent.id)).toHaveLength(1);
        const charge = f.charges.get(id);
        expect(charge.transfers[0].actions).toEqual(["read"]);
        f.finish("B", "Looks good");
        const worker = f.workers.get("B");
        const detached = new Map([["cmd", "running"]]);
        worker.pendingOperations = ["cmd"];

        const idle = () =>
          storeChildCompletion(db, {
            parentThreadId: parent.id,
            childThreadId: child.id,
            text: "Looks good",
            now: f.options.now,
          });

        expect(idle().stored).toBe(false);
        await service.recover();
        const live = await service.command({ id, action: "read" }, member);
        expect(live.recipients[0]).toMatchObject({
          pendingOperations: 1,
          state: "running",
          result: null,
        });
        detached.clear();
        Object.assign(f.core, callbacks());
        await expect(callbacks().callbackStatus(id, child.id)).resolves.toBe(
          "unknown",
        );
        const restarted = f.reopen();
        expect(idle().stored).toBe(false);

        const failure = {
          sessionUpdate: "tool_call_update",
          toolCallId: "cmd",
          status: "failed",
        };

        expect(consumeDetachedUpdate(detached, failure)).toBe("foreground");
        await restarted.recover();
        expect(f.charges.size).toBe(1);
        expect(f.started).toEqual(["B"]);
        expect(listQueuedThreadMessages(db, parent.id)).toHaveLength(0);
        f.options.now += 900_000;
        expect(applyDueDeadlines(db, f.options.now).readyWaitIds).toEqual([]);
        await restarted.recover();
        expect(f.stops).toEqual([worker.operationId]);
        expect(listThreadCallbacks(db, parent.id)).toHaveLength(0);
        await expect(callbacks().callbackStatus(id, parent.id)).resolves.toBe(
          "delivered",
        );
        expect(
          consumeDetachedUpdate(new Map([["cmd", "running"]]), failure),
        ).toBe("failed");
        worker.pendingOperations = [];
        worker.state = "failed";
        await restarted.recover();

        const resolved = await restarted.command(
          { id, action: "read" },
          member,
        );

        expect(resolved.recipients[0]).toMatchObject({
          state: "failed",
          result: { kind: "timeout" },
        });
        await f.reopen().recover();
        const queued = listQueuedThreadMessages(db, parent.id);
        expect(queued).toHaveLength(1);
        expect(queued[0]?.content).toContain("timeout");
        expect(queued[0]?.content).not.toContain("Looks good");
        expect(listQueuedThreadMessages(db, child.id)).toHaveLength(0);
        expect(f.started).toEqual(["B"]);
      } finally {
        f.close();
        rmSync(dir, { recursive: true });
      }
    });
  });

  it("atomically binds one ordered aggregate to the original destination and rejects withdrawal races", async () => {
    await withTestHarness(async (harness) => {
      const { db } = harness;
      const world = seedInboxWorld(harness, "host-aggregate");
      const destination = seedChat(world).id;
      const other = seedChat(world).id;
      const now = Date.now();

      const results = ["B", "C", "D"].map((target) => ({
        target,
        operationId: "child-" + target,
        outcome: { kind: "answer", text: "from " + target },
      }));

      const authorized: CallbackAdmission = {
        lineage: [
          { authority: { source: { scope: { projectId: world.projectId } } } },
        ],
        authorize: () => true,
      };

      const rejected = { ...authorized, authorize: () => false };

      const differentProject = {
        ...authorized,
        lineage: [
          { authority: { source: { scope: { projectId: "unrelated" } } } },
        ],
      };

      const reserve = (id: string) =>
        db.transaction((tx) =>
          reserveHandoffCallback(tx, id, destination, results, now, authorized),
        );

      expect(() =>
        db.transaction((tx) =>
          reserveHandoffCallback(
            tx,
            "closed",
            destination,
            results,
            now,
            rejected,
          ),
        ),
      ).toThrow("Invalid");
      expect(listThreadCallbacks(db, destination)).toHaveLength(0);
      expect(() =>
        db.transaction((tx) =>
          reserveHandoffCallback(
            tx,
            "foreign",
            destination,
            results,
            now,
            differentProject,
          ),
        ),
      ).toThrow("Invalid");
      const ref = reserve("root");
      expect(
        returnHandoffOnce(db, ref, results, enqueue, now, differentProject),
      ).toBe("revoked");
      expect(
        returnHandoffOnce(
          db,
          ref,
          results,
          () => {
            throw new Error("Unapproved text");
          },
          now,
          rejected,
        ),
      ).toBe("revoked");
      expect(reserve("root")).toEqual(ref);
      expect(
        returnHandoffOnce(
          db,
          { ...ref, destination: other },
          results,
          enqueue,
          now,
          authorized,
        ),
      ).toBe("unknown");
      expect(() =>
        returnHandoffOnce(
          db,
          ref,
          [...results].reverse(),
          enqueue,
          now,
          authorized,
        ),
      ).toThrow("recipients");
      expect(() =>
        returnHandoffOnce(
          db,
          ref,
          results.map((row) => ({ ...row, target: "other" })),
          enqueue,
          now,
          authorized,
        ),
      ).toThrow("recipients");
      expect(() =>
        returnHandoffOnce(
          db,
          ref,
          results,
          (tx, id, text) => {
            enqueue(tx, id, text);
            throw new Error("grant revoked");
          },
          now,
          authorized,
        ),
      ).toThrow("revoked");
      expect(listQueuedThreadMessages(db, destination)).toHaveLength(0);
      expect(listThreadCallbacks(db, destination)).toHaveLength(1);
      expect(
        returnHandoffOnce(db, ref, results, enqueue, now, authorized),
      ).toBe("delivered");
      expect(
        returnHandoffOnce(db, ref, results, enqueue, now, authorized),
      ).toBe("delivered");
      const cancelled = reserve("cancelled");
      withdrawHandoffCallback(db, cancelled, now);
      expect(
        returnHandoffOnce(db, cancelled, results, enqueue, now, authorized),
      ).toBe("revoked");
      expect(listQueuedThreadMessages(db, destination)).toHaveLength(1);
      expect(listQueuedThreadMessages(db, other)).toHaveLength(0);
      expect(listThreadCallbacks(db, destination)).toHaveLength(0);
    });
  });
});

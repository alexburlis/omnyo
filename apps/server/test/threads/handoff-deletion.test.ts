import { getThread, threads } from "@omnyo/db";
import { threadChildSummaryResponseSchema } from "@omnyo/server-contract";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { completeThreadHandoff } from "../../src/services/threads/thread-create-helpers.js";
import {
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { seedThread, seedThreadFixture } from "../helpers/seed.js";
import { type TestAppHarness, withTestHarness } from "../helpers/test-app.js";

function deletion(h: TestAppHarness, id: string) {
  const path = "/api/v1/threads/" + id;

  return {
    async preview() {
      const response = await h.app.request(path + "/child-summary");
      expect(response.status).toBe(200);

      const { handoffDeletion } = threadChildSummaryResponseSchema.parse(
        await response.json(),
      );

      if (!handoffDeletion) throw new Error("Missing deletion preview");

      return handoffDeletion;
    },
    remove(handoffToken?: string, archivedBefore?: number) {
      return h.app.request(path, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          childThreadsConfirmed: true,
          handoffToken,
          archivedBefore,
        }),
      });
    },
  };
}

describe("linked chat deletion", () => {
  it("keeps a legacy target under manual review after its source is purged", async () => {
    await withTestHarness(async (h) => {
      const { thread: source, project, environment } = seedThreadFixture(h);

      const target = seedThread(h.deps, {
        projectId: project.id,
        environmentId: environment.id,
        originKind: "handoff",
        sourceThreadId: source.id,
      });

      h.db
        .update(threads)
        .set({ archivedAt: 1 })
        .where(eq(threads.id, target.id))
        .run();

      const survivor = deletion(h, target.id);
      const stale = await survivor.preview();
      const predecessor = deletion(h, source.id);
      const review = await predecessor.preview();
      expect((await predecessor.remove(review.token)).status).toBe(200);

      const command = await waitForQueuedCommand(
        h,
        ({ command }) =>
          command.type === "thread.storage.delete" &&
          command.threadId === source.id,
      );

      await reportQueuedCommandSuccess(h, command, {
        providerCheckpointId: null,
      });
      expect(getThread(h.db, source.id)).toBeNull();
      expect(getThread(h.db, target.id)?.sourceThreadId).toBeNull();

      const fresh = await survivor.preview();
      expect(fresh.incomplete).toBe(true);
      expect(fresh.expiryToken).toBeUndefined();
      expect(fresh.token).toBeTruthy();
      expect((await survivor.remove(undefined, 100)).status).toBe(409);
      expect((await survivor.remove()).status).toBe(409);
      expect((await survivor.remove(stale.token)).status).toBe(409);
      expect((await survivor.remove(fresh.token)).status).toBe(200);
    });
  });

  it("allows explicit review of only the verified group across a legacy boundary", async () => {
    await withTestHarness(async (h) => {
      const { thread: legacy, project, environment } = seedThreadFixture(h);
      const args = { projectId: project.id, environmentId: environment.id };

      const middle = seedThread(h.deps, {
        ...args,
        originKind: "handoff",
        sourceThreadId: legacy.id,
      });

      const last = seedThread(h.deps, {
        ...args,
        originKind: "handoff",
        sourceThreadId: middle.id,
        providerId: "claude-code",
      });

      completeThreadHandoff(h.deps, last);

      const child = seedThread(h.deps, {
        ...args,
        lifecycleOwnerThreadId: last.id,
      });

      h.db
        .update(threads)
        .set({ archivedAt: 1 })
        .where(eq(threads.projectId, project.id))
        .run();

      const { preview, remove } = deletion(h, last.id);
      const group = await preview();
      expect(group.incomplete).toBe(true);
      expect(group.token).toBeTruthy();
      expect(group.expiryToken).toBeUndefined();
      expect(group.memberIds).toEqual([middle.id, last.id, child.id].sort());
      expect(group.members).toHaveLength(3);
      expect(group.members).toEqual(
        expect.arrayContaining([
          { id: middle.id, providerId: "codex", dependent: false },
          { id: last.id, providerId: "claude-code", dependent: false },
          { id: child.id, providerId: "codex", dependent: true },
        ]),
      );
      expect((await remove()).status).toBe(409);
      expect((await remove(undefined, 100)).status).toBe(409);
      expect((await remove(group.token, 100)).status).toBe(409);

      const other = seedThread(h.deps, {
        ...args,
        originKind: "handoff",
        sourceThreadId: last.id,
      });

      expect((await remove(group.token)).status).toBe(409);
      const refreshed = await preview();
      expect(refreshed.memberIds).toEqual(group.memberIds);
      expect(refreshed.token).not.toEqual(group.token);
      expect((await remove(refreshed.token)).status).toBe(200);

      for (const id of group.memberIds)
        expect(getThread(h.db, id)?.deletedAt).toEqual(expect.any(Number));
      expect(getThread(h.db, legacy.id)?.deletedAt).toBeNull();
      expect(getThread(h.db, other.id)?.deletedAt).toBeNull();
      expect(getThread(h.db, other.id)?.sourceThreadId).toBe(last.id);
    });
  });

  it("requires a fresh manual choice for a legacy-only handoff and blocks busy members", async () => {
    await withTestHarness(async (h) => {
      const { thread: source, project, environment } = seedThreadFixture(h);

      const target = seedThread(h.deps, {
        projectId: project.id,
        environmentId: environment.id,
        originKind: "handoff",
        sourceThreadId: source.id,
        status: "active",
      });

      const { preview, remove } = deletion(h, target.id);
      const busy = await preview();
      expect(busy.blockedReason).toBeTruthy();
      expect(busy.token).toBeUndefined();
      expect(busy.expiryToken).toBeUndefined();
      expect((await remove()).status).toBe(409);

      h.db
        .update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, target.id))
        .run();
      const group = await preview();
      expect(group.incomplete).toBe(true);
      expect(group.memberIds).toEqual([target.id]);
      expect(group.token).toBeTruthy();
      expect((await remove()).status).toBe(409);
      expect((await remove(group.token)).status).toBe(200);
      expect(getThread(h.db, source.id)?.deletedAt).toBeNull();
    });
  });
});

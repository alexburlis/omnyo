import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  backfillRetainedEventOutputStatsBatch,
  deleteExpiredRetainedEventOutputs,
  deleteRetainedEventOutputsOverByteCap,
  getRetainedEventOutputsStats,
  insertPreparedRetainedEventOutput,
  prepareCompletedEventOutputData,
  readRetainedEventOutputsStats,
} from "../../src/data/retained-event-outputs.js";
import { events, retainedEventOutputs, threads } from "../../src/schema.js";
import { createDbTestFixture } from "../helpers/event-fixtures.js";

function setup() {
  return createDbTestFixture({
    hostName: "retained-cap",
    projectName: "retained-cap",
    projectPath: "/tmp/retained-cap",
  });
}

function seedOutputRow(
  f: ReturnType<typeof setup>,
  args: {
    id: string;
    sequence: number;
    createdAt: number;
    payload: string;
    retentionMs?: number;
  },
) {
  const prepared = prepareCompletedEventOutputData({
    createdAt: args.createdAt,
    data: JSON.stringify({
      item: {
        id: `item-${args.id}`,
        type: "commandExecution",
        aggregatedOutput: args.payload,
      },
    }),
    itemKind: "commandExecution",
    type: "item/completed",
    ...(args.retentionMs !== undefined
      ? { retentionMs: args.retentionMs }
      : {}),
  });

  f.db
    .insert(events)
    .values({
      id: args.id,
      threadId: f.thread.id,
      scopeKind: "turn",
      turnId: "t1",
      sequence: args.sequence,
      type: "item/completed",
      itemKind: "commandExecution",
      itemId: `item-${args.id}`,
      data: prepared.data,
      createdAt: args.createdAt,
    })
    .run();

  if (prepared.retainedOutput) {
    insertPreparedRetainedEventOutput(f.db, {
      eventId: args.id,
      threadId: f.thread.id,
      output: prepared.retainedOutput,
    });
  }

  return prepared;
}

describe("retained_event_outputs retention and byte cap", () => {
  it("supports tighter configurable retentionMs on prepareCompletedEventOutputData", () => {
    const f = setup();

    try {
      const now = 1_700_000_000_000;
      const customTtlMs = 24 * 60 * 60_000;
      const payload = "x".repeat(8_192);

      const prepared = seedOutputRow(f, {
        id: "evt-ttl",
        sequence: 1,
        createdAt: now,
        payload,
        retentionMs: customTtlMs,
      });

      expect(prepared.retainedOutput?.expiresAt).toBe(now + customTtlMs);
    } finally {
      f.db.$client.close();
    }
  });

  it("evicts oldest rows first only when totalBytes exceeds maxBytes and respects limit", () => {
    const f = setup();

    try {
      const now = 1_700_000_000_000;

      const makeUniquePayload = (tag: string) =>
        `${tag}-`.repeat(1_200).slice(0, 6_000);

      for (let i = 1; i <= 4; i += 1) {
        seedOutputRow(f, {
          id: `evt-${i}`,
          sequence: i,
          createdAt: now + i * 10_000,
          payload: makeUniquePayload(`row-${i}-${i * 97}`),
          retentionMs: 60_000,
        });
      }

      const initialStats = getRetainedEventOutputsStats(f.db);
      expect(initialStats.rowCount).toBe(4);
      expect(initialStats.totalBytes).toBeGreaterThan(0);

      const underCap = deleteRetainedEventOutputsOverByteCap(f.db, {
        maxBytes: initialStats.totalBytes,
        limit: 10,
      });

      expect(underCap).toEqual({ deleted: 0, deletedBytes: 0, threadIds: [] });

      const targetCap = Math.floor(initialStats.totalBytes / 2);

      const firstBatch = deleteRetainedEventOutputsOverByteCap(f.db, {
        maxBytes: targetCap,
        limit: 1,
      });

      expect(firstBatch.deleted).toBe(1);
      expect(firstBatch.threadIds).toEqual([f.thread.id]);

      const secondBatch = deleteRetainedEventOutputsOverByteCap(f.db, {
        maxBytes: targetCap,
        limit: 10,
      });

      const afterStats = getRetainedEventOutputsStats(f.db);
      expect(afterStats.totalBytes).toBeLessThanOrEqual(targetCap);
      expect(firstBatch.deleted + secondBatch.deleted).toBeGreaterThanOrEqual(
        2,
      );

      const remainingIds = f.db
        .select({ eventId: retainedEventOutputs.eventId })
        .from(retainedEventOutputs)
        .all()
        .map((row) => row.eventId)
        .sort();

      expect(remainingIds).toContain("evt-4");
      expect(remainingIds).not.toContain("evt-1");
    } finally {
      f.db.$client.close();
    }
  });

  it("maintains stats incrementally across backfill, mutations, and cascades without scanning retained_event_outputs", () => {
    const f = setup();

    try {
      const now = 1_700_000_000_000;

      for (let i = 1; i <= 4; i += 1) {
        seedOutputRow(f, {
          id: `evt-s-${i}`,
          sequence: i,
          createdAt: now + i * 1_000,
          payload: `payload-${i}-`.repeat(800).slice(0, 5_000),
          retentionMs: 10_000,
        });
      }

      const actual = () => {
        const row = f.db.get<{ rowCount: number; totalBytes: number }>(sql`
          SELECT COUNT(*) AS rowCount, COALESCE(SUM(octet_length(value)), 0) AS totalBytes
          FROM retained_event_outputs
        `);

        return {
          rowCount: row?.rowCount ?? 0,
          totalBytes: row?.totalBytes ?? 0,
        };
      };

      expect(readRetainedEventOutputsStats(f.db).initialized).toBe(false);

      expect(
        deleteRetainedEventOutputsOverByteCap(f.db, {
          maxBytes: 1,
          limit: 10,
        }),
      ).toEqual({ deleted: 0, deletedBytes: 0, threadIds: [] });

      const batch1 = backfillRetainedEventOutputStatsBatch(f.db, { limit: 2 });
      expect(batch1.initialized).toBe(false);
      expect(batch1.scanned).toBe(2);

      f.db
        .delete(retainedEventOutputs)
        .where(eq(retainedEventOutputs.eventId, "evt-s-1"))
        .run();
      f.db
        .update(retainedEventOutputs)
        .set({ value: JSON.stringify("updated-value") })
        .where(eq(retainedEventOutputs.eventId, "evt-s-2"))
        .run();

      const batch2 = backfillRetainedEventOutputStatsBatch(f.db, { limit: 2 });
      expect(batch2.scanned).toBe(2);
      const batch3 = backfillRetainedEventOutputStatsBatch(f.db, { limit: 2 });
      expect(batch3.initialized).toBe(true);
      expect(getRetainedEventOutputsStats(f.db)).toEqual(actual());

      seedOutputRow(f, {
        id: "evt-s-5",
        sequence: 5,
        createdAt: now + 5_000,
        payload: "new-row-".repeat(800).slice(0, 5_000),
        retentionMs: 10_000,
      });
      expect(getRetainedEventOutputsStats(f.db)).toEqual(actual());

      f.db
        .update(retainedEventOutputs)
        .set({ value: JSON.stringify("shorter") })
        .where(eq(retainedEventOutputs.eventId, "evt-s-5"))
        .run();
      expect(getRetainedEventOutputsStats(f.db)).toEqual(actual());

      deleteExpiredRetainedEventOutputs(f.db, {
        expiredAtOrBefore: now + 12_000,
        limit: 1,
      });
      expect(getRetainedEventOutputsStats(f.db)).toEqual(actual());

      f.db.delete(events).where(eq(events.id, "evt-s-3")).run();
      expect(getRetainedEventOutputsStats(f.db)).toEqual(actual());

      f.db.delete(threads).where(eq(threads.id, f.thread.id)).run();
      expect(getRetainedEventOutputsStats(f.db)).toEqual({
        rowCount: 0,
        totalBytes: 0,
      });

      const capturedSql: string[] = [];

      const planDb = createDbTestFixture({
        hostName: "retained-cap-plan",
        projectName: "retained-cap-plan",
        projectPath: "/tmp/retained-cap-plan",
      });

      try {
        backfillRetainedEventOutputStatsBatch(planDb.db, { limit: 10 });
        const origPrepare = planDb.db.$client.prepare.bind(planDb.db.$client);
        planDb.db.$client.prepare = ((source: string) => {
          capturedSql.push(source);

          return origPrepare(source);
        }) as typeof planDb.db.$client.prepare;

        const stats = getRetainedEventOutputsStats(planDb.db);
        expect(stats).toEqual({ rowCount: 0, totalBytes: 0 });
        expect(
          deleteRetainedEventOutputsOverByteCap(planDb.db, {
            maxBytes: 100,
            limit: 10,
          }),
        ).toEqual({ deleted: 0, deletedBytes: 0, threadIds: [] });

        for (const query of capturedSql) {
          expect(query).not.toMatch(/FROM\s+retained_event_outputs\b/iu);
        }

        const statsPlan = planDb.db
          .all<{ detail: string }>(
            sql`EXPLAIN QUERY PLAN SELECT row_count, total_bytes, initialized, backfill_last_event_id FROM retained_event_output_stats WHERE id = 1`,
          )
          .map((row) => row.detail)
          .join("\n");

        expect(statsPlan).not.toContain("retained_event_outputs");
        expect(statsPlan).toContain("retained_event_output_stats");
      } finally {
        planDb.db.$client.close();
      }
    } finally {
      f.db.$client.close();
    }
  });
});

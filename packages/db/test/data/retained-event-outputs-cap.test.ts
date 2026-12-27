import { describe, expect, it } from "vitest";
import {
  deleteRetainedEventOutputsOverByteCap,
  getRetainedEventOutputsStats,
  insertPreparedRetainedEventOutput,
  prepareCompletedEventOutputData,
} from "../../src/data/retained-event-outputs.js";
import { events, retainedEventOutputs } from "../../src/schema.js";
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
});

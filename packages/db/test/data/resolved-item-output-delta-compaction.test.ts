import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { events } from "../../src/schema.js";
import {
  compactResolvedCommandOutputDeltasWindow,
  compactRetainedCommandOutputDeltaData,
  advanceLiveEventPruning,
  RETAINED_OUTPUT_DELTA_COMPACTION_MIN_BYTES,
} from "../../src/data/resolved-item-pruning.js";
import { createDbTestFixture } from "../helpers/event-fixtures.js";

function setup() {
  return createDbTestFixture({
    hostName: "delta-compaction",
    projectName: "delta-compaction",
    projectPath: "/tmp/delta-compaction",
  });
}

function insertEvent(
  f: ReturnType<typeof setup>,
  values: Omit<
    typeof events.$inferInsert,
    "threadId" | "scopeKind" | "createdAt"
  >,
) {
  f.db
    .insert(events)
    .values({
      threadId: f.thread.id,
      scopeKind: "turn",
      createdAt: values.sequence,
      ...values,
    })
    .run();
}

describe("outputDelta compaction", () => {
  it("compacts large delta strings while preserving metadata fields and leaving small/malformed rows alone", () => {
    const largeDelta = "x".repeat(
      RETAINED_OUTPUT_DELTA_COMPACTION_MIN_BYTES + 128,
    );

    const original = JSON.stringify({
      itemId: "cmd-1",
      delta: largeDelta,
      reset: true,
    });

    const compacted = compactRetainedCommandOutputDeltaData(original);
    expect(compacted).not.toBeNull();
    expect(JSON.parse(compacted!)).toEqual({
      itemId: "cmd-1",
      delta: "",
      reset: true,
    });
    expect(Buffer.byteLength(compacted!, "utf8")).toBeLessThan(
      Buffer.byteLength(original, "utf8"),
    );

    expect(compactRetainedCommandOutputDeltaData(compacted!)).toBeNull();
    expect(compactRetainedCommandOutputDeltaData("not-json")).toBeNull();
    expect(
      compactRetainedCommandOutputDeltaData(
        JSON.stringify({ itemId: "cmd-1", delta: "tiny" }),
      ),
    ).toBeNull();
  });

  it("prunes intermediate resolved deltas and compacts the retained earliest delta while keeping in-flight and outputless items untouched", () => {
    const f = setup();

    try {
      const bigChunk = "A".repeat(400);

      insertEvent(f, {
        id: "cmd1-d1",
        sequence: 1,
        turnId: "t1",
        type: "item/commandExecution/outputDelta",
        itemId: "cmd-1",
        itemKind: "commandExecution",
        data: JSON.stringify({ itemId: "cmd-1", delta: bigChunk }),
      });
      insertEvent(f, {
        id: "cmd1-d2",
        sequence: 2,
        turnId: "t1",
        type: "item/commandExecution/outputDelta",
        itemId: "cmd-1",
        itemKind: "commandExecution",
        data: JSON.stringify({ itemId: "cmd-1", delta: bigChunk }),
      });
      insertEvent(f, {
        id: "cmd1-d3",
        sequence: 3,
        turnId: "t1",
        type: "item/commandExecution/outputDelta",
        itemId: "cmd-1",
        itemKind: "commandExecution",
        data: JSON.stringify({ itemId: "cmd-1", delta: bigChunk }),
      });
      insertEvent(f, {
        id: "cmd1-done",
        sequence: 4,
        turnId: "t1",
        type: "item/completed",
        itemId: "cmd-1",
        itemKind: "commandExecution",
        data: JSON.stringify({
          item: {
            id: "cmd-1",
            type: "commandExecution",
            aggregatedOutput: "final",
          },
        }),
      });

      insertEvent(f, {
        id: "cmd2-d1",
        sequence: 5,
        turnId: "t1",
        type: "item/commandExecution/outputDelta",
        itemId: "cmd-2",
        itemKind: "commandExecution",
        data: JSON.stringify({ itemId: "cmd-2", delta: bigChunk }),
      });
      insertEvent(f, {
        id: "cmd2-d2",
        sequence: 6,
        turnId: "t1",
        type: "item/commandExecution/outputDelta",
        itemId: "cmd-2",
        itemKind: "commandExecution",
        data: JSON.stringify({ itemId: "cmd-2", delta: bigChunk }),
      });
      insertEvent(f, {
        id: "cmd2-done",
        sequence: 7,
        turnId: "t1",
        type: "item/completed",
        itemId: "cmd-2",
        itemKind: "commandExecution",
        data: JSON.stringify({
          item: { id: "cmd-2", type: "commandExecution" },
        }),
      });

      insertEvent(f, {
        id: "cmd3-d1",
        sequence: 8,
        turnId: "t1",
        type: "item/commandExecution/outputDelta",
        itemId: "cmd-3",
        itemKind: "commandExecution",
        data: JSON.stringify({ itemId: "cmd-3", delta: bigChunk }),
      });
      insertEvent(f, {
        id: "cmd3-d2",
        sequence: 9,
        turnId: "t1",
        type: "item/commandExecution/outputDelta",
        itemId: "cmd-3",
        itemKind: "commandExecution",
        data: JSON.stringify({ itemId: "cmd-3", delta: bigChunk }),
      });
      insertEvent(f, {
        id: "turn-tail",
        sequence: 10,
        turnId: "t1",
        type: "turn/completed",
        itemId: null,
        itemKind: null,
        data: JSON.stringify({}),
      });

      const result = f.db.transaction((tx) =>
        advanceLiveEventPruning(tx, {
          threadId: f.thread.id,
          kind: "deltas",
          limit: 100,
        }),
      );

      expect(result.complete).toBe(true);
      expect(result.removed).toBe(2);
      expect(result.compacted).toBe(1);
      expect(result.removedBytes).toBeGreaterThan(1000);

      const remaining = f.db
        .select({ id: events.id, data: events.data })
        .from(events)
        .where(eq(events.threadId, f.thread.id))
        .all();

      const byId = new Map(remaining.map((row) => [row.id, row.data]));
      expect(byId.has("cmd1-d1")).toBe(true);
      expect(byId.has("cmd1-d2")).toBe(false);
      expect(byId.has("cmd1-d3")).toBe(false);
      expect(JSON.parse(byId.get("cmd1-d1")!)).toEqual({
        itemId: "cmd-1",
        delta: "",
      });

      expect(JSON.parse(byId.get("cmd2-d1")!).delta).toBe(bigChunk);
      expect(JSON.parse(byId.get("cmd2-d2")!).delta).toBe(bigChunk);

      expect(JSON.parse(byId.get("cmd3-d1")!).delta).toBe(bigChunk);
      expect(JSON.parse(byId.get("cmd3-d2")!).delta).toBe(bigChunk);
    } finally {
      f.db.$client.close();
    }
  });

  it("supports bounded incremental backfill windows without stalling or losing in-flight rows", () => {
    const f = setup();

    try {
      const bigChunk = "B".repeat(512);

      for (let seq = 1; seq <= 6; seq += 1) {
        insertEvent(f, {
          id: `bf-${seq}`,
          sequence: seq,
          turnId: "t1",
          type: "item/commandExecution/outputDelta",
          itemId: "cmd-bf",
          itemKind: "commandExecution",
          data: JSON.stringify({ itemId: "cmd-bf", delta: bigChunk }),
        });
      }

      insertEvent(f, {
        id: "bf-done",
        sequence: 7,
        turnId: "t1",
        type: "item/completed",
        itemId: "cmd-bf",
        itemKind: "commandExecution",
        data: JSON.stringify({
          item: {
            id: "cmd-bf",
            type: "commandExecution",
            aggregatedOutput: "ok",
          },
        }),
      });
      insertEvent(f, {
        id: "bf-live",
        sequence: 8,
        turnId: "t2",
        type: "item/commandExecution/outputDelta",
        itemId: "cmd-live",
        itemKind: "commandExecution",
        data: JSON.stringify({ itemId: "cmd-live", delta: bigChunk }),
      });

      let afterSequence = 0;
      let totalRemoved = 0;
      let totalCompacted = 0;
      let passes = 0;

      while (passes < 10) {
        passes += 1;

        const step = compactResolvedCommandOutputDeltasWindow(f.db, {
          threadId: f.thread.id,
          afterSequence,
          throughSequence: 8,
          limit: 2,
        });

        expect(step.scanned).toBeLessThanOrEqual(2);
        afterSequence = step.nextSequence;
        totalRemoved += step.removed;
        totalCompacted += step.compacted;

        if (step.complete) break;
      }

      expect(passes).toBeGreaterThanOrEqual(3);
      expect(totalRemoved).toBe(5);
      expect(totalCompacted).toBe(1);

      const remaining = f.db
        .select({ id: events.id, data: events.data })
        .from(events)
        .where(eq(events.threadId, f.thread.id))
        .all();

      const byId = new Map(remaining.map((row) => [row.id, row.data]));
      expect([...byId.keys()].sort()).toEqual(["bf-1", "bf-done", "bf-live"]);
      expect(JSON.parse(byId.get("bf-1")!).delta).toBe("");
      expect(JSON.parse(byId.get("bf-live")!).delta).toBe(bigChunk);
    } finally {
      f.db.$client.close();
    }
  });
});

import { prependOlderTimelineRows } from "@omnyo/client-core";
import type { TimelineRow } from "@omnyo/server-contract";
import { describe, expect, it } from "vitest";
import {
  commandRow,
  conversationRow,
  delegationRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import {
  rowsFromMountedHistory,
  type MountedTimelineRange,
} from "./timeline-history-window";

function range(
  id: string,
  rows: TimelineRow[],
  start = 1,
  end = 1,
): MountedTimelineRange {
  return {
    id,
    rows,
    start,
    end,
    olderCursor: null,
    historySnapshot: "snap-1",
  };
}

function referenceFold(ranges: readonly MountedTimelineRange[]): TimelineRow[] {
  let rows: TimelineRow[] = [];

  for (const entry of ranges) {
    rows = prependOlderTimelineRows({
      loadedRows: entry.rows,
      olderRows: rows,
    });
  }

  return rows;
}

describe("rowsFromMountedHistory", () => {
  it("returns an empty array when there are no ranges", () => {
    expect(rowsFromMountedHistory([])).toEqual([]);
  });

  it("returns a shallow copy for a single range with unique row IDs and falls back on duplicates", () => {
    const first = conversationRow({ id: "r1", text: "one", seq: 1 });
    const second = conversationRow({ id: "r2", text: "two", seq: 2 });
    const uniqueRange = range("p1", [first, second], 1, 2);

    const uniqueResult = rowsFromMountedHistory([uniqueRange]);
    expect(uniqueResult).toEqual([first, second]);
    expect(uniqueResult).not.toBe(uniqueRange.rows);
    expect(uniqueResult[0]).toBe(first);
    expect(uniqueResult[1]).toBe(second);

    const dupA = conversationRow({ id: "dup", text: "old", seq: 1 });
    const dupB = conversationRow({ id: "dup", text: "new", seq: 2 });
    const dupRange = range("p-dup", [dupA, dupB], 1, 2);

    expect(rowsFromMountedHistory([dupRange])).toEqual(
      referenceFold([dupRange]),
    );
  });

  it("matches the prependOlderTimelineRows fold across 128 disjoint ranges while preserving row identity", () => {
    const ranges: MountedTimelineRange[] = [];

    for (let index = 0; index < 128; index += 1) {
      const seq = index * 2 + 1;

      const user = conversationRow({
        id: `user-${index}`,
        text: `prompt ${index}`,
        seq,
      });

      const assistant = conversationRow({
        id: `assistant-${index}`,
        role: "assistant",
        text: `reply ${index}`,
        seq: seq + 1,
      });

      ranges.push(range(`page-${index}`, [user, assistant], seq, seq + 1));
    }

    const fast = rowsFromMountedHistory(ranges);
    const expected = referenceFold(ranges);

    expect(fast).toEqual(expected);
    expect(fast).toHaveLength(256);

    for (let index = 0; index < fast.length; index += 1) {
      expect(fast[index]).toBe(expected[index]);
    }
  });

  it("falls back to prependOlderTimelineRows parity for overlapping ranges with nested turn and delegation rows", () => {
    const overlappingRanges: MountedTimelineRange[] = [
      range(
        "older",
        [
          turnRow({
            id: "turn-shared",
            turnId: "t1",
            sourceSeqStart: 1,
            sourceSeqEnd: 4,
            children: [
              commandRow({ id: "turn-child-1", command: "ls", seq: 1 }),
              commandRow({ id: "turn-child-2", command: "pwd", seq: 2 }),
            ],
          }),
          delegationRow({
            id: "deleg-shared",
            sourceSeqStart: 5,
            sourceSeqEnd: 6,
            childRows: [
              commandRow({ id: "deleg-child-1", command: "echo a", seq: 5 }),
            ],
          }),
        ],
        1,
        6,
      ),
      range(
        "newer",
        [
          turnRow({
            id: "turn-shared",
            turnId: "t1",
            sourceSeqStart: 2,
            sourceSeqEnd: 4,
            children: [
              commandRow({ id: "turn-child-2", command: "pwd -P", seq: 2 }),
              commandRow({ id: "turn-child-3", command: "whoami", seq: 3 }),
            ],
          }),
          delegationRow({
            id: "deleg-shared",
            sourceSeqStart: 6,
            sourceSeqEnd: 7,
            childRows: [
              commandRow({ id: "deleg-child-2", command: "echo b", seq: 6 }),
            ],
          }),
        ],
        2,
        7,
      ),
    ];

    expect(rowsFromMountedHistory(overlappingRanges)).toEqual(
      referenceFold(overlappingRanges),
    );
  });
});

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

  it("copies a single range and keeps the first row for a repeated ID", () => {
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

  it("joins overlapping ranges with nested turn and delegation rows", () => {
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

  it("uses the first occurrence per page and the order of the newest page containing each row", () => {
    const first = conversationRow({ id: "shared", text: "earliest", seq: 1 });

    const retained = conversationRow({
      id: "retained",
      text: "keep me",
      seq: 2,
    });

    const other = conversationRow({
      id: "other",
      text: "another page",
      seq: 3,
    });

    const newest = { ...first, text: "newest" };
    const repeated = { ...newest, text: "duplicate" };

    const ranges = [
      range("old", [first, retained]),
      range("mid", [other, { ...first, text: "middle" }]),
      range("empty", []),
      range("new", [newest, other, repeated]),
    ];

    const rows = rowsFromMountedHistory(ranges);
    expect(rows).toEqual(referenceFold(ranges));
    expect(rows[0]).toBe(retained);
    expect(rows[1]).toBe(newest);
    expect(rows[2]).toBe(other);
  });

  it("merges repeated nested children across three fragments without mutating earlier pages", () => {
    const original = commandRow({ id: "a", command: "pwd", seq: 1 });
    const second = commandRow({ id: "b", command: "ls", seq: 2 });
    const updated = { ...original, output: "/workspace" };

    const fragment = (childRows: TimelineRow[]) =>
      turnRow({
        id: "turn",
        children: [delegationRow({ id: "agent", childRows })],
      });

    const first = fragment([original, original]);
    const middle = fragment([second]);
    const last = fragment([updated, original]);

    const ranges = [
      range("old", [first]),
      range("mid", [middle]),
      range("new", [last]),
    ];

    const rows = rowsFromMountedHistory(ranges);
    expect(rows).toEqual(referenceFold(ranges));
    expect(rows).toEqual([fragment([second, updated])]);
    expect(first).toEqual(fragment([original, original]));
    expect(last).toEqual(fragment([updated, original]));
  });

  it("does not revisit the oldest unrelated row for each page after an overlap", () => {
    let reads = 0;

    const oldest = {
      ...conversationRow({ id: "oldest", text: "retained", seq: 1 }),
      get id() {
        reads += 1;

        return "oldest";
      },
    };

    const shared = conversationRow({ id: "shared", text: "initial", seq: 2 });

    const assemble = (count: number) => {
      const ranges = [
        range("old", [oldest, shared]),
        range("update", [{ ...shared, text: "updated" }]),
        ...Array.from({ length: count }, (_, index) =>
          range(String(index), [
            conversationRow({
              id: String(index),
              seq: index + 3,
              text: "next",
            }),
          ]),
        ),
      ];

      reads = 0;
      const rows = rowsFromMountedHistory(ranges);
      expect(rows).toHaveLength(count + 2);
      expect(rows[0]).toBe(oldest);

      return reads;
    };

    const short = assemble(1);
    expect(assemble(126)).toBe(short);
  });
});

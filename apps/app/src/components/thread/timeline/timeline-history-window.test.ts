import { prependOlderTimelineRows } from "@omnyo/client-core";
import type { TimelineRow } from "@omnyo/server-contract";
import { describe, expect, it } from "vitest";
import {
  commandRow,
  conversationRow,
  delegationRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import { makeThreadTimelineResponse } from "@/test/fixtures/thread-responses";
import {
  reconcileMountedHistory,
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

function allRows(rows: readonly TimelineRow[]): TimelineRow[] {
  return rows.flatMap((row) => {
    if (row.kind === "turn" && row.children)
      return [row, ...allRows(row.children)];

    if (row.kind === "work" && row.workKind === "delegation" && row.childRows) {
      return [row, ...allRows(row.childRows)];
    }

    return [row];
  });
}

function mergeAndCheckAgainstFold(ranges: MountedTimelineRange[]) {
  const inputs = new Set(ranges.flatMap((page) => allRows(page.rows)));
  const expected = referenceFold(ranges);
  const actual = rowsFromMountedHistory(ranges);
  const context = ranges.map((page) => page.id).join(", ");
  expect(actual, context).toStrictEqual(expected);
  const output = allRows(actual);

  for (const [index, row] of allRows(expected).entries()) {
    if (inputs.has(row)) expect(output[index], context).toBe(row);
  }

  return actual;
}

function pageVariants(page: string, shape: "flat" | "nested") {
  const variants = ["", "a", "b", "aa", "ab", "ba", "bb"].map((order) => {
    const commands = Array.from(order, (id, index) =>
      commandRow({ id, command: "pwd", output: `${page}-${index}` }),
    );

    const rows =
      shape === "flat"
        ? commands
        : [turnRow({ children: [delegationRow({ childRows: commands })] })];

    return range(`${page}-${order || "empty"}`, rows);
  });

  if (shape === "nested") {
    variants.push(
      range(`${page}-deferred-turn`, [turnRow({ children: null })]),
      range(`${page}-deferred-agent`, [
        turnRow({ children: [delegationRow({ childRows: null })] }),
      ]),
    );
  }

  return variants;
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

    expect(mergeAndCheckAgainstFold([dupRange])[0]).toBe(dupA);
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

    expect(mergeAndCheckAgainstFold(ranges)).toHaveLength(256);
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

    mergeAndCheckAgainstFold(overlappingRanges);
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

    const rows = mergeAndCheckAgainstFold(ranges);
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

    const rows = mergeAndCheckAgainstFold(ranges);
    expect(rows).toEqual([fragment([second, updated])]);
    expect(first).toEqual(fragment([original, original]));
    expect(last).toEqual(fragment([updated, original]));
  });

  it.each(["flat", "nested"] as const)(
    "matches the original fold's values, order and object identities for every three-page combination of %s fragments",
    (shape) => {
      const oldest = pageVariants("oldest", shape);
      const middle = pageVariants("middle", shape);
      const newest = pageVariants("newest", shape);

      for (const first of oldest) {
        for (const second of middle) {
          for (const third of newest)
            mergeAndCheckAgainstFold([first, second, third]);
        }
      }
    },
  );

  it("preserves split tool output when replaying a refresh across the mounted history limit", () => {
    const history = Array.from({ length: 126 }, (_, index) =>
      conversationRow({
        id: `past-${index}`,
        seq: index + 1,
        text: "Earlier reply",
      }),
    );

    const prompt = conversationRow({
      role: "user",
      id: "prompt",
      seq: 127,
      text: "Check",
    });

    const first = commandRow({ id: "one", seq: 128, command: "ls" });
    const second = commandRow({ id: "two", seq: 129, command: "pwd" });

    const third = commandRow({
      id: "three",
      seq: 130,
      command: "pnpm test",
      status: "pending",
    });

    const completed = commandRow({
      id: "three",
      seq: 130,
      command: "pnpm test",
      output: "Passed",
    });

    const answer = conversationRow({ id: "answer", seq: 139, text: "Done" });

    const fragment = (children: TimelineRow[]) =>
      turnRow({ sourceSeqStart: 128, sourceSeqEnd: 130, children });

    let ranges = [
      ...history.map((row) =>
        range(row.id, [row], row.sourceSeqStart, row.sourceSeqEnd),
      ),
      range("first", [prompt, fragment([first])], 127, 128),
      range("second", [fragment([second, third])], 129, 130),
    ];

    const refreshed = makeThreadTimelineResponse({
      rows: [fragment([completed]), answer],
      maxSeq: 139,
      timelinePage: {
        olderCursor: { anchorSeq: 127, anchorId: "before-output" },
        hasOlderRows: true,
        olderRowsSourceSeqEnd: 129,
        contentPage: { anchorSeq: 127, start: 3, end: 5, total: 5 },
      },
    });

    for (const previousTip of [130, 139]) {
      ranges = reconcileMountedHistory(ranges, refreshed, previousTip);
      expect(ranges).toHaveLength(128);
      const rows = mergeAndCheckAgainstFold(ranges);
      expect(rows).toStrictEqual([
        ...history,
        prompt,
        fragment([first, second, completed]),
        answer,
      ]);
    }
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

  it("evicts oldest ranges beyond the row budget while preserving a valid olderCursor", () => {
    const olderCursor = { anchorSeq: 1, anchorId: "before-all" };
    const ranges: MountedTimelineRange[] = [];

    for (let index = 0; index < 320; index += 1) {
      const seq = index * 2 + 1;

      ranges.push({
        id: `page-${index}`,
        rows: [
          conversationRow({ id: `u-${index}`, text: "prompt", seq }),
          conversationRow({
            id: `a-${index}`,
            role: "assistant",
            text: "reply",
            seq: seq + 1,
          }),
        ],
        start: seq,
        end: seq + 1,
        olderCursor:
          index === 0
            ? olderCursor
            : { anchorSeq: seq - 1, anchorId: `u-${index - 1}` },
        historySnapshot: "snap-1",
      });
    }

    const head = makeThreadTimelineResponse({
      rows: [conversationRow({ id: "head", text: "latest", seq: 641 })],
      maxSeq: 641,
      timelinePage: {
        olderCursor: { anchorSeq: 640, anchorId: "a-319" },
        hasOlderRows: true,
      },
    });

    const reconciled = reconcileMountedHistory(ranges, head, 640);
    const totalRows = rowsFromMountedHistory(reconciled).length;
    expect(totalRows).toBeLessThanOrEqual(600);
    expect(reconciled[0]?.olderCursor).not.toBeNull();
    expect(reconciled.at(-1)?.id).toBe("head:641");
  });

  it("evicts oldest ranges beyond the 32 MB byte budget while keeping the head range", () => {
    const largeText = "x".repeat(6_000_000);

    const ranges: MountedTimelineRange[] = Array.from(
      { length: 3 },
      (_, index) => ({
        id: `big-${index}`,
        rows: [
          conversationRow({
            id: `big-row-${index}`,
            text: largeText,
            seq: index + 1,
          }),
        ],
        start: index + 1,
        end: index + 1,
        olderCursor: { anchorSeq: index, anchorId: `prev-${index}` },
        historySnapshot: "snap-1",
      }),
    );

    const head = makeThreadTimelineResponse({
      rows: [conversationRow({ id: "head-big", text: largeText, seq: 4 })],
      maxSeq: 4,
      timelinePage: {
        olderCursor: { anchorSeq: 3, anchorId: "big-row-2" },
        hasOlderRows: true,
      },
    });

    const reconciled = reconcileMountedHistory(ranges, head, 3);
    expect(reconciled.length).toBeLessThan(4);
    expect(reconciled.at(-1)?.id).toBe("head:4");
    expect(reconciled[0]?.olderCursor).not.toBeNull();
  });
});

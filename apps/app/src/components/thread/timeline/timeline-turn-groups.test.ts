import { describe, expect, it } from "vitest";
import type { ThreadTimelineViewRow } from "@omnyo/thread-view";
import { conversationRow, turnRow } from "@/test/fixtures/thread-timeline-rows";
import {
  groupUnattendedTurns,
  isProgressNote,
  splitTurnGroupRows,
} from "./timeline-turn-groups";

function turn(id: string, startedAt: number, durationMs = 5_000) {
  return turnRow({
    id,
    turnId: `turn-${id}`,
    createdAt: startedAt,
    startedAt,
    sourceSeqStart: startedAt,
    sourceSeqEnd: startedAt + 5,
    durationMs,
  }) as ThreadTimelineViewRow;
}

function assistant(id: string, text: string) {
  return conversationRow({
    id,
    role: "assistant",
    text,
    createdAt: 1,
    startedAt: 1,
  }) as ThreadTimelineViewRow;
}

describe("groupUnattendedTurns", () => {
  it("returns the same rows when nothing groups", () => {
    const rows = [turn("a", 100), assistant("answer", "Done.")];

    expect(groupUnattendedTurns(rows, null)).toBe(rows);
  });

  it("sums work into one row that keeps the first turn's identity", () => {
    const rows = [turn("a", 100), turn("b", 200), assistant("answer", "Done.")];
    const [group, answer] = groupUnattendedTurns(rows, null);

    expect(group).toMatchObject({
      kind: "turn",
      id: "turn-group:a",
      turnId: "turn-b",
      startedAt: 100,
      turnGroup: { turnCount: 2 },
    });
    expect(answer?.id).toBe("answer");
  });

  it("returns the same group object while its turns are unchanged", () => {
    const rows = [turn("a", 100), turn("b", 200)];

    expect(groupUnattendedTurns(rows, null)[0]).toBe(
      groupUnattendedTurns([...rows], null)[0],
    );
  });

  it("starts a new group at the unread cutoff", () => {
    const rows = [turn("a", 100), turn("b", 200), turn("c", 300)];
    const grouped = groupUnattendedTurns(rows, 250);

    expect(grouped.map((row) => row.id)).toEqual(["turn-group:a", "c"]);
  });
});

describe("isProgressNote", () => {
  it("treats one short line as a note and longer text as an answer", () => {
    expect(isProgressNote(assistant("n", "Timer set; waiting."))).toBe(true);
    expect(isProgressNote(assistant("m", "First line\nSecond line"))).toBe(
      false,
    );
    expect(isProgressNote(assistant("l", "x".repeat(281)))).toBe(false);
  });
});

describe("splitTurnGroupRows", () => {
  it("hides quick clean turns together with their notes", () => {
    const sections = splitTurnGroupRows([
      turn("a", 100),
      assistant("note-a", "Checked."),
      turn("b", 200, 120_000),
      assistant("note-b", "Rebuilt."),
    ]);

    expect(sections.notableRows.map((row) => row.id)).toEqual(["b", "note-b"]);
    expect([...sections.quickRowIds]).toEqual(["a", "note-a"]);
    expect(sections.quickTurnCount).toBe(1);
  });
});

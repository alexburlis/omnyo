import { describe, expect, it } from "vitest";
import {
  conversationRow,
  delegationRow,
  questionRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import { selectDecisionBackgroundMessages } from "./decision-background";

function assistant(id: string, createdAt: number, text = `Message ${id}`) {
  return conversationRow({ id, createdAt, text, role: "assistant" });
}

describe("selectDecisionBackgroundMessages", () => {
  it("walks nested turns, skips null children and returns newest first", () => {
    const rows = [
      assistant("a1", 10),
      turnRow({ id: "turn-empty", children: null }),
      turnRow({
        id: "turn-one",
        children: [
          conversationRow({
            id: "u1",
            role: "user",
            createdAt: 20,
            text: "Do it",
          }),
          assistant("a2", 30),
          turnRow({ id: "turn-nested", children: [assistant("a3", 40)] }),
        ],
      }),
    ];

    expect(
      selectDecisionBackgroundMessages(rows, { askedAt: 100 }).map(
        (row) => row.id,
      ),
    ).toEqual(["a3", "a2", "a1"]);
  });

  it("does not descend into delegation rows, which belong to other threads", () => {
    const rows = [
      assistant("a1", 10),
      delegationRow({
        id: "delegation",
        childRows: [assistant("child-answer", 20)],
      }),
    ];

    expect(
      selectDecisionBackgroundMessages(rows, { askedAt: 100 }).map(
        (row) => row.id,
      ),
    ).toEqual(["a1"]);
  });

  it("anchors on the question row when the interaction id is in the timeline", () => {
    const rows = [
      assistant("before", 10),
      questionRow({ id: "ask", interactionId: "pi-1", createdAt: 20 }),
      assistant("after", 15),
    ];

    expect(
      selectDecisionBackgroundMessages(rows, {
        askedAt: 100,
        interactionId: "pi-1",
      }).map((row) => row.id),
    ).toEqual(["before"]);
  });

  it("falls back to askedAt when the question row is not in the timeline", () => {
    const rows = [assistant("before", 10), assistant("after", 30)];

    expect(
      selectDecisionBackgroundMessages(rows, {
        askedAt: 20,
        interactionId: "missing",
      }).map((row) => row.id),
    ).toEqual(["before"]);
  });

  it("excludes streaming, blank and user messages", () => {
    const streaming = {
      ...assistant("streaming", 30),
      status: "streaming",
    } as const;

    const rows = [
      assistant("kept", 10),
      assistant("blank", 20, "   "),
      conversationRow({ id: "user", role: "user", createdAt: 25, text: "Hi" }),
      streaming,
    ];

    expect(
      selectDecisionBackgroundMessages(rows, { askedAt: 100 }).map(
        (row) => row.id,
      ),
    ).toEqual(["kept"]);
  });

  it("keeps at most ten messages", () => {
    const rows = Array.from({ length: 14 }, (_, index) =>
      assistant(`a${index}`, index),
    );

    const selected = selectDecisionBackgroundMessages(rows, { askedAt: 100 });

    expect(selected).toHaveLength(10);
    expect(selected[0]?.id).toBe("a13");
    expect(selected.at(-1)?.id).toBe("a4");
  });
});

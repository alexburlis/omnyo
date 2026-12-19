import { describe, expect, it } from "vitest";
import {
  commandRow,
  conversationRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import {
  activeTurnStartedAt,
  resolveComposerWorkingState,
} from "./composer-activity";

describe("activeTurnStartedAt", () => {
  it("starts the clock at the earliest row of the running turn", () => {
    expect(
      activeTurnStartedAt([
        turnRow({ id: "previous", turnId: "turn-1", startedAt: 1_000 }),
        conversationRow({ text: "Next", turnId: "turn-2", startedAt: 5_000 }),
        commandRow({ command: "ls", turnId: "turn-2", startedAt: 6_000 }),
      ]),
    ).toBe(5_000);
  });

  it("has no clock while only a finished turn is on screen", () => {
    expect(
      activeTurnStartedAt([
        turnRow({ turnId: "turn-1", startedAt: 1_000, durationMs: 4_000 }),
      ]),
    ).toBeNull();
  });

  it("starts at a just-sent message before its turn begins", () => {
    expect(
      activeTurnStartedAt([
        turnRow({ turnId: "turn-1", startedAt: 1_000 }),
        conversationRow({ text: "Next", turnId: null, startedAt: 9_000 }),
      ]),
    ).toBe(9_000);
  });
});

describe("resolveComposerWorkingState", () => {
  it("uses the border alone for generic work and defers steps to the timeline", () => {
    const activity = { activeThinking: null, rows: [], pendingTodos: null };
    expect(resolveComposerWorkingState(activity)).toEqual({
      kind: "generic",
      label: "Working",
      detail: "Working",
      startedAt: null,
    });
    expect(
      resolveComposerWorkingState({
        ...activity,
        pendingTodos: {
          sourceSeq: 1,
          updatedAt: 1000,
          items: [{ id: "s1", text: "Verify", status: "completed" }],
        },
      }),
    ).toBe("timeline");
  });
  it("yields to visible thinking details but distinguishes empty reasoning from running commands", () => {
    const activeThinking = {
      id: "r1",
      text: "Checking",
      startedAt: 1000,
      updatedAt: 1000,
    };

    const activity = { activeThinking, rows: [], pendingTodos: null };
    expect(resolveComposerWorkingState(activity)).toBe("timeline");
    expect(
      resolveComposerWorkingState({
        ...activity,
        activeThinking: { ...activeThinking, text: "  " },
      }),
    ).toMatchObject({ kind: "generic", label: "Thinking" });
    expect(
      resolveComposerWorkingState({
        ...activity,
        rows: [commandRow({ command: "pnpm test", status: "pending" })],
      }),
    ).toMatchObject({ kind: "detail", label: "Running pnpm test" });
  });
});

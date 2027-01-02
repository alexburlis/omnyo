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
  it("keeps a host heartbeat separate from the last activity and user input", () => {
    const activity = {
      activeThinking: null,
      pendingTodos: null,
      hostLastSeenAt: 9000,
      rows: [
        commandRow({
          command: "pnpm test",
          status: "pending",
          createdAt: 1200,
        }),
        conversationRow({ role: "user", text: "Any news?", createdAt: 8500 }),
      ],
    };

    expect(resolveComposerWorkingState(activity)).toMatchObject({
      hostLastSeenAt: 9000,
      lastActivityAt: 1200,
      reconnecting: false,
    });
    expect(
      resolveComposerWorkingState({ ...activity, disconnected: true }),
    ).toMatchObject({
      reconnecting: true,
    });
  });
  it("describes generic work and retains the checklist", () => {
    const activity = { activeThinking: null, rows: [], pendingTodos: null };
    expect(resolveComposerWorkingState(activity)).toMatchObject({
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
    ).toMatchObject({ pendingTodos: { items: [{ text: "Verify" }] } });
  });
  it("retains reasoning details and distinguishes empty reasoning from running commands", () => {
    const activeThinking = {
      id: "r1",
      text: "Checking",
      startedAt: 1000,
      updatedAt: 1000,
    };

    const activity = { activeThinking, rows: [], pendingTodos: null };
    expect(resolveComposerWorkingState(activity)).toMatchObject({
      label: "Thinking",
      thinkingDetails: "Checking",
      lastActivityAt: 1000,
    });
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

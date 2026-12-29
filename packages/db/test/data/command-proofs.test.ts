import { describe, expect, it } from "vitest";
import { listRecentCompletedCommandHeaders } from "../../src/data/command-proofs.js";
import {
  createDbTestFixture as setup,
  insertThreadEvents,
  makeEventInput,
} from "../helpers/event-fixtures.js";

describe("listRecentCompletedCommandHeaders", () => {
  it("returns command executions inside the recent item/completed window in descending order", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "item/completed", {
        itemId: "cmd-1",
        itemKind: "commandExecution",
        data: {
          item: { id: "cmd-1", type: "commandExecution", command: "echo one" },
        },
      }),
      makeEventInput(thread.id, 2, "item/completed", {
        itemId: "msg-1",
        itemKind: "agentMessage",
        data: { item: { id: "msg-1", type: "agentMessage", text: "note" } },
      }),
      makeEventInput(thread.id, 3, "item/completed", {
        itemId: "cmd-2",
        itemKind: "commandExecution",
        data: {
          item: { id: "cmd-2", type: "commandExecution", command: "echo two" },
        },
      }),
      makeEventInput(thread.id, 4, "item/completed", {
        itemId: "msg-2",
        itemKind: "agentMessage",
        data: {
          item: { id: "msg-2", type: "agentMessage", text: "latest note" },
        },
      }),
    ]);

    expect(
      listRecentCompletedCommandHeaders(db, {
        threadId: thread.id,
        completedEventLimit: 3,
      }),
    ).toEqual([{ sequence: 3, command: "echo two" }]);

    expect(
      listRecentCompletedCommandHeaders(db, {
        threadId: thread.id,
        completedEventLimit: 4,
      }),
    ).toEqual([
      { sequence: 3, command: "echo two" },
      { sequence: 1, command: "echo one" },
    ]);

    db.$client.close();
  });

  it("queries events once without a self-join", () => {
    const { db, thread } = setup();
    const raw = db.$client;
    const captured: string[] = [];
    const originalPrepare = raw.prepare.bind(raw);
    Object.defineProperty(raw, "prepare", {
      configurable: true,
      writable: true,
      value: (source: string) => {
        captured.push(source);

        return originalPrepare(source);
      },
    });

    try {
      expect(
        listRecentCompletedCommandHeaders(db, {
          threadId: thread.id,
          completedEventLimit: 500,
        }),
      ).toEqual([]);
    } finally {
      Object.defineProperty(raw, "prepare", {
        configurable: true,
        writable: true,
        value: originalPrepare,
      });
    }

    expect(captured).toHaveLength(1);
    expect(captured[0]).not.toMatch(/\bjoin\b/i);
    db.$client.close();
  });
});

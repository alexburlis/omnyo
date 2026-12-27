import { describe, expect, it } from "vitest";
import { threadScope, turnScope, type ThreadEventType } from "@omnyo/domain";
import { noopNotifier } from "../../src/notifier.js";
import {
  getLastStoredTurnRequestEvent,
  listLatestTurnServiceTiersByThreadIds,
  getStoredConversationOutlineProjectionState,
  insertEvents,
  listStoredTimelineThreadWindowEventRows,
  listStoredTurnCompletedRowsByTurnIds,
  listStoredTurnStartedRowsByTurnIdsUpToSequence,
  type InsertEventInput,
} from "../../src/data/events.js";
import { createEnvironment } from "../../src/data/environments.js";
import { createProject } from "../../src/data/projects.js";
import { createThread } from "../../src/data/threads.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createMigratedConnection } from "../helpers/migrated-connection.js";

function setup() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "test-host" });

  const { project } = createProject(db, noopNotifier, {
    name: "test-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/test" },
  });

  const environment = createEnvironment(db, noopNotifier, {
    projectId: project.id,
    hostId: host.id,
    path: "/tmp/test",
    providerOwnsPath: false,
    status: "ready",
  });

  const thread = createThread(db, noopNotifier, {
    environmentId: environment.id,
    projectId: project.id,
    providerId: "codex",
    status: "active",
  });

  return { db, thread };
}

interface EventArgs {
  createdAt?: number;
  data?: object;
  itemId?: string;
  itemKind?: InsertEventInput["itemKind"];
  parentToolCallId?: string;
  providerThreadId?: string;
  turnId?: string;
}

function event(
  threadId: string,
  sequence: number,
  type: ThreadEventType,
  args: EventArgs = {},
): InsertEventInput {
  return {
    threadId,
    sequence,
    type,
    scope: args.turnId === undefined ? threadScope() : turnScope(args.turnId),
    itemId: args.itemId ?? null,
    itemKind: args.itemKind ?? null,
    parentToolCallId: args.parentToolCallId ?? null,
    providerThreadId: args.providerThreadId ?? null,
    ...(args.createdAt === undefined ? {} : { createdAt: args.createdAt }),
    data: JSON.stringify(args.data ?? {}),
  };
}

function request(
  requestId: string,
  overrides: Record<string, unknown> = {},
): object {
  return {
    direction: "outbound",
    requestId,
    source: "tell",
    initiator: "user",
    input: [{ type: "text", text: requestId, mentions: [] }],
    target: { kind: "new-turn" },
    request: { method: "turn/start", params: {} },
    ...overrides,
  };
}

describe("history lookups bounded by existing indexes", () => {
  it("lists turn started and completed rows only for the requested turns", () => {
    const { db, thread } = setup();

    insertEvents(db, noopNotifier, [
      event(thread.id, 1, "turn/started", { turnId: "turn-a" }),
      event(thread.id, 2, "turn/completed", { turnId: "turn-a" }),
      event(thread.id, 3, "turn/started", { turnId: "turn-b" }),
      event(thread.id, 4, "turn/completed", { turnId: "turn-b" }),
      event(thread.id, 5, "turn/started", { turnId: "turn-c" }),
    ]);

    expect(
      listStoredTurnStartedRowsByTurnIdsUpToSequence(db, {
        sequenceCutoff: 4,
        threadId: thread.id,
        turnIds: ["turn-a", "turn-c"],
      }).map((row) => row.sequence),
    ).toEqual([1]);
    expect(
      listStoredTurnCompletedRowsByTurnIds(db, {
        threadId: thread.id,
        turnIds: ["turn-b", "turn-a"],
      }).map((row) => row.sequence),
    ).toEqual([2, 4]);
  });

  it("ignores steering messages when finding the running turn's speed", () => {
    const { db, thread } = setup();

    insertEvents(db, noopNotifier, [
      event(thread.id, 1, "client/turn/requested", {
        data: request("creq_23456789aa", {
          target: { kind: "auto", expectedTurnId: null },
          execution: { serviceTier: "fast" },
        }),
      }),
      event(thread.id, 2, "turn/started", { turnId: "turn-1" }),
      event(thread.id, 3, "client/turn/requested", {
        data: request("creq_23456789ab", {
          target: { kind: "auto", expectedTurnId: "turn-1" },
          execution: { serviceTier: "default" },
        }),
      }),
      event(thread.id, 4, "client/turn/requested", {
        data: request("creq_23456789ac", {
          target: { kind: "steer", expectedTurnId: "turn-1" },
          execution: { serviceTier: "ultrafast" },
        }),
      }),
    ]);

    expect(
      listLatestTurnServiceTiersByThreadIds(db, [thread.id, "missing"]),
    ).toEqual([{ threadId: thread.id, sequence: 1, serviceTier: "fast" }]);
  });

  it("returns the newest turn request across current and legacy request types", () => {
    const { db, thread } = setup();

    insertEvents(db, noopNotifier, [
      event(thread.id, 1, "client/thread/start", {
        data: { input: [] },
      }),
      event(thread.id, 2, "client/turn/requested", {
        data: request("creq_23456789aa"),
      }),
      event(thread.id, 3, "client/turn/start", { data: {} }),
      event(thread.id, 4, "turn/started", { turnId: "turn-1" }),
    ]);
    expect(getLastStoredTurnRequestEvent(db, thread.id)?.sequence).toBe(2);

    insertEvents(db, noopNotifier, [
      event(thread.id, 5, "client/turn/start", { data: { input: [] } }),
    ]);
    expect(getLastStoredTurnRequestEvent(db, thread.id)?.sequence).toBe(5);
  });

  it("includes nested events only for a nested turn whose root request started a turn", () => {
    const { db, thread } = setup();

    insertEvents(db, noopNotifier, [
      event(thread.id, 1, "client/turn/requested", {
        data: request("creq_23456789aa"),
      }),
      event(thread.id, 2, "turn/started", { turnId: "turn-root" }),
      event(thread.id, 3, "turn/input/accepted", {
        data: { clientRequestId: "creq_23456789aa" },
        turnId: "turn-root",
      }),
      event(thread.id, 4, "turn/started", {
        parentToolCallId: "call-1",
        turnId: "turn-root",
      }),
      event(thread.id, 5, "client/turn/requested", {
        data: request("creq_23456789ab", {
          target: { kind: "steer", expectedTurnId: "turn-steered" },
        }),
      }),
      event(thread.id, 6, "turn/started", { turnId: "turn-steered" }),
      event(thread.id, 7, "turn/input/accepted", {
        data: { clientRequestId: "creq_23456789ab" },
        turnId: "turn-steered",
      }),
      event(thread.id, 8, "turn/started", {
        parentToolCallId: "call-2",
        turnId: "turn-steered",
      }),
    ]);

    const includeNestedEvents = (classificationSequenceStart: number) =>
      getStoredConversationOutlineProjectionState(db, {
        classificationSequenceStart,
        sequenceStart: 0,
        summaryCompactionDeltaThreshold: 1_000,
        threadId: thread.id,
      }).includeNestedEvents;

    expect(includeNestedEvents(0)).toBe(true);
    expect(includeNestedEvents(4)).toBe(true);
    expect(includeNestedEvents(5)).toBe(false);
  });

  it("lists only thread-scoped rows inside the timeline window", () => {
    const { db, thread } = setup();

    insertEvents(db, noopNotifier, [
      event(thread.id, 1, "client/turn/requested", {
        data: request("creq_23456789aa"),
      }),
      event(thread.id, 2, "turn/started", { turnId: "turn-1" }),
      event(thread.id, 3, "client/turn/requested", {
        data: request("creq_23456789ab"),
      }),
      event(thread.id, 4, "turn/completed", { turnId: "turn-1" }),
      event(thread.id, 5, "client/turn/requested", {
        data: request("creq_23456789ac"),
      }),
    ]);

    expect(
      listStoredTimelineThreadWindowEventRows(db, {
        beforeSequence: 5,
        maxInlineOutputChars: null,
        sequenceStart: 2,
        threadId: thread.id,
      }).map((row) => row.sequence),
    ).toEqual([3]);
  });
});

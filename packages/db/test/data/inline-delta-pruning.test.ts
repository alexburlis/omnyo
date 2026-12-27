import { describe, expect, it } from "vitest";
import { turnScope } from "@omnyo/domain";
import {
  appendDaemonEventsInTransaction,
  listStoredEventRows,
  type AppendDaemonEventInput,
} from "../../src/data/events.js";
import { createThread } from "../../src/data/threads.js";
import { noopNotifier } from "../../src/notifier.js";
import { createDbTestFixture as setup } from "../helpers/event-fixtures.js";

function appendDaemon(
  db: ReturnType<typeof setup>["db"],
  inputs: readonly AppendDaemonEventInput[],
) {
  return db.transaction((tx) => appendDaemonEventsInTransaction(tx, inputs), {
    behavior: "immediate",
  });
}

describe("inline superseded delta pruning", () => {
  it("prunes intermediate deltas on item/completed while keeping earliest delta and fileChange stdout", () => {
    const { db, project } = setup();

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
    });

    const scope = turnScope("turn-inline");

    appendDaemon(db, [
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        type: "turn/started",
        data: JSON.stringify({ providerThreadId: "prov-1" }),
      },

      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "msg-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/agentMessage/delta",
        data: JSON.stringify({ itemId: "msg-1", delta: "a" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "msg-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/agentMessage/delta",
        data: JSON.stringify({ itemId: "msg-1", delta: "b" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "msg-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/agentMessage/delta",
        data: JSON.stringify({ itemId: "msg-1", delta: "c" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "msg-1",
        itemKind: "agentMessage",
        parentToolCallId: null,
        type: "item/completed",
        data: JSON.stringify({
          item: { id: "msg-1", type: "agentMessage", text: "abc" },
        }),
      },

      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "cmd-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/commandExecution/outputDelta",
        data: JSON.stringify({ itemId: "cmd-1", delta: "1" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "cmd-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/commandExecution/outputDelta",
        data: JSON.stringify({ itemId: "cmd-1", delta: "2" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "cmd-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/commandExecution/outputDelta",
        data: JSON.stringify({ itemId: "cmd-1", delta: "3" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "cmd-1",
        itemKind: "commandExecution",
        parentToolCallId: null,
        type: "item/completed",
        data: JSON.stringify({
          item: {
            id: "cmd-1",
            type: "commandExecution",
            command: "printf 123",
            cwd: "/w",
            status: "completed",
            approvalStatus: null,
            aggregatedOutput: "123",
            exitCode: 0,
          },
        }),
      },

      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "cmd-2",
        itemKind: null,
        parentToolCallId: null,
        type: "item/commandExecution/outputDelta",
        data: JSON.stringify({ itemId: "cmd-2", delta: "x" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "cmd-2",
        itemKind: null,
        parentToolCallId: null,
        type: "item/commandExecution/outputDelta",
        data: JSON.stringify({ itemId: "cmd-2", delta: "y" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "cmd-2",
        itemKind: null,
        parentToolCallId: null,
        type: "item/commandExecution/outputDelta",
        data: JSON.stringify({ itemId: "cmd-2", delta: "z" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "cmd-2",
        itemKind: "commandExecution",
        parentToolCallId: null,
        type: "item/completed",
        data: JSON.stringify({
          item: {
            id: "cmd-2",
            type: "commandExecution",
            command: "printf xyz",
            cwd: "/w",
            status: "completed",
            approvalStatus: null,
            exitCode: 0,
          },
        }),
      },

      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "fc-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/fileChange/outputDelta",
        data: JSON.stringify({ itemId: "fc-1", delta: "p1" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "fc-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/fileChange/outputDelta",
        data: JSON.stringify({ itemId: "fc-1", delta: "p2" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "fc-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/fileChange/outputDelta",
        data: JSON.stringify({ itemId: "fc-1", delta: "p3" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "fc-1",
        itemKind: "fileChange",
        parentToolCallId: null,
        type: "item/completed",
        data: JSON.stringify({
          item: {
            id: "fc-1",
            type: "fileChange",
            status: "completed",
            changes: [],
          },
        }),
      },

      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "r-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/reasoning/textDelta",
        data: JSON.stringify({ itemId: "r-1", delta: "t1" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "r-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/reasoning/textDelta",
        data: JSON.stringify({ itemId: "r-1", delta: "t2" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "r-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/reasoning/textDelta",
        data: JSON.stringify({ itemId: "r-1", delta: "t3" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "r-1",
        itemKind: "reasoning",
        parentToolCallId: null,
        type: "item/completed",
        data: JSON.stringify({
          item: {
            id: "r-1",
            type: "reasoning",
            summary: [],
            content: ["t1t2t3"],
          },
        }),
      },
    ]);

    const rows = listStoredEventRows(db, { threadId: thread.id });

    const count = (type: string, itemId: string) =>
      rows.filter((r) => r.type === type && r.itemId === itemId).length;

    expect(count("item/agentMessage/delta", "msg-1")).toBe(1);
    expect(count("item/commandExecution/outputDelta", "cmd-1")).toBe(1);
    expect(count("item/commandExecution/outputDelta", "cmd-2")).toBe(3);
    expect(count("item/fileChange/outputDelta", "fc-1")).toBe(3);
    expect(count("item/reasoning/textDelta", "r-1")).toBe(1);
  });

  it("does not bump history rewrite_epoch when inline pruning deletes superseded deltas, but still bumps on other deletes", () => {
    const { db, project } = setup();

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
    });

    const scope = turnScope("turn-epoch");

    const readRewriteEpoch = () =>
      db.$client
        .prepare<[string], { epoch: string; rewrite_epoch: string }>(
          "SELECT epoch, rewrite_epoch FROM thread_history_epochs WHERE thread_id = ?",
        )
        .get(thread.id);

    appendDaemon(db, [
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        type: "turn/started",
        data: JSON.stringify({ providerThreadId: "prov-1" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "msg-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/agentMessage/delta",
        data: JSON.stringify({ itemId: "msg-1", delta: "a" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "msg-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/agentMessage/delta",
        data: JSON.stringify({ itemId: "msg-1", delta: "b" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "msg-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/agentMessage/delta",
        data: JSON.stringify({ itemId: "msg-1", delta: "c" }),
      },
    ]);

    const beforeComplete = readRewriteEpoch();
    expect(beforeComplete).toBeDefined();

    appendDaemon(db, [
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "msg-1",
        itemKind: "agentMessage",
        parentToolCallId: null,
        type: "item/completed",
        data: JSON.stringify({
          item: { id: "msg-1", type: "agentMessage", text: "abc" },
        }),
      },
    ]);

    const afterComplete = readRewriteEpoch();
    expect(afterComplete?.rewrite_epoch).toBe(beforeComplete?.rewrite_epoch);

    const remainingMsgDeltas = listStoredEventRows(db, {
      threadId: thread.id,
    }).filter(
      (r) => r.type === "item/agentMessage/delta" && r.itemId === "msg-1",
    );

    expect(remainingMsgDeltas).toHaveLength(1);

    appendDaemon(db, [
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "r-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/reasoning/summaryTextDelta",
        data: JSON.stringify({ itemId: "r-1", delta: "s1" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "r-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/reasoning/summaryTextDelta",
        data: JSON.stringify({ itemId: "r-1", delta: "s2" }),
      },
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "r-1",
        itemKind: null,
        parentToolCallId: null,
        type: "item/reasoning/summaryTextDelta",
        data: JSON.stringify({ itemId: "r-1", delta: "s3" }),
      },
    ]);

    const beforeReasoningComplete = readRewriteEpoch();

    appendDaemon(db, [
      {
        threadId: thread.id,
        environmentId: null,
        providerThreadId: "prov-1",
        scope,
        itemId: "r-1",
        itemKind: "reasoning",
        parentToolCallId: null,
        type: "item/completed",
        data: JSON.stringify({
          item: {
            id: "r-1",
            type: "reasoning",
            summary: ["s1s2s3"],
            content: [],
          },
        }),
      },
    ]);

    expect(readRewriteEpoch()?.rewrite_epoch).toBe(
      beforeReasoningComplete?.rewrite_epoch,
    );

    db.$client
      .prepare(
        "DELETE FROM events WHERE thread_id = ? AND item_id = 'msg-1' AND type = 'item/agentMessage/delta'",
      )
      .run(thread.id);

    expect(readRewriteEpoch()?.rewrite_epoch).not.toBe(
      beforeComplete?.rewrite_epoch,
    );
  });
});

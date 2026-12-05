import { describe, expect, it, vi } from "vitest";
import { threadScope, type PromptInput } from "@omnyo/domain";
import { noopNotifier } from "../../src/notifier.js";
import { insertEvents } from "../../src/data/events.js";
import {
  areQueuedThreadMessageClaimsActive,
  claimNextQueuedThreadMessageGroup,
  claimQueuedThreadMessageGroup,
  clearQueuedThreadMessageWaitingOn,
  deleteClaimedQueuedThreadMessageBatchInTransaction,
  deleteQueuedThreadMessage,
  getQueuedThreadMessage,
  holdQueuedThreadMessageForEdit,
  listIdleThreadsWithQueuedMessages,
  listQueuedThreadMessages,
  releaseQueuedMessageClaim,
  releaseQueuedThreadMessageEditHold,
  releaseStaleQueuedMessageClaims,
  reorderQueuedThreadMessage,
  requeueClaimedQueuedThreadMessages,
  setQueuedThreadMessageGroupBoundary,
  restoreDeletedQueuedThreadMessage,
  supersedeQueuedRetriesInTransaction,
  updateQueuedThreadMessage,
} from "../../src/data/queued-thread-messages.js";
import { createThread } from "../../src/data/threads.js";
import {
  createDbTestFixture as setup,
  queueTestMessage,
  textPrompt as textInput,
} from "../helpers/event-fixtures.js";

const defaultInput = textInput("hello");

const altInput = textInput("world");

function q(
  db: ReturnType<typeof setup>["db"],
  threadId: string,
  overrides: Partial<Parameters<typeof queueTestMessage>[2]> = {},
) {
  return queueTestMessage(db, threadId, { waitingOn: null, ...overrides });
}

function queueTurnEndMessage(
  db: ReturnType<typeof setup>["db"],
  threadId: string,
  content: PromptInput[],
  wait: {
    sendAt: number | null;
    waitingOn: { kind: "thread-busy" | "time" };
  } = {
    sendAt: null,
    waitingOn: { kind: "thread-busy" },
  },
) {
  return queueTestMessage(db, threadId, { content, ...wait });
}

describe("queued thread messages", () => {
  it.each([false, true])(
    "overtaken retry preserves unsent input or drops accepted chain input (%s)",
    (accepted) => {
      const { db, thread } = setup();

      try {
        insertEvents(db, noopNotifier, [
          {
            threadId: thread.id,
            sequence: 1,
            type: "client/turn/requested",
            scope: threadScope(),
            itemId: null,
            itemKind: null,
            parentToolCallId: null,
            data: JSON.stringify({ requestId: "creq_aaaaaaaaaa" }),
          },
          {
            threadId: thread.id,
            sequence: 2,
            type: "client/turn/requested",
            scope: threadScope(),
            itemId: null,
            itemKind: null,
            parentToolCallId: null,
            data: JSON.stringify({
              requestId: "creq_bbbbbbbbbb",
              retryOfRequestId: "creq_aaaaaaaaaa",
            }),
          },
          ...(accepted
            ? [
                {
                  threadId: thread.id,
                  sequence: 3,
                  type: "turn/input/accepted" as const,
                  scope: threadScope(),
                  itemId: null,
                  itemKind: null,
                  parentToolCallId: null,
                  data: JSON.stringify({ clientRequestId: "creq_bbbbbbbbbb" }),
                },
              ]
            : []),
        ]);

        const row = q(db, thread.id, {
          waitingOn: { kind: "time" },
          sendAt: Date.now() + 60_000,
          payload: {
            kind: "retry",
            retryOfTurnRequestId: "creq_aaaaaaaaaa",
            attempt: 3,
            reason: "Rate limited",
          },
        });

        expect(
          db.transaction((tx) =>
            supersedeQueuedRetriesInTransaction(tx, {
              threadId: thread.id,
              retryOfTurnRequestId: null,
            }),
          ),
        ).toBe(1);
        const remaining = getQueuedThreadMessage(db, row.id);

        if (accepted) expect(remaining).toBeNull();
        else {
          expect(remaining?.content).toBe(row.content);
          expect(remaining?.waitingOn).toBe(
            JSON.stringify({ kind: "superseded" }),
          );
          expect(remaining?.sendAt).toBeNull();
        }
      } finally {
        db.$client.close();
      }
    },
  );

  it("does not supersede a claimed retry, its own chain, or continuation recovery", () => {
    const { db, thread } = setup();

    try {
      const own = q(db, thread.id, {
        waitingOn: { kind: "time" },
        sendAt: Date.now() + 60_000,
        payload: {
          kind: "retry",
          retryOfTurnRequestId: "creq_aaaaaaaaaa",
          attempt: 2,
          reason: "Rate limited",
        },
      });

      const claimed = q(db, thread.id, {
        content: altInput,
        payload: {
          kind: "retry",
          retryOfTurnRequestId: "creq_bbbbbbbbbb",
          attempt: 2,
          reason: "Rate limited",
        },
      });

      expect(
        claimQueuedThreadMessageGroup(db, noopNotifier, claimed.id, {
          kind: "explicit-send",
        }),
      ).toHaveLength(1);

      const continuation = q(db, thread.id, {
        content: altInput,
        waitingOn: { kind: "thread-busy" },
        payload: { kind: "continuation" },
      });

      expect(
        db.transaction((tx) =>
          supersedeQueuedRetriesInTransaction(tx, {
            threadId: thread.id,
            retryOfTurnRequestId: "creq_aaaaaaaaaa",
          }),
        ),
      ).toBe(0);
      expect(getQueuedThreadMessage(db, own.id)?.sendAt).toBe(own.sendAt);
      expect(getQueuedThreadMessage(db, claimed.id)?.claimToken).not.toBeNull();
      expect(getQueuedThreadMessage(db, continuation.id)?.waitingOn).toBe(
        continuation.waitingOn,
      );
    } finally {
      db.$client.close();
    }
  });
  it("lists an idle thread waiting for its turn to start", () => {
    const { db, project } = setup();

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
      status: "idle",
    });

    q(db, thread.id, { waitingOn: { kind: "turn-starting" } });

    expect(
      listIdleThreadsWithQueuedMessages(db).map((row) => row.threadId),
    ).toContain(thread.id);
  });

  it("updates queued message content without changing its identity or position", () => {
    const { db, thread } = setup();

    const first = q(db, thread.id);

    const second = q(db, thread.id, { content: altInput });

    setQueuedThreadMessageGroupBoundary({
      db,
      expectedGroupedPrefixQueuedMessageIds: [first.id, second.id],
      groupBoundaryQueuedMessageId: second.id,
      notifier: noopNotifier,
      threadId: thread.id,
    });
    const before = getQueuedThreadMessage(db, first.id);

    const result = updateQueuedThreadMessage(db, noopNotifier, {
      execution: null,
      content: textInput("edited in place"),
      expectedUpdatedAt: before?.updatedAt ?? -1,
      id: first.id,
      threadId: thread.id,
    });

    expect(result.kind).toBe("updated");
    expect(
      listQueuedThreadMessages(db, thread.id).map((row) => row.id),
    ).toEqual([first.id, second.id]);
    expect(getQueuedThreadMessage(db, first.id)).toMatchObject({
      content: JSON.stringify(textInput("edited in place")),
      createdAt: before?.createdAt,
      groupWithNext: true,
      id: first.id,
      model: before?.model,
      permissionMode: before?.permissionMode,
      reasoningLevel: before?.reasoningLevel,
      serviceTier: before?.serviceTier,
      sortKey: before?.sortKey,
    });
  });

  it("saves an edited model, reasoning, tier and permission with the content", () => {
    const { db, thread } = setup();

    const queuedMessage = q(db, thread.id);

    const result = updateQueuedThreadMessage(db, noopNotifier, {
      execution: {
        model: "gpt-5-mini",
        permissionMode: "accept-edits",
        reasoningLevel: "high",
        serviceTier: "fast",
      },
      content: textInput("edited with a new model"),
      expectedUpdatedAt: queuedMessage.updatedAt,
      id: queuedMessage.id,
      threadId: thread.id,
    });

    expect(result.kind).toBe("updated");
    expect(getQueuedThreadMessage(db, queuedMessage.id)).toMatchObject({
      content: JSON.stringify(textInput("edited with a new model")),
      model: "gpt-5-mini",
      permissionMode: "accept-edits",
      reasoningLevel: "high",
      serviceTier: "fast",
    });
  });

  it("rejects a second update based on the same queued message version", () => {
    const { db, thread } = setup();

    const queuedMessage = q(db, thread.id);

    expect(
      updateQueuedThreadMessage(db, noopNotifier, {
        execution: null,
        content: textInput("first edit"),
        expectedUpdatedAt: queuedMessage.updatedAt,
        id: queuedMessage.id,
        threadId: thread.id,
      }).kind,
    ).toBe("updated");
    expect(
      updateQueuedThreadMessage(db, noopNotifier, {
        execution: null,
        content: textInput("stale edit"),
        expectedUpdatedAt: queuedMessage.updatedAt,
        id: queuedMessage.id,
        threadId: thread.id,
      }),
    ).toEqual({ kind: "stale" });
    expect(getQueuedThreadMessage(db, queuedMessage.id)?.content).toBe(
      JSON.stringify(textInput("first edit")),
    );
  });

  it("advances updatedAt when an update occurs within the same millisecond", () => {
    const fixedNow = Date.now();
    const dateNow = vi.spyOn(Date, "now").mockReturnValue(fixedNow);

    try {
      const { db, thread } = setup();

      const queuedMessage = q(db, thread.id);

      const result = updateQueuedThreadMessage(db, noopNotifier, {
        execution: null,
        content: altInput,
        expectedUpdatedAt: queuedMessage.updatedAt,
        id: queuedMessage.id,
        threadId: thread.id,
      });

      expect(result).toMatchObject({
        kind: "updated",
        queuedMessage: { updatedAt: fixedNow + 1 },
      });
    } finally {
      dateNow.mockRestore();
    }
  });

  it("does not update a queued message that is already claimed for sending", () => {
    const { db, thread } = setup();

    const queuedMessage = q(db, thread.id);

    claimQueuedThreadMessageGroup(db, noopNotifier, queuedMessage.id, {
      kind: "explicit-send",
    });

    expect(
      updateQueuedThreadMessage(db, noopNotifier, {
        execution: null,
        content: altInput,
        expectedUpdatedAt: queuedMessage.updatedAt,
        id: queuedMessage.id,
        threadId: thread.id,
      }),
    ).toEqual({ kind: "claimed" });
    expect(getQueuedThreadMessage(db, queuedMessage.id)?.content).toBe(
      JSON.stringify(defaultInput),
    );
  });

  it("deletes a queued message", () => {
    const { db, thread } = setup();

    const queuedMessage = q(db, thread.id);

    expect(
      deleteQueuedThreadMessage(db, noopNotifier, queuedMessage.id)?.row.id,
    ).toBe(queuedMessage.id);
    expect(listQueuedThreadMessages(db, thread.id)).toHaveLength(0);
    expect(
      deleteQueuedThreadMessage(db, noopNotifier, queuedMessage.id),
    ).toBeNull();
  });

  it("restores a deleted scheduled message in place with its schedule", () => {
    const { db, thread } = setup();
    const sendAt = Date.now() + 60_000;
    const first = queueTurnEndMessage(db, thread.id, defaultInput);

    const scheduled = queueTurnEndMessage(db, thread.id, altInput, {
      sendAt,
      waitingOn: { kind: "time" },
    });

    const last = queueTurnEndMessage(db, thread.id, textInput("last"));
    const deleted = deleteQueuedThreadMessage(db, noopNotifier, scheduled.id);

    if (deleted === null) throw new Error("expected a deletion");

    const restored = restoreDeletedQueuedThreadMessage(
      db,
      noopNotifier,
      deleted,
    );

    expect(restored.kind).toBe("restored");
    expect(
      listQueuedThreadMessages(db, thread.id).map((row) => row.id),
    ).toEqual([first.id, scheduled.id, last.id]);
    expect(getQueuedThreadMessage(db, scheduled.id)).toMatchObject({
      content: JSON.stringify(altInput),
      sendAt,
      waitingOn: JSON.stringify({ kind: "time" }),
      createdAt: scheduled.createdAt,
    });
    expect(
      restoreDeletedQueuedThreadMessage(db, noopNotifier, deleted),
    ).toEqual({ kind: "exists" });
  });

  it("claims a queued message and hides it from the queue until the claim is released", () => {
    const { db, thread } = setup();

    const queuedMessage = q(db, thread.id);

    const claimedQueuedMessage = claimQueuedThreadMessageGroup(
      db,
      noopNotifier,
      queuedMessage.id,
      { kind: "explicit-send" },
    )?.[0];

    expect(claimedQueuedMessage?.id).toBe(queuedMessage.id);
    expect(claimedQueuedMessage?.claimToken).toMatch(/^qclaim_/);
    expect(listQueuedThreadMessages(db, thread.id)).toHaveLength(0);

    if (!claimedQueuedMessage) {
      throw new Error("Expected queued message claim");
    }

    expect(
      releaseQueuedMessageClaim(db, noopNotifier, {
        id: queuedMessage.id,
        claimToken: claimedQueuedMessage.claimToken,
      }),
    ).toBe(true);
    expect(listQueuedThreadMessages(db, thread.id)).toHaveLength(1);
  });

  it("does not release or consume a queued message claimed by another owner", () => {
    const { db, thread } = setup();

    const queuedMessage = q(db, thread.id);

    const firstClaim = claimQueuedThreadMessageGroup(
      db,
      noopNotifier,
      queuedMessage.id,
      { kind: "explicit-send" },
    )?.[0];

    if (!firstClaim) {
      throw new Error("Expected first queued message claim");
    }

    expect(
      releaseQueuedMessageClaim(db, noopNotifier, {
        id: queuedMessage.id,
        claimToken: "qclaim_staleowner",
      }),
    ).toBe(false);
    expect(getQueuedThreadMessage(db, queuedMessage.id)?.claimToken).toBe(
      firstClaim.claimToken,
    );
    expect(
      db.transaction((tx) =>
        deleteClaimedQueuedThreadMessageBatchInTransaction(tx, {
          queuedMessages: [
            { id: queuedMessage.id, claimToken: "qclaim_staleowner" },
          ],
        }),
      ),
    ).toBe(false);

    expect(
      releaseQueuedMessageClaim(db, noopNotifier, {
        id: queuedMessage.id,
        claimToken: firstClaim.claimToken,
      }),
    ).toBe(true);

    const secondClaim = claimQueuedThreadMessageGroup(
      db,
      noopNotifier,
      queuedMessage.id,
      { kind: "explicit-send" },
    )?.[0];

    if (!secondClaim) {
      throw new Error("Expected second queued message claim");
    }

    expect(secondClaim.claimToken).not.toBe(firstClaim.claimToken);
    expect(
      db.transaction((tx) =>
        deleteClaimedQueuedThreadMessageBatchInTransaction(tx, {
          queuedMessages: [
            { id: queuedMessage.id, claimToken: firstClaim.claimToken },
          ],
        }),
      ),
    ).toBe(false);
    expect(getQueuedThreadMessage(db, queuedMessage.id)?.claimToken).toBe(
      secondClaim.claimToken,
    );
    expect(
      db.transaction((tx) =>
        deleteClaimedQueuedThreadMessageBatchInTransaction(tx, {
          queuedMessages: [
            { id: queuedMessage.id, claimToken: secondClaim.claimToken },
          ],
        }),
      ),
    ).toBe(true);
    expect(getQueuedThreadMessage(db, queuedMessage.id)).toBeNull();
  });

  it("releases stale queued message claims", () => {
    const { db, thread } = setup();
    const nowSpy = vi.spyOn(Date, "now");

    try {
      nowSpy.mockReturnValue(1_000);

      const queuedMessage = q(db, thread.id);

      const claimedQueuedMessage = claimQueuedThreadMessageGroup(
        db,
        noopNotifier,
        queuedMessage.id,
        { kind: "explicit-send" },
      )?.[0];

      expect(claimedQueuedMessage?.claimedAt).toBe(1_000);
      expect(claimedQueuedMessage?.claimToken).toMatch(/^qclaim_/);
      expect(listQueuedThreadMessages(db, thread.id)).toHaveLength(0);

      nowSpy.mockReturnValue(10_000);
      expect(
        releaseStaleQueuedMessageClaims(db, noopNotifier, {
          claimedBefore: 5_000,
          protectedClaimTokens: [],
        }),
      ).toBe(1);
      expect(
        listQueuedThreadMessages(db, thread.id).map((row) => row.id),
      ).toEqual([queuedMessage.id]);
      expect(
        getQueuedThreadMessage(db, queuedMessage.id)?.claimToken,
      ).toBeNull();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("does not release stale queued message claims protected by a live owner", () => {
    const { db, thread } = setup();
    const nowSpy = vi.spyOn(Date, "now");

    try {
      nowSpy.mockReturnValue(1_000);

      const protectedQueuedMessage = q(db, thread.id);

      const releasableQueuedMessage = q(db, thread.id, { content: altInput });

      const protectedClaim = claimQueuedThreadMessageGroup(
        db,
        noopNotifier,
        protectedQueuedMessage.id,
        { kind: "explicit-send" },
      )?.[0];

      const releasableClaim = claimQueuedThreadMessageGroup(
        db,
        noopNotifier,
        releasableQueuedMessage.id,
        { kind: "explicit-send" },
      )?.[0];

      if (!protectedClaim || !releasableClaim) {
        throw new Error("Expected queued message claims");
      }

      nowSpy.mockReturnValue(10_000);
      expect(
        releaseStaleQueuedMessageClaims(db, noopNotifier, {
          claimedBefore: 5_000,
          protectedClaimTokens: [protectedClaim.claimToken],
        }),
      ).toBe(1);

      expect(
        getQueuedThreadMessage(db, protectedQueuedMessage.id)?.claimToken,
      ).toBe(protectedClaim.claimToken);
      expect(
        getQueuedThreadMessage(db, releasableQueuedMessage.id)?.claimToken,
      ).toBeNull();
      expect(
        listQueuedThreadMessages(db, thread.id).map((row) => row.id),
      ).toEqual([releasableQueuedMessage.id]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("claims the oldest queued message first", () => {
    const { db, thread } = setup();
    const nowSpy = vi.spyOn(Date, "now");

    try {
      nowSpy.mockReturnValueOnce(1_000);

      const firstQueuedMessage = q(db, thread.id, {
        waitingOn: { kind: "turn-starting" },
      });

      nowSpy.mockReturnValueOnce(2_000);

      const secondQueuedMessage = q(db, thread.id, {
        content: altInput,
        reasoningLevel: "high",
      });

      const claimedQueuedMessage = claimNextQueuedThreadMessageGroup(
        db,
        noopNotifier,
        thread.id,
        () => true,
      )?.[0];

      expect(claimedQueuedMessage?.id).toBe(firstQueuedMessage.id);
      expect(
        listQueuedThreadMessages(db, thread.id).map(
          (queuedMessage) => queuedMessage.id,
        ),
      ).toEqual([secondQueuedMessage.id]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("persists the contiguous lead group boundary", () => {
    const { db, thread } = setup();

    const firstQueuedMessage = q(db, thread.id);

    const secondQueuedMessage = q(db, thread.id, { content: altInput });

    const thirdQueuedMessage = q(db, thread.id, {
      content: textInput("third"),
    });

    const result = setQueuedThreadMessageGroupBoundary({
      db,
      notifier: noopNotifier,
      threadId: thread.id,
      expectedGroupedPrefixQueuedMessageIds: [
        firstQueuedMessage.id,
        secondQueuedMessage.id,
      ],
      groupBoundaryQueuedMessageId: secondQueuedMessage.id,
    });

    expect(result.kind).toBe("updated");
    expect(
      listQueuedThreadMessages(db, thread.id).map((queuedMessage) => ({
        id: queuedMessage.id,
        groupWithNext: queuedMessage.groupWithNext,
      })),
    ).toEqual([
      { id: firstQueuedMessage.id, groupWithNext: true },
      { id: secondQueuedMessage.id, groupWithNext: false },
      { id: thirdQueuedMessage.id, groupWithNext: false },
    ]);
  });

  it("rejects a group boundary when the expected prefix is stale", () => {
    const { db, thread } = setup();

    const firstQueuedMessage = q(db, thread.id);

    const secondQueuedMessage = q(db, thread.id, { content: altInput });

    const thirdQueuedMessage = q(db, thread.id, {
      content: textInput("third"),
    });

    expect(
      reorderQueuedThreadMessage({
        db,
        notifier: noopNotifier,
        threadId: thread.id,
        queuedMessageId: thirdQueuedMessage.id,
        previousQueuedMessageId: firstQueuedMessage.id,
        nextQueuedMessageId: secondQueuedMessage.id,
      }).kind,
    ).toBe("reordered");

    const result = setQueuedThreadMessageGroupBoundary({
      db,
      notifier: noopNotifier,
      threadId: thread.id,
      expectedGroupedPrefixQueuedMessageIds: [
        firstQueuedMessage.id,
        secondQueuedMessage.id,
      ],
      groupBoundaryQueuedMessageId: secondQueuedMessage.id,
    });

    expect(result.kind).toBe("stale_neighbor");
    expect(
      listQueuedThreadMessages(db, thread.id).map((queuedMessage) => ({
        id: queuedMessage.id,
        groupWithNext: queuedMessage.groupWithNext,
      })),
    ).toEqual([
      { id: firstQueuedMessage.id, groupWithNext: false },
      { id: thirdQueuedMessage.id, groupWithNext: false },
      { id: secondQueuedMessage.id, groupWithNext: false },
    ]);
  });

  it("claims the contiguous lead group together", () => {
    const { db, thread } = setup();

    const firstQueuedMessage = q(db, thread.id);

    const secondQueuedMessage = q(db, thread.id, { content: altInput });

    const thirdQueuedMessage = q(db, thread.id, {
      content: textInput("third"),
    });

    setQueuedThreadMessageGroupBoundary({
      db,
      notifier: noopNotifier,
      threadId: thread.id,
      expectedGroupedPrefixQueuedMessageIds: [
        firstQueuedMessage.id,
        secondQueuedMessage.id,
      ],
      groupBoundaryQueuedMessageId: secondQueuedMessage.id,
    });

    const claimedQueuedMessages = claimNextQueuedThreadMessageGroup(
      db,
      noopNotifier,
      thread.id,
      () => true,
    );

    expect(
      claimedQueuedMessages?.map((queuedMessage) => queuedMessage.id),
    ).toEqual([firstQueuedMessage.id, secondQueuedMessage.id]);
    expect(
      listQueuedThreadMessages(db, thread.id).map(
        (queuedMessage) => queuedMessage.id,
      ),
    ).toEqual([thirdQueuedMessage.id]);
  });

  it("keeps script messages behind a manual-stop pause and apart from other sources", () => {
    const { db, project } = setup();

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
      status: "idle",
    });

    const first = q(db, thread.id, {
      waitingOn: { kind: "thread-busy" },
      systemNotice: {
        kind: "external-message",
        subject: {
          kind: "message-source",
          source: { kind: "script", label: "Runner" },
        },
      },
    });

    const second = queueTurnEndMessage(db, thread.id, altInput);
    expect(
      setQueuedThreadMessageGroupBoundary({
        db,
        notifier: noopNotifier,
        threadId: thread.id,
        expectedGroupedPrefixQueuedMessageIds: [first.id, second.id],
        groupBoundaryQueuedMessageId: second.id,
      }).kind,
    ).toBe("invalid_sender");
    insertEvents(db, noopNotifier, [
      {
        threadId: thread.id,
        sequence: 1,
        type: "system/thread/interrupted",
        scope: threadScope(),
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({ reason: "manual-stop" }),
      },
    ]);
    expect(
      listIdleThreadsWithQueuedMessages(db).map((row) => row.threadId),
    ).not.toContain(thread.id);
    expect(
      claimQueuedThreadMessageGroup(db, noopNotifier, first.id, {
        kind: "automatic",
        isGroupEligible: () => true,
        retryingFailure: false,
      }),
    ).toBeNull();
  });

  it.each(["inline", "continuation"] as const)(
    "pauses ordinary turn-end rows without pausing %s system notices",
    (noticePayloadKind) => {
      const { db, project } = setup();

      const thread = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        status: "idle",
      });

      const ordinary = q(db, thread.id, { waitingOn: { kind: "thread-busy" } });

      const notice = q(db, thread.id, {
        content: altInput,
        waitingOn: { kind: "thread-busy" },
        payload: { kind: noticePayloadKind },
        systemNotice: {
          kind: "child-completed",
          subject: {
            kind: "thread",
            threadId: "thr_child",
            threadName: "Child",
          },
        },
      });

      insertEvents(db, noopNotifier, [
        {
          threadId: thread.id,
          sequence: 1,
          type: "system/thread/interrupted",
          scope: threadScope(),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: JSON.stringify({ reason: "manual-stop" }),
        },
      ]);

      expect(
        listIdleThreadsWithQueuedMessages(db).map((row) => row.threadId),
      ).toContain(thread.id);
      expect(
        claimQueuedThreadMessageGroup(db, noopNotifier, ordinary.id, {
          kind: "automatic",
          isGroupEligible: () => true,
          retryingFailure: false,
        }),
      ).toBeNull();
      expect(
        claimNextQueuedThreadMessageGroup(
          db,
          noopNotifier,
          thread.id,
          () => true,
        )?.map((row) => row.id),
      ).toEqual([notice.id]);
      expect(
        listQueuedThreadMessages(db, thread.id).map((row) => row.id),
      ).toEqual([ordinary.id]);
    },
  );

  it("lets a row the user asked for during the stop out of the manual-stop pause", () => {
    const { db, project } = setup();

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
      status: "idle",
    });

    const heldBack = q(db, thread.id, { waitingOn: { kind: "thread-busy" } });

    const askedForDuringStop = q(db, thread.id, {
      content: altInput,
      waitingOn: { kind: "stopping" },
    });

    insertEvents(db, noopNotifier, [
      {
        threadId: thread.id,
        sequence: 1,
        type: "system/thread/interrupted",
        scope: threadScope(),
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({ reason: "manual-stop" }),
      },
    ]);

    expect(
      listIdleThreadsWithQueuedMessages(db).map((row) => row.threadId),
    ).toContain(thread.id);
    expect(
      claimQueuedThreadMessageGroup(db, noopNotifier, heldBack.id, {
        kind: "automatic",
        isGroupEligible: () => true,
        retryingFailure: false,
      }),
    ).toBeNull();
    expect(
      claimNextQueuedThreadMessageGroup(
        db,
        noopNotifier,
        thread.id,
        () => true,
      )?.map((row) => row.id),
    ).toEqual([askedForDuringStop.id]);
    expect(
      listQueuedThreadMessages(db, thread.id).map((row) => row.id),
    ).toEqual([heldBack.id]);
  });

  it("keeps a paused thread off the idle drain when every row is an ordinary turn-end wait", () => {
    const { db, project } = setup();

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
      status: "idle",
    });

    q(db, thread.id, { waitingOn: { kind: "thread-busy" } });
    insertEvents(db, noopNotifier, [
      {
        threadId: thread.id,
        sequence: 1,
        type: "system/thread/interrupted",
        scope: threadScope(),
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({ reason: "manual-stop" }),
      },
    ]);

    expect(
      listIdleThreadsWithQueuedMessages(db).map((row) => row.threadId),
    ).not.toContain(thread.id);
  });

  it("does not split a requeued group: the tail waits with its blocked lead", () => {
    const { db, thread } = setup();

    const lead = q(db, thread.id);

    const tail = q(db, thread.id, { content: altInput });

    setQueuedThreadMessageGroupBoundary({
      db,
      notifier: noopNotifier,
      threadId: thread.id,
      expectedGroupedPrefixQueuedMessageIds: [lead.id, tail.id],
      groupBoundaryQueuedMessageId: tail.id,
    });

    const claimed = claimNextQueuedThreadMessageGroup(
      db,
      noopNotifier,
      thread.id,
      () => true,
    );

    expect(claimed?.map((queuedMessage) => queuedMessage.id)).toEqual([
      lead.id,
      tail.id,
    ]);
    requeueClaimedQueuedThreadMessages(db, noopNotifier, {
      claims: claimed!.map(({ id, claimToken }) => ({ id, claimToken })),
      threadId: thread.id,
      waitingOn: { kind: "plugin", pluginId: "limits", reason: "At capacity" },
      sendAt: null,
    });

    expect(
      claimNextQueuedThreadMessageGroup(
        db,
        noopNotifier,
        thread.id,
        () => true,
      ),
    ).toBeNull();

    const independent = q(db, thread.id, { content: textInput("independent") });

    expect(
      claimNextQueuedThreadMessageGroup(
        db,
        noopNotifier,
        thread.id,
        () => true,
      )?.map((queuedMessage) => queuedMessage.id),
    ).toEqual([independent.id]);
  });

  it("claiming a cleared lead takes its still-grouped tail with it", () => {
    const { db, thread } = setup();

    const lead = q(db, thread.id);

    const tail = q(db, thread.id, { content: altInput });

    setQueuedThreadMessageGroupBoundary({
      db,
      notifier: noopNotifier,
      threadId: thread.id,
      expectedGroupedPrefixQueuedMessageIds: [lead.id, tail.id],
      groupBoundaryQueuedMessageId: tail.id,
    });

    const claimed = claimNextQueuedThreadMessageGroup(
      db,
      noopNotifier,
      thread.id,
      () => true,
    );

    requeueClaimedQueuedThreadMessages(db, noopNotifier, {
      claims: claimed!.map(({ id, claimToken }) => ({ id, claimToken })),
      threadId: thread.id,
      waitingOn: { kind: "plugin", pluginId: "limits", reason: "At capacity" },
      sendAt: null,
    });
    clearQueuedThreadMessageWaitingOn(db, noopNotifier, {
      id: lead.id,
      threadId: thread.id,
    });

    expect(
      claimQueuedThreadMessageGroup(db, noopNotifier, lead.id, {
        kind: "explicit-send",
      })?.map((queuedMessage) => queuedMessage.id),
    ).toEqual([lead.id, tail.id]);
  });

  it("claims only the selected message when sending outside the lead group", () => {
    const { db, thread } = setup();

    const firstQueuedMessage = q(db, thread.id);

    const secondQueuedMessage = q(db, thread.id, { content: altInput });

    const thirdQueuedMessage = q(db, thread.id, {
      content: textInput("third"),
    });

    setQueuedThreadMessageGroupBoundary({
      db,
      notifier: noopNotifier,
      threadId: thread.id,
      expectedGroupedPrefixQueuedMessageIds: [
        firstQueuedMessage.id,
        secondQueuedMessage.id,
      ],
      groupBoundaryQueuedMessageId: secondQueuedMessage.id,
    });

    const claimedQueuedMessages = claimQueuedThreadMessageGroup(
      db,
      noopNotifier,
      thirdQueuedMessage.id,
      { kind: "explicit-send" },
    );

    expect(
      claimedQueuedMessages?.map((queuedMessage) => queuedMessage.id),
    ).toEqual([thirdQueuedMessage.id]);
    expect(
      listQueuedThreadMessages(db, thread.id).map(
        (queuedMessage) => queuedMessage.id,
      ),
    ).toEqual([firstQueuedMessage.id, secondQueuedMessage.id]);
  });

  it("clears the previous group edge when deleting a grouped follower", () => {
    const { db, thread } = setup();

    const firstQueuedMessage = q(db, thread.id);

    const secondQueuedMessage = q(db, thread.id, { content: altInput });

    const thirdQueuedMessage = q(db, thread.id, {
      content: textInput("third"),
    });

    setQueuedThreadMessageGroupBoundary({
      db,
      notifier: noopNotifier,
      threadId: thread.id,
      expectedGroupedPrefixQueuedMessageIds: [
        firstQueuedMessage.id,
        secondQueuedMessage.id,
      ],
      groupBoundaryQueuedMessageId: secondQueuedMessage.id,
    });

    const deleted = deleteQueuedThreadMessage(
      db,
      noopNotifier,
      secondQueuedMessage.id,
    );

    expect(deleted?.previousGroupedQueuedMessageId).toBe(firstQueuedMessage.id);

    expect(
      listQueuedThreadMessages(db, thread.id).map((queuedMessage) => ({
        id: queuedMessage.id,
        groupWithNext: queuedMessage.groupWithNext,
      })),
    ).toEqual([
      { id: firstQueuedMessage.id, groupWithNext: false },
      { id: thirdQueuedMessage.id, groupWithNext: false },
    ]);
    expect(
      claimNextQueuedThreadMessageGroup(
        db,
        noopNotifier,
        thread.id,
        () => true,
      )?.map((queuedMessage) => queuedMessage.id),
    ).toEqual([firstQueuedMessage.id]);
  });

  it("restores a deleted grouped message into its group", () => {
    const { db, thread } = setup();
    const first = queueTurnEndMessage(db, thread.id, defaultInput);
    const second = queueTurnEndMessage(db, thread.id, altInput);
    const third = queueTurnEndMessage(db, thread.id, textInput("third"));
    const fourth = queueTurnEndMessage(db, thread.id, textInput("fourth"));

    setQueuedThreadMessageGroupBoundary({
      db,
      notifier: noopNotifier,
      threadId: thread.id,
      expectedGroupedPrefixQueuedMessageIds: [first.id, second.id, third.id],
      groupBoundaryQueuedMessageId: third.id,
    });

    const deleted = deleteQueuedThreadMessage(db, noopNotifier, second.id);

    if (deleted === null) throw new Error("expected a deletion");
    restoreDeletedQueuedThreadMessage(db, noopNotifier, deleted);

    expect(
      listQueuedThreadMessages(db, thread.id).map((row) => ({
        id: row.id,
        groupWithNext: row.groupWithNext,
      })),
    ).toEqual([
      { id: first.id, groupWithNext: true },
      { id: second.id, groupWithNext: true },
      { id: third.id, groupWithNext: false },
      { id: fourth.id, groupWithNext: false },
    ]);
  });

  it("clears the previous group edge when claiming a grouped follower", () => {
    const { db, thread } = setup();

    const firstQueuedMessage = q(db, thread.id);

    const secondQueuedMessage = q(db, thread.id, {
      content: altInput,
      reasoningLevel: "high",
    });

    const thirdQueuedMessage = q(db, thread.id, {
      content: textInput("third"),
    });

    setQueuedThreadMessageGroupBoundary({
      db,
      notifier: noopNotifier,
      threadId: thread.id,
      expectedGroupedPrefixQueuedMessageIds: [
        firstQueuedMessage.id,
        secondQueuedMessage.id,
      ],
      groupBoundaryQueuedMessageId: secondQueuedMessage.id,
    });

    expect(
      claimQueuedThreadMessageGroup(db, noopNotifier, secondQueuedMessage.id, {
        kind: "explicit-send",
      })?.map((queuedMessage) => queuedMessage.id),
    ).toEqual([secondQueuedMessage.id]);

    expect(
      listQueuedThreadMessages(db, thread.id).map((queuedMessage) => ({
        id: queuedMessage.id,
        groupWithNext: queuedMessage.groupWithNext,
      })),
    ).toEqual([
      { id: firstQueuedMessage.id, groupWithNext: false },
      { id: thirdQueuedMessage.id, groupWithNext: false },
    ]);
  });

  it("clears the claimed follower group edge when releasing a failed direct send", () => {
    const { db, thread } = setup();

    const firstQueuedMessage = q(db, thread.id);

    const secondQueuedMessage = q(db, thread.id, { content: altInput });

    const thirdQueuedMessage = q(db, thread.id, {
      content: textInput("third"),
    });

    setQueuedThreadMessageGroupBoundary({
      db,
      notifier: noopNotifier,
      threadId: thread.id,
      expectedGroupedPrefixQueuedMessageIds: [
        firstQueuedMessage.id,
        secondQueuedMessage.id,
        thirdQueuedMessage.id,
      ],
      groupBoundaryQueuedMessageId: thirdQueuedMessage.id,
    });

    const claimed = claimQueuedThreadMessageGroup(
      db,
      noopNotifier,
      secondQueuedMessage.id,
      { kind: "explicit-send" },
    );

    expect(claimed?.map((queuedMessage) => queuedMessage.id)).toEqual([
      secondQueuedMessage.id,
    ]);
    expect(claimed?.[0]).toBeDefined();

    if (!claimed?.[0]) return;

    releaseQueuedMessageClaim(db, noopNotifier, {
      id: claimed[0].id,
      claimToken: claimed[0].claimToken,
    });

    expect(
      listQueuedThreadMessages(db, thread.id).map((queuedMessage) => ({
        id: queuedMessage.id,
        groupWithNext: queuedMessage.groupWithNext,
      })),
    ).toEqual([
      { id: firstQueuedMessage.id, groupWithNext: false },
      { id: secondQueuedMessage.id, groupWithNext: false },
      { id: thirdQueuedMessage.id, groupWithNext: false },
    ]);
  });

  it("rejects grouped prefixes that mix sender attribution", () => {
    const { db, thread } = setup();

    const firstQueuedMessage = q(db, thread.id);

    const secondQueuedMessage = q(db, thread.id, {
      content: altInput,
      senderThreadId: "thr_sender",
      reasoningLevel: "high",
    });

    const result = setQueuedThreadMessageGroupBoundary({
      db,
      notifier: noopNotifier,
      threadId: thread.id,
      expectedGroupedPrefixQueuedMessageIds: [
        firstQueuedMessage.id,
        secondQueuedMessage.id,
      ],
      groupBoundaryQueuedMessageId: secondQueuedMessage.id,
    });

    expect(result.kind).toBe("invalid_sender");
    expect(
      listQueuedThreadMessages(db, thread.id).map((queuedMessage) => ({
        id: queuedMessage.id,
        groupWithNext: queuedMessage.groupWithNext,
      })),
    ).toEqual([
      { id: firstQueuedMessage.id, groupWithNext: false },
      { id: secondQueuedMessage.id, groupWithNext: false },
    ]);
  });

  it("rejects grouped prefixes that mix execution options", () => {
    const { db, thread } = setup();

    const firstQueuedMessage = q(db, thread.id);

    const secondQueuedMessage = q(db, thread.id, {
      content: altInput,
      model: "gpt-5.5",
    });

    const result = setQueuedThreadMessageGroupBoundary({
      db,
      notifier: noopNotifier,
      threadId: thread.id,
      expectedGroupedPrefixQueuedMessageIds: [
        firstQueuedMessage.id,
        secondQueuedMessage.id,
      ],
      groupBoundaryQueuedMessageId: secondQueuedMessage.id,
    });

    expect(result.kind).toBe("invalid_execution_options");
    expect(
      listQueuedThreadMessages(db, thread.id).map((queuedMessage) => ({
        id: queuedMessage.id,
        groupWithNext: queuedMessage.groupWithNext,
      })),
    ).toEqual([
      { id: firstQueuedMessage.id, groupWithNext: false },
      { id: secondQueuedMessage.id, groupWithNext: false },
    ]);
  });

  it("does not consume any grouped claim when batch deletion is stale", () => {
    const { db, thread } = setup();

    const firstQueuedMessage = q(db, thread.id);

    const secondQueuedMessage = q(db, thread.id, { content: altInput });

    setQueuedThreadMessageGroupBoundary({
      db,
      notifier: noopNotifier,
      threadId: thread.id,
      expectedGroupedPrefixQueuedMessageIds: [
        firstQueuedMessage.id,
        secondQueuedMessage.id,
      ],
      groupBoundaryQueuedMessageId: secondQueuedMessage.id,
    });

    const claimedQueuedMessages = claimNextQueuedThreadMessageGroup(
      db,
      noopNotifier,
      thread.id,
      () => true,
    );

    if (!claimedQueuedMessages) {
      throw new Error("Expected grouped claim");
    }

    const staleClaim = [
      claimedQueuedMessages[0]!,
      { ...claimedQueuedMessages[1]!, claimToken: "qclaim_stale" },
    ];

    expect(
      db.transaction((tx) =>
        deleteClaimedQueuedThreadMessageBatchInTransaction(tx, {
          queuedMessages: staleClaim,
        }),
      ),
    ).toBe(false);

    expect(getQueuedThreadMessage(db, firstQueuedMessage.id)?.claimToken).toBe(
      claimedQueuedMessages[0]!.claimToken,
    );
    expect(getQueuedThreadMessage(db, secondQueuedMessage.id)?.claimToken).toBe(
      claimedQueuedMessages[1]!.claimToken,
    );
  });

  it("reorders queued messages to the front, middle, and end", () => {
    const { db, thread } = setup();

    const firstQueuedMessage = q(db, thread.id);

    const secondQueuedMessage = q(db, thread.id, {
      content: altInput,
      reasoningLevel: "high",
    });

    const thirdQueuedMessage = q(db, thread.id, {
      content: textInput("third"),
    });

    const reorder = (
      queuedMessageId: string,
      previousQueuedMessageId: string | null,
      nextQueuedMessageId: string | null,
    ) =>
      reorderQueuedThreadMessage({
        db,
        notifier: noopNotifier,
        threadId: thread.id,
        queuedMessageId,
        previousQueuedMessageId,
        nextQueuedMessageId,
      });

    expect(
      reorder(thirdQueuedMessage.id, null, firstQueuedMessage.id).kind,
    ).toBe("reordered");
    expect(
      listQueuedThreadMessages(db, thread.id).map((row) => row.id),
    ).toEqual([
      thirdQueuedMessage.id,
      firstQueuedMessage.id,
      secondQueuedMessage.id,
    ]);

    expect(
      reorder(
        secondQueuedMessage.id,
        thirdQueuedMessage.id,
        firstQueuedMessage.id,
      ).kind,
    ).toBe("reordered");
    expect(
      listQueuedThreadMessages(db, thread.id).map((row) => row.id),
    ).toEqual([
      thirdQueuedMessage.id,
      secondQueuedMessage.id,
      firstQueuedMessage.id,
    ]);

    expect(
      reorder(thirdQueuedMessage.id, firstQueuedMessage.id, null).kind,
    ).toBe("reordered");
    expect(
      listQueuedThreadMessages(db, thread.id).map((row) => row.id),
    ).toEqual([
      secondQueuedMessage.id,
      firstQueuedMessage.id,
      thirdQueuedMessage.id,
    ]);
  });

  it("claims the reordered first queued message", () => {
    const { db, thread } = setup();

    const firstQueuedMessage = q(db, thread.id);

    const secondQueuedMessage = q(db, thread.id, {
      content: altInput,
      reasoningLevel: "high",
    });

    expect(
      reorderQueuedThreadMessage({
        db,
        notifier: noopNotifier,
        threadId: thread.id,
        queuedMessageId: secondQueuedMessage.id,
        previousQueuedMessageId: null,
        nextQueuedMessageId: firstQueuedMessage.id,
      }).kind,
    ).toBe("reordered");

    const claimedQueuedMessage = claimNextQueuedThreadMessageGroup(
      db,
      noopNotifier,
      thread.id,
      () => true,
    )?.[0];

    expect(claimedQueuedMessage?.id).toBe(secondQueuedMessage.id);
    expect(
      listQueuedThreadMessages(db, thread.id).map((row) => row.id),
    ).toEqual([firstQueuedMessage.id]);
  });

  it("rolls back a reorder when the requested group boundary is invalid", () => {
    const { db, thread } = setup();

    const firstQueuedMessage = q(db, thread.id);

    const secondQueuedMessage = q(db, thread.id, {
      content: altInput,
      senderThreadId: "thr_sender",
    });

    const thirdQueuedMessage = q(db, thread.id, {
      content: textInput("third"),
    });

    expect(
      reorderQueuedThreadMessage({
        db,
        notifier: noopNotifier,
        threadId: thread.id,
        queuedMessageId: thirdQueuedMessage.id,
        previousQueuedMessageId: null,
        nextQueuedMessageId: firstQueuedMessage.id,
        groupBoundaryQueuedMessageId: secondQueuedMessage.id,
      }).kind,
    ).toBe("invalid_sender");

    expect(
      listQueuedThreadMessages(db, thread.id).map((queuedMessage) => ({
        id: queuedMessage.id,
        groupWithNext: queuedMessage.groupWithNext,
      })),
    ).toEqual([
      { id: firstQueuedMessage.id, groupWithNext: false },
      { id: secondQueuedMessage.id, groupWithNext: false },
      { id: thirdQueuedMessage.id, groupWithNext: false },
    ]);
  });

  it("clears grouping when reorder-only would regroup different messages", () => {
    const { db, thread } = setup();

    const firstQueuedMessage = q(db, thread.id);

    const secondQueuedMessage = q(db, thread.id, { content: altInput });

    const thirdQueuedMessage = q(db, thread.id, {
      content: textInput("third"),
    });

    setQueuedThreadMessageGroupBoundary({
      db,
      notifier: noopNotifier,
      threadId: thread.id,
      expectedGroupedPrefixQueuedMessageIds: [
        firstQueuedMessage.id,
        secondQueuedMessage.id,
      ],
      groupBoundaryQueuedMessageId: secondQueuedMessage.id,
    });

    expect(
      reorderQueuedThreadMessage({
        db,
        notifier: noopNotifier,
        threadId: thread.id,
        queuedMessageId: thirdQueuedMessage.id,
        previousQueuedMessageId: firstQueuedMessage.id,
        nextQueuedMessageId: secondQueuedMessage.id,
      }).kind,
    ).toBe("reordered");

    expect(
      listQueuedThreadMessages(db, thread.id).map((queuedMessage) => ({
        id: queuedMessage.id,
        groupWithNext: queuedMessage.groupWithNext,
      })),
    ).toEqual([
      { id: firstQueuedMessage.id, groupWithNext: false },
      { id: thirdQueuedMessage.id, groupWithNext: false },
      { id: secondQueuedMessage.id, groupWithNext: false },
    ]);
    expect(
      claimNextQueuedThreadMessageGroup(
        db,
        noopNotifier,
        thread.id,
        () => true,
      )?.map((queuedMessage) => queuedMessage.id),
    ).toEqual([firstQueuedMessage.id]);
  });

  it("rejects reordering claimed, missing, cross-thread, and inverted neighbors", () => {
    const { db, thread } = setup();

    const otherThread = createThread(db, noopNotifier, {
      projectId: thread.projectId,
      providerId: "codex",
    });

    const firstQueuedMessage = q(db, thread.id);

    const secondQueuedMessage = q(db, thread.id, {
      content: altInput,
      reasoningLevel: "high",
    });

    const thirdQueuedMessage = q(db, thread.id, {
      content: textInput("third"),
    });

    const otherQueuedMessage = q(db, otherThread.id);

    const reorderKind = (
      queuedMessageId: string,
      previousQueuedMessageId: string | null,
      nextQueuedMessageId: string | null,
    ) =>
      reorderQueuedThreadMessage({
        db,
        notifier: noopNotifier,
        threadId: thread.id,
        queuedMessageId,
        previousQueuedMessageId,
        nextQueuedMessageId,
      }).kind;

    expect(reorderKind("qmsg_missing", null, firstQueuedMessage.id)).toBe(
      "not_found",
    );
    expect(
      reorderKind(thirdQueuedMessage.id, otherQueuedMessage.id, null),
    ).toBe("stale_neighbor");
    expect(
      reorderKind(
        firstQueuedMessage.id,
        thirdQueuedMessage.id,
        secondQueuedMessage.id,
      ),
    ).toBe("invalid_neighbor_order");

    const claimedQueuedMessage = claimQueuedThreadMessageGroup(
      db,
      noopNotifier,
      secondQueuedMessage.id,
      { kind: "explicit-send" },
    )?.[0];

    if (!claimedQueuedMessage) {
      throw new Error("Expected queued message claim");
    }

    expect(
      reorderKind(secondQueuedMessage.id, null, firstQueuedMessage.id),
    ).toBe("claimed");
    expect(
      reorderKind(thirdQueuedMessage.id, null, secondQueuedMessage.id),
    ).toBe("stale_neighbor");
  });

  describe("edit holds", () => {
    it("keeps an edited row and the rows behind it from automatic dispatch until the save", () => {
      const { db, thread } = setup();
      const edited = queueTurnEndMessage(db, thread.id, textInput("ORIGINAL"));
      const behind = queueTurnEndMessage(db, thread.id, altInput);

      expect(
        holdQueuedThreadMessageForEdit(db, {
          heldUntil: Date.now() + 60_000,
          id: edited.id,
          threadId: thread.id,
        }),
      ).toEqual({ kind: "held" });

      expect(
        claimNextQueuedThreadMessageGroup(
          db,
          noopNotifier,
          thread.id,
          () => true,
        ),
      ).toBeNull();
      expect(
        claimQueuedThreadMessageGroup(db, noopNotifier, edited.id, {
          kind: "automatic",
          isGroupEligible: () => true,
          retryingFailure: false,
        }),
      ).toBeNull();
      expect(getQueuedThreadMessage(db, edited.id)?.updatedAt).toBe(
        edited.updatedAt,
      );

      const saved = updateQueuedThreadMessage(db, noopNotifier, {
        execution: null,
        content: textInput("SAVED EDIT"),
        expectedUpdatedAt: edited.updatedAt,
        id: edited.id,
        threadId: thread.id,
      });

      expect(saved).toMatchObject({ kind: "updated", releasedEditHold: true });

      const claimed = claimNextQueuedThreadMessageGroup(
        db,
        noopNotifier,
        thread.id,
        () => true,
      );

      expect(claimed?.map((row) => [row.id, row.content])).toEqual([
        [edited.id, JSON.stringify(textInput("SAVED EDIT"))],
      ]);
      expect(
        listQueuedThreadMessages(db, thread.id).map((row) => row.id),
      ).toEqual([behind.id]);
    });

    it("lets a row dispatch once its hold is released or lapses", () => {
      const { db, thread } = setup();
      const released = queueTurnEndMessage(db, thread.id, defaultInput);
      const lapsed = queueTurnEndMessage(db, thread.id, altInput);
      holdQueuedThreadMessageForEdit(db, {
        heldUntil: Date.now() + 60_000,
        id: released.id,
        threadId: thread.id,
      });
      holdQueuedThreadMessageForEdit(db, {
        heldUntil: Date.now() - 1,
        id: lapsed.id,
        threadId: thread.id,
      });

      expect(
        releaseQueuedThreadMessageEditHold(db, {
          id: released.id,
          threadId: thread.id,
        }),
      ).toBe(true);
      expect(
        releaseQueuedThreadMessageEditHold(db, {
          id: released.id,
          threadId: thread.id,
        }),
      ).toBe(false);

      const claimed = claimNextQueuedThreadMessageGroup(
        db,
        noopNotifier,
        thread.id,
        () => true,
      );

      expect(claimed?.map((row) => row.id)).toEqual([released.id]);

      if (!claimed) throw new Error("Expected the released row to be claimed");
      db.transaction((tx) =>
        deleteClaimedQueuedThreadMessageBatchInTransaction(tx, {
          queuedMessages: claimed,
        }),
      );
      expect(
        claimNextQueuedThreadMessageGroup(
          db,
          noopNotifier,
          thread.id,
          () => true,
        )?.map((row) => row.id),
      ).toEqual([lapsed.id]);
    });

    it("does not hold back idle-drain rows behind an edited row that waits on something else", () => {
      const { db, thread } = setup();

      const scheduled = queueTurnEndMessage(db, thread.id, defaultInput, {
        sendAt: Date.now() + 60_000,
        waitingOn: { kind: "time" },
      });

      const plain = queueTurnEndMessage(db, thread.id, altInput);
      holdQueuedThreadMessageForEdit(db, {
        heldUntil: Date.now() + 60_000,
        id: scheduled.id,
        threadId: thread.id,
      });

      expect(
        claimNextQueuedThreadMessageGroup(
          db,
          noopNotifier,
          thread.id,
          () => true,
        )?.map((row) => row.id),
      ).toEqual([plain.id]);
    });

    it("refuses to hold a row a dispatch already claimed or another thread owns", () => {
      const { db, project, thread } = setup();

      const otherThread = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
      });

      const queued = queueTurnEndMessage(db, thread.id, defaultInput);

      expect(
        holdQueuedThreadMessageForEdit(db, {
          heldUntil: Date.now() + 60_000,
          id: queued.id,
          threadId: otherThread.id,
        }),
      ).toEqual({ kind: "not_found" });

      claimNextQueuedThreadMessageGroup(
        db,
        noopNotifier,
        thread.id,
        () => true,
      );
      expect(
        holdQueuedThreadMessageForEdit(db, {
          heldUntil: Date.now() + 60_000,
          id: queued.id,
          threadId: thread.id,
        }),
      ).toEqual({ kind: "claimed" });
    });

    it("preserves updatedAt across claim, requeue, and claim release", () => {
      const { db, thread } = setup();
      const queued = queueTurnEndMessage(db, thread.id, defaultInput);
      const originalUpdatedAt = queued.updatedAt;

      const fixedNow = originalUpdatedAt + 50_000;
      const dateNow = vi.spyOn(Date, "now").mockReturnValue(fixedNow);

      try {
        const claims = claimNextQueuedThreadMessageGroup(
          db,
          noopNotifier,
          thread.id,
          () => true,
        );

        expect(claims).not.toBeNull();
        expect(getQueuedThreadMessage(db, queued.id)?.updatedAt).toBe(
          originalUpdatedAt,
        );
        expect(areQueuedThreadMessageClaimsActive(db, claims!)).toBe(true);

        const requeued = requeueClaimedQueuedThreadMessages(db, noopNotifier, {
          claims: claims!.map(({ id, claimToken }) => ({ id, claimToken })),
          threadId: thread.id,
          waitingOn: {
            kind: "plugin",
            pluginId: "concurrency-limit",
            reason: "At capacity",
          },
          sendAt: null,
        });

        expect(requeued?.updatedAt).toBe(originalUpdatedAt);
        expect(areQueuedThreadMessageClaimsActive(db, claims!)).toBe(false);

        const secondClaims = claimQueuedThreadMessageGroup(
          db,
          noopNotifier,
          queued.id,
          {
            kind: "automatic",
            isGroupEligible: () => true,
            retryingFailure: false,
          },
        );

        expect(secondClaims).not.toBeNull();
        expect(
          releaseQueuedMessageClaim(db, noopNotifier, {
            id: secondClaims![0]!.id,
            claimToken: secondClaims![0]!.claimToken,
          }),
        ).toBe(true);
        expect(getQueuedThreadMessage(db, queued.id)?.updatedAt).toBe(
          originalUpdatedAt,
        );
      } finally {
        dateNow.mockRestore();
      }
    });

    it("returns null without overwriting when requeuing a claim that was preempted", () => {
      const { db, thread } = setup();
      const queued = queueTurnEndMessage(db, thread.id, defaultInput);

      const claims = claimNextQueuedThreadMessageGroup(
        db,
        noopNotifier,
        thread.id,
        () => true,
      )!;

      const preemptableClaimTokens = new Set([claims[0]!.claimToken]);

      expect(
        updateQueuedThreadMessage(db, noopNotifier, {
          content: altInput,
          execution: null,
          expectedUpdatedAt: queued.updatedAt,
          id: queued.id,
          preemptableClaimTokens,
          threadId: thread.id,
        }),
      ).toMatchObject({ kind: "updated", preemptedClaim: true });

      expect(
        requeueClaimedQueuedThreadMessages(db, noopNotifier, {
          claims: claims.map(({ id, claimToken }) => ({ id, claimToken })),
          threadId: thread.id,
          waitingOn: {
            kind: "plugin",
            pluginId: "concurrency-limit",
            reason: "At capacity",
          },
          sendAt: null,
        }),
      ).toBeNull();

      const stored = getQueuedThreadMessage(db, queued.id);
      expect(stored?.content).toBe(JSON.stringify(altInput));
      expect(stored?.waitingOn).toBe(JSON.stringify({ kind: "thread-busy" }));
    });

    it("preempts claims listed in preemptableClaimTokens for hold, update, reorder, and grouping while keeping non-preemptable claims protected", () => {
      const { db, thread } = setup();
      const first = queueTurnEndMessage(db, thread.id, defaultInput);
      const second = queueTurnEndMessage(db, thread.id, altInput);

      const claims = claimNextQueuedThreadMessageGroup(
        db,
        noopNotifier,
        thread.id,
        () => true,
      )!;

      const preemptable = new Set([claims[0]!.claimToken]);

      expect(
        updateQueuedThreadMessage(db, noopNotifier, {
          content: textInput("stale edit"),
          execution: null,
          expectedUpdatedAt: first.updatedAt - 1,
          id: first.id,
          preemptableClaimTokens: preemptable,
          threadId: thread.id,
        }),
      ).toEqual({ kind: "stale" });
      expect(areQueuedThreadMessageClaimsActive(db, claims)).toBe(true);

      expect(
        holdQueuedThreadMessageForEdit(db, {
          heldUntil: Date.now() + 60_000,
          id: first.id,
          preemptableClaimTokens: preemptable,
          threadId: thread.id,
        }),
      ).toEqual({ kind: "held" });
      expect(areQueuedThreadMessageClaimsActive(db, claims)).toBe(false);

      expect(
        updateQueuedThreadMessage(db, noopNotifier, {
          content: textInput("edited after hold"),
          execution: null,
          expectedUpdatedAt: first.updatedAt,
          id: first.id,
          preemptableClaimTokens: preemptable,
          threadId: thread.id,
        }),
      ).toMatchObject({
        kind: "updated",
        releasedEditHold: true,
        preemptedClaim: false,
      });

      const reorderedClaim = claimNextQueuedThreadMessageGroup(
        db,
        noopNotifier,
        thread.id,
        () => true,
      )!;

      const reorderPreemptable = new Set([reorderedClaim[0]!.claimToken]);

      expect(
        reorderQueuedThreadMessage({
          db,
          notifier: noopNotifier,
          preemptableClaimTokens: reorderPreemptable,
          threadId: thread.id,
          queuedMessageId: second.id,
          previousQueuedMessageId: first.id,
          nextQueuedMessageId: null,
        }),
      ).toMatchObject({ kind: "unchanged" });
      expect(areQueuedThreadMessageClaimsActive(db, reorderedClaim)).toBe(true);

      const reordered = reorderQueuedThreadMessage({
        db,
        notifier: noopNotifier,
        preemptableClaimTokens: reorderPreemptable,
        threadId: thread.id,
        queuedMessageId: second.id,
        previousQueuedMessageId: null,
        nextQueuedMessageId: first.id,
      });

      expect(reordered).toMatchObject({
        kind: "reordered",
        preemptedClaim: true,
      });
      expect(areQueuedThreadMessageClaimsActive(db, reorderedClaim)).toBe(
        false,
      );

      const groupClaim = claimNextQueuedThreadMessageGroup(
        db,
        noopNotifier,
        thread.id,
        () => true,
      )!;

      const groupPreemptable = new Set([groupClaim[0]!.claimToken]);

      expect(
        setQueuedThreadMessageGroupBoundary({
          db,
          notifier: noopNotifier,
          preemptableClaimTokens: groupPreemptable,
          threadId: thread.id,
          expectedGroupedPrefixQueuedMessageIds: [first.id, second.id],
          groupBoundaryQueuedMessageId: first.id,
        }),
      ).toMatchObject({ kind: "stale_neighbor" });
      expect(areQueuedThreadMessageClaimsActive(db, groupClaim)).toBe(true);

      expect(
        setQueuedThreadMessageGroupBoundary({
          db,
          notifier: noopNotifier,
          preemptableClaimTokens: groupPreemptable,
          threadId: thread.id,
          expectedGroupedPrefixQueuedMessageIds: [second.id, first.id],
          groupBoundaryQueuedMessageId: first.id,
        }),
      ).toMatchObject({ kind: "updated", preemptedClaim: true });
      expect(areQueuedThreadMessageClaimsActive(db, groupClaim)).toBe(false);

      const nonPreemptable = claimQueuedThreadMessageGroup(
        db,
        noopNotifier,
        second.id,
        { kind: "explicit-send" },
      )!;

      expect(
        holdQueuedThreadMessageForEdit(db, {
          heldUntil: Date.now() + 60_000,
          id: second.id,
          preemptableClaimTokens: groupPreemptable,
          threadId: thread.id,
        }),
      ).toEqual({ kind: "claimed" });
      expect(
        updateQueuedThreadMessage(db, noopNotifier, {
          content: altInput,
          execution: null,
          expectedUpdatedAt: second.updatedAt,
          id: second.id,
          preemptableClaimTokens: groupPreemptable,
          threadId: thread.id,
        }),
      ).toEqual({ kind: "claimed" });
      expect(areQueuedThreadMessageClaimsActive(db, nonPreemptable)).toBe(true);
    });
  });
});

import type { ThreadListEntry, ThreadQueuedMessage } from "@omnyo/domain";
import type {
  SidebarBootstrapResponse,
  ThreadSearchResponse,
  ThreadTimelineResponse,
} from "@omnyo/server-contract";
import {
  QueryClient,
  QueryObserver,
  type QueryKey,
} from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  makeThreadListEntry as makeThreadListEntryFixture,
  makeThreadQueuedMessage as makeThreadQueuedMessageFixture,
  makeThreadWorkSummary,
} from "@omnyo/test-helpers/domain-fixtures";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import {
  makeThreadResponse,
  makeThreadTimelineResponse as makeTimelineResponse,
} from "@/test/fixtures/thread-responses";
import { conversationRow, turnRow } from "@/test/fixtures/thread-timeline-rows";
import { displayedTimelineRows } from "@/test/displayed-timeline-rows";
import {
  beginPendingQueuedMessagesRead,
  mergePendingComposerQueuedMessages,
} from "./pending-composer-cache-owner";
import { applyOutboxThreadMessageDelivered } from "./outbox-thread-state-cache-owner";
import { projectLocalThreadWork } from "./local-thread-work";
import {
  beginPendingSentMessageRead,
  getPendingSentMessages,
  withPendingSentMessages,
} from "./pending-sent-messages";
import type { SendThreadMessageMutationRequest } from "../mutations/mutation-request-types";
import {
  sidebarNavigationQueryKey,
  threadListQueryKey,
  threadPluginBootstrapQueryKey,
  systemAppUpdateQueryKey,
  threadPromptHistoryQueryKey,
  threadQueryKey,
  threadQueuedMessagesQueryKey,
  threadSearchQueryKey,
  threadTimelineQueryKey,
} from "../queries/query-keys";
import { threadDefaultExecutionOptionsQueryKey } from "../queries/thread-default-execution-options-query";
import {
  applyQueuedMessageCreateResult,
  applyQueuedMessageSendResult,
  applyQueuedMessageUpdateResult,
  applySendThreadMessageSuccess,
  applyThreadGoalClearResult,
  applyThreadPlanCancellationResult,
  beginCreateQueuedMessageTransaction,
  beginRemoveQueuedMessageTransaction,
  beginReorderQueuedMessageTransaction,
  beginSendQueuedMessageTransaction,
  beginSendThreadMessageTransaction,
  beginUpdateQueuedMessageTransaction,
  rollbackCreateQueuedMessageTransaction,
  rollbackRemoveQueuedMessageTransaction,
  rollbackSendThreadMessageTransaction,
  rollbackUpdateQueuedMessageTransaction,
} from "./thread-runtime-cache-owner";

const THREAD_ID = "thread-1";

const THREAD_KEY = threadQueryKey(THREAD_ID);

const TIMELINE_KEY = threadTimelineQueryKey(THREAD_ID);

const QUEUE_KEY = threadQueuedMessagesQueryKey(THREAD_ID);

const HISTORY_KEY = threadPromptHistoryQueryKey(THREAD_ID);

const BOOTSTRAP_KEY = threadPluginBootstrapQueryKey(THREAD_ID);

const textInput = (text: string) => [
  { type: "text" as const, text, mentions: [] },
];

function makeThreadListEntry(id = THREAD_ID): ThreadListEntry {
  return makeThreadListEntryFixture({
    id,
    projectId: "project-1",
    environmentId: "env-1",
    status: "active",
    lastReadAt: null,
    latestAttentionAt: 50,
    createdAt: 1,
    updatedAt: 1,
    runtime: { displayStatus: "active" },
    activity: {
      activeWorkflowCount: 0,
      activeBackgroundAgentCount: 0,
      activeBackgroundCommandCount: 0,
      activePlanModeCount: 1,
      activeGoalCount: 1,
      activeSubagentCount: 0,
    },
    environmentHostId: "host-1",
    environmentName: "Environment",
    environmentBranchName: "main",
  });
}

function idleThread(
  overrides: Partial<Parameters<typeof makeThreadListEntryFixture>[0]> = {},
): ThreadListEntry {
  return makeThreadListEntryFixture({
    id: THREAD_ID,
    status: "idle",
    runtime: { displayStatus: "idle" },
    ...overrides,
  });
}

function makeSidebarNavigation(
  threads: ThreadListEntry[],
): SidebarBootstrapResponse {
  return makeSidebarBootstrapResponse({
    projects: [
      makeProjectWithThreadsResponse({
        id: "project-1",
        name: "Project",
        createdAt: 1,
        updatedAt: 1,
        threads,
      }),
    ],
  });
}

function makeSearchResponse(thread: ThreadListEntry): ThreadSearchResponse {
  return {
    active: { total: 1, results: [{ thread, matches: [] }] },
    archived: { total: 0, results: [] },
  };
}

function makeQueuedMessage(
  message: Partial<ThreadQueuedMessage> = {},
): ThreadQueuedMessage {
  return makeThreadQueuedMessageFixture({
    id: "qmsg-1",
    threadId: THREAD_ID,
    model: "codex-test",
    createdAt: 1,
    updatedAt: 1,
    ...message,
  });
}

function withScheduledWork(
  thread: ThreadListEntry,
  message: ThreadQueuedMessage,
): ThreadListEntry {
  return {
    ...thread,
    work: makeThreadWorkSummary({
      waits: [
        {
          id: message.id,
          reason: "Waiting for the scheduled message time.",
          actor: {
            kind: "external",
            id: message.id,
            label: "Scheduled dispatch",
          },
        },
      ],
    }),
  };
}

it("preserves a manual-only blocker when projecting local thread work", () => {
  const thread = withScheduledWork(idleThread(), makeQueuedMessage());
  expect(projectLocalThreadWork(thread).primary.label).toBe("waiting");
  expect(
    projectLocalThreadWork({
      ...thread,
      work: {
        ...makeThreadWorkSummary(thread.work ?? {}),
        interactiveOnly: true,
      },
    }).primary.label,
  ).toBe("blocked");
});

function seedRuntimeCache(
  queryClient: QueryClient,
  options: {
    thread?: unknown;
    sidebar?: ThreadListEntry[];
    timeline?: unknown;
    queue?: ThreadQueuedMessage[];
    history?: unknown[];
    paused?: boolean;
  },
): void {
  if (options.thread !== undefined) {
    queryClient.setQueryData(THREAD_KEY, options.thread);
  }

  if (options.sidebar !== undefined) {
    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      makeSidebarNavigation(options.sidebar),
    );
  }

  if (options.timeline !== undefined) {
    queryClient.setQueryData(TIMELINE_KEY, options.timeline);
  }

  if (options.queue !== undefined) {
    queryClient.setQueryData(QUEUE_KEY, options.queue);
  }

  if (options.history !== undefined) {
    queryClient.setQueryData(HISTORY_KEY, options.history);
  }

  if (options.paused !== undefined) {
    queryClient.setQueryData(systemAppUpdateQueryKey(), {
      newTurnsPausedForUpdate: options.paused,
    });
  }
}

const sidebarThreadOf = (queryClient: QueryClient) =>
  queryClient.getQueryData<SidebarBootstrapResponse>(
    sidebarNavigationQueryKey(),
  )?.projects[0]?.threads[0];

const queuedOf = (queryClient: QueryClient) =>
  queryClient.getQueryData<ThreadQueuedMessage[]>(QUEUE_KEY);

function observeQueries<
  T extends Record<string, { key: QueryKey; value: unknown }>,
>(queryClient: QueryClient, entries: T) {
  const fns = {} as { [K in keyof T]: ReturnType<typeof vi.fn> };
  const unsubscribers: Array<() => void> = [];

  for (const [name, entry] of Object.entries(entries)) {
    const fn = vi.fn(async () => entry.value);
    (fns as Record<string, ReturnType<typeof vi.fn>>)[name] = fn;

    const observer = new QueryObserver(queryClient, {
      queryKey: entry.key,
      queryFn: fn,
      staleTime: Infinity,
    });

    unsubscribers.push(observer.subscribe(() => {}));
  }

  return {
    fns,
    cleanup: () => {
      for (const unsubscribe of unsubscribers) unsubscribe();
    },
  };
}

const activeQueryClients = new Set<QueryClient>();

function createCacheQueryClient(): QueryClient {
  const { queryClient } = createQueryClientTestHarness({
    queries: { gcTime: Infinity, retry: false },
  });

  activeQueryClients.add(queryClient);

  return queryClient;
}

afterEach(() => {
  for (const queryClient of activeQueryClients) {
    queryClient.clear();
  }

  activeQueryClients.clear();
});

describe("thread runtime cache owner", () => {
  it.each(["top-level", "after-acknowledgment", "nested"] as const)(
    "shows each identical steer once while the server confirms them one at a time (%s)",
    async (echoKind) => {
      const queryClient = createCacheQueryClient();
      const text = "Keep waiting";
      const firstRequestId = "creq_2222222222";
      const secondRequestId = "creq_3333333333";

      const request = (requestId: string) => ({
        id: THREAD_ID,
        mode: "steer" as const,
        requestId,
        input: textInput(text),
      });

      const firstRequest = request(firstRequestId);
      const secondRequest = request(secondRequestId);

      const row = (id: string, requestId: string | null, seq: number) =>
        conversationRow({
          id,
          role: "user",
          text,
          seq,
          turnRequest: {
            isGrouped: false,
            kind: "steer",
            status: "accepted",
            clientRequestId: requestId,
          },
        });

      const history = [
        row("historical", null, 1),
        row("another-client", "creq_4444444444", 2),
      ];

      const firstConfirmed = row("first-confirmed", firstRequestId, 3);
      const secondConfirmed = row("second-confirmed", secondRequestId, 4);
      const loaded = makeTimelineResponse({ rows: history, maxSeq: 2 });
      seedRuntimeCache(queryClient, {
        thread: makeThreadListEntry(),
        timeline: loaded,
      });

      const displayed = (timeline: ThreadTimelineResponse) =>
        withPendingSentMessages({
          maxSeq: timeline.maxSeq,
          pending: getPendingSentMessages(queryClient, THREAD_ID),
          rows: timeline.rows,
          threadId: THREAD_ID,
        });

      const read = (
        timeline: ThreadTimelineResponse,
        displayedMaxSeq: number,
      ) =>
        beginPendingSentMessageRead({
          displayedMaxSeq,
          queryClient,
          threadId: THREAD_ID,
        })(timeline);

      const firstTransaction = await beginSendThreadMessageTransaction({
        queryClient,
        request: firstRequest,
      });

      await beginSendThreadMessageTransaction({
        queryClient,
        request: secondRequest,
      });
      expect(queryClient.getQueryData(TIMELINE_KEY)).toBe(loaded);
      expect(displayed(loaded)).toHaveLength(4);

      if (echoKind === "after-acknowledgment") {
        applySendThreadMessageSuccess({
          queryClient,
          realtimeConnected: true,
          request: firstRequest,
          result: { ok: true, delivery: "sent" },
          transaction: firstTransaction,
        });
      }

      const firstEcho = makeTimelineResponse({
        maxSeq: 3,
        rows: [
          ...history,
          echoKind === "nested"
            ? turnRow({ children: [firstConfirmed] })
            : firstConfirmed,
        ],
      });

      read(firstEcho, loaded.maxSeq);
      expect(displayed(loaded)).toHaveLength(4);

      const whileSecondSendIsPending = displayed(firstEcho);
      expect(whileSecondSendIsPending).toHaveLength(4);
      expect(whileSecondSendIsPending.slice(0, 3)).toEqual(firstEcho.rows);
      expect(whileSecondSendIsPending[3]).toMatchObject({
        text,
        turnRequest: { clientRequestId: secondRequestId },
      });

      const bothConfirmed = makeTimelineResponse({
        maxSeq: 4,
        rows: [...history, firstConfirmed, secondConfirmed],
      });

      read(bothConfirmed, firstEcho.maxSeq);
      expect(displayed(bothConfirmed)).toEqual(bothConfirmed.rows);
      read(bothConfirmed, bothConfirmed.maxSeq);
      expect(getPendingSentMessages(queryClient, THREAD_ID)).toEqual([]);
    },
  );

  it("clears queued sidebar state when overlapping new sends both fail", async () => {
    const queryClient = createCacheQueryClient();
    const thread = idleThread();
    seedRuntimeCache(queryClient, {
      thread,
      paused: true,
      sidebar: [thread],
      queue: [],
    });

    const requests = ["First message", "Second message"].map((text) => ({
      id: THREAD_ID,
      mode: "auto" as const,
      input: textInput(text),
    }));

    const first = await beginSendThreadMessageTransaction({
      queryClient,
      request: requests[0]!,
    });

    const second = await beginSendThreadMessageTransaction({
      queryClient,
      request: requests[1]!,
    });

    rollbackSendThreadMessageTransaction({
      queryClient,
      request: requests[0]!,
      transaction: first,
    });
    rollbackSendThreadMessageTransaction({
      queryClient,
      request: requests[1]!,
      transaction: second,
    });
    expect(queuedOf(queryClient)).toEqual([]);
    expect(sidebarThreadOf(queryClient)?.queuedWork).toBe("none");
  });

  it.each([false, true])(
    "settles overlapping optimistic starts that are both queued without losing real active state (realtime=%s)",
    async (realtime) => {
      const queryClient = createCacheQueryClient();
      const thread = idleThread({ updatedAt: 1 });
      seedRuntimeCache(queryClient, {
        thread,
        sidebar: [thread],
        timeline: makeTimelineResponse(),
        queue: [],
      });

      const requests: SendThreadMessageMutationRequest[] = [
        "First",
        "Second",
      ].map((text) => ({
        id: THREAD_ID,
        mode: "auto",
        input: textInput(text),
      }));

      const first = await beginSendThreadMessageTransaction({
        queryClient,
        request: requests[0]!,
      });

      const second = await beginSendThreadMessageTransaction({
        queryClient,
        request: requests[1]!,
      });

      expect(first.kind).toBe("accepted-turn");
      expect(second.kind).toBe("accepted-turn");

      if (realtime) {
        const active: ThreadListEntry = {
          ...thread,
          status: "active",
          runtime: { displayStatus: "active" },
          updatedAt: 3,
        };

        seedRuntimeCache(queryClient, { thread: active, sidebar: [active] });
      }

      for (const [index, transaction] of [first, second].entries()) {
        applySendThreadMessageSuccess({
          queryClient,
          request: requests[index]!,
          transaction,
          realtimeConnected: true,
          result: {
            ok: true,
            delivery: "queued",
            queuedMessage: makeQueuedMessage({
              id: `qmsg-${index}`,
              content: requests[index]!.input,
              waitingOn: {
                kind: "plugin",
                pluginId: "test-admission",
                reason: "Slots filled",
              },
            }),
          },
        });
      }

      expect(queryClient.getQueryData(THREAD_KEY)).toMatchObject({
        status: realtime ? "active" : "idle",
        runtime: { displayStatus: realtime ? "active" : "idle" },
      });
      expect(sidebarThreadOf(queryClient)).toMatchObject({
        status: realtime ? "active" : "idle",
        queuedWork: realtime ? "none" : "waiting",
      });
      expect(queuedOf(queryClient)).toHaveLength(2);
      expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toEqual([]);
    },
  );

  it.each(["send", "queue"] as const)(
    "publishes a %s without waiting for an older read to finish",
    async (action) => {
      const queryClient = createCacheQueryClient();
      seedRuntimeCache(queryClient, {
        timeline: makeTimelineResponse(),
        queue: [],
      });

      void queryClient
        .fetchQuery({
          queryKey: action === "send" ? TIMELINE_KEY : QUEUE_KEY,
          queryFn: () => new Promise<never>(() => {}),
        })
        .catch(() => {});

      const request = { id: THREAD_ID, input: textInput("Instant feedback") };

      await (action === "send"
        ? beginSendThreadMessageTransaction({
            queryClient,
            request: { ...request, mode: "auto" },
          })
        : beginCreateQueuedMessageTransaction({ queryClient, request }));

      if (action === "send") {
        expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toMatchObject([
          { role: "user", text: "Instant feedback" },
        ]);
        expect(queuedOf(queryClient)).toEqual([]);
      } else {
        expect(queuedOf(queryClient)).toMatchObject([
          { content: request.input },
        ]);
        expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toEqual([]);
      }
    },
  );

  it.each([false, true])(
    "clears readiness across sidebar snapshots before Send settles and restores rejected sends (scheduled=%s)",
    async (scheduled) => {
      const queryClient = createCacheQueryClient();
      const thread = idleThread();

      const listKey = threadListQueryKey({
        archived: false,
        projectId: thread.projectId,
      });

      seedRuntimeCache(queryClient, { thread, sidebar: [thread] });
      queryClient.setQueryData(listKey, [thread]);

      const request = {
        id: THREAD_ID,
        mode: "auto" as const,
        ...(scheduled ? { sendAt: Date.now() + 60_000 } : {}),
        input: textInput("Continue"),
      };

      const transaction = await beginSendThreadMessageTransaction({
        queryClient,
        request,
      });

      const listed = () =>
        queryClient.getQueryData<ThreadListEntry[]>(listKey)?.[0];

      expect(sidebarThreadOf(queryClient)?.runtime.displayStatus).toBe(
        scheduled ? "idle" : "active",
      );
      expect(listed()?.runtime.displayStatus).toBe(
        scheduled ? "idle" : "active",
      );
      expect(sidebarThreadOf(queryClient)?.queuedWork).toBe(
        scheduled ? "waiting" : "none",
      );
      expect(listed()?.queuedWork).toBe(scheduled ? "waiting" : "none");

      rollbackSendThreadMessageTransaction({
        queryClient,
        request,
        transaction,
      });
      expect(sidebarThreadOf(queryClient)?.runtime.displayStatus).toBe("idle");
      expect(listed()?.runtime.displayStatus).toBe("idle");
    },
  );

  it("preserves newer authoritative sidebar state when a readiness-clearing send fails", async () => {
    const queryClient = createCacheQueryClient();
    const thread = idleThread();
    seedRuntimeCache(queryClient, { thread, sidebar: [thread] });

    const request = {
      id: THREAD_ID,
      mode: "auto" as const,
      input: textInput("Continue"),
    };

    const transaction = await beginSendThreadMessageTransaction({
      queryClient,
      request,
    });

    const newer = {
      ...thread,
      title: "Newer server state",
      status: "error" as const,
      runtime: { ...thread.runtime, displayStatus: "error" as const },
      updatedAt: Date.now() + 1,
    };

    seedRuntimeCache(queryClient, { sidebar: [newer] });
    rollbackSendThreadMessageTransaction({ queryClient, request, transaction });
    expect(sidebarThreadOf(queryClient)).toEqual(newer);
  });

  it.each([
    ["Plan", applyThreadPlanCancellationResult, "activePlanModeCount"],
    ["Goal", applyThreadGoalClearResult, "activeGoalCount"],
  ] as const)(
    "reconciles authoritative %s cancellation across banner caches while preserving independent state",
    (label, applyResult, clearedCount) => {
      const queryClient = createCacheQueryClient();
      const thread = makeThreadListEntry();

      const listKey = threadListQueryKey({
        archived: false,
        projectId: "project-1",
      });

      const secondListKey = threadListQueryKey({
        archived: false,
        projectId: undefined,
      });

      const searchKey = threadSearchQueryKey({
        query: "work",
        limitPerGroup: 20,
      });

      queryClient.setQueryData(listKey, [thread]);
      queryClient.setQueryData(secondListKey, [thread]);
      queryClient.setQueryData(searchKey, makeSearchResponse(thread));
      seedRuntimeCache(queryClient, {
        sidebar: [thread],
        timeline: {
          ...makeTimelineResponse(),
          activePromptMode: {
            mode: "plan",
            providerId: "codex",
            prompt: "Plan the work",
          },
          goal: {
            sourceSeq: 1,
            updatedAt: 100,
            objective: "Finish the work",
            status: "active",
            tokenBudget: null,
            tokensUsed: 100,
            timeUsedSeconds: 10,
          },
        },
      });

      applyResult({ queryClient, threadId: THREAD_ID });

      const timeline =
        queryClient.getQueryData<ThreadTimelineResponse>(TIMELINE_KEY);

      if (label === "Plan") {
        expect(timeline?.activePromptMode).toBeNull();
        expect(timeline?.goal).toMatchObject({ objective: "Finish the work" });
      } else {
        expect(timeline?.activePromptMode).toMatchObject({ mode: "plan" });
        expect(timeline?.goal).toBeNull();
      }

      const listEntries = [listKey, secondListKey].map(
        (queryKey) =>
          queryClient.getQueryData<ThreadListEntry[]>(queryKey)?.[0],
      );

      const searchEntry =
        queryClient.getQueryData<ThreadSearchResponse>(searchKey)?.active
          .results[0]?.thread;

      for (const entry of [
        ...listEntries,
        sidebarThreadOf(queryClient),
        searchEntry,
      ]) {
        expect(entry?.activity[clearedCount]).toBe(0);
        expect(
          entry?.activity[
            clearedCount === "activePlanModeCount"
              ? "activeGoalCount"
              : "activePlanModeCount"
          ],
        ).toBe(1);
      }
    },
  );

  it("omits agent-only text from optimistic user messages", async () => {
    const queryClient = createCacheQueryClient();
    seedRuntimeCache(queryClient, {
      thread: makeThreadListEntry(),
      timeline: makeTimelineResponse(),
    });

    await beginSendThreadMessageTransaction({
      queryClient,
      request: {
        id: THREAD_ID,
        mode: "auto",
        input: [
          {
            type: "text",
            text: "Hidden source context",
            mentions: [],
            visibility: "agent-only",
          },
          { type: "text", text: "Visible question", mentions: [] },
        ],
      },
    });

    const rows = displayedTimelineRows(queryClient, TIMELINE_KEY);
    expect(rows).toHaveLength(1);
    expect(rows?.[0]).toMatchObject({
      kind: "conversation",
      role: "user",
      text: "Visible question",
    });
  });

  it("optimistically appends queued messages and replaces them with the server row", async () => {
    const queryClient = createCacheQueryClient();
    seedRuntimeCache(queryClient, {
      queue: [makeQueuedMessage({ id: "qmsg-existing" })],
      history: [],
    });
    queryClient.setQueryData(threadDefaultExecutionOptionsQueryKey(THREAD_ID), {
      model: "codex-default",
      reasoningLevel: "high",
      permissionMode: "accept-edits",
      serviceTier: "fast",
    });

    const transaction = await beginCreateQueuedMessageTransaction({
      queryClient,
      request: { id: THREAD_ID, input: textInput("Queue this") },
    });

    expect(queuedOf(queryClient)).toHaveLength(2);
    expect(queuedOf(queryClient)?.[1]).toMatchObject({
      id: expect.stringMatching(/^optimistic-queued-/u),
      content: textInput("Queue this"),
      model: "codex-default",
      reasoningLevel: "high",
      permissionMode: "accept-edits",
      serviceTier: "fast",
    });

    applyQueuedMessageCreateResult({
      queryClient,
      queuedMessage: makeQueuedMessage({
        id: "qmsg-server",
        content: textInput("Queue this"),
        createdAt: 10,
        updatedAt: 10,
      }),
      threadId: THREAD_ID,
      transaction,
    });

    expect(
      queuedOf(queryClient)?.map((queuedMessage) => queuedMessage.id),
    ).toEqual(["qmsg-existing", "qmsg-server"]);
    expect(queryClient.getQueryData(HISTORY_KEY)).toEqual([
      {
        id: "queued-message:qmsg-server",
        createdAt: 10,
        input: textInput("Queue this"),
      },
    ]);
  });

  it("rolls back optimistic queued message creation", async () => {
    const queryClient = createCacheQueryClient();
    const previousQueue = [makeQueuedMessage({ id: "qmsg-existing" })];
    seedRuntimeCache(queryClient, { queue: previousQueue });
    const request = { id: THREAD_ID, input: textInput("Queue this") };

    const transaction = await beginCreateQueuedMessageTransaction({
      queryClient,
      request,
    });

    rollbackCreateQueuedMessageTransaction({
      queryClient,
      request,
      transaction,
    });
    expect(queuedOf(queryClient)).toEqual(previousQueue);
  });

  it("updates queued message content without changing its queue position", async () => {
    const queryClient = createCacheQueryClient();

    const previousQueue = [
      makeQueuedMessage({ id: "qmsg-first" }),
      makeQueuedMessage({ id: "qmsg-edit", groupWithNext: true }),
      makeQueuedMessage({ id: "qmsg-last" }),
    ];

    seedRuntimeCache(queryClient, { queue: previousQueue });

    const request = {
      expectedUpdatedAt: 1,
      id: THREAD_ID,
      input: textInput("Edited"),
      queuedMessageId: "qmsg-edit",
    };

    const transaction = await beginUpdateQueuedMessageTransaction({
      queryClient,
      request,
    });

    expect(
      queuedOf(queryClient)?.map((queuedMessage) => ({
        content: queuedMessage.content,
        groupWithNext: queuedMessage.groupWithNext,
        id: queuedMessage.id,
      })),
    ).toEqual([
      expect.objectContaining({ id: "qmsg-first" }),
      { content: textInput("Edited"), groupWithNext: true, id: "qmsg-edit" },
      expect.objectContaining({ id: "qmsg-last" }),
    ]);

    applyQueuedMessageUpdateResult({
      queryClient,
      queuedMessage: makeQueuedMessage({
        id: "qmsg-edit",
        content: textInput("Edited"),
        groupWithNext: true,
        updatedAt: 2,
      }),
      threadId: THREAD_ID,
    });
    expect(
      queuedOf(queryClient)?.map((queuedMessage) => queuedMessage.id),
    ).toEqual(["qmsg-first", "qmsg-edit", "qmsg-last"]);
    expect(transaction.previousQueuedMessage).toEqual(previousQueue[1]);
  });

  it("rolls back only edited fields while preserving concurrent queue changes", async () => {
    const queryClient = createCacheQueryClient();
    const first = makeQueuedMessage({ id: "qmsg-first" });

    const edited = makeQueuedMessage({
      id: "qmsg-edit",
      content: textInput("Original"),
      groupWithNext: true,
      updatedAt: 5,
    });

    const last = makeQueuedMessage({ id: "qmsg-last" });
    seedRuntimeCache(queryClient, { queue: [first, edited, last] });

    const request = {
      expectedUpdatedAt: edited.updatedAt,
      id: THREAD_ID,
      input: textInput("Edited"),
      queuedMessageId: edited.id,
    };

    const transaction = await beginUpdateQueuedMessageTransaction({
      queryClient,
      request,
    });

    const added = makeQueuedMessage({ id: "qmsg-added" });
    seedRuntimeCache(queryClient, {
      queue: [
        last,
        {
          ...edited,
          content: request.input,
          groupWithNext: false,
          updatedAt: transaction.optimisticUpdatedAt!,
        },
        added,
      ],
    });

    rollbackUpdateQueuedMessageTransaction({
      queryClient,
      request,
      transaction,
    });
    expect(queuedOf(queryClient)).toEqual([
      last,
      { ...edited, groupWithNext: false },
      added,
    ]);
  });

  it("does not roll back a newer update to the same queued message", async () => {
    const queryClient = createCacheQueryClient();

    const edited = makeQueuedMessage({
      id: "qmsg-edit",
      content: textInput("Original"),
      updatedAt: 5,
    });

    seedRuntimeCache(queryClient, { queue: [edited] });

    const request = {
      expectedUpdatedAt: edited.updatedAt,
      id: THREAD_ID,
      input: textInput("First edit"),
      queuedMessageId: edited.id,
    };

    const transaction = await beginUpdateQueuedMessageTransaction({
      queryClient,
      request,
    });

    const newerQueuedMessage = {
      ...edited,
      content: textInput("Newer edit"),
      updatedAt: transaction.optimisticUpdatedAt! + 1,
    };

    seedRuntimeCache(queryClient, { queue: [newerQueuedMessage] });
    rollbackUpdateQueuedMessageTransaction({
      queryClient,
      request,
      transaction,
    });
    expect(queuedOf(queryClient)).toEqual([newerQueuedMessage]);
  });

  it("does not resurrect an edited message removed before rollback", async () => {
    const queryClient = createCacheQueryClient();
    const edited = makeQueuedMessage({ id: "qmsg-edit", updatedAt: 5 });
    const remaining = makeQueuedMessage({ id: "qmsg-remaining" });
    seedRuntimeCache(queryClient, { queue: [edited, remaining] });

    const request = {
      expectedUpdatedAt: edited.updatedAt,
      id: THREAD_ID,
      input: textInput("Edited"),
      queuedMessageId: edited.id,
    };

    const transaction = await beginUpdateQueuedMessageTransaction({
      queryClient,
      request,
    });

    seedRuntimeCache(queryClient, { queue: [remaining] });
    rollbackUpdateQueuedMessageTransaction({
      queryClient,
      request,
      transaction,
    });
    expect(queuedOf(queryClient)).toEqual([remaining]);
  });

  it("optimistically queues queue-if-active sends", async () => {
    const queryClient = createCacheQueryClient();
    seedRuntimeCache(queryClient, { thread: { status: "active" }, queue: [] });

    const request = {
      id: THREAD_ID,
      mode: "queue-if-active" as const,
      input: textInput("Queue through send"),
    };

    const transaction = await beginSendThreadMessageTransaction({
      queryClient,
      request,
    });

    expect(transaction.kind).toBe("queued-message");
    expect(queuedOf(queryClient)).toMatchObject([
      {
        id: expect.stringMatching(/^optimistic-queued-/u),
        content: textInput("Queue through send"),
      },
    ]);

    rollbackSendThreadMessageTransaction({ queryClient, request, transaction });
    expect(queuedOf(queryClient)).toEqual([]);
  });

  it.each([
    { sendNow: false, kind: "queued-message" },
    { sendNow: true, kind: "accepted-turn" },
  ])(
    "predicts the server pausing an owner send behind a held automatic retry (sendNow $sendNow)",
    async ({ sendNow, kind }) => {
      const queryClient = createCacheQueryClient();
      seedRuntimeCache(queryClient, {
        thread: makeThreadResponse({ id: THREAD_ID, status: "error" }),
        queue: [
          makeQueuedMessage({
            id: "qmsg-retry",
            sendAt: Date.now() + 3_600_000,
            waitingOn: { kind: "time" },
            payload: {
              kind: "retry",
              retryOfTurnRequestId: "creq_failed",
              attempt: 2,
              reason: "Rate limited",
            },
          }),
        ],
      });

      const transaction = await beginSendThreadMessageTransaction({
        queryClient,
        request: {
          id: THREAD_ID,
          mode: "queue-if-active",
          input: textInput("Carry on"),
          ...(sendNow ? { sendNow: true } : {}),
        },
      });

      expect(transaction.kind).toBe(kind);

      if (kind === "queued-message") {
        expect(queuedOf(queryClient)?.at(-1)).toMatchObject({
          waitingOn: { kind: "thread-busy" },
        });
      }
    },
  );

  it("optimistically queues a scheduled send even when the cached thread is idle", async () => {
    const queryClient = createCacheQueryClient();
    const sendAt = Date.now() + 3_600_000;
    seedRuntimeCache(queryClient, { thread: { status: "idle" }, queue: [] });

    const request = {
      id: THREAD_ID,
      mode: "auto" as const,
      input: textInput("Send later"),
      sendAt,
    };

    const transaction = await beginSendThreadMessageTransaction({
      queryClient,
      request,
    });

    expect(transaction.kind).toBe("queued-message");
    expect(queuedOf(queryClient)).toMatchObject([
      { sendAt, waitingOn: { kind: "time" } },
    ]);

    applySendThreadMessageSuccess({
      queryClient,
      realtimeConnected: true,
      request,
      result: {
        ok: true,
        delivery: "queued",
        queuedMessage: makeQueuedMessage({
          id: "qmsg-scheduled",
          content: request.input,
          sendAt,
          waitingOn: { kind: "time" },
        }),
      },
      transaction,
    });

    expect(queuedOf(queryClient)).toMatchObject([
      { id: "qmsg-scheduled", sendAt, waitingOn: { kind: "time" } },
    ]);
  });

  it("queues a submission its plugin expects to hold instead of showing it as sent", async () => {
    const queryClient = createCacheQueryClient();
    seedRuntimeCache(queryClient, { thread: { status: "idle" }, queue: [] });

    const transaction = await beginSendThreadMessageTransaction({
      queryClient,
      request: {
        id: THREAD_ID,
        mode: "auto",
        input: textInput("Save for later"),
        pluginSubmission: { pluginId: "drafts", data: { kind: "draft" } },
        expectedPluginWait: {
          kind: "plugin",
          pluginId: "drafts",
          reason: "Draft",
        },
      },
    });

    expect(transaction.kind).toBe("queued-message");
    expect(
      queryClient.getQueryData<{ status: string }>(THREAD_KEY)?.status,
    ).toBe("idle");
    expect(queuedOf(queryClient)).toMatchObject([
      { waitingOn: { kind: "plugin", pluginId: "drafts", reason: "Draft" } },
    ]);
  });

  it("clears optimistic group edges when deleting a grouped successor", async () => {
    const queryClient = createCacheQueryClient();

    const previousQueue = [
      makeQueuedMessage({ id: "qmsg-1", groupWithNext: true }),
      makeQueuedMessage({ id: "qmsg-2" }),
      makeQueuedMessage({ id: "qmsg-3" }),
    ];

    seedRuntimeCache(queryClient, { queue: previousQueue });
    const request = { id: THREAD_ID, queuedMessageId: "qmsg-2" };

    const transaction = await beginRemoveQueuedMessageTransaction({
      queryClient,
      request,
    });

    expect(queuedOf(queryClient)).toMatchObject([
      { id: "qmsg-1", groupWithNext: false },
      { id: "qmsg-3", groupWithNext: false },
    ]);

    rollbackRemoveQueuedMessageTransaction({
      queryClient,
      request,
      transaction,
    });
    expect(queuedOf(queryClient)).toEqual(previousQueue);
  });

  it("preserves grouping when optimistically reordering without a boundary", async () => {
    const queryClient = createCacheQueryClient();
    seedRuntimeCache(queryClient, {
      queue: [
        makeQueuedMessage({ id: "qmsg-1", groupWithNext: true }),
        makeQueuedMessage({ id: "qmsg-2" }),
        makeQueuedMessage({ id: "qmsg-3" }),
      ],
    });

    await beginReorderQueuedMessageTransaction({
      queryClient,
      request: {
        id: THREAD_ID,
        queuedMessageId: "qmsg-3",
        previousQueuedMessageId: null,
        nextQueuedMessageId: "qmsg-1",
      },
    });

    expect(queuedOf(queryClient)).toMatchObject([
      { id: "qmsg-3", groupWithNext: false },
      { id: "qmsg-1", groupWithNext: false },
      { id: "qmsg-2", groupWithNext: false },
    ]);
  });

  it.each(["failed", "queued", "sent"] as const)(
    "starts Send now on an idle thread at once and reconciles a %s outcome",
    async (outcome) => {
      const queryClient = createCacheQueryClient();

      const thread = idleThread({
        projectId: "project-1",
        queuedWork: "waiting",
      });

      const previousQueue = [
        makeQueuedMessage({
          id: "qmsg-1",
          groupWithNext: true,
          content: textInput("First"),
        }),
        makeQueuedMessage({ id: "qmsg-2", content: textInput("Second") }),
        makeQueuedMessage({ id: "qmsg-3" }),
      ];

      seedRuntimeCache(queryClient, {
        thread,
        sidebar: [thread],
        queue: previousQueue,
        timeline: makeTimelineResponse(),
      });

      const request = {
        id: THREAD_ID,
        mode: "auto" as const,
        queuedMessageId: "qmsg-1",
        requestId: "creq_5555555555",
      };

      const transaction = await beginSendQueuedMessageTransaction({
        queryClient,
        request,
      });

      expect(queuedOf(queryClient)?.map((message) => message.id)).toEqual([
        "qmsg-3",
      ]);
      expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toMatchObject([
        {
          role: "user",
          text: "First",
          turnRequest: { clientRequestId: request.requestId, isGrouped: true },
        },
        {
          role: "user",
          text: "Second",
          turnRequest: { clientRequestId: request.requestId, isGrouped: true },
        },
      ]);
      expect(queryClient.getQueryData(THREAD_KEY)).toMatchObject({
        status: "active",
      });
      expect(sidebarThreadOf(queryClient)).toMatchObject({
        status: "active",
        queuedWork: "waiting",
      });
      expect(
        mergePendingComposerQueuedMessages(
          queryClient,
          THREAD_ID,
          previousQueue,
        ).map((message) => message.id),
      ).toEqual(["qmsg-3"]);

      if (outcome === "failed") {
        rollbackRemoveQueuedMessageTransaction({
          queryClient,
          request,
          transaction,
        });
        expect(queuedOf(queryClient)).toEqual(previousQueue);
        expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toEqual([]);
        expect(queryClient.getQueryData(THREAD_KEY)).toEqual(thread);
        expect(sidebarThreadOf(queryClient)).toMatchObject({ status: "idle" });
      } else if (outcome === "queued") {
        const stillQueued = makeQueuedMessage({
          id: "qmsg-1",
          groupWithNext: true,
          waitingOn: { kind: "provisioning" },
          updatedAt: 2,
        });

        applyQueuedMessageSendResult({
          queryClient,
          request,
          transaction,
          result: { ok: true, delivery: "queued", queuedMessage: stillQueued },
        });
        expect(queuedOf(queryClient)?.map((message) => message.id)).toEqual([
          "qmsg-1",
          "qmsg-2",
          "qmsg-3",
        ]);
        expect(queuedOf(queryClient)?.[0]).toEqual(stillQueued);
        expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toEqual([]);
        expect(queryClient.getQueryData(THREAD_KEY)).toEqual(thread);
      } else {
        applyQueuedMessageSendResult({
          queryClient,
          request,
          transaction,
          result: { ok: true, delivery: "sent" },
        });
        expect(
          mergePendingComposerQueuedMessages(
            queryClient,
            THREAD_ID,
            previousQueue,
          ).map((message) => message.id),
        ).toEqual(["qmsg-2", "qmsg-3"]);
        expect(
          mergePendingComposerQueuedMessages(queryClient, THREAD_ID, [
            previousQueue[2]!,
          ]).map((message) => message.id),
        ).toEqual(["qmsg-3"]);
        expect(
          mergePendingComposerQueuedMessages(
            queryClient,
            THREAD_ID,
            previousQueue,
          ).map((message) => message.id),
        ).toEqual(["qmsg-1", "qmsg-2", "qmsg-3"]);
      }
    },
  );

  it("removes a deleted scheduled message's wait from the sidebar at once and restores it on failure", async () => {
    const queryClient = createCacheQueryClient();

    const scheduled = makeQueuedMessage({
      id: "qmsg-1",
      sendAt: 4_000_000_000_000,
      waitingOn: { kind: "time" },
    });

    const thread = withScheduledWork(
      idleThread({ projectId: "project-1", queuedWork: "waiting" }),
      scheduled,
    );

    const listKey = threadListQueryKey({ archived: false });
    seedRuntimeCache(queryClient, { sidebar: [thread], queue: [scheduled] });
    queryClient.setQueryData(listKey, [thread]);

    const request = { id: THREAD_ID, queuedMessageId: scheduled.id };

    const transaction = await beginRemoveQueuedMessageTransaction({
      queryClient,
      request,
    });

    const listed = () =>
      queryClient.getQueryData<ThreadListEntry[]>(listKey)?.[0];

    expect(listed()?.queuedWork).toBe("none");
    expect(listed()?.work).not.toBeNull();
    expect(listed()?.work?.waits).toEqual([]);
    expect(sidebarThreadOf(queryClient)?.queuedWork).toBe("none");

    rollbackRemoveQueuedMessageTransaction({
      queryClient,
      request,
      transaction,
    });
    expect(listed()).toEqual(thread);
  });

  it("re-projects queued work instead of clearing it when a failed queued create rolls back", async () => {
    const queryClient = createCacheQueryClient();
    const thread = idleThread({ projectId: "project-1", queuedWork: "none" });
    seedRuntimeCache(queryClient, { sidebar: [thread], queue: [] });

    const request = { id: THREAD_ID, input: textInput("Later") };

    const transaction = await beginCreateQueuedMessageTransaction({
      queryClient,
      request,
    });

    queryClient.setQueryData<SidebarBootstrapResponse>(
      sidebarNavigationQueryKey(),
      (navigation) =>
        navigation && {
          ...navigation,
          projects: navigation.projects.map((project) => ({
            ...project,
            threads: project.threads.map((entry) => ({
              ...entry,
              title: "Renamed meanwhile",
            })),
          })),
        },
    );

    rollbackCreateQueuedMessageTransaction({
      queryClient,
      request,
      transaction,
    });
    expect(sidebarThreadOf(queryClient)?.queuedWork).toBe("none");
    expect(sidebarThreadOf(queryClient)?.work).not.toBeNull();
    expect(sidebarThreadOf(queryClient)?.work?.activity).toEqual([]);
  });

  it("keeps Send now in the queue until the server admits the message", async () => {
    const queryClient = createCacheQueryClient();
    const previousQueue = [makeQueuedMessage({ id: "qmsg-1" })];
    seedRuntimeCache(queryClient, {
      queue: previousQueue,
      timeline: makeTimelineResponse(),
    });

    const request = {
      id: THREAD_ID,
      mode: "auto" as const,
      queuedMessageId: "qmsg-1",
    };

    const transaction = await beginSendQueuedMessageTransaction({
      queryClient,
      request,
    });

    expect(queuedOf(queryClient)).toEqual(previousQueue);
    expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toEqual([]);

    applyQueuedMessageSendResult({
      queryClient,
      request,
      transaction,
      result: { ok: true, delivery: "sent" },
    });
    expect(queuedOf(queryClient)).toEqual([]);
    expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toEqual([]);
    expect(queryClient.getQueryState(TIMELINE_KEY)?.isInvalidated).toBe(true);
  });

  it("updates the retained queue row when delivery remains queued", async () => {
    const queryClient = createCacheQueryClient();

    const previousQueue = [
      makeQueuedMessage({ id: "qmsg-1", waitingOn: { kind: "thread-busy" } }),
    ];

    const previousThread = {
      id: THREAD_ID,
      status: "starting",
      updatedAt: 1,
      runtime: { displayStatus: "provisioning" },
    };

    seedRuntimeCache(queryClient, {
      queue: previousQueue,
      thread: previousThread,
      timeline: makeTimelineResponse(),
    });

    const request = {
      id: THREAD_ID,
      mode: "steer" as const,
      queuedMessageId: "qmsg-1",
    };

    const transaction = await beginSendQueuedMessageTransaction({
      queryClient,
      request,
    });

    applyQueuedMessageSendResult({
      queryClient,
      request,
      result: {
        ok: true,
        delivery: "queued",
        queuedMessage: makeQueuedMessage({
          id: "qmsg-1",
          waitingOn: { kind: "provisioning" },
          updatedAt: 2,
        }),
      },
      transaction,
    });

    expect(queuedOf(queryClient)).toEqual([
      makeQueuedMessage({
        id: "qmsg-1",
        waitingOn: { kind: "provisioning" },
        updatedAt: 2,
      }),
    ]);
    expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toEqual([]);
    expect(queryClient.getQueryData(THREAD_KEY)).toEqual(previousThread);
  });

  it("does not duplicate a queued-row steer or overwrite newer thread state after realtime wins", async () => {
    const queryClient = createCacheQueryClient();

    const queuedMessage = makeQueuedMessage({
      waitingOn: { kind: "thread-busy" },
    });

    const previousThread = {
      id: THREAD_ID,
      status: "starting",
      updatedAt: 1,
      runtime: { displayStatus: "provisioning" },
    };

    seedRuntimeCache(queryClient, {
      queue: [queuedMessage],
      thread: previousThread,
      timeline: makeTimelineResponse(),
    });

    const request = {
      id: THREAD_ID,
      mode: "steer" as const,
      queuedMessageId: queuedMessage.id,
    };

    const transaction = await beginSendQueuedMessageTransaction({
      queryClient,
      request,
    });

    const authoritativeQueuedMessage = makeQueuedMessage({
      waitingOn: { kind: "provisioning" },
      updatedAt: 2,
    });

    const realtimeThread = {
      ...previousThread,
      title: "Realtime title",
      updatedAt: 2,
    };

    seedRuntimeCache(queryClient, {
      queue: [authoritativeQueuedMessage],
      thread: realtimeThread,
    });

    applyQueuedMessageSendResult({
      queryClient,
      request,
      result: {
        ok: true,
        delivery: "queued",
        queuedMessage: authoritativeQueuedMessage,
      },
      transaction,
    });

    expect(queuedOf(queryClient)).toEqual([authoritativeQueuedMessage]);
    expect(queryClient.getQueryData(THREAD_KEY)).toEqual(realtimeThread);
    expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toEqual([]);
  });

  it("repairs group edges only after sending a grouped successor", async () => {
    const queryClient = createCacheQueryClient();

    const previousQueue = [
      makeQueuedMessage({ id: "qmsg-1", groupWithNext: true }),
      makeQueuedMessage({ id: "qmsg-2" }),
      makeQueuedMessage({ id: "qmsg-3" }),
    ];

    seedRuntimeCache(queryClient, {
      queue: previousQueue,
      timeline: makeTimelineResponse(),
    });

    const request = {
      id: THREAD_ID,
      mode: "auto" as const,
      queuedMessageId: "qmsg-2",
    };

    const transaction = await beginSendQueuedMessageTransaction({
      queryClient,
      request,
    });

    expect(queuedOf(queryClient)).toEqual(previousQueue);
    applyQueuedMessageSendResult({
      queryClient,
      request,
      transaction,
      result: { ok: true, delivery: "sent" },
    });
    expect(queuedOf(queryClient)).toMatchObject([
      { id: "qmsg-1", groupWithNext: false },
      { id: "qmsg-3", groupWithNext: false },
    ]);
  });

  it("confirms only the acknowledged member of a client-side group", async () => {
    const queryClient = createCacheQueryClient();

    const previousQueue = [
      makeQueuedMessage({ id: "qmsg-1", groupWithNext: true }),
      makeQueuedMessage({ id: "qmsg-2", content: textInput("Second") }),
      makeQueuedMessage({ id: "qmsg-3", content: textInput("Third") }),
    ];

    seedRuntimeCache(queryClient, {
      queue: previousQueue,
      timeline: makeTimelineResponse(),
    });

    const request = {
      id: THREAD_ID,
      mode: "auto" as const,
      queuedMessageId: "qmsg-1",
    };

    const transaction = await beginSendQueuedMessageTransaction({
      queryClient,
      request,
    });

    expect(queuedOf(queryClient)).toEqual(previousQueue);
    applyQueuedMessageSendResult({
      queryClient,
      request,
      transaction,
      result: { ok: true, delivery: "sent" },
    });
    expect(
      queuedOf(queryClient)?.map((queuedMessage) => queuedMessage.id),
    ).toEqual(["qmsg-2", "qmsg-3"]);
    expect(
      mergePendingComposerQueuedMessages(
        queryClient,
        THREAD_ID,
        previousQueue.slice(1),
      ).map((message) => message.id),
    ).toEqual(["qmsg-2", "qmsg-3"]);
    expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toEqual([]);
  });

  it("shows an optimistic user row when sending a queued message with messageSource kind user", async () => {
    const queryClient = createCacheQueryClient();
    const thread = idleThread({ updatedAt: 1 });

    const queued = makeQueuedMessage({
      id: "qmsg-user-source",
      messageSource: { kind: "user" },
    });

    seedRuntimeCache(queryClient, {
      thread,
      queue: [queued],
      timeline: makeTimelineResponse(),
    });

    await beginSendQueuedMessageTransaction({
      queryClient,
      request: {
        id: THREAD_ID,
        mode: "auto",
        requestId: "creq_3333333333",
        queuedMessageId: queued.id,
      },
    });

    const rows = displayedTimelineRows(queryClient, TIMELINE_KEY);
    expect(rows).toHaveLength(1);
    expect(rows?.[0]).toMatchObject({
      kind: "conversation",
      role: "user",
    });
  });

  it.each(["inline", "queued"] as const)(
    "preserves a confirmed timeline and newer idle state when %s admission is acknowledged late",
    async (kind) => {
      const queryClient = createCacheQueryClient();
      const thread = idleThread({ updatedAt: 1 });
      const queued = makeQueuedMessage();
      seedRuntimeCache(queryClient, {
        thread,
        timeline: makeTimelineResponse(),
        queue: kind === "queued" ? [queued] : [],
      });

      const request = {
        id: THREAD_ID,
        mode: "auto" as const,
        requestId: "creq_2222222222",
        input: queued.content,
      };

      const queuedRequest = { ...request, queuedMessageId: queued.id };

      const transaction =
        kind === "inline"
          ? await beginSendThreadMessageTransaction({ queryClient, request })
          : await beginSendQueuedMessageTransaction({
              queryClient,
              request: queuedRequest,
            });

      const confirmed = conversationRow({
        id: "confirmed",
        threadId: THREAD_ID,
        role: "user",
        text: "Queued message",
        turnRequest: {
          clientRequestId: request.requestId,
          isGrouped: false,
          kind: "message",
          status: "accepted",
        },
      });

      const completed = { ...thread, updatedAt: 3 };
      seedRuntimeCache(queryClient, {
        timeline: makeTimelineResponse({ rows: [confirmed] }),
        thread: completed,
      });

      if (kind === "inline" && "kind" in transaction) {
        applySendThreadMessageSuccess({
          queryClient,
          request,
          transaction,
          realtimeConnected: true,
          result: { ok: true, delivery: "sent" },
        });
      } else if (!("kind" in transaction)) {
        applyQueuedMessageSendResult({
          queryClient,
          request: queuedRequest,
          transaction,
          result: { ok: true, delivery: "sent" },
        });
      }

      expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toEqual([
        confirmed,
      ]);
      expect(queryClient.getQueryData(THREAD_KEY)).toEqual(completed);
      expect(queuedOf(queryClient)).toEqual([]);
    },
  );

  it("immediately starts an idle send when cached readiness permits it", async () => {
    const queryClient = createCacheQueryClient();
    const thread = idleThread();
    seedRuntimeCache(queryClient, { thread, timeline: makeTimelineResponse() });
    queryClient.setQueryData(BOOTSTRAP_KEY, {
      ...thread,
      experimental_pluginData: [
        {
          pluginId: "test-admission",
          method: "readiness",
          dispatchReadiness: true,
          outcome: { ok: true, result: { action: "proceed" } },
        },
      ],
    });

    const transaction = await beginSendThreadMessageTransaction({
      queryClient,
      request: {
        id: THREAD_ID,
        mode: "auto",
        input: textInput("Start immediately"),
      },
    });

    expect(transaction.kind).toBe("accepted-turn");
    expect(queryClient.getQueryData(THREAD_KEY)).toMatchObject({
      status: "active",
      runtime: { displayStatus: "active" },
    });
    expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toMatchObject([
      { kind: "conversation", role: "user", text: "Start immediately" },
    ]);
    expect(queuedOf(queryClient) ?? []).toEqual([]);
  });

  it.each([
    "unknown",
    "wait",
    "legacy",
    "failed",
    "malformed",
    "paused",
    "steering",
    "starting",
    "invalidated",
  ])(
    "keeps plugin readiness advisory during %s admission",
    async (scenario) => {
      const queryClient = createCacheQueryClient();

      const status: ThreadListEntry["status"] =
        scenario === "steering"
          ? "active"
          : scenario === "starting"
            ? "starting"
            : "idle";

      const thread = makeThreadListEntryFixture({
        id: THREAD_ID,
        status,
        runtime: { displayStatus: status },
      });

      seedRuntimeCache(queryClient, {
        thread,
        timeline: makeTimelineResponse(),
        paused:
          scenario === "paused" ||
          scenario === "steering" ||
          scenario === "starting",
      });

      if (scenario !== "unknown") {
        queryClient.setQueryData(BOOTSTRAP_KEY, {
          ...thread,
          experimental_pluginData: [
            {
              pluginId: "test-admission",
              method: "readiness",
              ...(scenario === "legacy" ? {} : { dispatchReadiness: true }),
              outcome:
                scenario === "failed"
                  ? { ok: false, error: { message: "Preview unavailable" } }
                  : {
                      ok: true,
                      result: {
                        action: "wait",
                        reason:
                          scenario === "malformed" ? 5 : "All slots occupied",
                      },
                    },
            },
          ],
        });
      }

      if (scenario === "invalidated") {
        await queryClient.invalidateQueries({
          queryKey: BOOTSTRAP_KEY,
          refetchType: "none",
        });
      }

      const transaction = await beginSendThreadMessageTransaction({
        queryClient,
        request: {
          id: THREAD_ID,
          mode: scenario === "starting" ? "steer" : "auto",
          input: textInput("Send"),
        },
      });

      if (scenario === "paused") {
        expect(transaction.kind).toBe("queued-message");
        expect(queryClient.getQueryData(THREAD_KEY)).toMatchObject({
          status: "idle",
        });
        expect(queuedOf(queryClient)).toMatchObject([
          {
            waitingOn: { kind: "server-update" },
          },
        ]);
        expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toEqual([]);
      } else {
        expect(transaction.kind).toBe("accepted-turn");
        expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toMatchObject([
          {
            text: "Send",
            turnRequest: {
              kind:
                scenario === "steering" || scenario === "starting"
                  ? "steer"
                  : "message",
            },
          },
        ]);
      }
    },
  );

  it.each(["queue", "timeline"])(
    "retires a stale machine hold once its submission is in the timeline (%s arrives first)",
    (first) => {
      const queryClient = createCacheQueryClient();
      const submissionId = "sub_0123456789abcdef0123456789abcdef";
      const other = makeQueuedMessage({ id: "another" });

      const held = makeQueuedMessage({
        content: [{ type: "text", text: "Send", mentions: [], submissionId }],
        waitingOn: {
          kind: "plugin",
          pluginId: "concurrency-limit",
          reason: "1 of 1 running on host Origin",
        },
      });

      const timeline = makeTimelineResponse({
        maxSeq: 2,
        rows: [
          conversationRow({
            threadId: THREAD_ID,
            role: "user",
            text: "Send",
            seq: 2,
            turnRequest: {
              kind: "message",
              status: "accepted",
              clientRequestId: null,
              isGrouped: false,
              submissionId,
            },
          }),
        ],
      });

      const readQueue = beginPendingQueuedMessagesRead(queryClient, THREAD_ID);

      const readTimeline = beginPendingSentMessageRead({
        queryClient,
        threadId: THREAD_ID,
        displayedMaxSeq: 1,
      });

      const deliverQueue = () =>
        queryClient.setQueryData(QUEUE_KEY, readQueue([held, other]));

      if (first === "queue") deliverQueue();
      readTimeline(timeline);
      queryClient.setQueryData(TIMELINE_KEY, timeline);

      if (first === "timeline") deliverQueue();
      expect(queuedOf(queryClient)).toEqual([other]);
    },
  );

  it("keeps a real hold until its own turn is accepted and preserves retries", () => {
    const queryClient = createCacheQueryClient();
    const submissionId = "sub_0123456789abcdef0123456789abcdef";

    const content = [
      { type: "text" as const, text: "Send", mentions: [], submissionId },
    ];

    const held = makeQueuedMessage({
      content,
      waitingOn: {
        kind: "plugin",
        pluginId: "concurrency-limit",
        reason: "Host full",
      },
    });

    const retry = makeQueuedMessage({
      id: "retry",
      content,
      payload: {
        kind: "retry",
        attempt: 2,
        retryOfTurnRequestId: "creq_failed",
        reason: "Retry",
      },
    });

    const previous = makeQueuedMessage({ id: "previous", groupWithNext: true });
    const queue = [previous, held, retry];
    const readQueue = beginPendingQueuedMessagesRead(queryClient, THREAD_ID);

    const row = (threadId: string, status: "accepted" | "pending") =>
      conversationRow({
        threadId,
        role: "user",
        text: "Send",
        seq: 2,
        turnRequest: {
          kind: "message",
          status,
          clientRequestId: null,
          isGrouped: false,
          submissionId,
        },
      });

    queryClient.setQueryData(
      TIMELINE_KEY,
      makeTimelineResponse({
        rows: [row(THREAD_ID, "pending"), row("elsewhere", "accepted")],
      }),
    );
    expect(readQueue(queue)).toEqual(queue);
    queryClient.setQueryData(
      TIMELINE_KEY,
      makeTimelineResponse({
        rows: [turnRow({ children: [row(THREAD_ID, "accepted")] })],
      }),
    );
    expect(readQueue(queue)).toEqual([
      { ...previous, groupWithNext: false },
      retry,
    ]);

    queryClient.setQueryData(QUEUE_KEY, [retry]);
    applyOutboxThreadMessageDelivered({
      queryClient,
      entry: {
        schema: 1,
        sequence: 1,
        state: { kind: "waiting" },
        storeId: "store",
        submissionId,
        createdAt: 1,
        attachments: [],
        action: {
          kind: "thread-message",
          projectId: "project-1",
          target: { threadId: THREAD_ID },
          message: { input: content },
        },
      },
      receipt: {
        version: 1,
        submissionId,
        storeId: "store",
        action: "thread-message",
        threadId: THREAD_ID,
        queuedMessageId: held.id,
        acceptedAt: 2,
        replayed: false,
      },
    });
    expect(queuedOf(queryClient)).toEqual([retry]);
  });

  it("applies a plugin hold only when the server confirms it", async () => {
    const queryClient = createCacheQueryClient();
    seedRuntimeCache(queryClient, {
      thread: {
        id: THREAD_ID,
        status: "idle",
        updatedAt: 1,
        runtime: { displayStatus: "idle" },
      },
      timeline: makeTimelineResponse(),
      queue: [],
    });
    queryClient.setQueryData(BOOTSTRAP_KEY, {
      experimental_pluginData: [
        {
          pluginId: "limiter",
          method: "readiness",
          dispatchReadiness: true,
          outcome: { ok: true, result: { action: "wait", reason: "busy" } },
        },
      ],
    });

    const request = {
      id: THREAD_ID,
      mode: "queue-if-active" as const,
      input: textInput("ship the notes"),
    };

    const transaction = await beginSendThreadMessageTransaction({
      queryClient,
      request,
    });

    expect(transaction.kind).toBe("accepted-turn");
    expect(queuedOf(queryClient)).toEqual([]);

    applySendThreadMessageSuccess({
      queryClient,
      realtimeConnected: true,
      request,
      result: {
        ok: true,
        delivery: "queued",
        queuedMessage: makeQueuedMessage({
          content: request.input,
          waitingOn: { kind: "plugin", pluginId: "limiter", reason: "busy" },
        }),
      },
      transaction,
    });
    await Promise.resolve();

    expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toEqual([]);
    expect(queryClient.getQueryData(THREAD_KEY)).toMatchObject({
      status: "idle",
      runtime: { displayStatus: "idle" },
    });
    expect(queryClient.getQueryData(HISTORY_KEY)).toMatchObject([
      { input: request.input },
    ]);
    expect(queryClient.getQueryState(QUEUE_KEY)?.isInvalidated).toBe(true);
    expect(queuedOf(queryClient)).toMatchObject([
      {
        content: request.input,
        waitingOn: { kind: "plugin", pluginId: "limiter" },
      },
    ]);
  });

  it("sends a sendNow message past plugin and time holds instead of queuing it", async () => {
    const queryClient = createCacheQueryClient();
    seedRuntimeCache(queryClient, {
      thread: {
        id: THREAD_ID,
        status: "idle",
        updatedAt: 1,
        runtime: { displayStatus: "idle" },
      },
      timeline: makeTimelineResponse(),
      queue: [],
    });
    queryClient.setQueryData(BOOTSTRAP_KEY, {
      experimental_pluginData: [
        {
          pluginId: "concurrency-limit",
          method: "getDispatchReadiness",
          dispatchReadiness: true,
          outcome: {
            ok: true,
            result: { action: "wait", reason: "3 of 3 running on host Mac" },
          },
        },
      ],
    });

    const transaction = await beginSendThreadMessageTransaction({
      queryClient,
      request: {
        id: THREAD_ID,
        mode: "auto",
        sendNow: true,
        sendAt: Date.now() + 60_000,
        input: textInput("start anyway"),
      },
    });

    expect(transaction.kind).toBe("accepted-turn");
    expect(queuedOf(queryClient)).toEqual([]);
    expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toMatchObject([
      { role: "user", text: "start anyway" },
    ]);
  });

  it.each([false, true])(
    "keeps newer realtime queue and thread state when it arrives before send success (pending row=%s)",
    async (pendingRow) => {
      const queryClient = createCacheQueryClient();

      const previousThread = {
        id: THREAD_ID,
        status: "idle",
        updatedAt: 1,
        runtime: { displayStatus: "idle" },
      };

      const initialSidebar = idleThread();
      seedRuntimeCache(queryClient, {
        thread: previousThread,
        sidebar: [initialSidebar],
        timeline: makeTimelineResponse(),
        queue: [],
      });

      const request = {
        id: THREAD_ID,
        mode: "auto" as const,
        input: textInput("Wait for input"),
      };

      const transaction = await beginSendThreadMessageTransaction({
        queryClient,
        request,
      });

      const authoritativeQueuedMessage = makeQueuedMessage({
        id: "qmsg-realtime",
        content: request.input,
        waitingOn: { kind: "interaction" },
        updatedAt: 5,
      });

      const realtimeThread = {
        ...previousThread,
        status: "starting",
        updatedAt: 5,
        runtime: { displayStatus: "provisioning" },
      };

      const newerSidebar = makeThreadListEntryFixture({
        ...initialSidebar,
        status: "starting",
        runtime: { displayStatus: "provisioning" },
        queuedWork: "none",
        updatedAt: 5,
      });

      seedRuntimeCache(queryClient, {
        queue: [authoritativeQueuedMessage],
        thread: realtimeThread,
        sidebar: [newerSidebar],
        ...(pendingRow ? {} : { timeline: makeTimelineResponse() }),
      });

      applySendThreadMessageSuccess({
        queryClient,
        realtimeConnected: true,
        request,
        result: {
          ok: true,
          delivery: "queued",
          queuedMessage: authoritativeQueuedMessage,
        },
        transaction,
      });

      expect(sidebarThreadOf(queryClient)).toEqual(newerSidebar);
      expect(queuedOf(queryClient)).toEqual([authoritativeQueuedMessage]);
      expect(queryClient.getQueryData(THREAD_KEY)).toEqual(realtimeThread);
      expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toEqual([]);
    },
  );

  it("keeps an accepted send local while realtime is connected: prompt history is prepended, not refetched, and default execution options only go stale", async () => {
    const queryClient = createCacheQueryClient();
    seedRuntimeCache(queryClient, {
      thread: {
        id: THREAD_ID,
        status: "idle",
        runtime: { displayStatus: "idle" },
      },
      timeline: makeTimelineResponse(),
    });

    const { fns, cleanup } = observeQueries(queryClient, {
      promptHistory: { key: HISTORY_KEY, value: [] },
      defaultExecutionOptions: {
        key: threadDefaultExecutionOptionsQueryKey(THREAD_ID),
        value: null,
      },
    });

    await vi.waitFor(() => {
      expect(fns.promptHistory).toHaveBeenCalledTimes(1);
      expect(fns.defaultExecutionOptions).toHaveBeenCalledTimes(1);
    });

    const request = {
      id: THREAD_ID,
      mode: "auto" as const,
      input: textInput("Accepted prompt"),
    };

    const transaction = await beginSendThreadMessageTransaction({
      queryClient,
      request,
    });

    expect(transaction.kind).toBe("accepted-turn");
    expect(queryClient.getQueryData(THREAD_KEY)).toMatchObject({
      status: "active",
      runtime: { displayStatus: "active" },
    });
    expect(queuedOf(queryClient)).toBeUndefined();
    expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toMatchObject([
      { kind: "conversation", text: "Accepted prompt" },
    ]);

    applySendThreadMessageSuccess({
      queryClient,
      realtimeConnected: true,
      request,
      result: { ok: true, delivery: "sent" },
      transaction,
    });
    await Promise.resolve();

    expect(queryClient.getQueryData(HISTORY_KEY)).toMatchObject([
      { input: request.input },
    ]);
    expect(fns.promptHistory).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryState(HISTORY_KEY)?.isInvalidated).toBe(false);
    expect(
      queryClient.getQueryState(
        threadDefaultExecutionOptionsQueryKey(THREAD_ID),
      )?.isInvalidated,
    ).toBe(true);
    expect(fns.defaultExecutionOptions).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("refreshes authoritative history after a queued send is admitted", async () => {
    const queryClient = createCacheQueryClient();

    const activeThread = {
      status: "active",
      updatedAt: 1,
      runtime: { displayStatus: "active" },
    };

    seedRuntimeCache(queryClient, {
      thread: activeThread,
      timeline: makeTimelineResponse(),
    });

    const { fns, cleanup } = observeQueries(queryClient, {
      queuedMessages: { key: QUEUE_KEY, value: [] },
      promptHistory: { key: HISTORY_KEY, value: [] },
      thread: { key: THREAD_KEY, value: activeThread },
    });

    await vi.waitFor(() => {
      expect(fns.queuedMessages).toHaveBeenCalledTimes(1);
      expect(fns.promptHistory).toHaveBeenCalledTimes(1);
    });

    const request = {
      id: THREAD_ID,
      mode: "queue-if-active" as const,
      input: textInput("Queued prompt"),
    };

    const transaction = await beginSendThreadMessageTransaction({
      queryClient,
      request,
    });

    expect(transaction.kind).toBe("queued-message");

    applySendThreadMessageSuccess({
      queryClient,
      realtimeConnected: true,
      request,
      result: { ok: true, delivery: "sent" },
      transaction,
    });
    await vi.waitFor(() => {
      expect(fns.queuedMessages).toHaveBeenCalledTimes(2);
      expect(fns.thread).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryState(THREAD_KEY)?.isInvalidated).toBe(false);
    });

    expect(queryClient.getQueryData(HISTORY_KEY)).toMatchObject([
      { input: request.input },
    ]);
    expect(fns.promptHistory).toHaveBeenCalledTimes(1);
    expect(queuedOf(queryClient)).toEqual([]);
    expect(displayedTimelineRows(queryClient, TIMELINE_KEY)).toEqual([]);
    expect(queryClient.getQueryState(TIMELINE_KEY)?.isInvalidated).toBe(true);
    cleanup();
  });
});

it("ignores an older queue read that completes after a newer delivery", () => {
  const client = new QueryClient();

  const held = [
    makeQueuedMessage({
      waitingOn: {
        kind: "plugin",
        pluginId: "concurrency-limit",
        reason: "Full",
      },
    }),
  ];

  client.setQueryData(QUEUE_KEY, held);
  const stale = beginPendingQueuedMessagesRead(client, THREAD_ID);
  const current = beginPendingQueuedMessagesRead(client, THREAD_ID);
  client.setQueryData(QUEUE_KEY, current([]));
  expect(stale(held)).toEqual([]);
});

import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDeferredPromise } from "@omnyo/test-helpers";
import type { SidebarBootstrapResponse } from "@omnyo/server-contract";
import {
  makeThreadListEntry,
  makeThreadQueuedMessage,
} from "@omnyo/test-helpers/domain-fixtures";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import {
  sidebarNavigationQueryKey,
  threadQueryKey,
  threadQueuedMessagesQueryKey,
} from "@/hooks/queries/query-keys";
import type { OutboxEntry } from "./send-outbox-entry";
import type { DeliveredOutboxEntry } from "./send-outbox-drain";
import type { SendOutboxStore } from "./send-outbox-store";

const state = vi.hoisted(() => {
  const entries: OutboxEntry[] = [];
  const listeners = new Set<Parameters<SendOutboxStore["subscribe"]>[0]>();

  const announce = (staged?: OutboxEntry) => {
    for (const listener of listeners) listener(staged);
  };

  const store: SendOutboxStore = {
    async stage(entry) {
      const staged: OutboxEntry = {
        ...entry,
        schema: 1,
        sequence: entries.length + 1,
        state: { kind: "waiting" },
      };

      entries.push(structuredClone(staged));
      announce(staged);

      return staged;
    },
    async list() {
      return structuredClone(entries);
    },
    async count() {
      return entries.length;
    },
    async recordUpload() {},
    async setState(id, next) {
      const entry = entries.find((item) => item.submissionId === id);

      if (entry) entry.state = next;
      announce();
    },
    async resolvePause(submissionId, resolution) {
      const { resolveOutboxPause } = await import("./send-outbox-entry");

      const index = entries.findIndex(
        (entry) => entry.submissionId === submissionId,
      );

      const current = entries[index];

      if (current) {
        const next = resolveOutboxPause(current, resolution);

        if (next === null) entries.splice(index, 1);
        else entries[index] = next;
      }

      announce();
    },
    async settle({ submissionId }) {
      const index = entries.findIndex(
        (entry) => entry.submissionId === submissionId,
      );

      if (index >= 0) entries.splice(index, 1);
      announce();
    },
    async readAlias() {
      return null;
    },
    async readKnownStoreId() {
      return "store";
    },
    async rememberStoreId() {},
    subscribe(listener) {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  };

  let onDelivered: ((delivery: DeliveredOutboxEntry) => void) | null = null;

  return {
    entries,
    wake: vi.fn(),
    listeners,
    store,
    connection: "connected",
    get onDelivered() {
      return onDelivered;
    },
    set onDelivered(callback) {
      onDelivered = callback;
    },
  };
});

vi.mock("../sdk", () => ({
  sdk: { threads: { get: vi.fn() } },
}));

vi.mock("../ws", () => ({
  wsManager: {
    getConnectionState: () => state.connection,
    onConnected: () => () => undefined,
    onResumed: () => () => undefined,
  },
}));

vi.mock("./send-outbox-store", () => ({
  createIndexedDbSendOutboxStore: () => state.store,
}));

vi.mock("./send-outbox-failure", () => ({
  classifyOutboxFailure: () => ({ kind: "retry" }),
  sdkSendOutboxTransport: { readStoreId: async () => "store" },
}));

vi.mock("./send-outbox-drain", () => ({
  createSendOutboxDrainer: (deps: {
    onDelivered: (delivery: DeliveredOutboxEntry) => void;
  }) => {
    state.onDelivered = deps.onDelivered;

    return { wake: state.wake, dispose() {} };
  },
}));

const clients: QueryClient[] = [];

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", {});
  state.entries.splice(0);
  state.listeners.clear();
  state.connection = "connected";
  state.onDelivered = null;
});

afterEach(() => {
  vi.useRealTimers();

  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

function fixture() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });

  clients.push(queryClient);

  const idle = makeThreadListEntry({
    id: "thr_saved",
    projectId: "proj_saved",
    status: "idle",
    runtime: { displayStatus: "idle" },
  });

  queryClient.setQueryData(
    sidebarNavigationQueryKey(),
    makeSidebarBootstrapResponse({
      projects: [
        makeProjectWithThreadsResponse({ id: idle.projectId, threads: [idle] }),
      ],
    }),
  );

  const sidebar = () =>
    queryClient.getQueryData<SidebarBootstrapResponse>(
      sidebarNavigationQueryKey(),
    )?.projects[0]?.threads[0];

  const args = {
    queryClient,
    threadId: idle.id,
    projectId: idle.projectId,
    execution: null,
    sourceOf: () => null,
    submission: {
      input: [{ type: "text" as const, text: "Send", mentions: [] }],
      prepareInput: undefined,
      getDraft: () => ({ text: "Send", mentions: [], attachments: [] }),
    },
  };

  return { queryClient, sidebar, args };
}

async function pausedFollowUp(
  withLocalFile = false,
  code = "placement_refused",
) {
  const outbox = await import("./send-outbox");
  const { sdk } = await import("../sdk");
  const { stageTimelineFollowUp } = await import("./stage-timeline-follow-up");
  const { queryClient, args } = fixture();

  const thread = makeThreadResponse({
    id: args.threadId,
    projectId: args.projectId,
    environmentId: "before",
  });

  queryClient.setQueryData(threadQueryKey(thread.id), thread);
  await outbox.startSendOutbox(queryClient);
  await stageTimelineFollowUp({
    ...args,
    submission: {
      ...args.submission,
      input: withLocalFile
        ? [{ type: "localFile", name: "notes.txt", path: "/tmp/notes.txt" }]
        : args.submission.input,
    },
  });
  const entry = state.entries[0]!;
  await state.store.setState(entry.submissionId, {
    kind: "paused",
    code,
    message: "The chat changed machines. Refresh before sending.",
  });
  await vi.waitFor(() =>
    expect(outbox.readSendOutboxSnapshot()[0]?.state.kind).toBe("paused"),
  );

  return { entry, outbox, thread, get: vi.mocked(sdk.threads.get) };
}

it("refreshes placement only on explicit retry and keeps the original submission", async () => {
  const { entry, outbox, thread, get } = await pausedFollowUp();
  expect(get).not.toHaveBeenCalled();
  get.mockResolvedValue({ ...thread, environmentId: "after" });
  const original = structuredClone(entry);

  if (original.action.kind !== "thread-message")
    throw new Error("Expected follow-up");
  await outbox.retryOutboxEntry(entry.submissionId);
  expect(get).toHaveBeenCalledWith({ threadId: thread.id });
  expect(state.entries).toEqual([
    {
      ...original,
      state: { kind: "waiting" },
      action: {
        ...original.action,
        message: { ...original.action.message, expectedEnvironmentId: "after" },
      },
    },
  ]);
});

it("keeps a refused message paused when the destination cannot be refreshed", async () => {
  const { entry, outbox, get } = await pausedFollowUp();
  get.mockRejectedValue(new Error("Offline"));
  await expect(outbox.retryOutboxEntry(entry.submissionId)).rejects.toThrow(
    "Offline",
  );
  expect(state.entries[0]?.state.kind).toBe("paused");
  expect(outbox.readSendOutboxSnapshot()[0]?.state.kind).toBe("paused");
});

it("does not retarget a machine-local file on retry", async () => {
  const { entry, outbox, thread, get } = await pausedFollowUp(true);
  get.mockResolvedValue({ ...thread, environmentId: "after" });
  await expect(outbox.retryOutboxEntry(entry.submissionId)).rejects.toThrow(
    "Reattach",
  );
  expect(state.entries[0]).toMatchObject({
    state: { kind: "paused" },
    action: { message: { expectedEnvironmentId: "before" } },
  });
});

it("retains the original placement when retrying unrelated refusals", async () => {
  const { entry, outbox, get } = await pausedFollowUp(
    false,
    "thread_not_found",
  );

  get.mockClear();
  await outbox.retryOutboxEntry(entry.submissionId);
  expect(get).not.toHaveBeenCalled();
  expect(state.entries[0]).toMatchObject({
    state: { kind: "waiting" },
    action: { message: { expectedEnvironmentId: "before" } },
  });
});

it("protects the next refusal when a previous retry finishes its machine lookup late", async () => {
  const { entry, outbox, thread, get } = await pausedFollowUp();
  const lookup = createDeferredPromise<typeof thread>();
  get.mockClear().mockReturnValue(lookup.promise);
  const retry = outbox.retryOutboxEntry(entry.submissionId);
  await vi.waitFor(() => expect(get).toHaveBeenCalled());
  await state.store.setState(entry.submissionId, {
    kind: "paused",
    code: "placement_refused",
    pauseId: "new",
    message: "Moved again",
  });
  lookup.resolve({ ...thread, environmentId: "after" });
  await retry;
  await outbox.discardOutboxEntry(entry.submissionId);
  expect(state.entries).toMatchObject([
    {
      submissionId: entry.submissionId,
      state: { kind: "paused", pauseId: "new" },
    },
  ]);
  await outbox.discardOutboxEntry(entry.submissionId, "new");
  expect(state.entries).toHaveLength(0);
});

it("shows a refused pending-chat message on its created chat and verifies that chat on retry", async () => {
  const { entry, outbox, thread, get } = await pausedFollowUp();

  if (entry.action.kind !== "thread-message")
    throw new Error("Missing message");
  const alias = vi.spyOn(state.store, "readAlias").mockResolvedValue(thread.id);

  try {
    entry.action.target = { pendingChatId: "pending-chat" };
    await state.store.setState(entry.submissionId, {
      kind: "paused",
      pauseId: "aliased",
      code: "placement_refused",
      message: "Moved",
    });
    await vi.waitFor(() =>
      expect(
        outbox.outboxEntriesForConversation(
          outbox.readSendOutboxSnapshot(),
          thread.id,
        ),
      ).toMatchObject([{ state: { pauseId: "aliased" } }]),
    );
    get.mockClear().mockResolvedValue({ ...thread, environmentId: "after" });
    await outbox.retryOutboxEntry(entry.submissionId, "aliased");
    expect(get).toHaveBeenCalledWith({ threadId: thread.id });
    expect(state.entries).toMatchObject([
      {
        state: { kind: "waiting" },
        action: {
          target: { pendingChatId: "pending-chat" },
          message: { expectedEnvironmentId: "after" },
        },
      },
    ]);
  } finally {
    alias.mockRestore();
  }
});

it("ignores a stale discard after another tab has retried a paused send", async () => {
  const { entry, outbox, thread, get } = await pausedFollowUp();
  get.mockResolvedValue({ ...thread, environmentId: "after" });
  await outbox.retryOutboxEntry(entry.submissionId);
  await outbox.discardOutboxEntry(entry.submissionId);
  expect(state.entries).toMatchObject([
    { submissionId: entry.submissionId, state: { kind: "waiting" } },
  ]);
});

it.each(["local", "remote"])(
  "reports the exact 47 annotation revisions on %s outbox acceptance",
  async (owner) => {
    const { startSendOutbox } = await import("./send-outbox");

    const { stageTimelineFollowUp } =
      await import("./stage-timeline-follow-up");

    const { subscribeComposerSubmitted } =
      await import("../composer-submissions");

    const { queryClient, args } = fixture();
    await startSendOutbox(queryClient);
    const accepted = vi.fn();

    const dispose = subscribeComposerSubmitted(
      { kind: "thread", threadId: args.threadId },
      accepted,
    );

    let text = "";

    const mentions = Array.from({ length: 47 }, (_, i) => {
      const start = text.length;
      const label = String(i + 1) + ". button";
      text += "@" + label + " ";

      return {
        start,
        end: text.length - 1,
        resource: {
          kind: "plugin" as const,
          pluginId: "agent-annotations",
          itemId: "annotation:r" + i,
          label,
        },
      };
    });

    try {
      await stageTimelineFollowUp({
        ...args,
        submission: {
          ...args.submission,
          input: [{ type: "text", text, mentions }],
        },
      });
      const entry = state.entries[0]!;
      expect(accepted).not.toHaveBeenCalled();

      const receipt = {
        version: 1 as const,
        submissionId: entry.submissionId,
        storeId: entry.storeId,
        action: "thread-message" as const,
        threadId: args.threadId,
        queuedMessageId: "qtm_accepted",
        acceptedAt: 100,
        replayed: true,
      };

      if (owner === "local") state.onDelivered!({ entry, receipt });
      else {
        for (const listener of state.listeners)
          listener(undefined, "unrelated");
        expect(accepted).not.toHaveBeenCalled();

        for (const listener of state.listeners)
          listener(undefined, entry.submissionId);
      }

      expect(accepted).toHaveBeenCalledOnce();
      expect(accepted.mock.calls[0]![0].mentions).toMatchObject(
        mentions.map((_, i) => ({
          kind: "plugin",
          pluginId: "agent-annotations",
          provider: "annotation",
          id: "r" + i,
        })),
      );
    } finally {
      dispose();
    }
  },
);

it("keeps staged input pending while connected until a real delivery receipt", async () => {
  const outbox = await import("./send-outbox");
  const { stageTimelineFollowUp } = await import("./stage-timeline-follow-up");
  const { readTurnStartSubmissions } = await import("./turn-start-submissions");
  const { queryClient, sidebar, args } = fixture();
  await outbox.startSendOutbox(queryClient);
  expect(await stageTimelineFollowUp(args)).toBe(true);
  expect(sidebar()).toMatchObject({
    status: "idle",
    runtime: { displayStatus: "idle" },
    queuedWork: "waiting",
    work: {
      primary: { label: "working" },
      waits: [],
    },
  });
  expect(state.entries).toHaveLength(1);
  const entry = state.entries[0]!;
  expect(readTurnStartSubmissions().has(entry.submissionId)).toBe(true);
  const delivered = state.onDelivered;

  if (delivered === null) throw new Error("No delivery callback");
  vi.useFakeTimers();
  delivered({
    entry,
    receipt: {
      version: 1,
      submissionId: entry.submissionId,
      storeId: "store",
      action: "thread-message",
      threadId: "thr_saved",
      queuedMessageId: "qtm_accepted",
      acceptedAt: 100,
      replayed: false,
    },
  });
  expect(readTurnStartSubmissions().has(entry.submissionId)).toBe(true);
  expect(
    queryClient.getQueryState(sidebarNavigationQueryKey())?.isInvalidated,
  ).toBe(false);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(
    queryClient.getQueryState(sidebarNavigationQueryKey())?.isInvalidated,
  ).toBe(true);
  await state.store.settle({ submissionId: entry.submissionId, alias: null });
});

it("restores offline outbox state and clears a delivery from another tab without a server event", async () => {
  state.connection = "reconnecting";
  await state.store.stage({
    submissionId: "sub_00000000000000000000000000000001",
    storeId: "store",
    createdAt: 1,
    attachments: [],
    action: {
      kind: "thread-message",
      projectId: "proj_saved",
      target: { threadId: "thr_saved" },
      message: {
        input: [{ type: "text", text: "Saved offline", mentions: [] }],
      },
    },
  });
  const outbox = await import("./send-outbox");
  const { queryClient, sidebar } = fixture();
  await outbox.startSendOutbox(queryClient);
  expect(sidebar()).toMatchObject({
    status: "idle",
    queuedWork: "waiting",
    work: {
      primary: {
        label: "waiting",
        reason: { text: "Waiting for a connection to send your message." },
      },
    },
  });
  await state.store.settle({
    submissionId: state.entries[0]!.submissionId,
    alias: null,
  });
  await vi.waitFor(() => expect(sidebar()?.queuedWork).toBe("none"));
  expect(sidebar()?.work?.waits ?? []).toEqual([]);
});

it("clears a failed durable entry while preserving another pending send (offline)", async () => {
  state.connection = "reconnecting";
  const outbox = await import("./send-outbox");
  const { stageTimelineFollowUp } = await import("./stage-timeline-follow-up");
  const { queryClient, sidebar, args } = fixture();
  await outbox.startSendOutbox(queryClient);
  expect(await stageTimelineFollowUp(args)).toBe(true);
  expect(await stageTimelineFollowUp(args)).toBe(true);

  const first = state.entries[0]!,
    second = state.entries[1]!;

  await state.store.setState(first.submissionId, {
    kind: "paused",
    code: "denied",
    message: "Denied",
  });
  await vi.waitFor(() =>
    expect(sidebar()?.work?.waits.map((wait) => wait.id)).toEqual([
      `outbox:${second.submissionId}`,
    ]),
  );
  await outbox.discardOutboxEntry(first.submissionId);
  expect(state.entries.map((item) => item.submissionId)).toEqual([
    second.submissionId,
  ]);
  await state.store.settle({ submissionId: second.submissionId, alias: null });
  await vi.waitFor(() => expect(sidebar()?.queuedWork).toBe("none"));
  expect(sidebar()?.work?.waits ?? []).toEqual([]);
});

it("tracks the first connected send and clears its turn-start on failure", async () => {
  const outbox = await import("./send-outbox");
  const { stageTimelineFollowUp } = await import("./stage-timeline-follow-up");
  const { readTurnStartSubmissions } = await import("./turn-start-submissions");
  const { queryClient, sidebar, args } = fixture();
  await outbox.startSendOutbox(queryClient);
  expect(await stageTimelineFollowUp(args)).toBe(true);
  expect(await stageTimelineFollowUp(args)).toBe(true);

  const first = state.entries[0]!;
  const second = state.entries[1]!;

  expect(sidebar()).toMatchObject({
    status: "idle",
    queuedWork: "waiting",
    work: { primary: { label: "working" }, waits: [] },
  });
  expect(readTurnStartSubmissions().has(first.submissionId)).toBe(true);
  expect(readTurnStartSubmissions().has(second.submissionId)).toBe(false);

  await state.store.setState(first.submissionId, {
    kind: "paused",
    code: "denied",
    message: "Denied",
  });
  await vi.waitFor(() => expect(sidebar()?.status).toBe("idle"));
  expect(readTurnStartSubmissions().has(first.submissionId)).toBe(false);
  await outbox.discardOutboxEntry(first.submissionId);
  expect(state.entries.map((item) => item.submissionId)).toEqual([
    second.submissionId,
  ]);
});

it("keeps a busy-thread follow-up continuously in the queue cache across delivery, settle, and stale reads", async () => {
  const outbox = await import("./send-outbox");
  const { stageTimelineFollowUp } = await import("./stage-timeline-follow-up");
  const { projectThreadDelivery } = await import("./timeline-submissions");
  const { readStagingFollowUps } = await import("./staging-follow-ups");

  const { beginPendingQueuedMessagesRead } =
    await import("@/hooks/cache-owners/pending-composer-cache-owner");

  const { queuedMessageRenderKey } =
    await import("@/hooks/cache-owners/queued-message-render-keys");

  const { queryClient, args } = fixture();

  const activeThread = makeThreadListEntry({
    id: "thr_saved",
    projectId: "proj_saved",
    status: "active",
    runtime: { displayStatus: "active" },
  });

  queryClient.setQueryData(
    sidebarNavigationQueryKey(),
    makeSidebarBootstrapResponse({
      projects: [
        makeProjectWithThreadsResponse({
          id: activeThread.projectId,
          threads: [activeThread],
        }),
      ],
    }),
  );
  queryClient.setQueryData(
    threadQueryKey(activeThread.id),
    makeThreadResponse(activeThread),
  );
  queryClient.setQueryData(threadQueuedMessagesQueryKey(activeThread.id), []);

  await outbox.startSendOutbox(queryClient);
  expect(await stageTimelineFollowUp(args)).toBe(true);
  expect(state.entries).toHaveLength(1);
  const entry = state.entries[0]!;

  const staleReconcile = beginPendingQueuedMessagesRead(
    queryClient,
    activeThread.id,
  );

  const delivered = state.onDelivered;

  if (delivered === null) throw new Error("No delivery callback");

  delivered({
    entry,
    receipt: {
      version: 1,
      submissionId: entry.submissionId,
      storeId: "store",
      action: "thread-message",
      threadId: activeThread.id,
      queuedMessageId: "qtm_delivered",
      acceptedAt: 250,
      replayed: false,
    },
  });

  await state.store.settle({ alias: null, submissionId: entry.submissionId });

  const cachedAfterSettle =
    queryClient.getQueryData<ReturnType<typeof makeThreadQueuedMessage>[]>(
      threadQueuedMessagesQueryKey(activeThread.id),
    ) ?? [];

  expect(cachedAfterSettle.map((message) => message.id)).toEqual([
    "qtm_delivered",
  ]);
  expect(
    projectThreadDelivery(
      activeThread.id,
      "active",
      readStagingFollowUps(),
      outbox.readSendOutboxSnapshot(),
      cachedAfterSettle,
    ).localQueue,
  ).toEqual([]);
  expect(queuedMessageRenderKey(queryClient, "qtm_delivered")).toBe(
    `optimistic-queued-${entry.submissionId}`,
  );

  const afterStaleRead = staleReconcile([]);
  queryClient.setQueryData(
    threadQueuedMessagesQueryKey(activeThread.id),
    afterStaleRead,
  );
  expect(afterStaleRead.map((message) => message.id)).toEqual([
    "qtm_delivered",
  ]);

  const freshReconcile = beginPendingQueuedMessagesRead(
    queryClient,
    activeThread.id,
  );

  const serverRow = makeThreadQueuedMessage({
    id: "qtm_delivered",
    threadId: activeThread.id,
    content: [
      {
        type: "text",
        text: "Send",
        mentions: [],
        submissionId: entry.submissionId,
      },
    ],
    editable: true,
    createdAt: 250,
    updatedAt: 250,
  });

  const afterFreshRead = freshReconcile([serverRow]);
  queryClient.setQueryData(
    threadQueuedMessagesQueryKey(activeThread.id),
    afterFreshRead,
  );
  expect(afterFreshRead).toEqual([serverRow]);

  const afterDispatchRead = beginPendingQueuedMessagesRead(
    queryClient,
    activeThread.id,
  )([]);

  expect(afterDispatchRead).toEqual([]);
});

it("carries the render key on a replayed receipt without inserting a duplicate placeholder row", async () => {
  const outbox = await import("./send-outbox");
  const { stageTimelineFollowUp } = await import("./stage-timeline-follow-up");

  const { queuedMessageRenderKey } =
    await import("@/hooks/cache-owners/queued-message-render-keys");

  const { queryClient, args } = fixture();

  queryClient.setQueryData(threadQueuedMessagesQueryKey("thr_saved"), []);
  await outbox.startSendOutbox(queryClient);
  expect(await stageTimelineFollowUp(args)).toBe(true);
  const entry = state.entries[0]!;
  const delivered = state.onDelivered;

  if (delivered === null) throw new Error("No delivery callback");

  delivered({
    entry,
    receipt: {
      version: 1,
      submissionId: entry.submissionId,
      storeId: "store",
      action: "thread-message",
      threadId: "thr_saved",
      queuedMessageId: "qtm_replayed",
      acceptedAt: 200,
      replayed: true,
    },
  });

  expect(
    queryClient.getQueryData(threadQueuedMessagesQueryKey("thr_saved")),
  ).toEqual([]);
  expect(queuedMessageRenderKey(queryClient, "qtm_replayed")).toBe(
    `optimistic-queued-${entry.submissionId}`,
  );
  await state.store.settle({ submissionId: entry.submissionId, alias: null });
});

it("does not resurrect a deleted queued message from a stale pre-delivery read", async () => {
  const outbox = await import("./send-outbox");
  const { stageTimelineFollowUp } = await import("./stage-timeline-follow-up");

  const { beginPendingQueuedMessagesRead } =
    await import("@/hooks/cache-owners/pending-composer-cache-owner");

  const { beginRemoveQueuedMessageTransaction } =
    await import("@/hooks/cache-owners/thread-runtime-cache-owner");

  const { queryClient, args } = fixture();

  const activeThread = makeThreadListEntry({
    id: "thr_saved",
    projectId: "proj_saved",
    status: "active",
    runtime: { displayStatus: "active" },
  });

  queryClient.setQueryData(
    threadQueryKey(activeThread.id),
    makeThreadResponse(activeThread),
  );
  queryClient.setQueryData(threadQueuedMessagesQueryKey(activeThread.id), []);

  await outbox.startSendOutbox(queryClient);
  expect(await stageTimelineFollowUp(args)).toBe(true);
  const entry = state.entries[0]!;

  const staleReconcile = beginPendingQueuedMessagesRead(
    queryClient,
    activeThread.id,
  );

  const delivered = state.onDelivered;

  if (delivered === null) throw new Error("No delivery callback");

  delivered({
    entry,
    receipt: {
      version: 1,
      submissionId: entry.submissionId,
      storeId: "store",
      action: "thread-message",
      threadId: activeThread.id,
      queuedMessageId: "qtm_deleted",
      acceptedAt: 300,
      replayed: false,
    },
  });

  await state.store.settle({ alias: null, submissionId: entry.submissionId });

  beginRemoveQueuedMessageTransaction({
    queryClient,
    request: { id: activeThread.id, queuedMessageId: "qtm_deleted" },
  });

  expect(
    queryClient.getQueryData(threadQueuedMessagesQueryKey(activeThread.id)),
  ).toEqual([]);
  expect(staleReconcile([])).toEqual([]);
});

it("publishes a committed local send without rereading the entire queue", async () => {
  const outbox = await import("./send-outbox");
  const { stageTimelineFollowUp } = await import("./stage-timeline-follow-up");
  const { queryClient, args } = fixture();
  await outbox.startSendOutbox(queryClient);
  const list = vi.spyOn(state.store, "list");

  try {
    state.wake.mockClear();
    expect(await stageTimelineFollowUp(args)).toBe(true);
    expect(outbox.readSendOutboxSnapshot()).toEqual(state.entries);
    expect(state.wake).toHaveBeenCalledOnce();
    expect(list).not.toHaveBeenCalled();
    state.entries.splice(0);

    for (const changed of state.listeners) changed();
    expect(list).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(outbox.readSendOutboxSnapshot()).toEqual([]));
  } finally {
    list.mockRestore();
  }
});

it("preserves a committed send when a prior snapshot arrives late", async () => {
  const outbox = await import("./send-outbox");
  const { stageTimelineFollowUp } = await import("./stage-timeline-follow-up");
  const { queryClient, args } = fixture();
  await outbox.startSendOutbox(queryClient);
  const stale = createDeferredPromise<OutboxEntry[]>();
  const list = vi.spyOn(state.store, "list").mockReturnValueOnce(stale.promise);

  try {
    const refresh = outbox.startSendOutbox(queryClient);
    await vi.waitFor(() => expect(list).toHaveBeenCalledOnce());
    expect(await stageTimelineFollowUp(args)).toBe(true);
    stale.resolve([]);
    await refresh;
    expect(outbox.readSendOutboxSnapshot()).toEqual(state.entries);
    expect(outbox.readSendOutboxSnapshot()).toHaveLength(1);
  } finally {
    stale.resolve([]);
    list.mockRestore();
  }
});

it("publishes a staged send once, including when IndexedDB reads back an equal copy", async () => {
  const outbox = await import("./send-outbox");
  const { stageTimelineFollowUp } = await import("./stage-timeline-follow-up");
  const { queryClient, args } = fixture();
  const snapshots = vi.fn();

  const unsubscribe = outbox.subscribeSendOutbox(snapshots);

  try {
    await outbox.startSendOutbox(queryClient);
    snapshots.mockClear();
    state.wake.mockClear();
    expect(await stageTimelineFollowUp(args)).toBe(true);
    expect(state.wake).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(snapshots).toHaveBeenCalledTimes(1);
    const sent = outbox.readSendOutboxSnapshot();
    expect(sent).toHaveLength(1);
    await outbox.startSendOutbox(queryClient);
    expect(outbox.readSendOutboxSnapshot()).toBe(sent);
    expect(snapshots).toHaveBeenCalledTimes(1);

    const id = sent[0]!.submissionId;

    await state.store.setState(id, {
      kind: "paused",
      code: "denied",
      message: "Denied",
    });
    await vi.waitFor(() => expect(snapshots).toHaveBeenCalledTimes(2));
    expect(sent[0]?.state.kind).toBe("waiting");
    expect(outbox.readSendOutboxSnapshot()[0]?.state.kind).toBe("paused");
    await outbox.discardOutboxEntry(id);
    await vi.waitFor(() => expect(snapshots).toHaveBeenCalledTimes(3));
    expect(outbox.readSendOutboxSnapshot()).toHaveLength(0);
  } finally {
    unsubscribe();
  }
});

it("retains one visible submission throughout the handoff to durable storage", async () => {
  const outbox = await import("./send-outbox");
  const { stageTimelineFollowUp } = await import("./stage-timeline-follow-up");

  const { readStagingFollowUps, subscribeStagingFollowUps } =
    await import("./staging-follow-ups");

  const { queryClient, args } = fixture();
  await outbox.startSendOutbox(queryClient);
  const seen: string[][] = [];

  const observe = () => {
    const current = [
      ...readStagingFollowUps(),
      ...outbox.readSendOutboxSnapshot(),
    ];

    seen.push(current.map((item) => item.submissionId));
  };

  const stopStaging = subscribeStagingFollowUps(observe);
  const stopOutbox = outbox.subscribeSendOutbox(observe);

  try {
    expect(await stageTimelineFollowUp(args)).toBe(true);
    const id = state.entries[0]!.submissionId;
    expect(seen).toEqual([[id], [id], [id]]);
    expect(readStagingFollowUps()).toEqual([]);
    expect(outbox.readSendOutboxSnapshot()[0]?.submissionId).toBe(id);
  } finally {
    stopStaging();
    stopOutbox();
  }
});

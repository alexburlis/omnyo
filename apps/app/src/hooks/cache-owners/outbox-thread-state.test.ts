import type { ThreadQueuedMessage } from "@omnyo/domain";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SidebarBootstrapResponse } from "@omnyo/server-contract";
import {
  makeThreadListEntry,
  makeThreadQueuedMessage,
  makeThreadWorkSummary,
} from "@omnyo/test-helpers/domain-fixtures";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import {
  sidebarNavigationQueryKey,
  systemAppUpdateQueryKey,
  threadPluginBootstrapQueryKey,
  threadQueryKey,
  threadQueuedMessagesQueryKey,
} from "../queries/query-keys";
import {
  applyOutboxThreadMessageDelivered,
  beginOutboxThreadMessageTransaction,
} from "./outbox-thread-state-cache-owner";
import {
  SEND_OUTBOX_ATTACHMENT_TOKEN_PREFIX,
  type OutboxEntry,
} from "@/lib/send-outbox/send-outbox-entry";
import {
  INBOX_SNAPSHOT_QUERY_KEY,
  readPredictedInboxSnapshot,
} from "./inbox-snapshot-cache-owner";
import {
  readSidebarNavigation,
  replaceCachedThreadListEntry,
} from "./query-cache";

const clients: QueryClient[] = [];

afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
});

function fixture() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });

  clients.push(queryClient);

  const idle = makeThreadListEntry({
    id: "thr_outbox",
    projectId: "proj_outbox",
    title: "Saved chat",
    status: "idle",
    runtime: { displayStatus: "idle" },
    updatedAt: 100,
    work: makeThreadWorkSummary({
      primary: {
        label: "ready-to-archive",
        reason: { code: "assessed-complete", text: "Work complete." },
      },
    }),
  });

  const navigation = makeSidebarBootstrapResponse({
    projects: [
      makeProjectWithThreadsResponse({ id: idle.projectId, threads: [idle] }),
    ],
  });

  queryClient.setQueryData(sidebarNavigationQueryKey(), navigation);
  queryClient.setQueryData(threadQueryKey(idle.id), makeThreadResponse(idle));
  queryClient.setQueryData(INBOX_SNAPSHOT_QUERY_KEY, {
    revision: "server:1",
    generatedAt: 1,
    inbox: [],
    waiting: [],
    running: [],
    shelf: [],
    lastMove: null,
    counts: {
      needsYou: 0,
      inbox: 0,
      questions: 0,
      running: 0,
      waiting: 0,
      onYou: [],
      nextBackAt: null,
    },
  });

  const sidebar = () =>
    queryClient.getQueryData<SidebarBootstrapResponse>(
      sidebarNavigationQueryKey(),
    )?.projects[0]?.threads[0];

  const begin = (connected: boolean, submissionId = "sub_test") =>
    beginOutboxThreadMessageTransaction({
      queryClient,
      threadId: idle.id,
      submissionId,
      connected,
    });

  return { queryClient, idle, navigation, sidebar, begin };
}

describe("durable outbox thread state", () => {
  it("keeps a cached machine limit out of a new send", () => {
    const { queryClient, idle, sidebar, begin } = fixture();
    queryClient.setQueryData(threadPluginBootstrapQueryKey(idle.id), {
      experimental_pluginData: [
        {
          pluginId: "concurrency-limit",
          method: "getDispatchReadiness",
          dispatchReadiness: true,
          outcome: {
            ok: true,
            result: { action: "wait", reason: "1 of 1 running on host Origin" },
          },
        },
      ],
    });
    const transaction = begin(true);
    expect(sidebar()?.work?.activity).toMatchObject([{ kind: "queue" }]);
    expect(sidebar()?.work?.activity[0]?.heldBy).toBeUndefined();
    transaction.discard();
  });

  it("stages a connected send without claiming a running turn", () => {
    const { queryClient, idle, sidebar, begin } = fixture();
    const transaction = begin(true);

    expect(transaction.startsTurn).toBe(true);
    expect(sidebar()).toMatchObject({
      status: "idle",
      runtime: { displayStatus: "idle" },
      queuedWork: "waiting",
    });
    expect(sidebar()?.work?.archive.recommended).toBe(false);
    expect(sidebar()?.work?.primary.label).toBe("working");
    expect(sidebar()?.work?.waits).toEqual([]);
    expect(queryClient.getQueryData(threadQueryKey(idle.id))).toMatchObject({
      status: "idle",
      runtime: { displayStatus: "idle" },
      work: { primary: { label: "working" } },
    });

    const inbox = readPredictedInboxSnapshot(queryClient);

    expect(inbox?.waiting).toEqual([]);
    expect(inbox?.running).toMatchObject([
      {
        threadId: "thr_outbox",
        title: "Saved chat",
        view: "running",
        state: "working",
        running: { label: "Sending", progress: null },
      },
    ]);
    expect(inbox?.counts).toMatchObject({ running: 1, waiting: 0 });

    transaction.discard();

    expect(sidebar()).toMatchObject({
      status: "idle",
      runtime: { displayStatus: "idle" },
      work: { primary: { label: "ready-to-archive" } },
    });
    expect(queryClient.getQueryData(threadQueryKey(idle.id))).toMatchObject({
      status: "idle",
      work: { primary: { label: "ready-to-archive" } },
    });
    expect(readPredictedInboxSnapshot(queryClient)?.running).toEqual([]);
  });

  it("shows an offline send as waiting for connection until discarded", () => {
    const { queryClient, sidebar, begin } = fixture();
    const transaction = begin(false);

    expect(transaction.startsTurn).toBe(false);
    expect(sidebar()).toMatchObject({
      status: "idle",
      runtime: { displayStatus: "idle" },
      queuedWork: "waiting",
    });
    expect(sidebar()?.work?.archive.recommended).toBe(false);
    expect(sidebar()?.work?.primary.label).toBe("waiting");

    const inbox = readPredictedInboxSnapshot(queryClient);

    expect(inbox?.running).toEqual([]);
    expect(inbox?.waiting).toMatchObject([
      {
        threadId: "thr_outbox",
        title: "Saved chat",
        waiting: {
          reason: "Waiting for a connection to send your message.",
          guaranteed: false,
        },
      },
    ]);
    expect(inbox?.counts).toMatchObject({ running: 0, waiting: 1 });

    transaction.discard();
    expect(sidebar()?.work?.primary.label).toBe("ready-to-archive");
    expect(readPredictedInboxSnapshot(queryClient)?.waiting).toEqual([]);
  });

  it("follows the accepted queue through dispatch, plugin hold and error", async () => {
    const { queryClient, idle, navigation, sidebar, begin } = fixture();
    const transaction = begin(true);

    transaction.settle();

    const interim = {
      ...idle,
      status: "idle" as const,
      runtime: { displayStatus: "idle" as const },
      queuedWork: "waiting" as const,
      updatedAt: 101,
      work: makeThreadWorkSummary({
        primary: {
          label: "working",
          reason: {
            code: "owned-work",
            text: "A message is queued to continue the work.",
          },
        },
        activity: [
          {
            id: "qmsg_1",
            kind: "queue" as const,
            label: "A message is queued to continue the work.",
            phase: "queued" as const,
            actor: {
              kind: "agent" as const,
              id: idle.id,
              label: "Agent queue",
            },
          },
        ],
      }),
    };

    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      await readSidebarNavigation(queryClient, async () => ({
        ...navigation,
        projects: [{ ...navigation.projects[0]!, threads: [interim] }],
      })),
    );

    expect(sidebar()).toMatchObject({
      status: "idle",
      runtime: { displayStatus: "idle" },
      queuedWork: "waiting",
      work: { primary: { label: "working" } },
    });

    const held = {
      ...interim,
      work: {
        ...interim.work,
        activity: [
          { ...interim.work.activity[0]!, heldBy: "concurrency-limit" },
        ],
      },
    };

    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      await readSidebarNavigation(queryClient, async () => ({
        ...navigation,
        projects: [{ ...navigation.projects[0]!, threads: [held] }],
      })),
    );
    expect(sidebar()).toMatchObject({
      status: "idle",
      queuedWork: "waiting",
      work: { activity: [{ heldBy: "concurrency-limit" }] },
    });

    const errored = {
      ...idle,
      status: "error" as const,
      runtime: { displayStatus: "error" as const },
      queuedWork: "none" as const,
      updatedAt: 102,
      work: makeThreadWorkSummary({
        primary: {
          label: "failed",
          reason: { code: "run-failed", text: "Run failed." },
        },
      }),
    };

    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      await readSidebarNavigation(queryClient, async () => ({
        ...navigation,
        projects: [{ ...navigation.projects[0]!, threads: [errored] }],
      })),
    );

    expect(sidebar()).toMatchObject({
      status: "error",
      work: { primary: { label: "failed" } },
    });
  });

  it("shows a real wait when connected and new turns are paused for a server update", () => {
    const { queryClient, sidebar, begin } = fixture();

    queryClient.setQueryData(systemAppUpdateQueryKey(), {
      newTurnsPausedForUpdate: true,
    });

    const transaction = begin(true);

    expect(transaction.startsTurn).toBe(false);
    expect(sidebar()).toMatchObject({
      status: "idle",
      queuedWork: "waiting",
      work: { primary: { label: "waiting" } },
    });
    expect(readPredictedInboxSnapshot(queryClient)?.running).toEqual([]);
    expect(readPredictedInboxSnapshot(queryClient)?.waiting).toHaveLength(1);
    transaction.discard();
  });

  it("preserves an already-running chat without marking queuedWork waiting when connected", () => {
    const { queryClient, idle, sidebar, begin } = fixture();

    const active = {
      ...idle,
      status: "active" as const,
      runtime: { displayStatus: "active" as const },
      queuedWork: "none" as const,
      work: makeThreadWorkSummary({
        primary: {
          label: "working",
          reason: { code: "runtime", text: "Working" },
        },
      }),
    };

    replaceCachedThreadListEntry(queryClient, active);
    queryClient.setQueryData(
      threadQueryKey(idle.id),
      makeThreadResponse(active),
    );

    const transaction = begin(true);

    expect(transaction.startsTurn).toBe(false);
    expect(sidebar()).toMatchObject({
      status: "active",
      queuedWork: "none",
      work: { primary: { label: "working" }, waits: [] },
    });
    transaction.discard();
  });

  it("keeps the queued state through stale reads until real server acceptance", async () => {
    const { queryClient, navigation, sidebar, begin } = fixture();
    const transaction = begin(false);
    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      await readSidebarNavigation(queryClient, async () => navigation),
    );
    expect(sidebar()?.work?.primary.label).toBe("waiting");
    transaction.settle();

    const active = {
      ...navigation,
      projects: [
        {
          ...navigation.projects[0]!,
          threads: [
            {
              ...navigation.projects[0]!.threads[0]!,
              status: "active" as const,
              runtime: { displayStatus: "active" as const },
              updatedAt: 101,
              work: makeThreadWorkSummary({
                primary: {
                  label: "working",
                  reason: { code: "runtime", text: "Working" },
                },
              }),
            },
          ],
        },
      ],
    };

    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      await readSidebarNavigation(queryClient, async () => active),
    );
    expect(sidebar()).toMatchObject({
      status: "active",
      work: { primary: { label: "working" } },
    });
    expect(sidebar()?.work?.waits).toEqual([]);
  });

  it("preserves an existing run while an offline follow-up waits to send", () => {
    const { queryClient, idle, sidebar, begin } = fixture();

    const active = {
      ...idle,
      status: "active" as const,
      runtime: { displayStatus: "active" as const },
      work: makeThreadWorkSummary({
        primary: {
          label: "working",
          reason: { code: "runtime", text: "Working" },
        },
      }),
    };

    replaceCachedThreadListEntry(queryClient, active);
    queryClient.setQueryData(
      threadQueryKey(idle.id),
      makeThreadResponse(active),
    );
    const transaction = begin(false);
    expect(sidebar()).toMatchObject({
      status: "active",
      runtime: { displayStatus: "active" },
      work: { primary: { label: "working" } },
    });
    transaction.discard();
  });

  it("removes only the failed submission when two sends overlap", () => {
    const { sidebar, begin } = fixture();
    const first = begin(false, "first");
    const second = begin(false, "second");
    first.discard();
    expect(sidebar()?.work?.waits.map((wait) => wait.id)).toEqual([
      "outbox:second",
    ]);
    second.discard();
    expect(sidebar()?.work?.waits).toEqual([]);
  });
  it.each(["question", "failure"] as const)(
    "preserves a required %s through staging, realtime and discard (connected and offline)",
    (kind) => {
      const { queryClient, idle, sidebar, begin } = fixture();

      const work = makeThreadWorkSummary({
        primary: {
          label: kind === "question" ? "needs-you" : "failed",
          reason: { code: "pending", text: "Keep this" },
        },
        requiredInput:
          kind === "question"
            ? [
                {
                  id: "question",
                  kind: "question",
                  label: "Choose the destination",
                },
              ]
            : [],
        failures:
          kind === "failure"
            ? [
                {
                  code: "run-failed",
                  text: "The last run failed",
                  sourceId: "run_1",
                },
              ]
            : [],
      });

      const base =
        kind === "failure"
          ? {
              ...idle,
              status: "error" as const,
              runtime: { displayStatus: "error" as const },
              work,
            }
          : { ...idle, hasPendingInteraction: true, work };

      replaceCachedThreadListEntry(queryClient, base);
      queryClient.setQueryData(
        threadQueryKey(idle.id),
        makeThreadResponse(base),
      );

      const connectedTx = begin(true, "connected");

      expect(connectedTx.startsTurn).toBe(false);
      expect(sidebar()?.work?.primary.label).toBe(
        kind === "question" ? "needs-you" : "failed",
      );
      expect(sidebar()?.work?.waits).toEqual([]);
      connectedTx.discard();

      const transaction = begin(false);
      const updated = { ...base, title: "New title", updatedAt: 101, work };
      replaceCachedThreadListEntry(queryClient, updated);
      expect(sidebar()?.work?.primary.label).toBe(
        kind === "question" ? "needs-you" : "failed",
      );
      transaction.discard();
      expect(sidebar()).toMatchObject({
        title: "New title",
        queuedWork: "none",
      });
      expect(sidebar()?.work?.requiredInput).toEqual(work.requiredInput);
      expect(sidebar()?.work?.failures).toEqual(work.failures);
      expect(sidebar()?.work?.waits).toEqual([]);
    },
  );

  it("retires local active state cleanly after realtime arrives before the receipt, with no later event", async () => {
    const { queryClient, idle, navigation, sidebar, begin } = fixture();
    const transaction = begin(true);

    const active = {
      ...idle,
      status: "active" as const,
      runtime: { displayStatus: "active" as const },
      queuedWork: "none" as const,
      updatedAt: 101,
      work: makeThreadWorkSummary({
        primary: {
          label: "working",
          reason: { code: "runtime", text: "Working" },
        },
      }),
    };

    replaceCachedThreadListEntry(queryClient, active);
    expect(sidebar()).toMatchObject({ status: "active", queuedWork: "none" });

    const read = vi.fn(() =>
      readSidebarNavigation(queryClient, async () => ({
        ...navigation,
        projects: [{ ...navigation.projects[0]!, threads: [active] }],
      })),
    );

    const stop = new QueryObserver(queryClient, {
      queryKey: sidebarNavigationQueryKey(),
      queryFn: read,
      staleTime: Infinity,
    }).subscribe(() => {});

    try {
      expect(read).not.toHaveBeenCalled();
      transaction.settle();
      await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    } finally {
      stop();
    }

    expect(sidebar()).toMatchObject({ status: "active", queuedWork: "none" });
    expect(sidebar()?.work?.waits).toEqual([]);
  });

  it("seeds active and stopping delivered messages, resolves attachment paths, and preserves an authoritative row", () => {
    const { queryClient, idle } = fixture();
    const attachmentRef = `${SEND_OUTBOX_ATTACHMENT_TOKEN_PREFIX}att-1`;

    const activeEntry: OutboxEntry = {
      schema: 1,
      sequence: 1,
      state: { kind: "waiting" },
      storeId: "store",
      submissionId: "sub_0123456789abcdef0123456789abcdef",
      createdAt: 100,
      attachments: [
        {
          token: attachmentRef,
          blob: new Blob(["hello"], { type: "text/plain" }),
          name: "note.txt",
          mimeType: "text/plain",
          sha256: "a".repeat(64),
          sizeBytes: 5,
          uploadedPath: "attachments/note.txt",
        },
      ],
      action: {
        kind: "thread-message",
        projectId: idle.projectId,
        target: { threadId: idle.id },
        message: {
          input: [
            { type: "text", text: "Check file", mentions: [] },
            {
              type: "localFile",
              path: attachmentRef,
              name: "note.txt",
              sizeBytes: 5,
            },
          ],
          messageSource: { kind: "user" },
        },
      },
    };

    queryClient.setQueryData(
      threadQueryKey(idle.id),
      makeThreadResponse({ ...idle, status: "active" }),
    );
    queryClient.setQueryData(threadQueuedMessagesQueryKey(idle.id), []);

    applyOutboxThreadMessageDelivered({
      entry: activeEntry,
      queryClient,
      receipt: {
        version: 1,
        submissionId: activeEntry.submissionId,
        storeId: "store",
        action: "thread-message",
        threadId: idle.id,
        queuedMessageId: "qtm_active",
        acceptedAt: 200,
        replayed: false,
      },
    });

    const activeRows =
      queryClient.getQueryData<ThreadQueuedMessage[]>(
        threadQueuedMessagesQueryKey(idle.id),
      ) ?? [];

    expect(activeRows).toHaveLength(1);
    expect(activeRows[0]).toMatchObject({
      id: "qtm_active",
      waitingOn: { kind: "thread-busy" },
      editable: false,
      content: [
        {
          type: "text",
          text: "Check file",
          submissionId: activeEntry.submissionId,
        },
        {
          type: "localFile",
          path: "attachments/note.txt",
          submissionId: activeEntry.submissionId,
        },
      ],
    });

    const authoritativeRow = makeThreadQueuedMessage({
      id: "qtm_active",
      threadId: idle.id,
      editable: true,
      waitingOn: { kind: "thread-busy" },
    });

    queryClient.setQueryData(threadQueuedMessagesQueryKey(idle.id), [
      authoritativeRow,
    ]);

    applyOutboxThreadMessageDelivered({
      entry: activeEntry,
      queryClient,
      receipt: {
        version: 1,
        submissionId: activeEntry.submissionId,
        storeId: "store",
        action: "thread-message",
        threadId: idle.id,
        queuedMessageId: "qtm_active",
        acceptedAt: 200,
        replayed: false,
      },
    });

    expect(
      queryClient.getQueryData(threadQueuedMessagesQueryKey(idle.id)),
    ).toEqual([authoritativeRow]);

    queryClient.setQueryData(
      threadQueryKey(idle.id),
      makeThreadResponse({ ...idle, status: "stopping" }),
    );

    applyOutboxThreadMessageDelivered({
      entry: {
        ...activeEntry,
        submissionId: "sub_fedcba9876543210fedcba9876543210",
      },
      queryClient,
      receipt: {
        version: 1,
        submissionId: "sub_fedcba9876543210fedcba9876543210",
        storeId: "store",
        action: "thread-message",
        threadId: idle.id,
        queuedMessageId: "qtm_stopping",
        acceptedAt: 250,
        replayed: false,
      },
    });

    const rowsWithStopping =
      queryClient.getQueryData<ThreadQueuedMessage[]>(
        threadQueuedMessagesQueryKey(idle.id),
      ) ?? [];

    expect(rowsWithStopping[1]).toMatchObject({
      id: "qtm_stopping",
      waitingOn: { kind: "stopping" },
    });
  });
});

import type {
  ThreadQueuedMessage,
  ThreadRuntimeDisplayStatus,
} from "@omnyo/domain";
import { describe, expect, it } from "vitest";
import type { OutboxEntry } from "./send-outbox-entry";
import type { StagingFollowUp } from "./staging-follow-ups";
import {
  outboxEntryPlacement,
  projectThreadDelivery,
  queuedMessageShowsInChat,
} from "./timeline-submissions";

const threadId = "thr_busy";

const queuedFollowUp: ThreadQueuedMessage = {
  id: "qmsg_follow_up",
  origin: null,
  originPluginId: null,
  initiator: "user",
  senderThreadId: null,
  threadId,
  content: [
    {
      type: "text",
      text: "also explain this",
      mentions: [],
      submissionId: "sub_follow_up",
    },
  ],
  model: "model",
  reasoningLevel: "high",
  permissionMode: "auto",
  serviceTier: "default",
  groupWithNext: false,
  sendAt: null,
  waitingOn: { kind: "thread-busy" },
  failureReason: null,
  payload: { kind: "inline" },
  editable: true,
  createdAt: 1,
  updatedAt: 1,
};

const waitingOutboxEntry: OutboxEntry = {
  schema: 1,
  sequence: 1,
  state: { kind: "waiting" },
  storeId: "store",
  submissionId: "sub_outbox",
  createdAt: 2,
  attachments: [],
  action: {
    kind: "thread-message",
    target: { threadId },
    projectId: "project",
    message: {
      input: [
        {
          type: "text",
          text: "still in the outbox",
          mentions: [],
          submissionId: "sub_outbox",
        },
      ],
      messageSource: { kind: "user" },
    },
  },
};

const stagingFollowUp: StagingFollowUp = {
  submissionId: "sub_staging",
  threadId,
  input: [{ type: "text", text: "just clicked send", mentions: [] }],
  createdAt: 3,
};

function textOf(message: ThreadQueuedMessage): string | undefined {
  const part = message.content[0];

  return part?.type === "text" ? part.text : undefined;
}

const busyStatuses: ThreadRuntimeDisplayStatus[] = [
  "active",
  "provisioning",
  "starting",
  "stopping",
  "waiting-for-host",
];

describe("follow-up placement", () => {
  it.each(busyStatuses)(
    "keeps a queued follow-up in the queue, not the chat, while the thread is %s",
    (status) => {
      expect(
        projectThreadDelivery(threadId, status, [], [], [queuedFollowUp])
          .timeline,
      ).toEqual([]);
      expect(queuedMessageShowsInChat(queuedFollowUp, status)).toBe(false);
      expect([
        ...projectThreadDelivery(threadId, status, [], [], [queuedFollowUp])
          .queuedIds,
      ]).toEqual(["sub_follow_up"]);
    },
  );

  it("keeps a follow-up actionable after Stop even if the composer expected it to start a turn", () => {
    const submissions = new Set(["sub_follow_up"]);
    expect(
      queuedMessageShowsInChat(queuedFollowUp, "idle", submissions, true),
    ).toBe(false);
    expect(
      projectThreadDelivery(
        threadId,
        "idle",
        [],
        [],
        [queuedFollowUp],
        submissions,
        true,
      ).timeline,
    ).toEqual([]);
    expect([
      ...projectThreadDelivery(
        threadId,
        "idle",
        [],
        [],
        [queuedFollowUp],
        submissions,
        true,
      ).queuedIds,
    ]).toEqual(["sub_follow_up"]);
  });

  it("shows a queued follow-up in the chat, not the queue, once the thread is idle", () => {
    const rows = projectThreadDelivery(
      threadId,
      "idle",
      [],
      [],
      [queuedFollowUp],
    ).timeline;

    expect(rows.map((item) => item.row.text)).toEqual(["also explain this"]);
    expect(queuedMessageShowsInChat(queuedFollowUp, "idle")).toBe(true);
    expect(
      projectThreadDelivery(threadId, "idle", [], [], [queuedFollowUp])
        .queuedIds.size,
    ).toBe(0);
  });

  it.each(busyStatuses)(
    "shows unsent follow-ups in the queue, not the chat or the waiting card, while the thread is %s",
    (status) => {
      expect(
        projectThreadDelivery(
          threadId,
          status,
          [stagingFollowUp],
          [waitingOutboxEntry],
          [],
        ).timeline,
      ).toEqual([]);
      expect(outboxEntryPlacement(waitingOutboxEntry, threadId, status)).toBe(
        "queue",
      );

      const queued = projectThreadDelivery(
        threadId,
        status,
        [stagingFollowUp],
        [waitingOutboxEntry],
        [],
      ).localQueue;

      expect(queued.map(textOf)).toEqual([
        "still in the outbox",
        "just clicked send",
      ]);
      expect(queued.map((message) => message.id)).toEqual([
        "optimistic-queued-sub_outbox",
        "optimistic-queued-sub_staging",
      ]);
    },
  );

  it("shows unsent follow-ups in the chat, not the queue or the waiting card, while the thread is idle", () => {
    expect(
      projectThreadDelivery(
        threadId,
        "idle",
        [stagingFollowUp],
        [waitingOutboxEntry],
        [],
      ).timeline.map((item) => item.row.text),
    ).toEqual(["still in the outbox", "just clicked send"]);
    expect(outboxEntryPlacement(waitingOutboxEntry, threadId, "idle")).toBe(
      "chat",
    );
    expect(
      projectThreadDelivery(
        threadId,
        "idle",
        [stagingFollowUp],
        [waitingOutboxEntry],
        [],
      ).localQueue,
    ).toEqual([]);
  });

  it("replaces the queue placeholder once the server has queued the same follow-up", () => {
    const delivered = {
      ...queuedFollowUp,
      content: [{ ...queuedFollowUp.content[0]!, submissionId: "sub_outbox" }],
    } satisfies ThreadQueuedMessage;

    expect(
      projectThreadDelivery(
        threadId,
        "active",
        [],
        [waitingOutboxEntry],
        [delivered],
      ).localQueue,
    ).toEqual([]);
  });

  it("keeps a paused follow-up in the waiting card whatever the thread is doing", () => {
    const paused: OutboxEntry = {
      ...waitingOutboxEntry,
      state: { kind: "paused", code: "denied", message: "Denied" },
    };

    for (const status of ["idle", ...busyStatuses] as const) {
      expect(outboxEntryPlacement(paused, threadId, status)).toBe("card");
      expect(
        projectThreadDelivery(threadId, status, [], [paused], []).localQueue,
      ).toEqual([]);
      expect(
        projectThreadDelivery(threadId, status, [], [paused], []).timeline,
      ).toEqual([]);
    }
  });

  it("keeps a turn-starting submission in the chat timeline while a second follow-up queues", () => {
    const turnStarts = new Set(["sub_outbox", "sub_follow_up"]);

    const secondStaging: StagingFollowUp = {
      ...stagingFollowUp,
      submissionId: "sub_second",
      input: [{ type: "text", text: "second message", mentions: [] }],
    };

    expect(
      projectThreadDelivery(
        threadId,
        "active",
        [secondStaging],
        [waitingOutboxEntry],
        [],
        turnStarts,
      ).timeline.map((item) => item.row.text),
    ).toEqual(["still in the outbox"]);
    expect(
      outboxEntryPlacement(waitingOutboxEntry, threadId, "active", turnStarts),
    ).toBe("chat");
    expect(
      projectThreadDelivery(
        threadId,
        "active",
        [secondStaging],
        [waitingOutboxEntry],
        [],
        turnStarts,
      ).localQueue.map(textOf),
    ).toEqual(["second message"]);

    expect(queuedMessageShowsInChat(queuedFollowUp, "active", turnStarts)).toBe(
      true,
    );
    expect(
      projectThreadDelivery(
        threadId,
        "active",
        [],
        [],
        [queuedFollowUp],
        turnStarts,
      ).timeline.map((item) => item.row.text),
    ).toEqual(["also explain this"]);
    expect(
      projectThreadDelivery(
        threadId,
        "active",
        [secondStaging],
        [],
        [queuedFollowUp],
        turnStarts,
      ).queuedIds,
    ).toEqual(new Set(["sub_second"]));
  });
});

it("keeps a new chat in place through scheduling, transfer and workspace setup on reconnect", () => {
  const first = { ...queuedFollowUp, origin: "app" as const };

  for (const waitingOn of [
    { kind: "thread-busy" },
    null,
    { kind: "provisioning" },
    { kind: "turn-starting" },
  ] as const) {
    const result = projectThreadDelivery(
      threadId,
      "starting",
      [],
      [],
      [{ ...first, waitingOn }],
    );

    expect(
      result.timeline.map((item) => item.row.turnRequest.submissionId),
    ).toEqual(["sub_follow_up"]);
    expect(result.queued).toHaveLength(0);
  }

  expect(
    projectThreadDelivery(
      threadId,
      "active",
      [],
      [],
      [
        {
          ...queuedFollowUp,
          waitingOn: { kind: "thread-busy", starting: true },
        },
      ],
    ).timeline,
  ).toHaveLength(1);
});

it("keeps a starting message in the timeline through timed provider readiness checks", () => {
  const starts = new Set(["sub_follow_up"]);

  for (const origin of ["app", null] as const) {
    const row = {
      ...queuedFollowUp,
      origin,
      sendAt: Date.now() + 5_000,
      waitingOn: { kind: "provisioning" } as const,
    };

    const result = projectThreadDelivery(
      threadId,
      "starting",
      [],
      [],
      [row],
      origin ? undefined : starts,
    );

    expect(
      result.timeline.map((item) => item.row.turnRequest.submissionId),
    ).toEqual(["sub_follow_up"]);
    expect(result.queued).toEqual([]);
    expect(queuedMessageShowsInChat(row, "idle", starts, true)).toBe(false);
    expect(
      queuedMessageShowsInChat(
        { ...row, failureReason: "Installation failed" },
        "idle",
        starts,
      ),
    ).toBe(false);
  }
});

it("shows only the authoritative blocker while the local send is still settling", () => {
  for (const change of [
    {
      waitingOn: {
        kind: "plugin",
        pluginId: "concurrency-limit",
        reason: "All machines are busy",
      },
    },
    { waitingOn: { kind: "thread-busy", starting: false } },
    { waitingOn: { kind: "time" }, sendAt: 12345 },
    {
      waitingOn: { kind: "time", reason: "High memory pressure" },
      sendAt: 12345,
    },
    { waitingOn: { kind: "stopping" } },
    { waitingOn: { kind: "interaction" } },
    { waitingOn: { kind: "host-away", hostName: "Air" } },
    { waitingOn: { kind: "host-offline", hostName: "Air" } },
    { waitingOn: { kind: "server-update", serviceRestart: true } },
    { waitingOn: { kind: "bot-policy", reason: "Approval required" } },
    { waitingOn: { kind: "superseded" } },
    { sendAt: 12345 },
    { failureReason: "Could not start" },
  ] as const) {
    const row = {
      ...queuedFollowUp,
      ...change,
      content: [
        {
          ...queuedFollowUp.content[0]!,
          submissionId: waitingOutboxEntry.submissionId,
        },
      ],
    };

    const result = projectThreadDelivery(
      threadId,
      "idle",
      [],
      [waitingOutboxEntry],
      [row],
      new Set([waitingOutboxEntry.submissionId]),
    );

    expect(result.timeline).toHaveLength(0);
    expect(result.localQueue).toHaveLength(0);
    expect(result.queued).toEqual([row]);
  }
});

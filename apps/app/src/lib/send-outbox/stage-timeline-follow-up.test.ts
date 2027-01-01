import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import { threadQueryKey } from "@/hooks/queries/query-keys";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { withPendingSentMessages } from "@/hooks/cache-owners/pending-sent-messages";
import { stageTimelineFollowUp } from "./stage-timeline-follow-up";
import {
  readStagingFollowUps,
  removeStagingFollowUp,
} from "./staging-follow-ups";
import { projectThreadDelivery } from "./timeline-submissions";
import * as outbox from "./send-outbox";
import type { OutboxEntry } from "./send-outbox-entry";

vi.mock("../ws", () => ({
  wsManager: {
    getConnectionState: () => "connected",
    onConnected: () => () => undefined,
    onResumed: () => () => undefined,
  },
}));

vi.mock("./send-outbox", async (importOriginal) => {
  const original = await importOriginal<typeof outbox>();

  return {
    ...original,
    trackOutboxThreadMessage: vi.fn(original.trackOutboxThreadMessage),
    isSendOutboxAvailable: vi.fn(),
    stageThreadMessageInOutbox: vi.fn(),
  };
});

afterEach(() => {
  for (const result of vi.mocked(outbox.trackOutboxThreadMessage).mock
    .results) {
    if (result.type === "return") result.value.discard();
  }

  vi.clearAllMocks();
});

it("renders identical sends immediately and replaces only the confirmed submission", async () => {
  const queryClient = new QueryClient();
  const threadId = "thr_a";
  let resume!: (available: boolean) => void;
  vi.mocked(outbox.isSendOutboxAvailable).mockReturnValue(
    new Promise((resolve) => {
      resume = resolve;
    }),
  );
  const entries: OutboxEntry[] = [];
  vi.mocked(outbox.stageThreadMessageInOutbox).mockImplementation(
    async (args) => {
      entries.push({
        schema: 1,
        sequence: entries.length + 1,
        state: { kind: "waiting" },
        storeId: "store",
        submissionId: args.submissionId,
        createdAt: entries.length + 1,
        attachments: [],
        action: {
          kind: "thread-message",
          target: { threadId },
          projectId: "project",
          message: args.message,
        },
      });

      removeStagingFollowUp(args.submissionId);

      return "staged";
    },
  );

  const send = () =>
    stageTimelineFollowUp({
      queryClient,
      threadId,
      projectId: "project",
      execution: null,
      sourceOf: () => null,
      submission: {
        input: [{ type: "text", text: "same words", mentions: [] }],
        prepareInput: undefined,
        getDraft: () => ({ text: "same words", mentions: [], attachments: [] }),
      },
    });

  queryClient.setQueryData(
    threadQueryKey(threadId),
    makeThreadResponse({
      id: threadId,
      projectId: "project",
      environmentId: "before",
      status: "idle",
      runtime: { displayStatus: "idle" },
    }),
  );

  const first = send(),
    second = send();

  const immediate = projectThreadDelivery(
    threadId,
    "idle",
    readStagingFollowUps(),
    [],
    [],
  ).timeline;

  expect(immediate.map((item) => item.row.text)).toEqual([
    "same words",
    "same words",
  ]);
  expect(entries).toHaveLength(0);
  queryClient.setQueryData(
    threadQueryKey(threadId),
    makeThreadResponse({
      id: threadId,
      projectId: "project",
      environmentId: "after",
      status: "idle",
      runtime: { displayStatus: "idle" },
    }),
  );
  resume(true);
  expect(await Promise.all([first, second])).toEqual([true, true]);
  expect(entries[0]?.action).toMatchObject({
    message: { expectedEnvironmentId: "before" },
  });
  expect(readStagingFollowUps()).toEqual([]);

  const staged = projectThreadDelivery(
    threadId,
    "idle",
    [],
    entries,
    [],
  ).timeline;

  expect(staged.map((item) => item.row.id)).toEqual(
    immediate.map((item) => item.row.id),
  );
  const confirmed = { ...staged[0]!.row, id: "server:1" };
  expect(
    withPendingSentMessages({
      threadId,
      rows: [confirmed],
      pending: staged,
      maxSeq: 1,
    }).map((row) => row.id),
  ).toEqual(["server:1", immediate[1]!.row.id]);
  expect(
    projectThreadDelivery(
      threadId,
      "idle",
      [],
      [
        {
          ...entries[0]!,
          state: { kind: "paused", code: "denied", message: "Denied" },
        },
      ],
      [],
    ).timeline,
  ).toHaveLength(0);
});

it.each([
  ["idle", 1, 0],
  ["active", 0, 1],
] as const)(
  "shows a follow-up to an %s thread in exactly one place from the click until it is staged",
  async (status, chatRows, queueRows) => {
    vi.mocked(outbox.isSendOutboxAvailable).mockResolvedValue(true);
    vi.mocked(outbox.stageThreadMessageInOutbox).mockImplementation(
      async (args) => {
        removeStagingFollowUp(args.submissionId);

        return "staged";
      },
    );
    const queryClient = new QueryClient();
    const threadId = `thr_${status}`;

    const send = stageTimelineFollowUp({
      queryClient,
      threadId,
      projectId: "project",
      execution: null,
      sourceOf: () => null,
      submission: {
        input: [{ type: "text", text: "Queue me", mentions: [] }],
        prepareInput: undefined,
        getDraft: () => ({ text: "Queue me", mentions: [], attachments: [] }),
      },
    });

    const staging = readStagingFollowUps();
    expect(
      projectThreadDelivery(threadId, status, staging, [], []).timeline,
    ).toHaveLength(chatRows);
    expect(
      projectThreadDelivery(threadId, status, staging, [], []).localQueue.map(
        (message) =>
          message.content[0]?.type === "text" && message.content[0].text,
      ),
    ).toEqual(queueRows ? ["Queue me"] : []);
    expect(await send).toBe(true);
    expect(readStagingFollowUps()).toEqual([]);
    queryClient.clear();
  },
);

it.each(["unavailable", "failure"] as const)(
  "removes the click prediction after %s staging",
  async (outcome) => {
    vi.mocked(outbox.isSendOutboxAvailable).mockResolvedValue(
      outcome !== "unavailable",
    );
    vi.mocked(outbox.stageThreadMessageInOutbox).mockRejectedValue(
      new Error("Disk full"),
    );
    const queryClient = new QueryClient();

    const send = stageTimelineFollowUp({
      queryClient,
      threadId: "thr_failed",
      projectId: "proj_a",
      execution: null,
      sourceOf: () => null,
      submission: {
        input: [{ type: "text", text: "Send", mentions: [] }],
        prepareInput: undefined,
        getDraft: () => ({ text: "Send", mentions: [], attachments: [] }),
      },
    });

    const prediction = vi
      .mocked(outbox.trackOutboxThreadMessage)
      .mock.results.at(-1);

    if (prediction?.type !== "return") throw new Error("No click prediction");
    const discard = vi.spyOn(prediction.value, "discard");

    if (outcome === "failure") await expect(send).rejects.toThrow("Disk full");
    else expect(await send).toBe(false);
    expect(discard).toHaveBeenCalledOnce();
    expect(readStagingFollowUps()).toEqual([]);
    queryClient.clear();
  },
);

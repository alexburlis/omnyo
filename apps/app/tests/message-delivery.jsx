import { Profiler } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { assertStableTransition } from "@omnyo/plugin-sdk/testing/app";
import { usePendingTimelineMessages } from "@/components/thread/timeline/usePendingTimelineMessages";
import { beginPendingQueuedMessagesRead } from "@/hooks/cache-owners/pending-composer-cache-owner";
import {
  beginPendingSentMessageRead,
  withPendingSentMessages,
} from "@/hooks/cache-owners/pending-sent-messages";
import { useThreadDelivery } from "@/hooks/useThreadDelivery";
import { useCachedQueryData } from "@/hooks/queries/useCachedQueryData";
import {
  threadQueryKey,
  threadTimelineQueryKey,
  threadQueuedMessagesQueryKey,
} from "@/hooks/queries/query-keys";
import { nextFrame } from "./overlay-interactions.mjs";

const thread = "delivery-fixture";

const id = "sub_0123456789abcdef0123456789abcdef";

const key = threadQueuedMessagesQueryKey(thread);

const timelineKey = threadTimelineQueryKey(thread);

const row = {
  id: "first",
  origin: "app",
  initiator: "user",
  senderThreadId: null,
  threadId: thread,
  content: [
    { type: "text", text: "Check my message", mentions: [], submissionId: id },
  ],
  createdAt: 1,
  failureReason: null,
  sendAt: null,
  payload: { kind: "inline" },
};

function Delivery() {
  const { queued } = useThreadDelivery(thread);
  const pending = usePendingTimelineMessages(thread);
  const timeline = useCachedQueryData(timelineKey);

  const messages = withPendingSentMessages({
    threadId: thread,
    pending,
    ...timeline,
  });

  return (
    <main>
      {messages.map((message) => (
        <div
          data-delivery={message.turnRequest.submissionId}
          key={message.turnRequest.submissionId}
        >
          {message.text} ·{" "}
          {message.turnRequest.status === "accepted" ? "Sent" : "Sending"}
        </div>
      ))}
      {queued.map((item) => (
        <div data-queue key={item.id}>
          Queued
        </div>
      ))}
      <input aria-label="Write a follow-up" />
    </main>
  );
}

export async function checkMessageDelivery() {
  const client = new QueryClient();
  const host = document.createElement("section");
  const root = createRoot(host);
  client.setQueryData(threadQueryKey(thread), {
    runtime: { displayStatus: "starting" },
  });
  client.setQueryData(key, [
    { ...row, waitingOn: { kind: "thread-busy", starting: true } },
  ]);
  client.setQueryData(timelineKey, { rows: [], maxSeq: 0 });
  const stale = beginPendingQueuedMessagesRead(client, thread);

  await assertStableTransition({
    targets: [
      {
        name: "First prompt",
        from: "Check my message · Sending",
        to: "Check my message · Sent",
        elements: () => host.querySelectorAll('[data-delivery="' + id + '"]'),
      },
    ],
    forbiddenStates: {
      "message jumped into queue": () => !!host.querySelector("[data-queue]"),
    },
    mount(onCommit) {
      document.body.append(host);
      flushSync(() =>
        root.render(
          <QueryClientProvider client={client}>
            <Profiler id="delivery" onRender={onCommit}>
              <Delivery />
            </Profiler>
          </QueryClientProvider>,
        ),
      );

      return () => {
        root.unmount();
        host.remove();
        client.clear();
      };
    },
    browser: {
      holdMs: 250,
      settleMs: 250,
      focus: () => host.querySelector("input"),
    },
    async during() {
      for (const step of [
        { waitingOn: null },
        { waitingOn: { kind: "provisioning" }, sendAt: Date.now() + 5_000 },
        { waitingOn: { kind: "provisioning" } },
        { waitingOn: { kind: "turn-starting" } },
      ]) {
        flushSync(() => client.setQueryData(key, [{ ...row, ...step }]));
        await nextFrame();
      }

      const timeline = {
        maxSeq: 1,
        rows: [
          {
            threadId: thread,
            id: "confirmed",
            kind: "conversation",
            role: "user",
            text: "Check my message",
            turnRequest: { status: "accepted", submissionId: id },
          },
        ],
      };

      const confirm = beginPendingSentMessageRead({
        queryClient: client,
        threadId: thread,
        displayedMaxSeq: 0,
      });

      flushSync(() => {
        confirm(timeline);
        client.setQueryData(timelineKey, timeline);
      });
      await nextFrame();
      const fresh = beginPendingQueuedMessagesRead(client, thread);
      client.setQueryData(key, fresh([]));
      flushSync(() =>
        client.setQueryData(
          key,
          stale([
            {
              ...row,
              waitingOn: {
                kind: "plugin",
                pluginId: "concurrency-limit",
                reason: "Full",
              },
            },
          ]),
        ),
      );
      await nextFrame();
    },
  });
}

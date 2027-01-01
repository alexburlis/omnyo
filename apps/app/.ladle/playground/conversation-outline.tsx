import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, useMemo } from "react";
import type { TimelineRow } from "@omnyo/server-contract";
import { ThreadTableOfContents } from "@/components/thread/toc/ThreadTableOfContents";
import type {
  TimelineScrollSnapshot,
  TimelineScrollViewState,
} from "@/components/ui/bottom-anchored-scroll-snapshot";
import type { Chat } from "./inbox";

// INVARIANT: Per-workspace memory keeps a reader's anchor across selection changes.
export function createPositionStore() {
  const memory = new Map<number, TimelineScrollSnapshot>();

  return (id: number): TimelineScrollViewState => ({
    read: () => memory.get(id) ?? null,
    write: (snapshot) => {
      memory.set(id, snapshot);
    },
  });
}

const now = 1_800_000_000_000;

function conversationRow({
  threadId,
  id,
  role,
  text,
  index,
}: {
  threadId: string;
  id: string;
  role: "user" | "assistant";
  text: string;
  index: number;
}): TimelineRow {
  const base = {
    id,
    threadId: threadId,
    turnId: `turn_${Math.floor(index / 2)}`,
    sourceSeqStart: index + 1,
    sourceSeqEnd: index + 1,
    messageSeq: index + 1,
    startedAt: now + index * 1_000,
    createdAt: now + index * 1_000,
    kind: "conversation" as const,
    text,
    attachments: null,
  };

  if (role === "user") {
    return {
      ...base,
      role: "user",
      initiator: "user",
      senderThreadId: null,
      systemMessageKind: "unlabeled",
      systemMessageSubject: null,
      turnRequest: {
        clientRequestId: null,
        isGrouped: false,
        kind: "message",
        status: "accepted",
      },
      mentions: [],
    };
  }

  return {
    ...base,
    role: "assistant",
    turnRequest: null,
    turnGit: null,
  };
}

export function ConversationOutline({ chat }: { chat: Chat }) {
  const [cache] = useState(() => new QueryClient());
  const threadId = "sample-" + chat.id;
  const messages = chat.flow?.messages;

  const timelineRows = useMemo(() => {
    const rows: TimelineRow[] = [];

    const add = (id: string, role: "user" | "assistant", text: string) => {
      if (text)
        rows.push(
          conversationRow({ id, role, text, index: rows.length, threadId }),
        );
    };

    add("u-main", "user", chat.prompt);
    add("a-main", "assistant", chat.reply);

    if (chat.id === 2) {
      add("u-screen", "user", "What happens on smaller screens?");
      add("a-screen", "assistant", "The waveform shrinks first.");
    }

    messages?.forEach(({ from, text }, index) =>
      add("run-" + index, from, text),
    );

    return rows;
  }, [chat.id, chat.prompt, chat.reply, messages, threadId]);

  return (
    <QueryClientProvider client={cache}>
      <ThreadTableOfContents
        contextBoundarySeq={null}
        // SAFETY: An empty server ID disables both outline requests and realtime subscriptions.
        threadId=""
        timelineRows={timelineRows}
        hasOlderTimelineRows={false}
        loadOlderTimelineRows={() => {}}
      />
    </QueryClientProvider>
  );
}

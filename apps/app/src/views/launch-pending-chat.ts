import type { QueryClient } from "@tanstack/react-query";
import type { ThreadResponse } from "@omnyo/server-contract";
import {
  threadDetailBootstrapQueryKey,
  threadTimelineQueryKey,
} from "@/hooks/queries/query-keys";
import { prefetchThreadOpen } from "@/hooks/queries/thread-queries";
import {
  createPendingChat,
  type PendingChatRequest,
} from "@/lib/pending-chat-creations";
import { movePendingChatDraft } from "@/lib/pending-chat-draft-transfer";
import { startTypeAheadCapture } from "@/lib/typed-ahead";
import { LazyThreadDetailView } from "@/views/thread-detail/LazyThreadDetailView";
import { PendingThreadChat } from "@/views/thread-detail/PendingThreadChat";

export async function preparePendingChat(
  queryClient: QueryClient,
  threadId: string,
): Promise<void> {
  await Promise.all([
    prefetchThreadOpen(queryClient, threadId, true),
    LazyThreadDetailView.preload(),
  ]);

  if (
    queryClient.getQueryState(threadDetailBootstrapQueryKey(threadId))
      ?.status !== "success" ||
    queryClient.getQueryState(threadTimelineQueryKey(threadId))?.status !==
      "success"
  ) {
    throw new Error("The new chat could not load yet.");
  }
}

type CreatePendingChatOptions = Parameters<typeof createPendingChat>[0];

export async function launchPendingChat<
  TCreateRequest extends PendingChatRequest = PendingChatRequest,
>({
  request,
  onDurablyStaged,
  queryClient,
  create,
  send,
  onOpen,
  captureTypeAhead = false,
  onFailure,
}: {
  request: TCreateRequest;
  onDurablyStaged?: () => void;
  queryClient: QueryClient;
  create: CreatePendingChatOptions["create"];
  send: CreatePendingChatOptions["send"];
  onOpen?: (threadId: string) => void;
  captureTypeAhead?: boolean;
  onFailure?: (error: unknown) => void;
}): Promise<ThreadResponse> {
  const pending = createPendingChat({
    request,
    ...(onDurablyStaged === undefined ? {} : { onDurablyStaged }),
    queueOwner: queryClient,
    create,
    send,
    renderer: PendingThreadChat,
    prepare: (threadId) => preparePendingChat(queryClient, threadId),
  });

  if (onOpen) {
    if (captureTypeAhead) startTypeAheadCapture();
    onOpen(pending.id);
  }

  try {
    return await pending.completion;
  } catch (error: unknown) {
    movePendingChatDraft(request.projectId, pending.id, {
      kind: "new-thread",
    });
    onFailure?.(error);
    throw error;
  }
}

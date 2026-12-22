import type { QueryClient } from "@tanstack/react-query";
import type { AppCreateThreadRequest } from "@omnyo/client-core";
import type { ThreadResponse } from "@omnyo/server-contract";
import { applyCreatedThread } from "@/hooks/mutations/thread-runtime-mutations";
import {
  threadDetailBootstrapQueryKey,
  threadQueryKey,
  threadTimelineQueryKey,
} from "@/hooks/queries/query-keys";
import { prefetchThreadOpen } from "@/hooks/queries/thread-queries";
import {
  createPendingChat,
  type PendingChatRequest,
} from "@/lib/pending-chat-creations";
import { movePendingChatDraft } from "@/lib/pending-chat-draft-transfer";
import {
  VoiceTranscriptionCancelledError,
  VoiceTranscriptionFailedError,
} from "@/lib/voice-transcription-store";
import { startTypeAheadCapture } from "@/lib/typed-ahead";
import { LazyThreadDetailView } from "@/views/thread-detail/LazyThreadDetailView";
import { PendingThreadChat } from "@/views/thread-detail/PendingThreadChat";

export async function preparePendingChat(
  queryClient: QueryClient,
  threadId: string,
  pendingDetails?: AppCreateThreadRequest,
): Promise<void> {
  await Promise.all([
    prefetchThreadOpen(queryClient, threadId, true),
    LazyThreadDetailView.preload(),
  ]);

  const detailLoaded =
    queryClient.getQueryState(threadDetailBootstrapQueryKey(threadId))
      ?.status === "success";

  if (pendingDetails && detailLoaded) {
    const thread = queryClient.getQueryData<ThreadResponse>(
      threadQueryKey(threadId),
    );

    if (!thread) throw new Error("The new chat details are unavailable.");
    applyCreatedThread({ queryClient, request: pendingDetails, thread });
  }

  if (
    !detailLoaded ||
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
}): Promise<Pick<ThreadResponse, "id">> {
  const pending = createPendingChat({
    request,
    ...(onDurablyStaged === undefined ? {} : { onDurablyStaged }),
    queueOwner: queryClient,
    create,
    send,
    renderer: PendingThreadChat,
    prepare: (threadId, pendingDetails) =>
      preparePendingChat(queryClient, threadId, pendingDetails),
  });

  if (onOpen) {
    if (captureTypeAhead) startTypeAheadCapture();
    onOpen(pending.id);
  }

  try {
    return await pending.completion;
  } catch (error: unknown) {
    if (error instanceof VoiceTranscriptionFailedError) {
      throw error;
    }

    movePendingChatDraft(request.projectId, pending.id, {
      kind: "new-thread",
    });

    if (!(error instanceof VoiceTranscriptionCancelledError)) {
      onFailure?.(error);
    }

    throw error;
  }
}

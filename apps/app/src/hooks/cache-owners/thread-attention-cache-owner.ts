import type { QueryClient } from "@tanstack/react-query";
import type { ThreadAttentionSnapshot } from "@omnyo/domain";

export const threadAttentionQueryKey = ["native-thread-attention"] as const;

export function refreshThreadAttentionCache(client: QueryClient): void {
  if (client.getQueryData(threadAttentionQueryKey) === undefined)
    void client.cancelQueries({ queryKey: threadAttentionQueryKey });
  void client.invalidateQueries({ queryKey: threadAttentionQueryKey });
}

export function revokeQuestionLinks(
  client: QueryClient,
  threadId?: string,
): void {
  client.setQueryData<ThreadAttentionSnapshot>(
    threadAttentionQueryKey,
    (snapshot) =>
      snapshot?.linkedQuestions?.length
        ? {
            ...snapshot,
            linkedQuestions: snapshot.linkedQuestions.filter(
              (link) =>
                threadId !== undefined &&
                link.threadId !== threadId &&
                link.sourceThreadId !== threadId,
            ),
          }
        : snapshot,
  );
}

export function replaceThreadAttentionItems(
  client: QueryClient,
  threadId: string,
  items: ThreadAttentionSnapshot,
): void {
  client.setQueryData<ThreadAttentionSnapshot>(
    threadAttentionQueryKey,
    (snapshot) =>
      snapshot && {
        ...snapshot,
        questions: [
          ...snapshot.questions.filter(
            (question) => question.threadId !== threadId,
          ),
          ...items.questions,
        ],
        callbacks: [
          ...snapshot.callbacks.filter(
            (callback) => callback.threadId !== threadId,
          ),
          ...items.callbacks,
        ],
      },
  );
}

export function applyThreadQuestionCommandResult(
  client: QueryClient,
  result: Pick<ThreadAttentionSnapshot, "questions">,
): void {
  void client.cancelQueries({ queryKey: threadAttentionQueryKey });
  client.setQueryData<ThreadAttentionSnapshot>(
    threadAttentionQueryKey,
    (snapshot) =>
      snapshot
        ? {
            ...snapshot,
            questions: snapshot.questions.filter(
              (entry) =>
                !result.questions.some(
                  (changed) =>
                    changed.threadId === entry.threadId &&
                    changed.id === entry.id &&
                    changed.revision === entry.revision &&
                    changed.state !== "open",
                ),
            ),
          }
        : snapshot,
  );
  refreshThreadAttentionCache(client);
}

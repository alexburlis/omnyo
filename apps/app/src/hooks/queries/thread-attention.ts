import { useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ThreadAttentionSnapshot } from "@omnyo/domain";
import { sdk } from "@/lib/sdk";
import { wsManager } from "@/lib/ws";
import { REALTIME_OWNED_STATIC_CACHE_QUERY_POLICY } from "./query-policies";
import type { QueryOptions } from "./query-helpers";
import {
  projectSubmittedNativeQuestions,
  useNativeQuestionSubmissions,
} from "./native-question-submissions";

import {
  refreshThreadAttentionCache,
  replaceThreadAttentionItems,
  revokeQuestionLinks,
  threadAttentionQueryKey,
} from "../cache-owners/thread-attention-cache-owner";

function useThreadAttentionSnapshot(options?: QueryOptions) {
  return useQuery({
    queryKey: threadAttentionQueryKey,
    queryFn: ({ signal }) => sdk.experimental_attention.snapshot({ signal }),
    ...REALTIME_OWNED_STATIC_CACHE_QUERY_POLICY,
    enabled: options?.enabled ?? true,
  });
}

export function useThreadAttentionCache() {
  const client = useQueryClient();
  useEffect(() => {
    const refresh = () => {
      refreshThreadAttentionCache(client);
    };

    const changed = wsManager.onChanged((message) => {
      if (
        (message.entity === "system" &&
          message.changes.includes("team-changed")) ||
        (message.entity === "project" &&
          message.changes.includes("project-deleted"))
      ) {
        revokeQuestionLinks(client);
        refresh();

        return;
      }

      if (message.entity !== "thread") return;
      const deleted = message.changes.includes("thread-deleted");
      const entry = message.metadata?.listEntry;

      const revoked =
        deleted ||
        message.changes.includes("archived-changed") ||
        (entry &&
          (entry.visibility !== "visible" ||
            entry.archivedAt !== null ||
            entry.deletedAt !== null ||
            entry.pluginHome));

      const items = message.metadata?.attentionItems;

      if (revoked) revokeQuestionLinks(client, message.id);

      if (deleted && message.id) {
        replaceThreadAttentionItems(client, message.id, {
          questions: [],
          callbacks: [],
        });
      } else if (items && message.id)
        replaceThreadAttentionItems(client, message.id, items);

      if (
        revoked ||
        items ||
        message.changes.includes("interactions-changed") ||
        (message.changes.includes("title-changed") &&
          client
            .getQueryData<ThreadAttentionSnapshot>(threadAttentionQueryKey)
            ?.linkedQuestions?.some((link) => link.threadId === message.id))
      )
        refresh();
    });

    const connected = wsManager.onConnected((event) => {
      if (event.reconnected) refresh();
    });

    const resumed = wsManager.onResumed(refresh);

    return () => {
      changed();
      connected();
      resumed();
    };
  }, [client]);

  useThreadAttentionSnapshot();
}

export function useThreadAttention(options?: QueryOptions) {
  const query = useThreadAttentionSnapshot(options);
  const submittedQuestions = useNativeQuestionSubmissions();

  const data = useMemo(
    () => projectSubmittedNativeQuestions(query.data, submittedQuestions),
    [query.data, submittedQuestions],
  );

  return { ...query, data, submittedQuestions };
}

const EMPTY_THREAD_QUESTIONS: readonly NonNullable<
  ReturnType<typeof projectSubmittedNativeQuestions>
>["questions"][number][] = [];

export function useThreadAttentionFlags(
  threadId: string,
  options?: QueryOptions,
) {
  const submittedQuestions = useNativeQuestionSubmissions();

  const query = useQuery({
    queryKey: threadAttentionQueryKey,
    queryFn: ({ signal }) => sdk.experimental_attention.snapshot({ signal }),
    ...REALTIME_OWNED_STATIC_CACHE_QUERY_POLICY,
    enabled: options?.enabled ?? true,
    select: (raw) => {
      const projected = projectSubmittedNativeQuestions(
        raw,
        submittedQuestions,
      );

      if (projected === undefined) {
        return {
          hasThreadQuestion: false,
          hasLinkedQuestions: false,
          hasThreadCallback: false,
          hasRequiredQuestion: false,
          threadQuestions: EMPTY_THREAD_QUESTIONS,
        };
      }

      const threadQuestions = projected.questions.filter(
        (question) => question.threadId === threadId,
      );

      const hasThreadQuestion = threadQuestions.length > 0;

      const hasRequiredQuestion = threadQuestions.some(
        (question) => question.question.mode === "required",
      );

      const hasThreadCallback = projected.callbacks.some(
        (wait) =>
          wait.threadId === threadId || wait.sourceThreadId === threadId,
      );

      return {
        hasThreadQuestion,
        hasLinkedQuestions:
          projected.linkedQuestions?.some(
            (link) => link.sourceThreadId === threadId,
          ) ?? false,
        hasThreadCallback,
        hasRequiredQuestion,
        threadQuestions: hasThreadQuestion
          ? threadQuestions
          : EMPTY_THREAD_QUESTIONS,
      };
    },
  });

  const hasNativeAttention =
    query.error !== null ||
    query.data?.hasThreadQuestion === true ||
    query.data?.hasThreadCallback === true;

  const hasRequiredNativeQuestion = query.data?.hasRequiredQuestion === true;

  const threadQuestions = query.data?.threadQuestions ?? EMPTY_THREAD_QUESTIONS;

  const hasLinkedQuestions =
    !query.error && query.data?.hasLinkedQuestions === true;

  return {
    hasNativeAttention,
    hasRequiredNativeQuestion,
    threadQuestions,
    hasLinkedQuestions,
  };
}

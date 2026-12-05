import {
  getLatestThreadSequence,
  findThreadSearchCandidateIds,
  getProject,
  listThreadsWithPendingInteractionState,
  type DbConnection,
  type ThreadSearchResultGroup,
  type hydrateThreadSearchMatches,
} from "@omnyo/db";
import type { RequestPrincipal } from "../../request-context.js";
import { readSharedThreadConversationRows } from "./timeline.js";
import { readableThreadScope } from "./thread-read-access.js";
import { redactThreadHistory } from "./thread-history-redaction.js";

type ThreadSearchResults = ReturnType<typeof hydrateThreadSearchMatches>;

export function listSharedThreadHistory(
  db: DbConnection,
  principal: RequestPrincipal,
  projectId?: string,
  candidateIds?: readonly string[],
) {
  const scope = readableThreadScope(db, principal);

  return listThreadsWithPendingInteractionState(db, {
    threadIds:
      candidateIds === undefined
        ? scope.sharedThreadIds
        : candidateIds.filter((id) => scope.sharedThreadIds.includes(id)),
    ...(projectId === undefined ? {} : { projectId }),
  })
    .filter(
      (thread) =>
        thread.ownerUserId !== principal.userId &&
        getProject(db, thread.projectId)?.deletedAt === null,
    )
    .map((thread) => ({
      thread,
      rows: readSharedThreadConversationRows(db, thread, {
        completedTurnDisplay: "flat",
        includeClearedContextHistory: false,
        maxSeq: getLatestThreadSequence(db, { threadId: thread.id }),
      }),
    }));
}

function tokens(text: string): string[] {
  return [...text.toLocaleLowerCase().matchAll(/[\p{L}\p{N}]+/gu)].map(
    (match) => match[0],
  );
}

function hasToken(text: string, token: string): boolean {
  return tokens(text).some((word) => word.startsWith(token));
}

function matchText(text: string, queryTokens: string[]) {
  const matches = [...text.matchAll(/[\p{L}\p{N}]+/gu)].filter((match) =>
    queryTokens.some((token) => match[0].toLocaleLowerCase().startsWith(token)),
  );

  if (matches.length === 0) return null;
  const start = Math.max(0, (matches[0]?.index ?? 0) - 60);
  const end = Math.min(text.length, start + 160);
  const prefix = start > 0 ? "…" : "";

  return {
    text: `${prefix}${text.slice(start, end)}${end < text.length ? "…" : ""}`,
    highlightRanges: matches.slice(0, 8).flatMap((match) => {
      const from = match.index ?? 0;
      const to = Math.min(end, from + match[0].length);

      return from < end && to > start
        ? [
            {
              start: Math.max(from, start) - start + prefix.length,
              end: to - start + prefix.length,
            },
          ]
        : [];
    }),
  };
}

export function mergeSharedThreadSearch(
  db: DbConnection,
  principal: RequestPrincipal,
  query: string,
  limit: number,
  owned: ThreadSearchResults,
): ThreadSearchResults {
  const scope = readableThreadScope(db, principal);

  if (scope.sharedThreadIds.length === 0) return owned;

  const candidates = findThreadSearchCandidateIds(db, {
    query,
    threadIds: scope.sharedThreadIds,
  });

  if (candidates.length === 0) return owned;
  const queryTokens = tokens(query);

  const shared: ThreadSearchResults = {
    active: { total: 0, results: [] },
    archived: { total: 0, results: [] },
  };

  for (const { thread, rows } of listSharedThreadHistory(
    db,
    principal,
    undefined,
    candidates,
  )) {
    const segments = [
      {
        text: thread.title ?? "",
        sourceKind: "title" as const,
        sourceSeq: null,
      },
      {
        text: thread.titleFallback ?? "",
        sourceKind: "title_fallback" as const,
        sourceSeq: null,
      },
      ...rows.map((row) => ({
        text: row.text,
        sourceKind:
          row.role === "user"
            ? ("user_message" as const)
            : ("assistant_message" as const),
        sourceSeq: row.seq,
      })),
    ].map((segment) => redactThreadHistory(db, thread.id, segment));

    if (
      !queryTokens.every((token) =>
        segments.some((segment) => hasToken(segment.text, token)),
      )
    )
      continue;
    let includedMessage = false;

    const matches = segments.flatMap((segment) => {
      const match = matchText(segment.text, queryTokens);

      if (!match || (segment.sourceSeq !== null && includedMessage)) return [];

      if (segment.sourceSeq !== null) includedMessage = true;

      return [
        {
          ...match,
          sourceKind: segment.sourceKind,
          sourceSeq: segment.sourceSeq,
        },
      ];
    });

    const group = thread.archivedAt === null ? shared.active : shared.archived;
    group.results.push({ thread, matches });
    group.total += 1;
  }

  const merge = (
    left: ThreadSearchResultGroup,
    right: ThreadSearchResultGroup,
  ): ThreadSearchResultGroup => ({
    total: left.total + right.total,
    results: [...left.results, ...right.results]
      .sort((a, b) => {
        const titleMatch = (title: string | null) =>
          queryTokens.every((token) => hasToken(title ?? "", token));

        return (
          Number(titleMatch(b.thread.title || b.thread.titleFallback)) -
            Number(titleMatch(a.thread.title || a.thread.titleFallback)) ||
          b.thread.updatedAt - a.thread.updatedAt ||
          b.thread.id.localeCompare(a.thread.id)
        );
      })
      .slice(0, limit),
  });

  return {
    active: merge(owned.active, shared.active),
    archived: merge(owned.archived, shared.archived),
  };
}

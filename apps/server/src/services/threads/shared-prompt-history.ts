import {
  getThread,
  listPromptHistoryPage,
  type PromptHistoryPosition,
} from "@omnyo/db";
import type { PromptHistoryEntry, PromptHistoryListEntry } from "@omnyo/domain";
import type { RequestPrincipal } from "../../request-context.js";
import type { AppDeps } from "../../types.js";
import {
  listProjectPromptHistory,
  listPromptHistory,
  listThreadPromptHistory,
} from "../prompt-history.js";
import { readableThreadScope } from "./thread-read-access.js";
import { listSharedThreadHistory } from "./shared-thread-history.js";

type Deps = Pick<AppDeps, "db">;

function sharedEntries(
  deps: Deps,
  principal: RequestPrincipal,
  projectId?: string,
  threadId?: string,
) {
  return listSharedThreadHistory(
    deps.db,
    principal,
    projectId,
    threadId === undefined ? undefined : [threadId],
  ).flatMap(({ thread, rows }) =>
    rows
      .filter((row) => row.role === "user" && row.text.trim().length > 0)
      .map((row) => ({
        id: `shared:${thread.id}:${row.seq}`,
        createdAt: row.createdAt,
        requestSequence: row.seq,
        input: [{ type: "text" as const, text: row.text, mentions: [] }],
        projectId: thread.projectId,
        threadId: thread.id,
        scope: "thread" as const,
      })),
  );
}

export function listReadableProjectPromptHistory(
  deps: Deps,
  args: { projectId: string; principal: RequestPrincipal; limit: number },
): PromptHistoryEntry[] {
  const owned = listProjectPromptHistory(deps, {
    projectId: args.projectId,
    ownerUserId: args.principal.userId,
    limit: args.limit,
  });

  return [...owned, ...sharedEntries(deps, args.principal, args.projectId)]
    .sort(
      (a, b) =>
        b.createdAt - a.createdAt || (a.id === b.id ? 0 : a.id < b.id ? 1 : -1),
    )
    .slice(0, args.limit);
}

export function listReadableThreadPromptHistory(
  deps: Deps,
  args: { threadId: string; principal: RequestPrincipal; limit: number },
): PromptHistoryEntry[] {
  const thread = getThread(deps.db, args.threadId);

  if (thread?.ownerUserId === args.principal.userId)
    return listThreadPromptHistory(deps, {
      threadId: args.threadId,
      ownerUserId: args.principal.userId,
      limit: args.limit,
    });

  return sharedEntries(deps, args.principal, thread?.projectId, args.threadId)
    .filter((entry) => entry.threadId === args.threadId)
    .sort(
      (a, b) =>
        b.createdAt - a.createdAt || b.requestSequence - a.requestSequence,
    )
    .slice(0, args.limit);
}

export function listReadablePromptHistory(
  deps: Deps,
  args: {
    before: PromptHistoryPosition | null;
    limit: number;
    principal: RequestPrincipal;
  },
): { entries: PromptHistoryListEntry[]; nextCursor: string | null } {
  const query = {
    before: args.before,
    limit: args.limit + 1,
    ownerUserId: args.principal.userId,
  };

  if (readableThreadScope(deps.db, args.principal).sharedThreadIds.length === 0)
    return listPromptHistory(deps, { ...query, limit: args.limit });

  const positions = new Map(
    listPromptHistoryPage(deps.db, query).map((row) => [row.id, row]),
  );

  const owned = listPromptHistory(deps, query).entries.flatMap((entry) => {
    const position = positions.get(entry.id);

    return position === undefined
      ? []
      : [{ ...entry, requestSequence: position.requestSequence }];
  });

  const shared = sharedEntries(deps, args.principal).filter(
    (row) =>
      args.before === null ||
      row.createdAt < args.before.createdAt ||
      (row.createdAt === args.before.createdAt &&
        row.requestSequence < args.before.requestSequence) ||
      (row.createdAt === args.before.createdAt &&
        row.requestSequence === args.before.requestSequence &&
        row.id < args.before.id),
  );

  const rows = [...owned, ...shared].sort(
    (a, b) =>
      b.createdAt - a.createdAt ||
      b.requestSequence - a.requestSequence ||
      (a.id === b.id ? 0 : a.id < b.id ? 1 : -1),
  );

  const page = rows.slice(0, args.limit);
  const last = page.at(-1);

  return {
    entries: page.map(({ requestSequence: _sequence, ...entry }) => entry),
    nextCursor:
      rows.length > args.limit && last !== undefined
        ? Buffer.from(
            JSON.stringify([last.createdAt, last.requestSequence, last.id]),
          ).toString("base64url")
        : null,
  };
}

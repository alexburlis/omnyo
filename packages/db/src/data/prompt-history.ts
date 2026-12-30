import { acquireProjectAttachmentOwnership } from "./project-attachments.js";
import { projectAttachmentPaths } from "@omnyo/domain";
import { and, desc, eq, isNull, placeholder, sql } from "drizzle-orm";
import {
  PROMPT_HISTORY_ENTRY_LIMIT,
  type PromptHistoryScope,
  type PromptInput,
} from "@omnyo/domain";
import { prepareCachedQuery, type DbQueryConnection } from "../connection.js";
import { promptHistoryEntries, threads, projects } from "../schema.js";
import { createPromptHistoryEntryId } from "../ids.js";
import { LOCAL_OWNER_USER_ID } from "./team.js";

export interface StoredPromptHistoryEntryRow {
  createdAt: number;
  id: string;
  input: string;
  projectId: string;
  requestSequence: number;
  scope: PromptHistoryScope;
  threadId: string;
}

const storedPromptHistoryEntryColumns = {
  createdAt: promptHistoryEntries.createdAt,
  id: promptHistoryEntries.id,
  input: promptHistoryEntries.input,
  projectId: promptHistoryEntries.projectId,
  requestSequence: promptHistoryEntries.requestSequence,
  scope: promptHistoryEntries.scope,
  threadId: promptHistoryEntries.threadId,
};

export interface CreatePromptHistoryEntryInput {
  createdAt?: number;
  input: PromptInput[];
  ownerUserId?: string;
  projectId: string;
  requestSequence: number;
  scope: PromptHistoryScope;
  threadId: string;
}

export interface ListStoredPromptHistoryArgs {
  limit: number;
  ownerUserId?: string;
}

export interface ListStoredProjectPromptHistoryArgs extends ListStoredPromptHistoryArgs {
  projectId: string;
}

export interface ListStoredThreadPromptHistoryArgs extends ListStoredPromptHistoryArgs {
  threadId: string;
}

export interface PromptHistoryPosition {
  createdAt: number;
  requestSequence: number;
  id: string;
}

export interface ListPromptHistoryPageArgs {
  before: PromptHistoryPosition | null;
  limit: number;
  ownerUserId?: string;
}

export const PROMPT_HISTORY_ENTRY_MAX_BYTES = 256 * 1024;

const promptHistoryEntryWithinSizeLimit = sql`octet_length(${promptHistoryEntries.input}) <= ${PROMPT_HISTORY_ENTRY_MAX_BYTES}`;

function rawPromptHistoryRowLimit(limit: number): number {
  return Math.min(
    PROMPT_HISTORY_ENTRY_LIMIT * 2,
    limit + PROMPT_HISTORY_ENTRY_LIMIT,
  );
}

export function createPromptHistoryEntry(
  db: DbQueryConnection,
  input: CreatePromptHistoryEntryInput,
): StoredPromptHistoryEntryRow {
  return db.transaction(
    (tx) => {
      acquireProjectAttachmentOwnership(
        tx,
        input.threadId,
        projectAttachmentPaths(input.input),
      );
      const createdAt = input.createdAt ?? Date.now();

      return tx
        .insert(promptHistoryEntries)
        .values({
          id: createPromptHistoryEntryId(),
          ownerUserId: input.ownerUserId ?? LOCAL_OWNER_USER_ID,
          projectId: input.projectId,
          threadId: input.threadId,
          scope: input.scope,
          requestSequence: input.requestSequence,
          input: JSON.stringify(input.input),
          createdAt,
        })
        .returning(storedPromptHistoryEntryColumns)
        .get();
    },
    { behavior: "immediate" },
  );
}

export function listStoredProjectPromptHistoryRows(
  db: DbQueryConnection,
  args: ListStoredProjectPromptHistoryArgs,
): StoredPromptHistoryEntryRow[] {
  return db
    .select(storedPromptHistoryEntryColumns)
    .from(promptHistoryEntries)
    .innerJoin(threads, eq(threads.id, promptHistoryEntries.threadId))
    .innerJoin(projects, eq(projects.id, threads.projectId))
    .where(
      and(
        eq(promptHistoryEntries.projectId, args.projectId),
        eq(promptHistoryEntries.scope, "project"),
        isNull(threads.deletedAt),
        isNull(projects.deletedAt),
        args.ownerUserId !== undefined
          ? eq(threads.ownerUserId, args.ownerUserId)
          : undefined,
        args.ownerUserId !== undefined
          ? eq(promptHistoryEntries.ownerUserId, args.ownerUserId)
          : undefined,
        promptHistoryEntryWithinSizeLimit,
      ),
    )
    .orderBy(
      desc(promptHistoryEntries.createdAt),
      desc(promptHistoryEntries.requestSequence),
      desc(promptHistoryEntries.id),
    )
    .limit(rawPromptHistoryRowLimit(args.limit))
    .all();
}

const prepareStoredThreadPromptHistoryRows = (db: DbQueryConnection) =>
  db
    .select(storedPromptHistoryEntryColumns)
    .from(promptHistoryEntries)
    .where(
      and(
        eq(promptHistoryEntries.threadId, placeholder("threadId")),
        eq(promptHistoryEntries.scope, "thread"),
        promptHistoryEntryWithinSizeLimit,
      ),
    )
    .orderBy(
      desc(promptHistoryEntries.createdAt),
      desc(promptHistoryEntries.requestSequence),
      desc(promptHistoryEntries.id),
    )
    .limit(placeholder("limit"))
    .prepare();

export function listStoredThreadPromptHistoryRows(
  db: DbQueryConnection,
  args: ListStoredThreadPromptHistoryArgs,
): StoredPromptHistoryEntryRow[] {
  return prepareCachedQuery(db, prepareStoredThreadPromptHistoryRows).all({
    limit: rawPromptHistoryRowLimit(args.limit),
    threadId: args.threadId,
  });
}

export function listPromptHistoryPage(
  db: DbQueryConnection,
  args: ListPromptHistoryPageArgs,
): StoredPromptHistoryEntryRow[] {
  const before = args.before;

  return db
    .select(storedPromptHistoryEntryColumns)
    .from(promptHistoryEntries)
    .innerJoin(threads, eq(threads.id, promptHistoryEntries.threadId))
    .where(
      and(
        promptHistoryEntryWithinSizeLimit,
        args.ownerUserId !== undefined
          ? eq(threads.ownerUserId, args.ownerUserId)
          : undefined,
        args.ownerUserId !== undefined
          ? eq(promptHistoryEntries.ownerUserId, args.ownerUserId)
          : undefined,
        before === null
          ? undefined
          : sql`(${promptHistoryEntries.createdAt}, ${promptHistoryEntries.requestSequence}, ${promptHistoryEntries.id}) < (${before.createdAt}, ${before.requestSequence}, ${before.id})`,
      ),
    )
    .orderBy(
      desc(promptHistoryEntries.createdAt),
      desc(promptHistoryEntries.requestSequence),
      desc(promptHistoryEntries.id),
    )
    .limit(args.limit)
    .all();
}

export function getAcceptedGoalInput(
  db: DbQueryConnection,
  args: { threadId: string; before: number; objective: string },
) {
  const text = sql`trim(json_extract(${promptHistoryEntries.input}, '$[0].text'), char(9,10,13,32))`;

  return db
    .select({ input: promptHistoryEntries.input })
    .from(promptHistoryEntries)
    .where(
      and(
        eq(promptHistoryEntries.threadId, args.threadId),
        sql`${promptHistoryEntries.requestSequence} < ${args.before}`,
        promptHistoryEntryWithinSizeLimit,
        sql`case when json_valid(${promptHistoryEntries.input}) then
      substr(${text},1,5)='/goal' and substr(${text},6,1) in (' ',char(9),char(10),char(13))
      and trim(substr(${text},6),char(9,10,13,32))=${args.objective} else 0 end`,
      ),
    )
    .orderBy(desc(promptHistoryEntries.requestSequence))
    .limit(1)
    .get()?.input;
}

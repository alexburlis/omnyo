import { and, asc, eq, inArray } from "drizzle-orm";
import type { DbConnection, DbQueryConnection } from "../connection.js";
import { createThreadGroupId } from "../ids.js";
import type { DbNotifier } from "../notifier.js";
import { threadGroups, threads } from "../schema.js";
import { audienceForUser } from "./audience.js";
import { LOCAL_OWNER_USER_ID } from "./team.js";

export type ThreadGroupRow = typeof threadGroups.$inferSelect;

export interface ListThreadGroupsOptions {
  projectId?: string;
  ownerUserId?: string;
}

export interface CreateThreadGroupInput {
  name: string;
  ownerUserId?: string;
  threadIds: readonly string[];
}

export interface RenameThreadGroupInput {
  id: string;
  name: string;
  ownerUserId?: string;
}

export interface DeleteThreadGroupInput {
  id: string;
  ownerUserId?: string;
}

export interface ThreadGroupMutationResult {
  id: string;
  projectId: string;
  name: string;
  updatedThreadCount: number;
}

export type CreateThreadGroupResult =
  | { status: "created"; group: ThreadGroupRow; threadIds: string[] }
  | { status: "thread_not_found"; threadId: string }
  | { status: "project_mismatch" };

export function normalizeThreadGroupName(
  name: string | null | undefined,
): string | null {
  const normalized = (name ?? "").trim();

  return normalized.length > 0 ? normalized : null;
}

export function getThreadGroupById(
  db: DbQueryConnection,
  id: string,
  ownerUserId?: string,
): ThreadGroupRow | null {
  return (
    db
      .select()
      .from(threadGroups)
      .where(
        ownerUserId === undefined
          ? eq(threadGroups.id, id)
          : and(
              eq(threadGroups.id, id),
              eq(threadGroups.ownerUserId, ownerUserId),
            ),
      )
      .get() ?? null
  );
}

export function listThreadGroups(
  db: DbQueryConnection,
  options: ListThreadGroupsOptions = {},
): ThreadGroupRow[] {
  const filters = [
    options.projectId
      ? eq(threadGroups.projectId, options.projectId)
      : undefined,
    options.ownerUserId
      ? eq(threadGroups.ownerUserId, options.ownerUserId)
      : undefined,
  ].filter((value) => value !== undefined);

  const query = db.select().from(threadGroups);

  return (filters.length > 0 ? query.where(and(...filters)) : query)
    .orderBy(asc(threadGroups.createdAt), asc(threadGroups.id))
    .all();
}

function notifyGroupMembers(
  notifier: DbNotifier,
  projectId: string,
  threadIds: readonly string[],
  ownerUserId: string,
): void {
  const audience = audienceForUser(ownerUserId);

  for (const threadId of threadIds) {
    notifier.notifyThread(threadId, ["title-changed"], audience, { projectId });
  }

  notifier.notifyProject(projectId, ["threads-changed"], audience);
}

export function createThreadGroup(
  db: DbConnection,
  notifier: DbNotifier,
  input: CreateThreadGroupInput,
): CreateThreadGroupResult {
  const name = normalizeThreadGroupName(input.name);
  const ownerUserId = input.ownerUserId ?? LOCAL_OWNER_USER_ID;

  if (!name) {
    throw new Error("Thread group name cannot be empty");
  }

  const threadIds = [...new Set(input.threadIds)];

  if (threadIds.length === 0) {
    throw new Error("A thread group needs at least one thread");
  }

  return db.transaction(
    (tx) => {
      const members = tx
        .select({
          id: threads.id,
          projectId: threads.projectId,
          deletedAt: threads.deletedAt,
          ownerUserId: threads.ownerUserId,
        })
        .from(threads)
        .where(inArray(threads.id, threadIds))
        .all();

      const byId = new Map(members.map((member) => [member.id, member]));

      const missing = threadIds.find((threadId) => {
        const member = byId.get(threadId);

        return (
          member === undefined ||
          member.deletedAt !== null ||
          member.ownerUserId !== ownerUserId
        );
      });

      if (missing !== undefined) {
        return { status: "thread_not_found", threadId: missing };
      }

      const projectIds = new Set(members.map((member) => member.projectId));
      const [projectId] = projectIds;

      if (projectIds.size !== 1 || projectId === undefined) {
        return { status: "project_mismatch" };
      }

      const now = Date.now();

      const group = tx
        .insert(threadGroups)
        .values({
          id: createThreadGroupId(),
          ownerUserId,
          projectId,
          name,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();

      tx.update(threads)
        .set({ groupId: group.id, updatedAt: now })
        .where(inArray(threads.id, threadIds))
        .run();

      notifyGroupMembers(notifier, projectId, threadIds, ownerUserId);

      return { status: "created", group, threadIds };
    },
    { behavior: "immediate" },
  );
}

export function renameThreadGroup(
  db: DbConnection,
  notifier: DbNotifier,
  input: RenameThreadGroupInput,
): ThreadGroupMutationResult | null {
  const name = normalizeThreadGroupName(input.name);

  if (!name) {
    throw new Error("Thread group name cannot be empty");
  }

  return db.transaction(
    (tx) => {
      const group = getThreadGroupById(tx, input.id, input.ownerUserId);

      if (!group) {
        return null;
      }

      if (group.name !== name) {
        tx.update(threadGroups)
          .set({ name, updatedAt: Date.now() })
          .where(eq(threadGroups.id, group.id))
          .run();
        notifier.notifyProject(
          group.projectId,
          ["threads-changed"],
          audienceForUser(group.ownerUserId),
        );
      }

      return {
        id: group.id,
        projectId: group.projectId,
        name,
        updatedThreadCount: 0,
      };
    },
    { behavior: "immediate" },
  );
}

export function deleteThreadGroup(
  db: DbConnection,
  notifier: DbNotifier,
  input: DeleteThreadGroupInput,
): ThreadGroupMutationResult | null {
  return db.transaction(
    (tx) => {
      const group = getThreadGroupById(tx, input.id, input.ownerUserId);

      if (!group) {
        return null;
      }

      const memberIds = tx
        .select({ id: threads.id })
        .from(threads)
        .where(eq(threads.groupId, group.id))
        .all()
        .map((member) => member.id);

      if (memberIds.length > 0) {
        tx.update(threads)
          .set({ groupId: null, updatedAt: Date.now() })
          .where(eq(threads.groupId, group.id))
          .run();
      }

      tx.delete(threadGroups).where(eq(threadGroups.id, group.id)).run();
      notifyGroupMembers(
        notifier,
        group.projectId,
        memberIds,
        group.ownerUserId,
      );

      return {
        id: group.id,
        projectId: group.projectId,
        name: group.name,
        updatedThreadCount: memberIds.length,
      };
    },
    { behavior: "immediate" },
  );
}

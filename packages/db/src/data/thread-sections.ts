import { and, asc, eq } from "drizzle-orm";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import type {
  DbConnection,
  DbQueryConnection,
  DbTransaction,
} from "../connection.js";
import { createThreadSectionId } from "../ids.js";
import type { DbNotifier } from "../notifier.js";
import { threadSections, threads } from "../schema.js";
import { audienceForProject, audienceForUser } from "./audience.js";
import { LOCAL_OWNER_USER_ID } from "./team.js";

type ThreadSectionWriteConnection = DbConnection | DbTransaction;

export type ThreadSectionRow = typeof threadSections.$inferSelect;

export interface CreateThreadSectionInput {
  name: string;
  ownerUserId?: string;
}

export interface RenameThreadSectionInput {
  id: string;
  name: string;
  ownerUserId?: string;
}

export interface DeleteThreadSectionInput {
  id: string;
  ownerUserId?: string;
}

export interface ThreadSectionMutationResult {
  id: string;
  name: string;
  updatedThreadCount: number;
}

export type CreateThreadSectionResult =
  | { status: "created"; section: ThreadSectionRow }
  | { status: "duplicate"; section: ThreadSectionRow };

export type RenameThreadSectionResult =
  | { status: "renamed"; result: ThreadSectionMutationResult }
  | { status: "duplicate"; section: ThreadSectionRow }
  | { status: "not_found" };

export function normalizeThreadSectionName(
  name: string | null | undefined,
): string | null {
  const normalized = (name ?? "").trim();

  return normalized.length > 0 ? normalized : null;
}

function notifyThreadSectionListChanged(
  notifier: DbNotifier,
  ownerUserId: string,
): void {
  notifier.notifyProject(
    PERSONAL_PROJECT_ID,
    ["threads-changed"],
    audienceForUser(ownerUserId),
  );
}

function notifyThreadSectionMutationProjects(
  db: DbQueryConnection,
  notifier: DbNotifier,
  projectIds: ReadonlySet<string>,
  ownerUserId: string,
): void {
  notifyThreadSectionListChanged(notifier, ownerUserId);

  for (const projectId of projectIds) {
    notifier.notifyProject(
      projectId,
      ["threads-changed"],
      audienceForProject(db, projectId, ownerUserId),
    );
  }
}

export function getThreadSectionById(
  db: DbQueryConnection,
  id: string,
  ownerUserId?: string,
): ThreadSectionRow | null {
  return (
    db
      .select()
      .from(threadSections)
      .where(
        ownerUserId === undefined
          ? eq(threadSections.id, id)
          : and(
              eq(threadSections.id, id),
              eq(threadSections.ownerUserId, ownerUserId),
            ),
      )
      .get() ?? null
  );
}

function getThreadSectionByName(
  db: DbQueryConnection,
  name: string,
  ownerUserId: string,
): ThreadSectionRow | null {
  const normalized = normalizeThreadSectionName(name);

  if (!normalized) {
    return null;
  }

  return (
    db
      .select()
      .from(threadSections)
      .where(
        and(
          eq(threadSections.ownerUserId, ownerUserId),
          eq(threadSections.name, normalized),
        ),
      )
      .get() ?? null
  );
}

export function listThreadSections(
  db: DbQueryConnection,
  ownerUserId: string = LOCAL_OWNER_USER_ID,
): ThreadSectionRow[] {
  return db
    .select()
    .from(threadSections)
    .where(eq(threadSections.ownerUserId, ownerUserId))
    .orderBy(asc(threadSections.name), asc(threadSections.id))
    .all();
}

export function createThreadSection(
  db: ThreadSectionWriteConnection,
  notifier: DbNotifier,
  input: CreateThreadSectionInput,
): CreateThreadSectionResult {
  const name = normalizeThreadSectionName(input.name);
  const ownerUserId = input.ownerUserId ?? LOCAL_OWNER_USER_ID;

  if (!name) {
    throw new Error("Thread section name cannot be empty");
  }

  const existing = getThreadSectionByName(db, name, ownerUserId);

  if (existing) {
    return { status: "duplicate", section: existing };
  }

  const now = Date.now();

  const section = db
    .insert(threadSections)
    .values({
      id: createThreadSectionId(),
      ownerUserId,
      name,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();

  notifyThreadSectionListChanged(notifier, ownerUserId);

  return { status: "created", section };
}

export function renameThreadSection(
  db: DbConnection,
  notifier: DbNotifier,
  input: RenameThreadSectionInput,
): RenameThreadSectionResult {
  const name = normalizeThreadSectionName(input.name);

  if (!name) {
    return { status: "not_found" };
  }

  return db.transaction(
    (tx) => {
      const existing = getThreadSectionById(tx, input.id, input.ownerUserId);

      if (!existing) {
        return { status: "not_found" };
      }

      if (existing.name === name) {
        return {
          status: "renamed",
          result: {
            id: existing.id,
            name: existing.name,
            updatedThreadCount: 0,
          },
        };
      }

      const duplicate = getThreadSectionByName(tx, name, existing.ownerUserId);

      if (duplicate && duplicate.id !== input.id) {
        return { status: "duplicate", section: duplicate };
      }

      tx.update(threadSections)
        .set({ name, updatedAt: Date.now() })
        .where(eq(threadSections.id, input.id))
        .run();
      notifyThreadSectionListChanged(notifier, existing.ownerUserId);

      return {
        status: "renamed",
        result: {
          id: input.id,
          name,
          updatedThreadCount: 0,
        },
      };
    },
    { behavior: "immediate" },
  );
}

export function deleteThreadSection(
  db: DbConnection,
  notifier: DbNotifier,
  input: DeleteThreadSectionInput,
): ThreadSectionMutationResult | null {
  return db.transaction(
    (tx) => {
      const section = getThreadSectionById(tx, input.id, input.ownerUserId);

      if (!section) {
        return null;
      }

      const matchingThreads = tx
        .select({
          id: threads.id,
          projectId: threads.projectId,
          ownerUserId: threads.ownerUserId,
        })
        .from(threads)
        .where(
          and(
            eq(threads.sectionId, input.id),
            eq(threads.ownerUserId, section.ownerUserId),
          ),
        )
        .all();

      const now = Date.now();
      const affectedProjects = new Set<string>();
      tx.update(threads)
        .set({ sectionId: null, updatedAt: now })
        .where(
          and(
            eq(threads.sectionId, input.id),
            eq(threads.ownerUserId, section.ownerUserId),
          ),
        )
        .run();

      const audience = audienceForUser(section.ownerUserId);

      for (const thread of matchingThreads) {
        affectedProjects.add(thread.projectId);
        notifier.notifyThread(thread.id, ["title-changed"], audience, {
          projectId: thread.projectId,
        });
      }

      tx.delete(threadSections).where(eq(threadSections.id, input.id)).run();
      notifyThreadSectionMutationProjects(
        tx,
        notifier,
        affectedProjects,
        section.ownerUserId,
      );

      return {
        id: section.id,
        name: section.name,
        updatedThreadCount: matchingThreads.length,
      };
    },
    { behavior: "immediate" },
  );
}

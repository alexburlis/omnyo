import { prepareCachedQuery } from "../connection.js";
import { hostPathEquals } from "./host-path-sql.js";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  or,
  placeholder,
  sql,
} from "drizzle-orm";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import type {
  DbConnection,
  DbQueryConnection,
  DbTransaction,
} from "../connection.js";
import type { DbNotifier } from "../notifier.js";
import { projects, projectSources } from "../schema.js";
import { createProjectId, createProjectSourceId } from "../ids.js";
import { audienceForProject, audienceForUser } from "./audience.js";
import { LOCAL_OWNER_USER_ID } from "./team.js";
import { toProjectSource } from "./project-sources.js";
import { createOrderKeyAfter, createOrderKeyBetween } from "./order-keys.js";

export interface CreateProjectLocalPathSourceInput {
  type: "local_path";
  hostId: string;
  path: string;
}

export type CreateProjectSourceInput = CreateProjectLocalPathSourceInput;

export interface CreateProjectInput {
  name: string;
  ownerUserId?: string;
  source: CreateProjectSourceInput;
}

export type ProjectRow = typeof projects.$inferSelect;

export interface ReorderProjectArgs {
  db: DbConnection;
  nextProjectId: string | null;
  notifier: DbNotifier;
  ownerUserId?: string;
  previousProjectId: string | null;
  projectId: string;
}

interface ResolveProjectNeighborArgs {
  movedProjectId: string;
  neighborProjectId: string | null;
}

export interface ReorderProjectSuccess {
  kind: "reordered";
  projects: ProjectRow[];
}

export interface ReorderProjectUnchanged {
  kind: "unchanged";
  projects: ProjectRow[];
}

export interface ReorderProjectNotFound {
  kind: "not_found";
}

export interface ReorderProjectStaleNeighbor {
  kind: "stale_neighbor";
}

export interface ReorderProjectInvalidNeighborOrder {
  kind: "invalid_neighbor_order";
}

export type ReorderProjectResult =
  | ReorderProjectSuccess
  | ReorderProjectUnchanged
  | ReorderProjectNotFound
  | ReorderProjectStaleNeighbor
  | ReorderProjectInvalidNeighborOrder;

function publicProjectFilter(
  ownerUserId?: string,
  sharedProjectIds: readonly string[] = [],
) {
  return and(
    eq(projects.kind, "standard"),
    isNull(projects.deletedAt),
    ownerUserId === undefined
      ? undefined
      : or(
          eq(projects.ownerUserId, ownerUserId),
          sharedProjectIds.length > 0
            ? inArray(projects.id, sharedProjectIds)
            : undefined,
        ),
  );
}

export function listPublicProjects(
  db: DbQueryConnection,
  options?: { ownerUserId?: string; sharedProjectIds?: readonly string[] },
): ProjectRow[] {
  return db
    .select()
    .from(projects)
    .where(publicProjectFilter(options?.ownerUserId, options?.sharedProjectIds))
    .orderBy(asc(projects.sortKey), asc(projects.id))
    .all();
}

export function listActiveProjects(
  db: DbQueryConnection,
  options?: { ownerUserId?: string; sharedProjectIds?: readonly string[] },
): ProjectRow[] {
  return db
    .select()
    .from(projects)
    .where(
      and(
        isNull(projects.deletedAt),
        options?.ownerUserId === undefined
          ? undefined
          : or(
              eq(projects.id, PERSONAL_PROJECT_ID),
              eq(projects.ownerUserId, options.ownerUserId),
              options.sharedProjectIds?.length
                ? inArray(projects.id, options.sharedProjectIds)
                : undefined,
            ),
      ),
    )
    .orderBy(asc(projects.sortKey), asc(projects.id))
    .all();
}

function getLastActiveProject(db: DbQueryConnection): ProjectRow | null {
  return (
    db
      .select()
      .from(projects)
      .where(isNull(projects.deletedAt))
      .orderBy(desc(projects.sortKey), desc(projects.id))
      .limit(1)
      .get() ?? null
  );
}

function getActiveProjectForReorder(
  db: DbQueryConnection,
  id: string,
): ProjectRow | null {
  return (
    db
      .select()
      .from(projects)
      .where(and(eq(projects.id, id), isNull(projects.deletedAt)))
      .get() ?? null
  );
}

function getPublicProjectWithLocalPathSource(
  db: DbQueryConnection,
  source: CreateProjectLocalPathSourceInput,
  ownerUserId?: string,
) {
  return (
    db
      .select({ project: projects, source: projectSources })
      .from(projects)
      .innerJoin(projectSources, eq(projectSources.projectId, projects.id))
      .where(
        and(
          publicProjectFilter(ownerUserId),
          eq(projectSources.type, source.type),
          eq(projectSources.hostId, source.hostId),
          hostPathEquals(projectSources.path, source.path),
        ),
      )
      .orderBy(asc(projects.sortKey), asc(projects.id))
      .limit(1)
      .get() ?? null
  );
}

export function getPublicProjectByLocalPathSource(
  db: DbQueryConnection,
  source: CreateProjectLocalPathSourceInput,
  ownerUserId?: string,
): ProjectRow | null {
  return (
    getPublicProjectWithLocalPathSource(db, source, ownerUserId)?.project ??
    null
  );
}

function insertProject(tx: DbTransaction, input: CreateProjectInput) {
  const now = Date.now();
  const projectId = createProjectId();
  const sourceId = createProjectSourceId();
  const lastProject = getLastActiveProject(tx);
  const ownerUserId = input.ownerUserId ?? LOCAL_OWNER_USER_ID;

  const sortKey = lastProject
    ? createOrderKeyAfter({ previousKey: lastProject.sortKey })
    : createOrderKeyBetween({ previousKey: null, nextKey: null });

  const project = tx
    .insert(projects)
    .values({
      id: projectId,
      name: input.name,
      sortKey,
      ownerUserId,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();

  const source = tx
    .insert(projectSources)
    .values({
      id: sourceId,
      projectId,
      type: input.source.type,
      hostId: input.source.hostId,
      path: input.source.path,
      isDefault: true,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();

  return { project, source };
}

function notifyProjectCreated(
  db: DbConnection,
  notifier: DbNotifier,
  project: ProjectRow,
): void {
  const audience = audienceForProject(db, project.id, project.ownerUserId);
  notifier.notifyProject(project.id, ["project-created"], audience);
  notifier.notifyProject(project.id, ["project-sources-changed"], audience);
}

function resolveProjectNeighbor(
  db: DbQueryConnection,
  args: ResolveProjectNeighborArgs,
): ProjectRow | null | false {
  if (args.neighborProjectId === null) {
    return null;
  }

  if (args.neighborProjectId === args.movedProjectId) {
    return false;
  }

  return getActiveProjectForReorder(db, args.neighborProjectId) ?? false;
}

export function createProject(
  db: DbConnection,
  notifier: DbNotifier,
  input: CreateProjectInput,
) {
  const { project, source } = db.transaction((tx) => insertProject(tx, input));
  notifyProjectCreated(db, notifier, project);

  return { project, source: toProjectSource(source) };
}

export function findOrCreateProjectByLocalPathSource(
  db: DbConnection,
  notifier: DbNotifier,
  input: CreateProjectInput,
) {
  const { created, project, source } = db.transaction(
    (tx) => {
      const existing = getPublicProjectWithLocalPathSource(
        tx,
        input.source,
        input.ownerUserId,
      );

      if (existing) {
        return { created: false, ...existing };
      }

      return { created: true, ...insertProject(tx, input) };
    },
    { behavior: "immediate" },
  );

  if (created) {
    notifyProjectCreated(db, notifier, project);
  }

  return { project, source: toProjectSource(source) };
}

const prepareGetProject = (db: DbQueryConnection) =>
  db
    .select()
    .from(projects)
    .where(eq(projects.id, placeholder("id")))
    .prepare();

export function getProject(db: DbQueryConnection, id: string) {
  return prepareCachedQuery(db, prepareGetProject).get({ id }) ?? null;
}

export function getPersonalProject(db: DbConnection) {
  return (
    db
      .select()
      .from(projects)
      .where(
        and(
          eq(projects.id, PERSONAL_PROJECT_ID),
          eq(projects.kind, "personal"),
        ),
      )
      .get() ?? null
  );
}

export function ensurePersonalProject(db: DbConnection) {
  const now = Date.now();
  const lastProject = getLastActiveProject(db);
  db.insert(projects)
    .values({
      id: PERSONAL_PROJECT_ID,
      kind: "personal",
      name: "Personal",
      sortKey: lastProject
        ? createOrderKeyAfter({ previousKey: lastProject.sortKey })
        : createOrderKeyBetween({ previousKey: null, nextKey: null }),
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .run();

  const project = getPersonalProject(db);

  if (!project) {
    throw new Error("Personal project row was not created");
  }

  return project;
}

export interface UpdateProjectInput {
  name?: string;
  customIcon?: string | null;
}

export function setProjectGitRemoteUrlIfMissing(
  db: DbQueryConnection,
  notifier: DbNotifier,
  id: string,
  gitRemoteUrl: string,
) {
  const updated = db
    .update(projects)
    .set({ gitRemoteUrl, updatedAt: Date.now() })
    .where(and(eq(projects.id, id), isNull(projects.gitRemoteUrl)))
    .returning()
    .get();

  if (updated) {
    notifier.notifyProject(
      id,
      ["project-updated"],
      audienceForProject(db, updated.id, updated.ownerUserId),
    );
  }

  return updated ?? null;
}

export function setProjectGitRemoteUrl(
  db: DbConnection,
  notifier: DbNotifier,
  id: string,
  gitRemoteUrl: string,
) {
  const updated = db
    .update(projects)
    .set({ gitRemoteUrl, updatedAt: Date.now() })
    .where(
      and(
        eq(projects.id, id),
        sql`${projects.gitRemoteUrl} is not ${gitRemoteUrl}`,
      ),
    )
    .returning()
    .get();

  if (updated) {
    notifier.notifyProject(
      id,
      ["project-updated"],
      audienceForProject(db, updated.id, updated.ownerUserId),
    );
  }

  return updated ?? null;
}

export function listDefaultLocalProjectSourcesOnHost(
  db: DbConnection,
  hostId: string,
) {
  return db
    .select({
      projectId: projects.id,
      path: projectSources.path,
      gitRemoteUrl: projects.gitRemoteUrl,
    })
    .from(projectSources)
    .innerJoin(projects, eq(projects.id, projectSources.projectId))
    .where(
      and(
        eq(projectSources.hostId, hostId),
        eq(projectSources.type, "local_path"),
        eq(projectSources.isDefault, true),
        eq(projects.kind, "standard"),
        isNull(projects.deletedAt),
      ),
    )
    .all()
    .flatMap((row) =>
      row.path === null
        ? []
        : [
            {
              projectId: row.projectId,
              path: row.path,
              gitRemoteUrl: row.gitRemoteUrl,
            },
          ],
    );
}

export interface MarkProjectDeletedArgs {
  deletedAt?: number;
  projectId: string;
}

export function updateProject(
  db: DbConnection,
  notifier: DbNotifier,
  id: string,
  input: UpdateProjectInput,
) {
  const now = Date.now();

  const updated = db
    .update(projects)
    .set({ ...input, updatedAt: now })
    .where(eq(projects.id, id))
    .returning()
    .get();

  if (updated) {
    notifier.notifyProject(
      id,
      ["project-updated"],
      audienceForProject(db, updated.id, updated.ownerUserId),
    );
  }

  return updated ?? null;
}

export function markProjectDeleted(
  db: DbConnection | DbTransaction,
  notifier: DbNotifier,
  args: MarkProjectDeletedArgs,
) {
  const deletedAt = args.deletedAt ?? Date.now();

  const updated =
    db
      .update(projects)
      .set({
        deletedAt,
        updatedAt: deletedAt,
      })
      .where(and(eq(projects.id, args.projectId), isNull(projects.deletedAt)))
      .returning()
      .get() ?? null;

  if (updated) {
    notifier.notifyProject(
      args.projectId,
      ["project-updated"],
      audienceForProject(db, updated.id, updated.ownerUserId),
    );
  }

  return updated;
}

export function reorderProject({
  db,
  nextProjectId,
  notifier,
  ownerUserId,
  previousProjectId,
  projectId,
}: ReorderProjectArgs): ReorderProjectResult {
  let reorderedOwnerUserId: string | undefined;

  const result = db.transaction(
    (tx): ReorderProjectResult => {
      const movedProject = getActiveProjectForReorder(tx, projectId);

      if (!movedProject) {
        return { kind: "not_found" };
      }

      reorderedOwnerUserId = movedProject.ownerUserId;

      const previousProject = resolveProjectNeighbor(tx, {
        movedProjectId: projectId,
        neighborProjectId: previousProjectId,
      });

      const nextProject = resolveProjectNeighbor(tx, {
        movedProjectId: projectId,
        neighborProjectId: nextProjectId,
      });

      if (previousProject === false || nextProject === false) {
        return { kind: "stale_neighbor" };
      }

      if (
        previousProject !== null &&
        nextProject !== null &&
        previousProject.sortKey >= nextProject.sortKey
      ) {
        return { kind: "invalid_neighbor_order" };
      }

      const currentProjects = listActiveProjects(
        tx,
        ownerUserId === undefined ? undefined : { ownerUserId },
      );

      const currentIndex = currentProjects.findIndex(
        (project) => project.id === projectId,
      );

      const currentPreviousProjectId =
        currentProjects[currentIndex - 1]?.id ?? null;

      const currentNextProjectId =
        currentProjects[currentIndex + 1]?.id ?? null;

      if (
        currentPreviousProjectId === previousProjectId &&
        currentNextProjectId === nextProjectId
      ) {
        return {
          kind: "unchanged",
          projects: currentProjects,
        };
      }

      const sortKey = createOrderKeyBetween({
        previousKey: previousProject?.sortKey ?? null,
        nextKey: nextProject?.sortKey ?? null,
      });

      const updated = tx
        .update(projects)
        .set({ sortKey, updatedAt: Date.now() })
        .where(eq(projects.id, projectId))
        .returning({ id: projects.id })
        .get();

      if (!updated) {
        return { kind: "stale_neighbor" };
      }

      return {
        kind: "reordered",
        projects: listActiveProjects(
          tx,
          ownerUserId === undefined ? undefined : { ownerUserId },
        ),
      };
    },
    { behavior: "immediate" },
  );

  if (result.kind === "reordered") {
    notifier.notifyProject(
      projectId,
      ["project-order-changed"],
      audienceForProject(db, projectId, reorderedOwnerUserId),
    );
  }

  return result;
}

export function deleteProject(
  db: DbConnection,
  notifier: DbNotifier,
  id: string,
) {
  const existing = db.select().from(projects).where(eq(projects.id, id)).get();

  if (!existing) return false;
  db.delete(projects).where(eq(projects.id, id)).run();
  notifier.notifyProject(
    id,
    ["project-deleted"],
    audienceForUser(existing.ownerUserId),
  );

  return true;
}

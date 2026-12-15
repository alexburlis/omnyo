import { isPrivateBotThread } from "./bot-thread-access.js";
import { eq, placeholder } from "drizzle-orm";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import { prepareCachedQuery, type DbQueryConnection } from "../connection.js";
import type { NotificationAudience } from "../notifier.js";
import { environments, hosts, projects, threads } from "../schema.js";
import { LOCAL_OWNER_USER_ID } from "./team.js";

export const OWNER_AUDIENCE: NotificationAudience = { kind: "owner" };

export const ALL_USERS_AUDIENCE: NotificationAudience = { kind: "all" };

const prepareHostAudience = (db: DbQueryConnection) =>
  db
    .select({ ownerUserId: hosts.ownerUserId })
    .from(hosts)
    .where(eq(hosts.id, placeholder("id")))
    .prepare();

const prepareEnvironmentAudience = (db: DbQueryConnection) =>
  db
    .select({ ownerUserId: hosts.ownerUserId })
    .from(environments)
    .innerJoin(hosts, eq(hosts.id, environments.hostId))
    .where(eq(environments.id, placeholder("id")))
    .prepare();

const prepareThreadAudience = (db: DbQueryConnection) =>
  db
    .select({ ownerUserId: threads.ownerUserId })
    .from(threads)
    .where(eq(threads.id, placeholder("id")))
    .prepare();

const prepareProjectAudience = (db: DbQueryConnection) =>
  db
    .select({ ownerUserId: projects.ownerUserId })
    .from(projects)
    .where(eq(projects.id, placeholder("id")))
    .prepare();

export function audienceForUser(
  userId: string | null | undefined,
): NotificationAudience {
  if (!userId || userId === LOCAL_OWNER_USER_ID) {
    return OWNER_AUDIENCE;
  }

  return { kind: "user", userId };
}

export function audienceForHost(
  db: DbQueryConnection,
  hostId: string,
): NotificationAudience {
  const row = prepareCachedQuery(db, prepareHostAudience).get({ id: hostId });

  return row
    ? { kind: "resource", resourceKind: "host", resourceId: hostId }
    : OWNER_AUDIENCE;
}

export function audienceForEnvironment(
  db: DbQueryConnection,
  environmentId: string,
): NotificationAudience {
  const row = prepareCachedQuery(db, prepareEnvironmentAudience).get({
    id: environmentId,
  });

  return row
    ? {
        kind: "resource",
        resourceKind: "environment",
        resourceId: environmentId,
      }
    : OWNER_AUDIENCE;
}

export function audienceForThread(
  db: DbQueryConnection,
  threadId: string,
): NotificationAudience {
  const row = prepareCachedQuery(db, prepareThreadAudience).get({
    id: threadId,
  });

  if (row && isPrivateBotThread(db, threadId))
    return { kind: "users", userIds: [] };

  return row
    ? { kind: "resource", resourceKind: "thread", resourceId: threadId }
    : OWNER_AUDIENCE;
}

export function audienceForProject(
  db: DbQueryConnection,
  projectId: string,
  fallbackUserId?: string,
): NotificationAudience {
  if (projectId === PERSONAL_PROJECT_ID) {
    return audienceForUser(fallbackUserId);
  }

  const row = prepareCachedQuery(db, prepareProjectAudience).get({
    id: projectId,
  });

  return row
    ? { kind: "resource", resourceKind: "project", resourceId: projectId }
    : audienceForUser(fallbackUserId);
}

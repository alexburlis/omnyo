import { eq } from "drizzle-orm";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import type { DbQueryConnection } from "../connection.js";
import type { NotificationAudience } from "../notifier.js";
import { environments, hosts, projects, threads } from "../schema.js";
import { LOCAL_OWNER_USER_ID } from "./team.js";

export const OWNER_AUDIENCE: NotificationAudience = { kind: "owner" };

export const ALL_USERS_AUDIENCE: NotificationAudience = { kind: "all" };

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
  const row = db
    .select({ ownerUserId: hosts.ownerUserId })
    .from(hosts)
    .where(eq(hosts.id, hostId))
    .get();

  return audienceForUser(row?.ownerUserId);
}

export function audienceForEnvironment(
  db: DbQueryConnection,
  environmentId: string,
): NotificationAudience {
  const row = db
    .select({ ownerUserId: hosts.ownerUserId })
    .from(environments)
    .innerJoin(hosts, eq(hosts.id, environments.hostId))
    .where(eq(environments.id, environmentId))
    .get();

  return audienceForUser(row?.ownerUserId);
}

export function audienceForThread(
  db: DbQueryConnection,
  threadId: string,
): NotificationAudience {
  const row = db
    .select({ ownerUserId: threads.ownerUserId })
    .from(threads)
    .where(eq(threads.id, threadId))
    .get();

  return audienceForUser(row?.ownerUserId);
}

export function audienceForProject(
  db: DbQueryConnection,
  projectId: string,
  fallbackUserId?: string,
): NotificationAudience {
  if (projectId === PERSONAL_PROJECT_ID) {
    return audienceForUser(fallbackUserId);
  }

  const row = db
    .select({ ownerUserId: projects.ownerUserId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .get();

  return audienceForUser(row?.ownerUserId ?? fallbackUserId);
}

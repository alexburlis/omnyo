import {
  environmentRepoMembers as rows,
  environments,
  getEnvironment,
  type DbQueryConnection,
  type EnvironmentRow,
} from "@omnyo/db";
import { and, eq, ne } from "drizzle-orm";
import { ApiError } from "../../errors.js";

function reject(reason: string): never {
  throw new ApiError(409, "invalid_request", reason);
}

export function readyCheckout(
  row: typeof rows.$inferSelect,
  target: EnvironmentRow | null | undefined,
) {
  return (
    row.state === "ready" &&
    !!row.receipt &&
    !!target &&
    target.id === row.checkoutId &&
    target.path === row.path &&
    target.projectId === row.projectId &&
    target.hostId === row.hostId &&
    target.status === "ready" &&
    target.teardownStatus === null
  );
}

function activeRepositoryGroup(db: DbQueryConnection, environmentId: string) {
  return db
    .select({ id: rows.id })
    .from(rows)
    .where(
      and(eq(rows.environmentId, environmentId), ne(rows.state, "retired")),
    )
    .get();
}

export function assertRepositoryWorkspace(
  db: DbQueryConnection,
  environmentId: string,
) {
  if (activeRepositoryGroup(db, environmentId))
    reject("Select an individual repository before using this workspace.");
}

export function assertMemberPlacement(
  db: DbQueryConnection,
  env: EnvironmentRow,
  purpose: "workspace" | "task" | "repository-management" = "workspace",
) {
  const member = db
    .select()
    .from(rows)
    .where(eq(rows.checkoutId, env.id))
    .get();

  if (!member) {
    if (purpose !== "repository-management")
      assertRepositoryWorkspace(db, env.id);

    return;
  }

  const group = getEnvironment(db, member.environmentId);

  if (
    !readyCheckout(member, env) ||
    !group ||
    group.hostId !== env.hostId ||
    group.projectId !== env.projectId ||
    group.status !== "ready" ||
    group.teardownStatus !== null
  )
    reject("This repository needs reconciliation before use.");

  if (purpose !== "task") return;

  const siblings = db
    .select({ record: rows, target: environments })
    .from(rows)
    .leftJoin(environments, eq(rows.checkoutId, environments.id))
    .where(
      and(
        eq(rows.environmentId, member.environmentId),
        ne(rows.state, "retired"),
      ),
    )
    .all();

  if (
    siblings.length < 2 ||
    siblings.some(
      ({ record, target }) =>
        record.projectId !== group.projectId ||
        record.hostId !== group.hostId ||
        !readyCheckout(record, target),
    )
  )
    reject("Only inspection is available until all repositories are ready.");

  return member;
}

export function assertNotCoordinated(db: DbQueryConnection, id: string) {
  const member = db
    .select({ id: rows.id })
    .from(rows)
    .where(and(eq(rows.checkoutId, id), ne(rows.state, "retired")))
    .get();

  if (member || activeRepositoryGroup(db, id))
    reject("Review individual repositories before removing this environment.");
}

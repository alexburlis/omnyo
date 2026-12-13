import {
  getTeamMember,
  listResourceGrants,
  LOCAL_OWNER_USER_ID,
  type DbConnection,
  type DbTransaction,
  type ResourceGrantRow,
} from "@omnyo/db";

export function activeGrants(
  { db }: { db: DbConnection | DbTransaction },
  resource: { kind: string; id: string },
): ResourceGrantRow[] {
  return listResourceGrants(db, {
    resourceKind: resource.kind,
    resourceId: resource.id,
  }).filter(
    (grant) =>
      grant.subjectType === "workspace" ||
      (getTeamMember(db, grant.subjectId)?.membershipGeneration ??
        (grant.subjectId === LOCAL_OWNER_USER_ID ? 0 : null)) ===
        grant.membershipGeneration,
  );
}

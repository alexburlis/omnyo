import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { DbConnection, DbTransaction } from "../connection.js";
import { resourceGrants } from "../schema.js";

type GrantConnection = DbConnection | DbTransaction;

export type ResourceGrantRow = typeof resourceGrants.$inferSelect;

export type CreateResourceGrantInput = Omit<
  ResourceGrantRow,
  "id" | "createdAt" | "revokedAt"
> & {
  id?: string;
  createdAt?: number;
};

function validateGeneration(generation: number): void {
  if (!Number.isSafeInteger(generation) || generation < 0) {
    throw new Error("Membership generation must be a nonnegative safe integer");
  }
}

export function createResourceGrant(
  db: GrantConnection,
  input: CreateResourceGrantInput,
): ResourceGrantRow {
  validateGeneration(input.membershipGeneration);

  if (input.subjectType === "workspace" && input.membershipGeneration !== 0) {
    throw new Error("Workspace grants use membership generation zero");
  }

  return db
    .insert(resourceGrants)
    .values({
      ...input,
      id: input.id ?? `grant_${randomUUID()}`,
      createdAt: input.createdAt ?? Date.now(),
      revokedAt: null,
    })
    .returning()
    .get();
}

export function listActiveResourceGrants(
  db: GrantConnection,
  input: {
    resourceKind: string;
    resourceId: string;
    membershipGeneration: number;
    subjectType?: ResourceGrantRow["subjectType"];
    subjectId?: string;
  },
): ResourceGrantRow[] {
  validateGeneration(input.membershipGeneration);

  return db
    .select()
    .from(resourceGrants)
    .where(
      and(
        eq(resourceGrants.resourceKind, input.resourceKind),
        eq(resourceGrants.resourceId, input.resourceId),
        eq(resourceGrants.membershipGeneration, input.membershipGeneration),
        isNull(resourceGrants.revokedAt),
        input.subjectType === undefined
          ? undefined
          : eq(resourceGrants.subjectType, input.subjectType),
        input.subjectId === undefined
          ? undefined
          : eq(resourceGrants.subjectId, input.subjectId),
      ),
    )
    .orderBy(asc(resourceGrants.createdAt), asc(resourceGrants.id))
    .all();
}

function activeGrant(id: string, membershipGeneration: number) {
  validateGeneration(membershipGeneration);

  return and(
    eq(resourceGrants.id, id),
    eq(resourceGrants.membershipGeneration, membershipGeneration),
    isNull(resourceGrants.revokedAt),
  );
}

export function getResourceGrant(
  db: GrantConnection,
  id: string,
): ResourceGrantRow | undefined {
  return db
    .select()
    .from(resourceGrants)
    .where(eq(resourceGrants.id, id))
    .get();
}

export function updateResourceGrantPermission(
  db: GrantConnection,
  input: Pick<ResourceGrantRow, "id" | "membershipGeneration" | "permission">,
): ResourceGrantRow | undefined {
  return db
    .update(resourceGrants)
    .set({ permission: input.permission })
    .where(activeGrant(input.id, input.membershipGeneration))
    .returning()
    .get();
}

export function revokeResourceGrant(
  db: GrantConnection,
  input: {
    id: string;
    membershipGeneration: number;
    revokedAt?: number;
  },
): boolean {
  return (
    db
      .update(resourceGrants)
      .set({ revokedAt: input.revokedAt ?? Date.now() })
      .where(activeGrant(input.id, input.membershipGeneration))
      .run().changes > 0
  );
}

export function revokeResourceGrantsForSubject(
  db: GrantConnection,
  input: {
    subjectType: ResourceGrantRow["subjectType"];
    subjectId: string;
    membershipGeneration: number;
    revokedAt?: number;
  },
): number {
  validateGeneration(input.membershipGeneration);

  return db
    .update(resourceGrants)
    .set({ revokedAt: input.revokedAt ?? Date.now() })
    .where(
      and(
        eq(resourceGrants.subjectType, input.subjectType),
        eq(resourceGrants.subjectId, input.subjectId),
        eq(resourceGrants.membershipGeneration, input.membershipGeneration),
        isNull(resourceGrants.revokedAt),
      ),
    )
    .run().changes;
}

export function listResourceGrantsForSubject(
  db: GrantConnection,
  input: {
    subjectType: ResourceGrantRow["subjectType"];
    subjectId: string;
    membershipGeneration: number;
    resourceKind?: string;
  },
): ResourceGrantRow[] {
  validateGeneration(input.membershipGeneration);

  return db
    .select()
    .from(resourceGrants)
    .where(
      and(
        eq(resourceGrants.subjectType, input.subjectType),
        eq(resourceGrants.subjectId, input.subjectId),
        eq(resourceGrants.membershipGeneration, input.membershipGeneration),
        isNull(resourceGrants.revokedAt),
        input.resourceKind === undefined
          ? undefined
          : eq(resourceGrants.resourceKind, input.resourceKind),
      ),
    )
    .orderBy(asc(resourceGrants.createdAt), asc(resourceGrants.id))
    .all();
}

export function listResourceGrants(
  db: GrantConnection,
  input: { resourceKind: string; resourceId: string; includeRevoked?: boolean },
): ResourceGrantRow[] {
  return db
    .select()
    .from(resourceGrants)
    .where(
      and(
        eq(resourceGrants.resourceKind, input.resourceKind),
        eq(resourceGrants.resourceId, input.resourceId),
        input.includeRevoked ? undefined : isNull(resourceGrants.revokedAt),
      ),
    )
    .orderBy(asc(resourceGrants.createdAt), asc(resourceGrants.id))
    .all();
}

import { randomUUID } from "node:crypto";
import { and, desc, eq, lt } from "drizzle-orm";
import type { DbConnection, DbTransaction } from "../connection.js";
import { auditEvents } from "../schema.js";

type AuditConnection = DbConnection | DbTransaction;

export type AuditEventRow = typeof auditEvents.$inferSelect;

export type AppendAuditEventInput = Omit<
  AuditEventRow,
  "id" | "createdAt" | "detailJson"
> & {
  id?: string;
  createdAt?: number;
  detailJson?: string;
};

export function appendAuditEvent(
  db: AuditConnection,
  input: AppendAuditEventInput,
): AuditEventRow {
  return db
    .insert(auditEvents)
    .values({
      ...input,
      id: input.id ?? `audit_${randomUUID()}`,
      createdAt: input.createdAt ?? Date.now(),
      detailJson: input.detailJson ?? "{}",
    })
    .returning()
    .get();
}

export function listAuditEvents(
  db: AuditConnection,
  input: {
    actorUserId?: string;
    resourceKind?: string;
    resourceId?: string;
    beforeCreatedAt?: number;
    limit?: number;
  } = {},
): AuditEventRow[] {
  const limit = input.limit ?? 100;

  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new Error("Audit event limit must be an integer between 1 and 1000");
  }

  return db
    .select()
    .from(auditEvents)
    .where(
      and(
        input.actorUserId === undefined
          ? undefined
          : eq(auditEvents.actorUserId, input.actorUserId),
        input.resourceKind === undefined
          ? undefined
          : eq(auditEvents.resourceKind, input.resourceKind),
        input.resourceId === undefined
          ? undefined
          : eq(auditEvents.resourceId, input.resourceId),
        input.beforeCreatedAt === undefined
          ? undefined
          : lt(auditEvents.createdAt, input.beforeCreatedAt),
      ),
    )
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
    .limit(limit)
    .all();
}

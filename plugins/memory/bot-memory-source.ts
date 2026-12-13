import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
  hash,
  Knowledge,
  requireMemory,
  targetMatches,
  type MemoryAccess,
} from "./bot-memory-data.js";
import type {
  BotSourceScope as SourceScope,
  BotSourceCall as Call,
  BotSourceAdapter,
} from "@omnyo/plugin-sdk";

export function memoryOperation(call: Call) {
  return hash([
    call.scope.workspaceId,
    call.scope.principalId,
    call.operationKey,
  ]);
}

export interface SourceBinding {
  access: MemoryAccess;
  accountId: string;
  accountLabel: string;
  resourceId: string;
  resourceLabel: string;
  organizationId: string;
  connectionRevision: string;
  validatedAt: number;
  validUntil: number;
}

export interface SourceOwner {
  resolveSource(scope: SourceScope): SourceBinding | null;
}

export function createMemorySource(
  db: Database.Database,
  resolve: (input: SourceScope) => SourceBinding | null,
  ready: () => boolean,
): BotSourceAdapter {
  function privateScope(scope: SourceScope) {
    return (
      scope.operation === "memory.read" &&
      !!scope.accountId &&
      scope.accountId !== "workspace"
    );
  }

  function binding(scope: SourceScope, revision?: string) {
    if (!privateScope(scope) || !ready()) return null;
    const b = resolve(scope);

    if (!b) return null;
    const { access: a } = b;

    if (
      a.authority !== "reader" ||
      !a.current() ||
      !ready() ||
      !targetMatches(a.scope, scope) ||
      a.scope.botId !== scope.profileId ||
      a.scope.workspaceId !== scope.workspaceId ||
      a.scope.audience !== scope.audience ||
      a.actor !== scope.principalId ||
      b.accountId !== scope.accountId ||
      b.organizationId !== scope.organizationId ||
      b.resourceId !== scope.resourceId ||
      (revision !== undefined && b.connectionRevision !== revision) ||
      !(b.validatedAt <= Date.now() && b.validUntil > Date.now())
    )
      return null;

    return b;
  }

  type State = { digest: string; receipt: string | null };

  function result(call: Call) {
    requireMemory(privateScope(call.scope) && ready());
    const key = memoryOperation(call);

    const old = db
      .prepare<[string], State>(
        "SELECT digest,receipt FROM bot_source_receipts WHERE operation=?",
      )
      .get(key);

    requireMemory(!old || old.digest === hash(call));

    return old;
  }

  function record(call: Call, receipt: string | null) {
    db.prepare("INSERT INTO bot_source_receipts VALUES (?,?,?)").run(
      memoryOperation(call),
      hash(call),
      receipt,
    );
  }

  return {
    contract: "scoped-read-v1" as const,
    async describe(scope: SourceScope) {
      const b = binding(scope);

      if (!b) return { kind: "denied" as const };

      return {
        kind: "connected" as const,
        accountId: b.accountId,
        organizationId: b.organizationId,
        accountLabel: b.accountLabel,
        resourceLabel: b.resourceLabel,
        resourceId: b.resourceId,
        connectionRevision: b.connectionRevision,
        operations: ["memory.read"],
        validatedAt: b.validatedAt,
        validUntil: b.validUntil,
      };
    },
    async test(scope: SourceScope, revision: string, authorize: () => void) {
      const b = binding(scope, revision);
      requireMemory(b);
      authorize();
      requireMemory(b.access.current() && ready());
      db.prepare("SELECT 1 FROM bot_facts LIMIT 0").all();
    },
    async read(call: Call, authorize: () => void) {
      return db
        .transaction(() => {
          const b = binding(call.scope, call.connectionRevision);
          requireMemory(b);
          authorize();
          requireMemory(ready());
          const old = result(call);
          const k = new Knowledge(db, b.access);
          const row = k.rows(false, call.scope.resourceId)[0];
          requireMemory(
            row &&
              row.status === "active" &&
              k.visible(row, true) &&
              b.access.current() &&
              ready(),
          );

          if (old) {
            requireMemory(old.receipt);

            return { receiptId: old.receipt };
          }

          const receiptId = randomUUID();
          record(call, receiptId);

          return { receiptId };
        })
        .immediate();
    },
    async reconcile(call: Call) {
      const row = result(call);

      return !row
        ? ("unknown" as const)
        : row.receipt
          ? { receiptId: row.receipt }
          : ("cancelled" as const);
    },
    async cancel(call: Call) {
      db.transaction(() => {
        if (!result(call)) record(call, null);
      }).immediate();
    },
  };
}

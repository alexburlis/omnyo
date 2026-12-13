import { randomUUID } from "node:crypto";
import type {
  BotSourceScope,
  BotSourceCall,
  PluginApi,
} from "@omnyo/plugin-sdk";

export const memoryReadMigration = `CREATE TABLE memory_bot_reads(
  principal TEXT NOT NULL, operation_key TEXT NOT NULL, grant_id TEXT NOT NULL,
  grant_revision INTEGER NOT NULL, memory_id TEXT NOT NULL, version INTEGER NOT NULL,
  receipt TEXT, PRIMARY KEY(principal,operation_key)
)`;

type Database = ReturnType<PluginApi["storage"]["database"]>;

export function registerMemorySource(api: PluginApi, db: Database) {
  if (!api.experimental_botSources) return;

  const metadata = db.prepare<
    [string, string],
    { name: string; version: number }
  >(
    "SELECT name,version FROM memories WHERE id=? AND scope='project' AND project_id=? AND deleted_at IS NULL",
  );

  function entry(scope: BotSourceScope) {
    if (
      scope.operation !== "memory.read" ||
      scope.audience !== "private" ||
      scope.unattended ||
      scope.accountId !== "workspace" ||
      scope.organizationId !== scope.projectId
    )
      return;

    return metadata.get(scope.resourceId, scope.projectId);
  }

  function check(
    scope: BotSourceScope,
    revision: string,
    authorize: () => void,
  ) {
    const row = entry(scope);

    if (!row || revision !== String(row.version))
      throw new Error("Review the current memory.");
    authorize();

    return row.version;
  }

  const find = db.prepare<
    [string, string],
    {
      grant_id: string;
      grant_revision: number;
      memory_id: string;
      version: number;
      receipt: string | null;
    }
  >("SELECT * FROM memory_bot_reads WHERE principal=? AND operation_key=?");

  function prior(call: BotSourceCall) {
    const row = find.get(call.scope.principalId, call.operationKey);

    if (
      row &&
      (row.grant_id !== call.grantId ||
        row.grant_revision !== call.grantRevision ||
        row.memory_id !== call.scope.resourceId ||
        String(row.version) !== call.connectionRevision)
    )
      throw new Error("Memory read changed.");

    return row;
  }

  function save(call: BotSourceCall, receipt: string | null) {
    db.prepare("INSERT INTO memory_bot_reads VALUES (?,?,?,?,?,?,?)").run(
      call.scope.principalId,
      call.operationKey,
      call.grantId,
      call.grantRevision,
      call.scope.resourceId,
      Number(call.connectionRevision),
      receipt,
    );
  }

  api.experimental_botSources.register({
    contract: "scoped-read-v1",
    resources(projectId) {
      return db
        .prepare<[string], { id: string; name: string }>(
          "SELECT id,name FROM memories WHERE project_id=? AND scope='project' AND deleted_at IS NULL ORDER BY name",
        )
        .all(projectId);
    },
    async describe(scope) {
      const row = entry(scope);

      if (!row) return { kind: "denied" };
      const validatedAt = Date.now();

      return {
        kind: "connected",
        accountId: scope.accountId,
        organizationId: scope.organizationId,
        accountLabel: "Workspace Memory",
        resourceId: scope.resourceId,
        resourceLabel: row.name,
        operations: ["memory.read"],
        connectionRevision: String(row.version),
        validatedAt,
        validUntil: validatedAt + 60000,
      };
    },
    async test(scope, revision, authorize) {
      check(scope, revision, authorize);

      if (!metadata.get(scope.resourceId, scope.projectId))
        throw new Error("Memory unavailable.");
    },
    async read(call, authorize) {
      return db
        .transaction(() => {
          const version = check(call.scope, call.connectionRevision, authorize);
          const previous = prior(call);

          if (previous) {
            if (!previous.receipt) throw new Error("Memory read cancelled.");

            return { receiptId: previous.receipt };
          }

          const updated = db
            .prepare(`UPDATE memories SET last_accessed_at=?, access_count=access_count+1
          WHERE id=? AND project_id=? AND version=? AND deleted_at IS NULL RETURNING summary`)
            .get(
              Date.now(),
              call.scope.resourceId,
              call.scope.projectId,
              version,
            );

          if (!updated) throw new Error("Memory unavailable.");
          const receiptId = randomUUID();
          save(call, receiptId);

          return { receiptId };
        })
        .immediate();
    },
    async cancel(call) {
      db.transaction(() => {
        if (!prior(call)) save(call, null);
      }).immediate();
    },
    async reconcile(call) {
      const row = prior(call);

      if (!row) return "unknown";

      return row.receipt ? { receiptId: row.receipt } : "cancelled";
    },
  });
}

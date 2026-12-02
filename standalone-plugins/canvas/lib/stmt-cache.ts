import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";

export type SqlDatabase = ReturnType<PluginApi["storage"]["database"]>;

export type SqlBindParam = string | number | bigint | Uint8Array | null;

function prepareBound(db: SqlDatabase, sql: string) {
  return db.prepare<SqlBindParam[]>(sql);
}

export type SqlStatement = ReturnType<typeof prepareBound>;

const statementCaches = new WeakMap<SqlDatabase, Map<string, SqlStatement>>();

const dataVersionSchema = z.object({ data_version: z.number() });

export function prepareCached(db: SqlDatabase, sql: string): SqlStatement {
  let cache = statementCaches.get(db);

  if (cache === undefined) {
    cache = new Map();
    statementCaches.set(db, cache);
  }

  let stmt = cache.get(sql);

  if (stmt === undefined) {
    stmt = prepareBound(db, sql);
    cache.set(sql, stmt);
  }

  return stmt;
}

export function readDataVersion(db: SqlDatabase): number {
  const row = prepareCached(db, "PRAGMA data_version").get();
  const parsed = dataVersionSchema.safeParse(row);

  return parsed.success ? parsed.data.data_version : -1;
}

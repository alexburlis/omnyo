import type Database from "better-sqlite3";

type CachedStatement = Database.Statement<unknown[], unknown>;

const statementCaches = new WeakMap<
  Database.Database,
  Map<string, CachedStatement>
>();

export function prepareCached<
  BindParams extends unknown[] | Record<string, unknown> = unknown[],
  Result = unknown,
>(
  db: Database.Database,
  sql: string,
): Database.Statement<BindParams, Result> {
  let cache = statementCaches.get(db);

  if (cache === undefined) {
    cache = new Map();
    statementCaches.set(db, cache);
  }

  let stmt = cache.get(sql);

  if (stmt === undefined) {
    stmt = db.prepare<unknown[], unknown>(sql);
    cache.set(sql, stmt);
  }

  return stmt as Database.Statement<BindParams, Result>;
}

export function readDbChangeStamp(db: Database.Database): string {
  const dvRow = prepareCached<[], { data_version?: number }>(
    db,
    "PRAGMA data_version",
  ).get();

  const tcRow = prepareCached<[], { c?: number }>(
    db,
    "SELECT total_changes() AS c",
  ).get();

  const dv = typeof dvRow?.data_version === "number" ? dvRow.data_version : -1;
  const tc = typeof tcRow?.c === "number" ? tcRow.c : -1;

  return `${dv}:${tc}`;
}

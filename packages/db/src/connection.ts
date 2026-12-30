import Database from "better-sqlite3";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { resourceUsage, threadCpuUsage } from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { registerHostPathSqlFunctions } from "./data/host-path-sql.js";
import {
  startBackgroundCheckpoint,
  type BackgroundCheckpointOptions,
} from "./background-checkpoint.js";
import {
  finishQueryDiagnostics,
  type QueryDiagnosticsLogFields,
} from "./query-diagnostics.js";
import * as schema from "./schema.js";

export interface SlowDbQueryLogFields {
  bindingArgumentCount: number;
  durationMs: number;
  cpuDurationMs: number;
  operation: SlowDbQueryOperation;
  sql: string;
  thresholdMs: number;
  work?: string;
  nested?: boolean;
  diagnostics?: QueryDiagnosticsLogFields;
}

export interface SlowDbQueryLogger {
  info(fields: SlowDbQueryLogFields, message: string): void;
}

export interface CreateConnectionOptions {
  backgroundCheckpoint?: {
    onError: (error: Error) => void;
  } & BackgroundCheckpointOptions;
  readonly?: boolean;
  cacheSizeKiB?: number;
  mmapSizeBytes?: number;
  slowQueryLogger?: SlowDbQueryLogger;
  slowQueryThresholdMs?: number | (() => number);
  slowQueryDiagnosticsEnabled?: () => boolean;
  slowQueryWork?: () => string | null;
}

export type DbConnection = ReturnType<typeof createConnection>;

export type DbTransaction = Parameters<
  Parameters<DbConnection["transaction"]>[0]
>[0];

export type DbQueryConnection = DbConnection | DbTransaction;

export type SlowDbQueryOperation =
  | "all"
  | "get"
  | "run"
  | "exec"
  | "transaction";

const compiledQueries = new WeakMap<
  DbQueryConnection,
  Map<(db: DbQueryConnection) => unknown, unknown>
>();

const sqliteClientByQueryConnection = new WeakMap<
  DbQueryConnection,
  Database.Database
>();

export function getSqliteClient(db: DbQueryConnection): Database.Database {
  const client = sqliteClientByQueryConnection.get(db);

  if (client !== undefined) return client;

  if ("$client" in db) return db.$client;

  throw new Error("Expected a synchronous SQLite connection");
}

export function getDatabaseDataVersion(db: DbConnection): number {
  const version: unknown = db.$client.pragma("data_version", { simple: true });

  if (typeof version !== "number") {
    throw new Error("PRAGMA data_version did not return a number");
  }

  return version;
}

export function prepareCachedQuery<TQuery>(
  db: DbQueryConnection,
  build: (db: DbQueryConnection) => TQuery,
): TQuery {
  let queries = compiledQueries.get(db);

  if (!queries) {
    queries = new Map();
    compiledQueries.set(db, queries);
  }

  if (queries.has(build)) return queries.get(build) as TQuery;
  const query = build(db);
  queries.set(build, query);

  return query;
}

const queryVariantBuilders = new Map<
  string,
  (db: DbQueryConnection) => unknown
>();

export function prepareCachedQueryVariant<TQuery>(
  db: DbQueryConnection,
  key: string,
  build: (db: DbQueryConnection) => TQuery,
): TQuery {
  let builder = queryVariantBuilders.get(key);

  if (builder === undefined) {
    builder = build;
    queryVariantBuilders.set(key, builder);
  }

  return prepareCachedQuery(db, builder) as TQuery;
}

interface SlowDbQueryConfig {
  logger: SlowDbQueryLogger;
  thresholdMs: number | (() => number);
  walPath: string | null;
  diagnosticsEnabled: () => boolean;
  work: () => string | null;
  inTransaction: () => boolean;
}

interface TimedStatementOperationArgs<TValue> {
  bindingArgumentCount: number;
  config: SlowDbQueryConfig;
  operation: SlowDbQueryOperation;
  source: string;
  work: () => TValue;
}

const DEFAULT_SLOW_DB_QUERY_LOG_THRESHOLD_MS = 100;

export const SQLITE_CACHE_SIZE_KIB = 32_768;

export const SQLITE_MMAP_SIZE_BYTES = 268_435_456;

export const SQLITE_JOURNAL_SIZE_LIMIT_BYTES = 67_108_864;

export const SQLITE_BUSY_TIMEOUT_MS = 5_000;

const MAX_LOGGED_SQL_LENGTH = 1_000;

const SQL_TRUNCATION_SUFFIX = "...";

const SQL_STRING_LITERAL_PATTERN = /'(?:''|[^'])*'/gu;

const SQL_WHITESPACE_PATTERN = /\s+/gu;

function roundDurationMs(durationMs: number): number {
  return Math.round(durationMs * 10) / 10;
}

function formatSqlForLog(source: string): string {
  const redacted = source.replace(SQL_STRING_LITERAL_PATTERN, "'?'");
  const normalized = redacted.replace(SQL_WHITESPACE_PATTERN, " ").trim();

  if (normalized.length <= MAX_LOGGED_SQL_LENGTH) {
    return normalized;
  }

  return `${normalized.slice(
    0,
    MAX_LOGGED_SQL_LENGTH - SQL_TRUNCATION_SUFFIX.length,
  )}${SQL_TRUNCATION_SUFFIX}`;
}

function runTimedStatementOperation<TValue>(
  args: TimedStatementOperationArgs<TValue>,
): TValue {
  const diagnostics = args.config.diagnosticsEnabled();
  const startedUsage = diagnostics ? resourceUsage() : null;

  const thresholdBefore =
    typeof args.config.thresholdMs === "function"
      ? args.config.thresholdMs()
      : args.config.thresholdMs;

  const nested = args.config.inTransaction();

  const startedCpu =
    diagnostics || thresholdBefore <= 0 ? threadCpuUsage() : null;

  const startedAt = performance.now();

  try {
    return args.work();
  } finally {
    const durationMs = performance.now() - startedAt;

    const thresholdMs =
      typeof args.config.thresholdMs === "function"
        ? args.config.thresholdMs()
        : args.config.thresholdMs;

    if (durationMs >= thresholdMs) {
      const cpu = startedCpu !== null ? threadCpuUsage(startedCpu) : null;
      const finishedUsage = startedUsage ? resourceUsage() : null;
      const work = args.config.work();
      args.config.logger.info(
        {
          bindingArgumentCount: args.bindingArgumentCount,
          durationMs: roundDurationMs(durationMs),
          cpuDurationMs:
            cpu === null ? 0 : roundDurationMs((cpu.user + cpu.system) / 1_000),
          operation: args.operation,
          sql: formatSqlForLog(args.source),
          thresholdMs,
          ...(work === null ? {} : { work }),
          ...(nested ? { nested: true } : {}),
          ...(startedUsage && finishedUsage
            ? {
                diagnostics: finishQueryDiagnostics(
                  startedUsage,
                  finishedUsage,
                  args.config.walPath,
                ),
              }
            : {}),
        },
        "Slow DB query",
      );
    }
  }
}

function resolveStatementMethod<TMethod extends "all" | "get" | "run">(
  statement: Database.Statement,
  method: TMethod,
): (...params: unknown[]) => ReturnType<Database.Statement[TMethod]> {
  const fn = Object.hasOwn(statement, method)
    ? (statement[method] as (
        this: Database.Statement,
        ...args: unknown[]
      ) => ReturnType<Database.Statement[TMethod]>)
    : ((Object.getPrototypeOf(statement) as Database.Statement)[method] as (
        this: Database.Statement,
        ...args: unknown[]
      ) => ReturnType<Database.Statement[TMethod]>);

  return fn.bind(statement);
}

function resolveRawMethod(
  statement: Database.Statement,
): (toggle?: boolean) => Database.Statement {
  const fn = Object.hasOwn(statement, "raw")
    ? (statement.raw as (
        this: Database.Statement,
        toggle?: boolean,
      ) => Database.Statement)
    : ((Object.getPrototypeOf(statement) as Database.Statement).raw as (
        this: Database.Statement,
        toggle?: boolean,
      ) => Database.Statement);

  return fn.bind(statement);
}

function instrumentStatement(
  statement: Database.Statement,
  source: string,
  config: SlowDbQueryConfig,
): Database.Statement {
  const originalAll = resolveStatementMethod(statement, "all");
  const originalGet = resolveStatementMethod(statement, "get");
  const originalRun = resolveStatementMethod(statement, "run");

  statement.all = (...params) =>
    runTimedStatementOperation({
      bindingArgumentCount: params.length,
      config,
      operation: "all",
      source,
      work: () => originalAll(...params),
    });
  statement.get = (...params) =>
    runTimedStatementOperation({
      bindingArgumentCount: params.length,
      config,
      operation: "get",
      source,
      work: () => originalGet(...params),
    });
  statement.run = (...params) =>
    runTimedStatementOperation({
      bindingArgumentCount: params.length,
      config,
      operation: "run",
      source,
      work: () => originalRun(...params),
    });

  return statement;
}

export const STATEMENT_CACHE_SIZE = 512;

const CACHEABLE_STATEMENT =
  /^\s*(?:select|with|insert|update|delete|replace)\b/i;

function resetRawModeAfterReads(
  statement: Database.Statement,
): Database.Statement {
  if (!statement.reader) return statement;

  const originalRaw = resolveRawMethod(statement);
  const originalAll = resolveStatementMethod(statement, "all");
  const originalGet = resolveStatementMethod(statement, "get");
  let isRaw = false;

  statement.raw = (toggle?: boolean) => {
    const nextRaw = toggle ?? true;
    originalRaw(nextRaw);
    isRaw = nextRaw;

    return statement;
  };

  statement.all = (...params) => {
    try {
      return originalAll(...params);
    } finally {
      if (isRaw) {
        originalRaw(false);
        isRaw = false;
      }
    }
  };

  statement.get = (...params) => {
    try {
      return originalGet(...params);
    } finally {
      if (isRaw) {
        originalRaw(false);
        isRaw = false;
      }
    }
  };

  return statement;
}

function installStatementCache(
  sqlite: Database.Database,
  wrap: (statement: Database.Statement, source: string) => Database.Statement,
): void {
  const originalPrepare: Database.Database["prepare"] =
    sqlite.prepare.bind(sqlite);

  const statements = new Map<string, Database.Statement>();

  function prepare(source: string): Database.Statement {
    const cached = statements.get(source);

    if (cached !== undefined && !cached.busy) {
      statements.delete(source);
      statements.set(source, cached);

      return cached;
    }

    const statement = wrap(
      resetRawModeAfterReads(originalPrepare(source)),
      source,
    );

    if (cached !== undefined || !CACHEABLE_STATEMENT.test(source))
      return statement;
    statements.set(source, statement);

    if (statements.size > STATEMENT_CACHE_SIZE) {
      const [oldest] = statements.keys();

      if (oldest !== undefined) statements.delete(oldest);
    }

    return statement;
  }

  Object.defineProperty(sqlite, "prepare", {
    configurable: true,
    value: prepare,
    writable: true,
  });
}

function estimateParamBytes(value: unknown, depth = 0): number {
  if (value === null || value === undefined || depth > 2) return 0;

  if (typeof value === "string") return value.length * 2;

  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  )
    return 8;

  if (ArrayBuffer.isView(value)) return value.byteLength;

  if (Array.isArray(value)) {
    let total = 0;

    for (const item of value) total += estimateParamBytes(item, depth + 1);

    return total;
  }

  if (typeof value === "object") {
    let total = 0;

    for (const entry of Object.values(value)) {
      total += estimateParamBytes(entry, depth + 1);
    }

    return total;
  }

  return 0;
}

function estimateParamsFrames(params: unknown[], pageSize: number): number {
  let bytes = 0;

  for (const param of params) bytes += estimateParamBytes(param);

  return Math.max(1, Math.ceil(bytes / pageSize) + 1);
}

function estimateExecFrames(source: string, pageSize: number): number {
  return Math.max(1, Math.ceil(Buffer.byteLength(source) / pageSize));
}

const MUTATING_STATEMENT =
  /^\s*(?:insert|update|delete|replace|create|drop|alter|vacuum|reindex)\b/i;

function isMutatingStatement(
  statement: Database.Statement,
  source: string,
): boolean {
  if (!statement.reader) return true;

  if (MUTATING_STATEMENT.test(source)) return true;

  return (
    /^\s*with\b/i.test(source) &&
    /\b(?:insert|update|delete|replace)\b/i.test(source)
  );
}

function trackStatementWrites(
  statement: Database.Statement,
  source: string,
  onWrite: (estimatedFrames: number) => void,
  pageSize: number,
): Database.Statement {
  if (!isMutatingStatement(statement, source)) return statement;

  const wrapMethod = <TMethod extends "all" | "get" | "run">(
    method: TMethod,
  ) => {
    const original = resolveStatementMethod(statement, method);

    return (...params: unknown[]) => {
      const result = original(...params);
      onWrite(estimateParamsFrames(params, pageSize));

      return result;
    };
  };

  statement.all = wrapMethod("all");
  statement.get = wrapMethod("get");
  statement.run = wrapMethod("run");

  return statement;
}

function wrapSqliteTransaction(
  sqlite: Database.Database,
  originalTransaction: Database.Database["transaction"],
  invokeMode: <TParams extends unknown[], TResult>(
    mode: "default" | "deferred" | "immediate" | "exclusive",
    params: TParams,
    work: () => TResult,
  ) => TResult,
): Database.Database["transaction"] {
  return (fn) => {
    const original = originalTransaction(fn);

    function wrap(mode: "default" | "deferred" | "immediate" | "exclusive") {
      return function (this: unknown, ...params: Parameters<typeof original>) {
        return invokeMode(mode, params, () =>
          original[mode].apply(this, params),
        );
      };
    }

    const modes = {
      default: wrap("default"),
      deferred: wrap("deferred"),
      immediate: wrap("immediate"),
      exclusive: wrap("exclusive"),
    };

    const transaction = Object.assign(modes.default, modes);

    for (const mode of Object.values(modes)) {
      Object.defineProperties(mode, {
        default: {
          value: modes.default,
          enumerable: false,
          writable: false,
          configurable: false,
        },
        deferred: {
          value: modes.deferred,
          enumerable: false,
          writable: false,
          configurable: false,
        },
        immediate: {
          value: modes.immediate,
          enumerable: false,
          writable: false,
          configurable: false,
        },
        exclusive: {
          value: modes.exclusive,
          enumerable: false,
          writable: false,
          configurable: false,
        },
        database: { value: sqlite, enumerable: true },
      });
    }

    return transaction;
  };
}

function instrumentSqliteClient(
  sqlite: Database.Database,
  options: CreateConnectionOptions,
  onWrite?: (estimatedFrames: number) => void,
): void {
  let pageSize = 4096;
  let pendingTxFrames = 0;

  const recordCompletedWrites = (estimatedFrames: number) => {
    if (onWrite === undefined) return;
    pendingTxFrames += Math.max(1, Math.trunc(estimatedFrames));

    if (!sqlite.inTransaction) {
      const committedFrames = pendingTxFrames;
      pendingTxFrames = 0;
      onWrite(committedFrames);
    }
  };

  const flushTransactionWrites = (rolledBack: boolean) => {
    if (onWrite === undefined || sqlite.inTransaction) return;
    const frames = pendingTxFrames;
    pendingTxFrames = 0;

    if (!rolledBack && frames > 0) {
      onWrite(frames);
    }
  };

  if (onWrite !== undefined) {
    pageSize = Number(sqlite.pragma("page_size", { simple: true })) || 4096;
    const baseExec = sqlite.exec.bind(sqlite);
    sqlite.exec = (source) => {
      const result = baseExec(source);
      recordCompletedWrites(estimateExecFrames(source, pageSize));

      return result;
    };

    const baseTransaction = sqlite.transaction.bind(sqlite);
    sqlite.transaction = wrapSqliteTransaction(
      sqlite,
      baseTransaction,
      (_mode, _params, work) => {
        try {
          const result = work();
          flushTransactionWrites(false);

          return result;
        } catch (error) {
          flushTransactionWrites(true);
          throw error;
        }
      },
    );
  }

  const wrapWriteTracking = (statement: Database.Statement, source: string) =>
    onWrite === undefined
      ? statement
      : trackStatementWrites(
          statement,
          source,
          recordCompletedWrites,
          pageSize,
        );

  if (!options.slowQueryLogger) {
    installStatementCache(sqlite, (statement, source) =>
      wrapWriteTracking(statement, source),
    );

    return;
  }

  const config: SlowDbQueryConfig = {
    logger: options.slowQueryLogger,
    thresholdMs:
      options.slowQueryThresholdMs ?? DEFAULT_SLOW_DB_QUERY_LOG_THRESHOLD_MS,
    walPath: sqlite.memory ? null : `${resolve(sqlite.name)}-wal`,
    diagnosticsEnabled: options.slowQueryDiagnosticsEnabled ?? (() => false),
    work: options.slowQueryWork ?? (() => null),
    inTransaction: () => sqlite.inTransaction,
  };

  const originalExec = sqlite.exec.bind(sqlite);
  sqlite.exec = (source) =>
    runTimedStatementOperation({
      bindingArgumentCount: 0,
      config,
      operation: "exec",
      source,
      work: () => originalExec(source),
    });
  const originalTransaction = sqlite.transaction.bind(sqlite);
  sqlite.transaction = wrapSqliteTransaction(
    sqlite,
    originalTransaction,
    (mode, params, work) =>
      runTimedStatementOperation({
        bindingArgumentCount: params.length,
        config,
        operation: "transaction",
        source: `TRANSACTION ${mode.toUpperCase()}`,
        work,
      }),
  );

  installStatementCache(sqlite, (statement, source) =>
    instrumentStatement(wrapWriteTracking(statement, source), source, config),
  );
}

export function createConnection(
  source: string | Buffer,
  options: CreateConnectionOptions = {},
) {
  const sqlite = new Database(source, { readonly: options.readonly ?? false });

  if (!options.readonly) {
    sqlite.pragma("auto_vacuum = INCREMENTAL");
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("synchronous = NORMAL");
    sqlite.pragma(`journal_size_limit = ${SQLITE_JOURNAL_SIZE_LIMIT_BYTES}`);
  }

  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma(
    `cache_size = -${options.cacheSizeKiB ?? SQLITE_CACHE_SIZE_KIB}`,
  );
  sqlite.pragma(
    `mmap_size = ${options.mmapSizeBytes ?? SQLITE_MMAP_SIZE_BYTES}`,
  );
  sqlite.pragma(`busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
  registerHostPathSqlFunctions(sqlite);

  const checkpoint =
    options.backgroundCheckpoint !== undefined && !sqlite.readonly
      ? startBackgroundCheckpoint(
          sqlite,
          options.backgroundCheckpoint.onError,
          options.backgroundCheckpoint,
        )
      : null;

  instrumentSqliteClient(sqlite, options, checkpoint?.recordWrite);

  const db = drizzle({ client: sqlite, schema });
  const queries = new Map<(db: DbQueryConnection) => unknown, unknown>();
  compiledQueries.set(db, queries);
  sqliteClientByQueryConnection.set(db, sqlite);
  const originalTransaction = db.transaction.bind(db);
  db.transaction = (work, config) =>
    originalTransaction((tx) => {
      compiledQueries.set(tx, queries);
      sqliteClientByQueryConnection.set(tx, sqlite);

      return work(tx);
    }, config);
  const originalClose = sqlite.close.bind(sqlite);
  sqlite.close = () => {
    checkpoint?.stop();
    const result = originalClose();
    queries.clear();

    return result;
  };

  return db;
}

export class PrimaryWriteBusyError extends Error {
  readonly waitMs: number;

  constructor(waitMs: number, options?: ErrorOptions) {
    super(`Primary write lock was not acquired within ${waitMs} ms`, options);
    this.name = "PrimaryWriteBusyError";
    this.waitMs = waitMs;
  }
}

function isSqliteBusyError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code.startsWith("SQLITE_BUSY")
  );
}

function readBusyTimeoutMs(sqlite: Database.Database): number {
  const value: unknown = sqlite.pragma("busy_timeout", { simple: true });

  if (typeof value !== "number") {
    throw new Error("SQLite did not report a numeric busy timeout");
  }

  return value;
}

const BUSY_RETRY_STEP_MS = 10;

export async function runImmediateTransactionWithBusyWait<TResult>(
  db: DbConnection,
  waitMs: number,
  work: (tx: DbTransaction) => TResult,
  beforeRetry?: () => void,
): Promise<TResult> {
  if (!Number.isInteger(waitMs) || waitMs < 0) {
    throw new Error("Bounded write admission needs a whole, non-negative wait");
  }

  const sqlite = db.$client;
  const deadline = performance.now() + waitMs;

  for (;;) {
    if (sqlite.inTransaction) {
      throw new Error(
        "Bounded write admission cannot start inside an open transaction",
      );
    }

    const previousWaitMs = readBusyTimeoutMs(sqlite);
    let started = false;
    let busy: unknown;
    sqlite.pragma("busy_timeout = 0");

    try {
      return db.transaction(
        (tx) => {
          started = true;
          sqlite.pragma(`busy_timeout = ${previousWaitMs}`);

          return work(tx);
        },
        { behavior: "immediate" },
      );
    } catch (error) {
      if (started || !isSqliteBusyError(error)) throw error;
      busy = error;
    } finally {
      sqlite.pragma(`busy_timeout = ${previousWaitMs}`);
    }

    const remainingMs = deadline - performance.now();

    if (remainingMs > 0) {
      await delay(Math.min(BUSY_RETRY_STEP_MS, remainingMs));
      beforeRetry?.();

      if (performance.now() < deadline) continue;
    }

    throw new PrimaryWriteBusyError(waitMs, { cause: busy });
  }
}

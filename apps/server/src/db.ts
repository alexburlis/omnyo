import {
  createConnection,
  ensureCoordinatorStoreId,
  ensurePersonalProject,
  migrate,
} from "@omnyo/db";
import { assertConfiguredOmnyoStateWriteAdmission } from "@omnyo/config/omnyo-state-startup";
import { dirname } from "node:path";
import type {
  DbConnection,
  MigrationWarningLogger,
  SlowDbQueryLogger,
  WalCheckpointWarning,
} from "@omnyo/db";
import type { Logger } from "@omnyo/config/logger-runtime";

interface WalCheckpointWarningLogger {
  warn(fields: WalCheckpointWarning, message: string): void;
}

type InitDbLogger = MigrationWarningLogger &
  WalCheckpointWarningLogger &
  SlowDbQueryLogger &
  Pick<Logger, "error" | "info">;

interface InitDbOptions {
  dataDir?: string;
  slowQueryThresholdMs?: number | (() => number);
  slowQueryDiagnosticsEnabled?: () => boolean;
  slowQueryWork?: () => string | null;
  logger?: InitDbLogger;
}

export function initDb(
  databasePath: string,
  options: InitDbOptions = {},
): DbConnection {
  if (databasePath !== ":memory:" || options.dataDir !== undefined) {
    assertConfiguredOmnyoStateWriteAdmission(
      options.dataDir ?? dirname(databasePath),
    );
  }

  const db = createConnection(databasePath, {
    backgroundCheckpoint: {
      onError: (error) =>
        options.logger?.error(
          { err: error },
          "Database checkpoint worker failed",
        ),
      onWarn: (warning) =>
        options.logger?.warn(
          warning,
          `SQLite WAL checkpoint stalled (${warning.uncheckpointedPages} uncheckpointed pages for ${warning.stalledMs}ms)`,
        ),
    },
    slowQueryLogger: options.logger,
    slowQueryThresholdMs: options.slowQueryThresholdMs,
    slowQueryDiagnosticsEnabled: options.slowQueryDiagnosticsEnabled,
    slowQueryWork: options.slowQueryWork,
  });

  try {
    migrate(db, { logger: options.logger });
    ensurePersonalProject(db);
    ensureCoordinatorStoreId(db);
  } catch (error) {
    db.$client.close();
    throw error;
  }

  return db;
}

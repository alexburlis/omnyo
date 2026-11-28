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
} from "@omnyo/db";
import type { Logger } from "@omnyo/logger";

type InitDbLogger = MigrationWarningLogger &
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

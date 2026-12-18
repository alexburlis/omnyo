// oxlint-disable-next-line no-restricted-imports -- Coordinator-owned maintenance journal, never a host workspace path.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import type { TerminalSessionCloseReason } from "@omnyo/domain";
import { hasErrorCode } from "@omnyo/server-archive";

export interface MaintenanceTerminalExit {
  terminalId: string;
  hostId: string;
  closeReason: TerminalSessionCloseReason;
  exitCode: number | null;
  exitedAt: number;
}

const RECEIPT_FILENAME = "maintenance-terminal-exits.db";

function openReceipts(dataDir: string, create: true): Database.Database;
function openReceipts(dataDir: string, create: false): Database.Database | null;
function openReceipts(
  dataDir: string,
  create: boolean,
): Database.Database | null {
  const path = join(dataDir, RECEIPT_FILENAME);

  try {
    if (!lstatSync(path).isFile())
      throw new Error("Invalid terminal exit receipt file");
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) throw error;

    if (!create) return null;
  }

  const db = new Database(path, { fileMustExist: !create, timeout: 0 });

  try {
    db.pragma("synchronous = FULL");
    db.exec(`
      CREATE TABLE IF NOT EXISTS terminal_exits (
        terminalId TEXT PRIMARY KEY NOT NULL,
        hostId TEXT NOT NULL,
        closeReason TEXT NOT NULL,
        exitCode INTEGER,
        exitedAt INTEGER NOT NULL
      ) STRICT
    `);

    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function recordMaintenanceTerminalExit(
  dataDir: string,
  receipt: MaintenanceTerminalExit,
): void {
  const db = openReceipts(dataDir, true);

  try {
    db.prepare(`
      INSERT INTO terminal_exits (terminalId, hostId, closeReason, exitCode, exitedAt)
      VALUES (@terminalId, @hostId, @closeReason, @exitCode, @exitedAt)
      ON CONFLICT(terminalId) DO NOTHING
    `).run(receipt);
  } finally {
    db.close();
  }
}

export function replayMaintenanceTerminalExits(
  dataDir: string,
  apply: (receipt: MaintenanceTerminalExit) => void,
): void {
  const db = openReceipts(dataDir, false);

  if (db === null) return;

  try {
    const receipts = db
      .prepare<[], MaintenanceTerminalExit>(`
      SELECT terminalId, hostId, closeReason, exitCode, exitedAt FROM terminal_exits
      ORDER BY exitedAt, terminalId
    `)
      .all();

    const remove = db.prepare(
      "DELETE FROM terminal_exits WHERE terminalId = ?",
    );

    for (const receipt of receipts) {
      apply(receipt);
      remove.run(receipt.terminalId);
    }
  } finally {
    db.close();
  }
}

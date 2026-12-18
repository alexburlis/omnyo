import type { DbConnection } from "@omnyo/db";
import { HEARTBEAT_INTERVAL_MS } from "../../constants.js";
import { ApiError } from "../../errors.js";

export const SERVER_MOVE_FROZEN_RETRY_MS = 10_000;

const frozenDatabases = new WeakSet<DbConnection>();

export function setServerMoveFrozen(db: DbConnection, frozen: boolean): void {
  if (frozen) {
    frozenDatabases.add(db);

    return;
  }

  frozenDatabases.delete(db);
}

export function isSourceMoveFrozen(db: DbConnection): boolean {
  return frozenDatabases.has(db);
}

export function isServerMoveFrozen(db: DbConnection): boolean {
  return frozenDatabases.has(db) || maintenanceDatabases.has(db);
}

const snapshotFencedDatabases = new WeakSet<DbConnection>();

export function setServerMoveSnapshotFence(
  db: DbConnection,
  fenced: boolean,
): void {
  if (fenced) {
    snapshotFencedDatabases.add(db);

    return;
  }

  if (snapshotFencedDatabases.delete(db)) allowTerminalExitReplay(db);
}

export function isServerMoveSnapshotFenced(db: DbConnection): boolean {
  return snapshotFencedDatabases.has(db);
}

export function serverMovingError(): ApiError {
  return new ApiError(
    503,
    "server_moving",
    "The server is moving to another machine. Changes are paused until the move finishes or is cancelled.",
    true,
  );
}

const maintenanceDatabases = new WeakSet<DbConnection>();

export function setMaintenanceFrozen(db: DbConnection, frozen: boolean): void {
  if (frozen) maintenanceDatabases.add(db);
  else if (maintenanceDatabases.delete(db)) allowTerminalExitReplay(db);
}

export function isMaintenanceFrozen(db: DbConnection): boolean {
  return maintenanceDatabases.has(db);
}

const terminalExitReplayDeadlines = new WeakMap<DbConnection, number>();

function allowTerminalExitReplay(db: DbConnection): void {
  terminalExitReplayDeadlines.set(db, Date.now() + 2 * HEARTBEAT_INTERVAL_MS);
}

export function isTerminalExitReplayPending(
  db: DbConnection,
  now: number,
): boolean {
  return now < (terminalExitReplayDeadlines.get(db) ?? 0);
}

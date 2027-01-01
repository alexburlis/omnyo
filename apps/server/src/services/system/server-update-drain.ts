import type { DbConnection } from "@omnyo/db";
import type { QueuedMessageWaitingOn } from "@omnyo/domain";
import type { AppDeps } from "../../types.js";

type UpdateAdmissionDeps = Pick<AppDeps, "db">;

const drainingOwners = new WeakMap<DbConnection, Set<string | symbol>>();

const drainingHosts = new WeakMap<DbConnection, Map<string, symbol>>();

const serviceRestart = Symbol("macOS service restart");

export function updateDrainWait(
  db: DbConnection,
  hostId: string | null = null,
): QueuedMessageWaitingOn {
  const restarting =
    drainingOwners.get(db)?.has(serviceRestart) ||
    (hostId !== null && drainingHosts.get(db)?.get(hostId) === serviceRestart);

  return restarting
    ? { kind: "server-update", serviceRestart: true }
    : { kind: "server-update" };
}

export function reserveServiceRestartDrain(
  db: DbConnection,
  hostId: string | null,
): () => void {
  if (hostId !== null)
    return reserveHostUpdateDrain(db, hostId, serviceRestart);
  setServerUpdateDraining(db, true, serviceRestart);

  return () => setServerUpdateDraining(db, false, serviceRestart);
}

const startingHosts = new WeakMap<DbConnection, Set<string>>();

export function isServerRestartDraining(db: DbConnection): boolean {
  return (drainingOwners.get(db)?.size ?? 0) > 0;
}

export function reserveServerUpdateDrain(
  db: DbConnection,
  label = "drain",
): () => void {
  const owner = Symbol(label);
  setServerUpdateDraining(db, true, owner);

  return () => {
    setServerUpdateDraining(db, false, owner);
  };
}

export function reserveHostStartupDrain(
  db: DbConnection,
  hostId: string,
): () => void {
  const hosts = startingHosts.get(db) ?? new Set<string>();
  startingHosts.set(db, hosts);
  hosts.add(hostId);

  return () => {
    hosts.delete(hostId);
  };
}

export function reserveHostUpdateDrain(
  db: DbConnection,
  hostId: string,
  owner = Symbol(hostId),
): () => void {
  const hosts = drainingHosts.get(db) ?? new Map<string, symbol>();
  drainingHosts.set(db, hosts);

  if (hosts.has(hostId))
    throw new Error("The machine already has an update in progress");
  hosts.set(hostId, owner);

  return () => {
    if (hosts.get(hostId) === owner) hosts.delete(hostId);
  };
}

export function isHostUpdateDraining(
  deps: UpdateAdmissionDeps,
  hostId: string | null,
): boolean {
  return (
    hostId !== null &&
    ((drainingHosts.get(deps.db)?.has(hostId) ?? false) ||
      (startingHosts.get(deps.db)?.has(hostId) ?? false))
  );
}

export function setServerUpdateDraining(
  db: DbConnection,
  draining: boolean,
  owner: string | symbol = "default",
): void {
  if (draining) {
    const owners = drainingOwners.get(db) ?? new Set<string | symbol>();
    owners.add(owner);
    drainingOwners.set(db, owners);

    return;
  }

  const owners = drainingOwners.get(db);

  if (owners === undefined) return;
  owners.delete(owner);

  if (owners.size === 0) drainingOwners.delete(db);
}

export function isServerUpdateDraining(
  deps: UpdateAdmissionDeps,
  hostId: string | null = null,
): boolean {
  return isServerRestartDraining(deps.db) || isHostUpdateDraining(deps, hostId);
}

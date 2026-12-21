import type {
  CheckoutInspection,
  CheckoutInspectionCommand,
  CheckoutClaimCommand,
  CheckoutReservation,
} from "@omnyo/host-daemon-contract";
import { isPathWithinDirectory } from "@omnyo/process-utils";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  digest,
  inspectCheckoutFiles,
  inspectionFailure,
} from "./checkout-inspection.js";

const instanceId = randomUUID();

const liveWriters = new Map<
  string,
  { operationId: string; listeners: Set<() => void> }
>();

const writerLifetime = 20 * 60 * 1000;

const maxRecords = 512;

const receiptLifetime = 24 * 60 * 60 * 1000;

const reservationLifetime = 2 * 60 * 1000;

const hash = z.string().regex(/^[a-f\d]{64}$/u);

const recordSchema = z.strictObject({
  target: hash,
  scope: hash,
  instanceId: z.string().uuid(),
  generation: z.string().min(1).max(256),
  operationId: z.string().min(1).max(256),
  fingerprint: hash,
  time: z.number().int().nonnegative(),
  phase: z.enum([
    "reserved",
    "running",
    "unknown",
    "completed",
    "failed",
    "consumed",
    "unowned",
  ]),
});

type Operation = z.infer<typeof recordSchema>;

type Scope = Pick<
  CheckoutInspectionCommand,
  "path" | "expectedRemote" | "ownerUserId" | "projectId" | "generation"
>;

export type ReadCheckout = (
  command: CheckoutInspectionCommand,
) => Promise<CheckoutInspection>;

function targetKey(target: string) {
  const key = path.resolve(target).normalize("NFC");

  return digest(process.platform === "linux" ? key : key.toLowerCase());
}

function scopeKey(scope: Scope) {
  return digest([scope.projectId, scope.ownerUserId, scope.expectedRemote]);
}

function journal(dataDir: string) {
  return path.join(dataDir, "checkout-operations-v1");
}

async function allowedTarget(command: Scope, dataDir: string) {
  const file = journal(dataDir);

  if (
    isPathWithinDirectory(command.path, dataDir) ||
    isPathWithinDirectory(file, command.path)
  )
    return false;

  if (!command.expectedRemote.startsWith("local:")) return true;

  const local = path.normalize(command.expectedRemote.slice(6));

  return (
    (process.env.NODE_ENV === "test" || process.env.VITEST === "true") &&
    path.isAbsolute(local) &&
    isPathWithinDirectory(dataDir, local) &&
    (await fs.realpath(local)) === local
  );
}

function active(op: Operation) {
  return (
    op.phase === "reserved" || op.phase === "running" || op.phase === "unknown"
  );
}

async function openJournal(dataDir: string, readOnly: boolean) {
  const directory = journal(dataDir);
  const file = path.join(directory, "operations.sqlite");

  if (!readOnly) await fs.mkdir(directory, { recursive: true, mode: 0o700 });

  try {
    const stat = await fs.lstat(directory);

    if (
      !stat.isDirectory() ||
      (process.getuid &&
        (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))
    )
      throw new Error("Checkout state is not private");

    if (!(await fs.lstat(file)).isFile())
      throw new Error("Invalid checkout state file");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;

    if (readOnly) return null;
  }

  const { DatabaseSync } = await import("node:sqlite");

  return new DatabaseSync(file, { readOnly });
}

function operation(db: import("node:sqlite").DatabaseSync, key: string) {
  const row = db.prepare("SELECT * FROM operations WHERE target = ?").get(key);

  return row ? recordSchema.parse(row) : undefined;
}

async function currentOperation(dataDir: string, key: string) {
  const db = await openJournal(dataDir, true);

  if (!db) return;

  try {
    const record = operation(db, key);

    if (
      record &&
      (active(record) || Date.now() - record.time < receiptLifetime)
    )
      return record;
  } finally {
    db.close();
  }
}

async function changeOperation(
  dataDir: string,
  command: Scope,
  transition: (record: Operation | undefined) => Operation | undefined,
) {
  const target = targetKey(command.path);
  const db = await openJournal(dataDir, false);

  if (!db) return false;

  try {
    db.exec(
      "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS operations (target TEXT PRIMARY KEY, scope TEXT NOT NULL, instanceId TEXT NOT NULL, generation TEXT NOT NULL, operationId TEXT NOT NULL, fingerprint TEXT NOT NULL, time INTEGER NOT NULL, phase TEXT NOT NULL) STRICT; BEGIN IMMEDIATE",
    );
    db.prepare(
      "DELETE FROM operations WHERE time < ? AND phase IN ('failed','completed','consumed','unowned')",
    ).run(Date.now() - receiptLifetime);
    const record = operation(db, target);
    const update = transition(record);

    if (
      !update ||
      (record === undefined &&
        Number(
          db.prepare("SELECT count(*) AS total FROM operations").get()?.total,
        ) >= maxRecords)
    )
      return false;
    const next = recordSchema.parse({ ...update, time: Date.now() });
    db.prepare(
      "INSERT OR REPLACE INTO operations (target,scope,instanceId,generation,operationId,fingerprint,time,phase) VALUES (?,?,?,?,?,?,?,?)",
    ).run(
      next.target,
      next.scope,
      next.instanceId,
      next.generation,
      next.operationId,
      next.fingerprint,
      next.time,
      next.phase,
    );
    db.exec("COMMIT");

    return true;
  } finally {
    db.close();
  }
}

function writer(
  command: CheckoutInspectionCommand,
  record: Operation | undefined,
): CheckoutInspection | null {
  if (!record || !active(record)) return null;
  const reference = { path: command.path, generation: command.generation };

  if (record.scope !== scopeKey(command))
    return { ...reference, state: "blocked", reason: "conflict" };

  if (
    record.instanceId !== instanceId ||
    record.phase === "unknown" ||
    (record.phase === "running" &&
      (liveWriters.get(record.target)?.operationId !== record.operationId ||
        Date.now() - record.time >= writerLifetime)) ||
    (record.phase === "reserved" &&
      Date.now() - record.time > reservationLifetime)
  )
    return { ...reference, state: "blocked", reason: "unknown_writer" };

  return { ...reference, state: "running", operationId: record.operationId };
}

export async function inspectCheckout(
  command: CheckoutInspectionCommand,
  dataDir: string,
  read: ReadCheckout = inspectCheckoutFiles,
): Promise<CheckoutInspection> {
  const reference = { path: command.path, generation: command.generation };

  try {
    if (!(await allowedTarget(command, dataDir)))
      return { ...reference, state: "blocked", reason: "unsafe_path" };
    const key = targetKey(command.path);
    const current = () => currentOperation(dataDir, key);
    let initial = await current();
    const join = command.joinOperationId;

    if (join) {
      if (initial?.operationId !== join || initial.scope !== scopeKey(command))
        return { ...reference, state: "blocked", reason: "conflict" };
      const live = liveWriters.get(key);

      if (
        live?.operationId === join &&
        writer(command, initial)?.state === "running" &&
        live.listeners.size < 32
      ) {
        await new Promise<void>((resolve) => {
          const complete = () => {
            clearTimeout(timer);
            live.listeners.delete(complete);
            resolve();
          };

          const timer = setTimeout(complete, 3000);
          live.listeners.add(complete);
        });
        initial = await current();

        if (
          initial?.operationId !== join ||
          initial.scope !== scopeKey(command)
        )
          return { ...reference, state: "blocked", reason: "conflict" };
      }
    }

    const pending = writer(command, initial);

    if (pending) return pending;
    const evidence = await read(command);
    const record = await current();
    const changed = writer(command, record);

    if (changed) return changed;

    if (
      initial?.operationId !== record?.operationId ||
      initial?.phase !== record?.phase
    )
      return { ...reference, state: "blocked", reason: "conflict" };

    if (
      record?.phase === "completed" &&
      evidence.state === "ready" &&
      record.scope === scopeKey(command) &&
      record.fingerprint === evidence.fingerprint
    )
      return { ...evidence, receipt: record.operationId };

    return evidence;
  } catch (error) {
    return { ...reference, state: "blocked", reason: inspectionFailure(error) };
  }
}

function sameOperation(
  command: Scope & { operationId: string },
  record: Operation,
) {
  return (
    record.operationId === command.operationId &&
    record.scope === scopeKey(command)
  );
}

export async function checkoutClaim(
  command: CheckoutClaimCommand,
  dataDir: string,
  read: ReadCheckout = inspectCheckoutFiles,
): Promise<{ ok: boolean }> {
  try {
    if (command.action !== "release") {
      const { action, operationId, fingerprint, ...scope } = command;

      const evidence = await inspectCheckout(
        { ...scope, type: "project.inspect_checkout" },
        dataDir,
        read,
      );

      if (action === "consume") {
        if (evidence.state !== "ready" || evidence.receipt !== operationId)
          return { ok: false };
      } else if (evidence.state !== "empty" && evidence.state !== "missing")
        return { ok: false };

      if (evidence.fingerprint !== fingerprint) return { ok: false };
    }

    const ok = await changeOperation(dataDir, command, (record) => {
      if (command.action === "reserve") {
        if (
          record &&
          (active(record) || record.operationId === command.operationId)
        )
          return;

        return {
          target: targetKey(command.path),
          scope: scopeKey(command),
          instanceId,
          generation: command.generation,
          operationId: command.operationId,
          fingerprint: command.fingerprint,
          time: Date.now(),
          phase: "reserved",
        };
      }

      if (
        !record ||
        !sameOperation(command, record) ||
        record.fingerprint !== command.fingerprint
      )
        return;

      if (command.action === "consume") {
        if (record.phase === "completed")
          return { ...record, phase: "consumed" };

        return;
      }

      if (
        record.phase === "reserved" &&
        record.generation === command.generation
      )
        return { ...record, phase: "failed" };
    });

    return { ok };
  } catch {
    return { ok: false };
  }
}

type CloneOwner = CheckoutReservation & { path: string; operationId: string };

export async function beginCheckout(
  dataDir: string,
  command: CloneOwner,
  legacy: boolean,
) {
  const started = await changeOperation(dataDir, command, (record) => {
    if (legacy) {
      if (record && active(record)) return;

      return {
        target: targetKey(command.path),
        scope: scopeKey(command),
        instanceId,
        generation: command.generation,
        operationId: command.operationId,
        fingerprint: command.fingerprint,
        time: Date.now(),
        phase: "running",
      };
    }

    if (
      record?.phase !== "reserved" ||
      !sameOperation(command, record) ||
      record.instanceId !== instanceId ||
      record.generation !== command.generation ||
      record.fingerprint !== command.fingerprint ||
      Date.now() - record.time > reservationLifetime
    )
      return;

    return { ...record, phase: "running" };
  });

  if (started)
    liveWriters.set(targetKey(command.path), {
      operationId: command.operationId,
      listeners: new Set(),
    });

  return started;
}

export async function finishCheckout(
  dataDir: string,
  command: CloneOwner,
  result:
    | { phase: "unknown" | "failed" | "unowned" }
    | { phase: "completed"; fingerprint: string },
) {
  const key = targetKey(command.path);

  try {
    const changed = await changeOperation(dataDir, command, (record) => {
      if (
        record?.phase !== "running" ||
        record.instanceId !== instanceId ||
        !sameOperation(command, record) ||
        record.generation !== command.generation
      )
        return;

      return { ...record, ...result };
    });

    if (!changed) throw new Error("Checkout writer identity changed");
  } finally {
    const live = liveWriters.get(key);

    if (live?.operationId === command.operationId) {
      liveWriters.delete(key);

      for (const complete of live.listeners) complete();
    }
  }
}

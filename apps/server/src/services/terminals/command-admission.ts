import { createHash } from "node:crypto";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import {
  commandAdmissions as claims,
  createTerminalSession,
  getTerminalSession,
  terminalSessions,
  updateTerminalSession,
  type DbConnection,
  type TerminalSessionRow,
} from "@omnyo/db";
import type { TerminalSessionCloseReason } from "@omnyo/domain";
import { ApiError } from "../../errors.js";
import { afterCommit } from "../lib/after-commit.js";
import {
  isMaintenanceFrozen,
  isServerMoveSnapshotFenced,
} from "../server-move/freeze-state.js";

type Claim = typeof claims.$inferSelect;

type SessionInput = Parameters<typeof createTerminalSession>[1];

export const COMMAND_LIMIT_MS = 30 * 60_000;

const WAIT_LIMIT = 16;

const MAX_PAYLOAD_BYTES = 128 * 1024;

type Launch = (row: TerminalSessionRow) => Promise<void>;

interface Pending {
  launch: Launch;
  timer: NodeJS.Timeout;
  preparing: boolean;
}

export function eligibleCommands(
  rows: readonly Pick<Claim, "phase" | "mode" | "terminalId">[],
): string[] {
  const ready: string[] = [];

  if (rows.some((r) => r.phase === "uncertain")) return ready;

  for (const row of rows) {
    if (row.mode === "exclusive") {
      if (row === rows[0] && row.phase === "queued") ready.push(row.terminalId);
      break;
    }

    if (row.phase === "queued") ready.push(row.terminalId);
  }

  return ready;
}

export class CommandAdmission {
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly db: DbConnection,
    private readonly onExit: (session: TerminalSessionRow) => void,
    private readonly onError: (terminalId: string) => void,
  ) {}

  private waiting(hostId: string) {
    return this.db
      .select()
      .from(claims)
      .where(and(eq(claims.hostId, hostId), sql`${claims.phase} <> 'finished'`))
      .orderBy(asc(claims.position))
      .all();
  }

  get(id: string) {
    return this.db.select().from(claims).where(eq(claims.terminalId, id)).get();
  }

  existing(ownerId: string, operationId: string) {
    const row = this.db
      .select({ terminalId: claims.terminalId })
      .from(claims)
      .where(
        and(eq(claims.ownerId, ownerId), eq(claims.operationId, operationId)),
      )
      .get();

    return row
      ? getTerminalSession(this.db, {
          kind: "terminal",
          terminalId: row.terminalId,
        })
      : null;
  }

  submit(request: {
    session: SessionInput;
    admission: Pick<Claim, "operationId" | "mode">;
    ownerId: string;
    instanceId: string;
    bootId: string | null;
    identity: unknown;
    bind?: (terminalId: string) => void;
    check?: (session: TerminalSessionRow) => void;
    launch: Launch;
  }): TerminalSessionRow {
    const { admission, session, ownerId, instanceId, bootId } = request;
    const input = JSON.stringify(request.identity);

    if (!input || Buffer.byteLength(input) > MAX_PAYLOAD_BYTES)
      throw new ApiError(
        400,
        "invalid_request",
        "Managed command is too large",
      );
    const fingerprint = createHash("sha256").update(input).digest("hex");
    const deadline = Date.now() + COMMAND_LIMIT_MS;

    const result = this.db.transaction(
      (tx) => {
        const previous = tx
          .select()
          .from(claims)
          .where(
            and(
              eq(claims.ownerId, ownerId),
              eq(claims.operationId, admission.operationId),
            ),
          )
          .get();

        if (previous) {
          const row = getTerminalSession(tx, {
            kind: "terminal",
            terminalId: previous.terminalId,
          });

          if (!row || previous.fingerprint !== fingerprint)
            throw new ApiError(
              409,
              "command_conflict",
              "This operation ID was already used. Check the original command.",
            );
          request.check?.(row);

          return { existing: true, row };
        }

        const pending = this.waiting(session.hostId);

        if (pending.some((r) => r.phase === "uncertain"))
          throw new ApiError(
            409,
            "command_unverified",
            "An earlier command on this machine needs verified termination.",
          );

        if (pending.filter((r) => r.ownerId === ownerId).length >= WAIT_LIMIT)
          throw new ApiError(
            429,
            "command_queue_full",
            "Too many managed commands on this machine.",
          );

        const row = createTerminalSession(tx, {
          ...session,
          title: "Waiting for other work on this machine",
        });

        tx.insert(claims)
          .values({
            ownerId,
            hostId: row.hostId,
            terminalId: row.id,
            instanceId,
            bootId,
            mode: admission.mode,
            operationId: admission.operationId,
            fingerprint,
            deadline,
            phase: "queued",
          })
          .run();
        request.bind?.(row.id);
        request.check?.(row);

        return { existing: false, row };
      },
      { behavior: "immediate" },
    );

    const { row } = result;

    if (!result.existing) {
      const timer = setTimeout(() => {
        if (
          this.db.$client.open &&
          !isMaintenanceFrozen(this.db) &&
          !isServerMoveSnapshotFenced(this.db)
        )
          this.cancelQueued(row.id, "open-timeout");
      }, COMMAND_LIMIT_MS);

      timer.unref();
      this.pending.set(row.id, {
        launch: request.launch,
        timer,
        preparing: false,
      });
      this.schedule(row.hostId);
    }

    return row;
  }

  private schedule(hostId: string) {
    afterCommit(() =>
      queueMicrotask(() => {
        if (
          !this.db.$client.open ||
          !this.pending.size ||
          isMaintenanceFrozen(this.db) ||
          isServerMoveSnapshotFenced(this.db)
        )
          return;

        for (const id of eligibleCommands(this.waiting(hostId))) {
          const pending = this.pending.get(id);

          if (!pending || pending.preparing) continue;
          pending.preparing = true;

          const row = getTerminalSession(this.db, {
            kind: "terminal",
            terminalId: id,
          });

          if (!row || row.status !== "starting") {
            this.cancelQueued(id, "daemon-disconnect");
            continue;
          }

          void pending.launch(row).catch(() => {
            if (!this.db.$client.open) return;
            this.onError(id);
            this.cancelQueued(id, "open-timeout");
          });
        }
      }),
    );
  }

  dispatch(row: TerminalSessionRow): boolean {
    if (!this.pending.has(row.id)) return false;

    if (!eligibleCommands(this.waiting(row.hostId)).includes(row.id)) {
      this.cancelQueued(row.id, "daemon-disconnect");

      return false;
    }

    const changed = this.db
      .update(claims)
      .set({ phase: "active", dispatched: true })
      .where(
        and(
          eq(claims.terminalId, row.id),
          eq(claims.phase, "queued"),
          sql`${claims.deadline} > ${Date.now()}`,
          sql`exists (select 1 from ${terminalSessions} where ${terminalSessions.id} = ${row.id} and ${terminalSessions.status} = 'starting' and ${terminalSessions.daemonSessionId} = ${row.daemonSessionId})`,
        ),
      )
      .run();

    if (!changed.changes) {
      this.cancelQueued(row.id, "open-timeout");

      return false;
    }

    this.forget(row.id);

    return true;
  }

  private forget(id: string) {
    clearTimeout(this.pending.get(id)?.timer);
    this.pending.delete(id);
  }

  cancelQueued(
    id: string,
    reason: TerminalSessionCloseReason,
  ): TerminalSessionRow | null {
    const stopped = this.db.transaction(
      (tx) => {
        const released = tx
          .update(claims)
          .set({ phase: "finished" })
          .where(and(eq(claims.terminalId, id), eq(claims.phase, "queued")))
          .returning()
          .get();

        if (!released) return null;
        updateTerminalSession(tx, {
          scope: {
            kind: "terminal",
            terminalId: id,
            statuses: ["starting", "disconnected"],
          },
          update: {
            kind: "title",
            title:
              reason === "user"
                ? "Command cancelled before launch"
                : "Command could not start",
          },
        });

        const row = updateTerminalSession(tx, {
          scope: { kind: "terminal", terminalId: id },
          update: { kind: "exit", closeReason: reason, exitCode: null },
        });

        return { row, hostId: released.hostId };
      },
      { behavior: "immediate" },
    );

    if (!stopped) return null;
    this.forget(id);

    if (stopped.row) this.onExit(stopped.row);
    this.schedule(stopped.hostId);

    return stopped.row;
  }

  cancelling(id: string) {
    this.db
      .update(claims)
      .set({ phase: "cancelling" })
      .where(and(eq(claims.terminalId, id), eq(claims.phase, "active")))
      .run();
  }

  finish(id: string, confirmed: boolean) {
    const row = this.db
      .update(claims)
      .set({ phase: confirmed ? "finished" : "uncertain" })
      .where(
        and(
          eq(claims.terminalId, id),
          inArray(claims.phase, ["active", "cancelling", "uncertain"]),
        ),
      )
      .returning()
      .get();

    if (row) this.schedule(row.hostId);
  }

  recover(hostId: string, instanceId: string | null, bootId: string | null) {
    for (const row of this.waiting(hostId)) {
      if (row.phase === "queued") {
        if (!this.pending.has(row.terminalId))
          this.cancelQueued(row.terminalId, "daemon-disconnect");
        continue;
      }

      if (row.bootId && bootId && row.bootId !== bootId)
        this.finish(row.terminalId, true);
      else if (row.instanceId !== instanceId)
        this.finish(row.terminalId, false);
    }

    this.schedule(hostId);
  }

  resume() {
    if (!this.pending.size) return;
    const hosts = new Set<string>();

    for (const id of this.pending.keys()) {
      const claim = this.get(id);

      if (!claim || claim.phase !== "queued") {
        this.forget(id);
        continue;
      }

      if (claim.deadline <= Date.now()) this.cancelQueued(id, "open-timeout");
      else hosts.add(claim.hostId);
    }

    for (const hostId of hosts) this.schedule(hostId);
  }
  recoverUnsent() {
    const rows = this.db
      .select()
      .from(claims)
      .where(eq(claims.phase, "queued"))
      .all();

    for (const row of rows)
      if (!this.pending.has(row.terminalId))
        this.cancelQueued(row.terminalId, "daemon-disconnect");
  }

  forThread(threadId: string) {
    return this.db
      .select({ id: claims.terminalId })
      .from(claims)
      .innerJoin(terminalSessions, eq(terminalSessions.id, claims.terminalId))
      .where(
        and(
          eq(terminalSessions.threadId, threadId),
          ne(claims.phase, "finished"),
        ),
      )
      .all();
  }
}

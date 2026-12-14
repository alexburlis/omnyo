import {
  botAssignmentFences,
  botReservations,
  workAttemptThreads,
  workHandoffs,
  threadQuestions,
  threadWaits,
  pendingInteractions,
  getThread,
  isPrivateBotThread,
  nativeTerminalHeld,
  type DbConnection,
  type DbQueryConnection,
} from "@omnyo/db";
import type {
  WorkAssignmentCore,
  WorkAttemptBinding,
  WorkTransfer,
} from "@omnyo/plugin-sdk";
import { and, eq, inArray, ne, count, isNull } from "drizzle-orm";
import { ApiError } from "../../errors.js";

type AttemptCheck = Parameters<WorkAssignmentCore["register"]>[0];

const owners = new WeakMap<DbConnection, AttemptCheck>();

const pendingHandoffs = new WeakMap<DbConnection, Set<string>>();

const held = new WeakMap<DbConnection, Set<string>>();

function conflict(
  message = "Work assignment changed. Review the current assignment.",
): never {
  throw new ApiError(409, "invalid_request", message);
}

function key(taskId: string) {
  return "tasks:" + taskId;
}

function current(db: DbQueryConnection, taskId: string) {
  return db
    .select()
    .from(botAssignmentFences)
    .where(eq(botAssignmentFences.assignment, key(taskId)))
    .get();
}

function bindingFor(db: DbQueryConnection, threadId: string) {
  return db
    .select()
    .from(workAttemptThreads)
    .where(eq(workAttemptThreads.threadId, threadId))
    .get();
}

function underGate<T>(db: DbConnection, taskId: string, operation: () => T) {
  const active = held.get(db) ?? new Set<string>();
  held.set(db, active);

  if (active.has(taskId))
    conflict("A Work transfer or command is in progress.");
  active.add(taskId);

  try {
    return operation();
  } finally {
    active.delete(taskId);
  }
}

function uncertainHandoff(
  db: DbConnection,
  tx: DbQueryConnection,
  taskId: string,
) {
  const ids = tx
    .select({ id: workAttemptThreads.threadId })
    .from(workAttemptThreads)
    .where(eq(workAttemptThreads.taskId, taskId));

  return tx
    .select()
    .from(workHandoffs)
    .where(
      and(
        inArray(workHandoffs.threadId, ids),
        ne(workHandoffs.state, "settled"),
      ),
    )
    .all()
    .some(
      (row) =>
        row.state === "unknown" || !pendingHandoffs.get(db)?.has(row.requestId),
    );
}

function requireCurrent(
  db: DbConnection,
  tx: DbQueryConnection,
  binding: WorkAttemptBinding,
  phase: "bind" | "effect" = "effect",
) {
  const row = current(tx, binding.taskId);

  if (uncertainHandoff(db, tx, binding.taskId))
    conflict("A previous Work command needs reconciliation.");

  if (
    !row ||
    row.transfer !== null ||
    row.generation !== binding.generation ||
    row.fencedThrough >= binding.generation ||
    !owners.get(db)?.(binding, phase)
  )
    conflict();
}

export function checkWorkAttempt(
  db: DbConnection,
  threadId: string,
  tx: DbQueryConnection = db,
  questionIds?: string[],
) {
  const binding = bindingFor(tx, threadId);

  if (binding) requireCurrent(db, tx, binding);

  const stamp = binding
    ? JSON.stringify([binding.taskId, binding.generation, binding.attemptId])
    : null;

  if (questionIds) {
    const rows = tx
      .select({ stamp: threadQuestions.workBinding })
      .from(threadQuestions)
      .where(
        and(
          eq(threadQuestions.threadId, threadId),
          inArray(threadQuestions.id, questionIds),
        ),
      )
      .all();

    if (
      rows.length !== questionIds.length ||
      rows.some((row) => row.stamp !== stamp)
    )
      conflict();
  }

  return stamp;
}

export function withWorkGate<T>(
  db: DbConnection,
  threadId: string,
  send: () => T,
) {
  const binding = bindingFor(db, threadId);

  if (!binding) return send();

  return underGate(db, binding.taskId, () => {
    requireCurrent(db, db, binding);

    return send();
  });
}

export function submitWorkCommand<T>(
  db: DbConnection,
  threadId: string,
  requestId: string,
  send: () => Promise<T>,
  prepare: (tx: DbQueryConnection) => void,
): Promise<T> {
  const binding = bindingFor(db, threadId);

  if (!binding) {
    prepare(db);

    return send();
  }

  return underGate(db, binding.taskId, () => {
    db.transaction(
      (tx) => {
        requireCurrent(db, tx, binding);

        const written = tx
          .insert(workHandoffs)
          .values({ threadId, requestId, state: "submitted" })
          .onConflictDoNothing()
          .run();

        if (!written.changes)
          conflict(
            "This Work command already has a handoff. Reconcile it before continuing.",
          );

        prepare(tx);
      },
      { behavior: "immediate" },
    );
    const pending = pendingHandoffs.get(db) ?? new Set<string>();
    pendingHandoffs.set(db, pending);
    pending.add(requestId);

    const mark = (state: "settled" | "unknown") => {
      pending.delete(requestId);
      db.update(workHandoffs)
        .set({ state })
        .where(eq(workHandoffs.requestId, requestId))
        .run();
    };

    try {
      return send().then(
        (value) => {
          mark("settled");

          return value;
        },
        (error: unknown) => {
          mark("unknown");
          throw error;
        },
      );
    } catch (error) {
      mark("unknown");
      throw error;
    }
  });
}

export function workAssignmentCore(
  db: DbConnection,
  assertLive: () => void,
  activate: (run: () => void) => void = (run) => run(),
): WorkAssignmentCore {
  let registered: AttemptCheck | undefined;

  function live() {
    assertLive();

    if (!registered || owners.get(db) !== registered)
      conflict("Work must reconnect before changing an assignment.");
  }

  function inspect(taskId: string, generation: number) {
    live();

    const rows = db
      .select()
      .from(workAttemptThreads)
      .where(
        and(
          eq(workAttemptThreads.taskId, taskId),
          eq(workAttemptThreads.generation, generation),
        ),
      )
      .all();

    const ids = rows.map((r) => r.threadId);

    const questions = ids.length
      ? (db
          .select({ n: count() })
          .from(threadQuestions)
          .where(
            and(
              inArray(threadQuestions.threadId, ids),
              eq(threadQuestions.state, "open"),
            ),
          )
          .get()?.n ?? 0)
      : 0;

    const threads = ids.map((id) => getThread(db, id));

    const protectedRuns = ids.length
      ? db
          .select({
            threadId: botReservations.threadId,
            state: botReservations.state,
          })
          .from(botReservations)
          .where(
            and(
              inArray(botReservations.threadId, ids),
              isNull(botReservations.settledAt),
            ),
          )
          .all()
      : [];

    const running = new Set(
      threads
        .filter(
          (t) => t && ["active", "starting", "stopping"].includes(t.status),
        )
        .map((t) => t?.id),
    );

    for (const run of protectedRuns)
      if (
        run.threadId &&
        ["starting", "running", "stopping"].includes(run.state.phase)
      )
        running.add(run.threadId);
    const fence = current(db, taskId);

    return {
      questions,
      running: running.size,
      uncertain:
        (fence?.generation ?? 0) !== generation ||
        !!fence?.transfer ||
        protectedRuns.some((run) => run.state.phase === "starting") ||
        nativeTerminalHeld(db, ids) ||
        uncertainHandoff(db, db, taskId) ||
        threads.some((t) => !t || t.deletedAt !== null),
      attempts: [...new Set(rows.map((r) => r.attemptId))],
    };
  }

  function transition(
    { taskId, generation, transferId }: WorkTransfer,
    phase: "fence" | "activate",
  ) {
    live();
    underGate(db, taskId, () =>
      db.transaction(
        (tx) => {
          const row = current(tx, taskId);

          if (
            row?.generation === generation + 1 &&
            row.activatedTransfer === transferId &&
            row.transfer === null
          )
            return;

          if ((row?.generation ?? 0) !== generation || !transferId) conflict();

          if (phase === "fence") {
            if (row?.transfer === transferId) return;

            if (row?.transfer || inspect(taskId, generation).uncertain)
              conflict();

            if (!row) {
              tx.insert(botAssignmentFences)
                .values({
                  assignment: key(taskId),
                  generation,
                  transfer: transferId,
                  fencedThrough: generation,
                  revision: 1,
                })
                .run();
            } else {
              tx.update(botAssignmentFences)
                .set({
                  transfer: transferId,
                  fencedThrough: generation,
                  revision: row.revision + 1,
                })
                .where(eq(botAssignmentFences.assignment, row.assignment))
                .run();
            }

            const ids = tx
              .select({ id: workAttemptThreads.threadId })
              .from(workAttemptThreads)
              .where(
                and(
                  eq(workAttemptThreads.taskId, taskId),
                  eq(workAttemptThreads.generation, generation),
                ),
              );

            tx.update(threadQuestions)
              .set({ state: "withdrawn", updatedAt: Date.now() })
              .where(
                and(
                  inArray(threadQuestions.threadId, ids),
                  eq(threadQuestions.state, "open"),
                ),
              )
              .run();
          } else {
            if (!row || row.transfer !== transferId) conflict();
            tx.update(botAssignmentFences)
              .set({
                generation: generation + 1,
                transfer: null,
                activatedTransfer: transferId,
                revision: row.revision + 1,
              })
              .where(eq(botAssignmentFences.assignment, row.assignment))
              .run();
          }
        },
        { behavior: "immediate" },
      ),
    );
  }

  return {
    register(check) {
      assertLive();
      registered = (b, phase) => {
        assertLive();

        return check(b, phase);
      };

      const owner = registered;
      activate(() => owners.set(db, owner));

      return () => {
        if (owners.get(db) === owner) owners.delete(db);
      };
    },
    canShareThread(threadId) {
      assertLive();
      const thread = getThread(db, threadId);

      return (
        !!thread &&
        thread.deletedAt === null &&
        !bindingFor(db, threadId) &&
        !isPrivateBotThread(db, threadId)
      );
    },
    inspect,
    reviewHolds(taskId) {
      live();

      const attempts = db
        .select({ id: workAttemptThreads.threadId })
        .from(workAttemptThreads)
        .where(eq(workAttemptThreads.taskId, taskId));

      const waits = db
        .selectDistinct({ threadId: threadWaits.threadId })
        .from(threadWaits)
        .where(
          and(
            inArray(threadWaits.threadId, attempts),
            ne(threadWaits.status, "closed"),
          ),
        )
        .all();

      const approvals = db
        .selectDistinct({ threadId: pendingInteractions.threadId })
        .from(pendingInteractions)
        .where(
          and(
            inArray(pendingInteractions.threadId, attempts),
            inArray(pendingInteractions.status, ["pending", "resolving"]),
          ),
        )
        .all();

      const questions = db
        .selectDistinct({ threadId: threadQuestions.threadId })
        .from(threadQuestions)
        .where(
          and(
            inArray(threadQuestions.threadId, attempts),
            eq(threadQuestions.state, "open"),
          ),
        )
        .all();

      return [
        ...waits.map(({ threadId }) => ({ kind: "wait" as const, threadId })),
        ...approvals.map(({ threadId }) => ({
          kind: "approval" as const,
          threadId,
        })),
        ...questions.map(({ threadId }) => ({
          kind: "question" as const,
          threadId,
        })),
      ];
    },
    assertAttempt(binding) {
      live();
      const saved = bindingFor(db, binding.threadId);

      if (
        !saved ||
        saved.taskId !== binding.taskId ||
        saved.attemptId !== binding.attemptId ||
        saved.generation !== binding.generation
      )
        conflict();
      requireCurrent(db, db, saved);
    },
    bindAttempt(binding) {
      live();
      underGate(db, binding.taskId, () =>
        db.transaction(
          (tx) => {
            const thread = getThread(tx, binding.threadId);

            if (!thread || thread.deletedAt !== null) conflict();
            requireCurrent(db, tx, binding, "bind");
            const saved = bindingFor(tx, binding.threadId);

            if (saved) {
              if (
                saved.attemptId !== binding.attemptId ||
                saved.taskId !== binding.taskId ||
                saved.generation !== binding.generation
              )
                conflict();

              return;
            }

            if (nativeTerminalHeld(tx, [binding.threadId]))
              conflict(
                "Return the native terminal to chat before assigning this attempt.",
              );
            tx.insert(workAttemptThreads).values(binding).run();
          },
          { behavior: "immediate" },
        ),
      );
    },
    reserve(transfer, save) {
      live();
      underGate(db, transfer.taskId, () => {
        const row = current(db, transfer.taskId);

        if (
          (row?.generation ?? 0) !== transfer.generation ||
          row?.transfer ||
          inspect(transfer.taskId, transfer.generation).uncertain
        )
          conflict();
        save();
      });
    },
    fenceGeneration: (transfer) => transition(transfer, "fence"),
    activateGeneration: (transfer) => transition(transfer, "activate"),
  };
}

import type Database from "better-sqlite3";
import {
  readable,
  eligible,
  type LiveEvidence,
  hash,
  terminal,
  validateResult,
  type Submission,
  type Terminal,
} from "./pr-investigation-contract.js";

export type Completion =
  | { kind: "running"; worker: string }
  | { kind: "terminal"; worker: string; receiptId: string; terminal: Terminal }
  | { kind: "verified-nonstart" };

type Row = {
  issued: number;
  worker: string;
  result: string | null;
  settlement_id: string | null;
};

export function createInvestigationReceipts(db: Database.Database) {
  function row(input: Submission) {
    return db
      .prepare<[string, string, string], Row>(
        `SELECT issued,worker,result,settlement_id FROM bot_investigation_completions
       WHERE operation_id=? AND binding=? AND host_identity=?`,
      )
      .get(input.operationId, hash(input), input.intent.hostIdentity);
  }

  function requireRoot(input: Submission, worker: string) {
    const found = row(input);

    if (!found || found.worker !== worker)
      throw new Error("Unmatched investigation worker.");

    return found;
  }

  function retainedSummary(input: Submission, live: LiveEvidence) {
    const { intent, operationId } = input;
    const found = row(input);

    if (
      !found?.issued ||
      !found.result ||
      !found.settlement_id ||
      hash(intent) !== input.intentDigest ||
      intent.reference.kind !== "private" ||
      intent.confinement.kind !== "approved-edit" ||
      !readable(intent, live)
    )
      throw new Error("The protected investigation is unavailable.");

    const { outcome, result } = validateResult(
      intent,
      terminal.parse(JSON.parse(found.result)),
    );

    if (outcome !== "completed" || result?.kind !== "patch")
      throw new Error("The investigation did not produce a tested patch.");

    return {
      requestId: intent.reference.requestId,
      workspaceId: intent.workspaceId,
      principalId: intent.ownerId,
      projectId: intent.projectId,
      assignmentId: intent.assignmentId,
      generation: intent.generation,
      audience: intent.audience,
      repositoryId: intent.repositoryId,
      repo: intent.repo,
      number: intent.prNumber,
      baseSha: intent.head,
      head: intent.head,
      patchDigest: result.diffDigest,
      checks: result.tests.map((test, index) => ({
        name:
          "Check " +
          (index + 1) +
          " · " +
          (test.argv[0]?.split(/[\\/]/).at(-1)?.slice(0, 96) || "test"),
        result: "passed" as const,
        head: intent.head,
        patchDigest: result.diffDigest,
      })),
      source: {
        kind: "retained" as const,
        operationId,
        receiptId: found.settlement_id,
        reference: result.retained,
        hostId: intent.hostId,
        hostIdentity: intent.hostIdentity,
        connection: intent.connection,
        tree: result.tree,
        files: result.files,
      },
    };
  }

  return {
    // INVARIANT: Called inside Core's protected submission transaction, before dispatch.
    accept(input: Submission, worker: string) {
      if (
        !db.inTransaction ||
        !worker ||
        hash(input.intent) !== input.intentDigest
      )
        throw new Error(
          "Missing investigation acceptance transaction or binding.",
        );
      db.prepare(`INSERT INTO bot_investigation_completions
        (operation_id,binding,worker,host_identity) VALUES (?,?,?,?)
        ON CONFLICT(operation_id) DO NOTHING`).run(
        input.operationId,
        hash(input),
        worker,
        input.intent.hostIdentity,
      );
      requireRoot(input, worker);
    },

    issueWorker(input: Submission, worker: string) {
      return (
        db
          .prepare(`UPDATE bot_investigation_completions SET issued=1
        WHERE operation_id=? AND worker=? AND binding=? AND issued=0 AND settlement_id IS NULL`)
          .run(input.operationId, worker, hash(input)).changes === 1
      );
    },

    retainedSummary,
    retained(input: Submission, live: LiveEvidence) {
      if (!eligible(input.intent, live))
        throw new Error("The protected investigation is unavailable.");

      return retainedSummary(input, live);
    },

    lookup(input: Submission): Completion | null {
      const found = row(input);

      if (!found) return null;

      if (!found.result || !found.settlement_id)
        return { kind: "running", worker: found.worker };

      return {
        kind: "terminal",
        worker: found.worker,
        receiptId: found.settlement_id,
        terminal: terminal.parse(JSON.parse(found.result)),
      };
    },

    // INVARIANT: Register before launching any child. A detached reply never calls settleEffect.
    registerEffect: db.transaction(
      (input: Submission, worker: string, effectId: string) => {
        if (
          requireRoot(input, worker).result ||
          !effectId ||
          worker === effectId
        )
          throw new Error("Cannot attach this command.");
        db.prepare(
          "INSERT INTO bot_investigation_effects(effect_id,operation_id) VALUES (?,?)",
        ).run(effectId, input.operationId);
      },
    ),

    settleEffect: db.transaction(
      (
        input: Submission,
        worker: string,
        effectId: string,
        outcome: Terminal["outcome"],
      ) => {
        requireRoot(input, worker);

        if (
          !db
            .prepare(`UPDATE bot_investigation_effects SET outcome=? WHERE effect_id=?
        AND operation_id=? AND (outcome IS NULL OR outcome=?)`)
            .run(outcome, effectId, input.operationId, outcome).changes
        )
          throw new Error("Unmatched command settlement.");
      },
    ),

    // INVARIANT: Only the durable host settlement handler calls this, in the slot-release transaction.
    finish: db.transaction(
      (
        input: Submission,
        worker: string,
        receiptId: string,
        value: Terminal,
      ) => {
        const found = requireRoot(input, worker);

        if (!receiptId) throw new Error("Host settlement required.");
        const result = validateResult(input.intent, value);

        if (found.result) {
          if (
            found.settlement_id !== receiptId ||
            hash(JSON.parse(found.result)) !== hash(result)
          )
            throw new Error("Conflicting terminal receipt.");

          return;
        }

        const effects = db
          .prepare<[string], { outcome: Terminal["outcome"] | null }>(
            "SELECT outcome FROM bot_investigation_effects WHERE operation_id=?",
          )
          .all(input.operationId);

        if (
          effects.some(
            (e) =>
              !e.outcome ||
              (result.outcome === "completed" && e.outcome !== "completed"),
          )
        )
          throw new Error("Wait for matching command settlement.");
        db.prepare(`UPDATE bot_investigation_completions SET result=?,settlement_id=?
        WHERE operation_id=?`).run(
          JSON.stringify(result),
          receiptId,
          input.operationId,
        );
      },
    ),
  };
}

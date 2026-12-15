import { createHash } from "node:crypto";
import type { Db } from "./data.js";
import type { HomeReceipt, HomeSubmission, HomePorts } from "./bot-home.js";
import type {
  HomeAnswer,
  HomeDependency,
  HomeCheckpoint,
} from "./bot-home-contract.js";

type Key = Pick<
  HomeSubmission,
  "submissionId" | "ownerId" | "homeId" | "digest"
>;

export type AskIntent = {
  operationKey: string;
  workspaceId: string;
  assignmentId: string;
  generation: number;
  roleRevision: number;
  projectId: string;
  audience: string;
  destination: string;
  contextDigest: string;
  operationDigest: string;
  purpose: string;
  kind: string;
  mode: string;
  attemptId: string;
  parentId: string | null;
  rootId: string | null;
  rule: unknown;
};

type Receipt = {
  requestId: string;
  digest: string;
  threadId: string | null;
  queuedMessageId: string | null;
  lastContact: number | null;
  state:
    | { phase: "queued" | "starting" | "running" | "stopping" }
    | { phase: "waiting"; reason: string }
    | {
        phase: "terminal";
        outcome: "completed" | "failed" | "stopped" | "unstarted";
      };
};

export interface DeliveryOwners<I extends AskIntent> {
  core: {
    submit(input: {
      intent: I;
      text: string;
      threadId: string | null;
    }): Promise<Receipt | { unsubmitted: true }>;
    lookupReceipt(intent: I): Promise<Receipt | null>;
  };
  prepare(input: HomeSubmission, operationDigest: string): Promise<I>;
  abandon?(intent: I): Promise<void>;
  readResult(
    key: Key,
    requestId: string,
  ): {
    answer: HomeAnswer;
    dependencies: HomeDependency[];
    checkpoint?: HomeCheckpoint;
    placement: string;
  } | null;
}

export function createHomeDelivery<I extends AskIntent>(
  db: Db,
  owners: DeliveryOwners<I>,
): Pick<HomePorts, "submit" | "lookupReceipt"> {
  db.prepare(`UPDATE bot_requests SET phase='failed', reason=?
    WHERE phase IN ('submitting','unknown') AND core_intent IS NULL
      AND core_id IS NULL AND core_digest IS NULL AND receipt_revision=-1`).run(
    "The question was not submitted. Review it before retrying.",
  );

  const match =
    "id=@submissionId AND home_id=@homeId AND owner=@ownerId AND digest=@digest";

  function nextRevision(key: Key) {
    const row = db
      .prepare<[Key], { n: number }>(
        `UPDATE bot_requests SET core_revision=core_revision+1 WHERE ${match} RETURNING core_revision AS n`,
      )
      .get(key);

    if (!row) throw new Error("Missing private submission.");

    return row.n;
  }

  function project(key: Key, receipt: Receipt, sequence: number): HomeReceipt {
    const { requestId, digest, threadId, state } = receipt;

    if (
      !requestId ||
      !digest ||
      !db
        .prepare(`UPDATE bot_requests SET core_id=@requestId,core_digest=@coreDigest
     WHERE ${match} AND (core_id IS NULL OR (core_id=@requestId AND core_digest=@coreDigest))`)
        .run({ ...key, requestId, coreDigest: digest }).changes
    )
      throw new Error("Unmatched Core receipt.");

    const revision =
      state.phase === "terminal" ? Number.MAX_SAFE_INTEGER : sequence;

    const base = { ...key, revision };

    if (state.phase === "waiting")
      return { ...base, phase: "held", reason: state.reason };

    if (
      state.phase === "terminal" &&
      (state.outcome === "failed" || state.outcome === "unstarted")
    )
      return {
        ...base,
        phase: "failed",
        ...(threadId && receipt.queuedMessageId && { threadId }),
        reason:
          state.outcome === "failed"
            ? "Run failed. Review the question before retrying."
            : "The worker did not start.",
      };

    if (!threadId || !receipt.queuedMessageId)
      throw new Error("Missing private submission receipt.");

    const bound = {
      ...base,
      threadId,
      placement:
        db
          .prepare<[Key], { placement: string | null }>(
            `SELECT placement FROM bot_requests WHERE ${match}`,
          )
          .get(key)?.placement ?? "Protected workspace",
      dependencies: [],
    };

    if (state.phase === "terminal") {
      if (state.outcome === "stopped") return { ...bound, phase: "stopped" };
      const result = owners.readResult(key, requestId);

      if (!result)
        return {
          ...base,
          revision: revision - 1,
          phase: "held",
          reason: "The worker finished. Check the original result receipt.",
        };

      return { ...bound, ...result, phase: "completed" };
    }

    if (state.phase === "stopping")
      return {
        ...base,
        phase: "held",
        reason: "Waiting for stop confirmation.",
      };

    return {
      ...bound,
      phase: state.phase === "running" ? "running" : "accepted",
    };
  }

  return {
    async submit(input, recheck) {
      const { submissionId, ownerId, homeId, digest, threadId, context } =
        input;

      const key = { submissionId, ownerId, homeId, digest };
      const { draft, excerpt } = context;

      const text = JSON.stringify({
        role: context.role,
        question: draft.question,
        excerpt,
      });

      const operationDigest = createHash("sha256")
        .update(JSON.stringify({ text, threadId }))
        .digest("hex");

      let intent: I;

      try {
        intent = await owners.prepare(input, operationDigest);

        if (!recheck()) {
          await owners.abandon?.(intent);
          throw new Error("Access changed.");
        }
      } catch {
        return {
          ...key,
          revision: 0,
          phase: "failed",
          reason:
            "The question was not submitted. Review access and placement before retrying.",
        };
      }

      if (
        intent.operationKey !== submissionId ||
        intent.attemptId !== submissionId ||
        intent.workspaceId !== context.workspaceId ||
        intent.projectId !== draft.target.projectId ||
        intent.assignmentId !== draft.target.assignmentId ||
        intent.generation !== draft.target.generation ||
        String(intent.roleRevision) !== draft.roleRevision ||
        intent.audience !== context.audience ||
        intent.destination !== homeId ||
        intent.contextDigest !== digest ||
        intent.operationDigest !== operationDigest ||
        intent.purpose !== "private-ask" ||
        intent.kind !== "turn" ||
        intent.mode !== "interactive" ||
        intent.parentId !== null ||
        intent.rootId !== null ||
        intent.rule !== null
      )
        return {
          ...key,
          revision: 0,
          phase: "failed",
          reason: "Private request changed. Review it before retrying.",
        };

      const saved = db
        .prepare(`UPDATE bot_requests SET core_intent=@intent
       WHERE ${match} AND phase='submitting' AND core_intent IS NULL`)
        .run({ ...key, intent: JSON.stringify(intent) });

      if (saved.changes !== 1)
        throw new Error("Check the original submission.");
      const sequence = nextRevision(key);

      const receipt = await owners.core.submit({ intent, text, threadId });

      if ("unsubmitted" in receipt)
        return {
          ...key,
          revision: sequence,
          phase: "failed",
          reason:
            "The question was not admitted. Check access and the selected host before retrying.",
        };

      return project(key, receipt, sequence);
    },
    async lookupReceipt(key) {
      const row = db
        .prepare<[Key], { core_intent: string | null }>(
          `SELECT core_intent FROM bot_requests WHERE ${match}`,
        )
        .get(key);

      if (!row?.core_intent) return null;
      const sequence = nextRevision(key);

      const receipt = await owners.core.lookupReceipt(
        JSON.parse(row.core_intent),
      );

      return receipt ? project(key, receipt, sequence) : null;
    },
  };
}

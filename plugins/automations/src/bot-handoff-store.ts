import { createHash } from "node:crypto";
import { z } from "zod";
import type { Db } from "./data.js";
import {
  childPhase,
  handoffPhase,
  handoffPlan,
  handoffResult,
  workerReceipt,
  type HandoffAuthority,
  type HandoffPlan,
  type HandoffRequest,
} from "./bot-handoff-contract.js";

export const botHandoffMigration = `
CREATE TABLE bot_handoff_roots (
  project TEXT NOT NULL, correlation TEXT NOT NULL, identity TEXT NOT NULL,
  remaining INTEGER NOT NULL CHECK(remaining >= 0),
  PRIMARY KEY (project, correlation)
);
CREATE TABLE bot_handoffs (
  id TEXT PRIMARY KEY NOT NULL, plan TEXT NOT NULL, phase TEXT NOT NULL,
  blocked TEXT, withdrawal TEXT NOT NULL DEFAULT 'none',
  results TEXT NOT NULL DEFAULT '[]', settlement TEXT NOT NULL DEFAULT 'pending'
);
CREATE INDEX bot_handoff_pending ON bot_handoffs(settlement);
CREATE TABLE bot_handoff_children (
  operation TEXT PRIMARY KEY NOT NULL,
  batch TEXT NOT NULL REFERENCES bot_handoffs(id), ordinal INTEGER NOT NULL,
  project TEXT NOT NULL, correlation TEXT NOT NULL, parent TEXT NOT NULL,
  source TEXT NOT NULL, target TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending', receipt TEXT,
  UNIQUE (batch, ordinal),
  UNIQUE (project, correlation, parent, source, target),
  FOREIGN KEY(project, correlation) REFERENCES bot_handoff_roots(project, correlation)
);`;

const child = z.object({
  operation: z.string(),
  ordinal: z.int(),
  target: z.string(),
  state: childPhase,
  receipt: z
    .string()
    .nullable()
    .transform((value) =>
      value === null ? null : workerReceipt.parse(JSON.parse(value)),
    ),
});

export type HandoffChild = z.infer<typeof child>;

const batch = z.object({
  id: z.string(),
  phase: handoffPhase,
  blocked: z.literal("loop").nullable(),
  withdrawal: z.enum(["none", "pending", "confirmed"]),
  plan: z.string().transform((value) => handoffPlan.parse(JSON.parse(value))),
  results: z
    .string()
    .transform((value) => handoffResult.array().parse(JSON.parse(value))),
});

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function sameScope(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

const rootParent = "root";

export function readHandoff(db: Db, id: string) {
  const row = db.prepare("SELECT * FROM bot_handoffs WHERE id = ?").get(id);

  if (!row) throw new Error("Handoff unavailable.");

  const children = db
    .prepare(
      "SELECT * FROM bot_handoff_children WHERE batch = ? ORDER BY ordinal",
    )
    .all(id);

  return { ...batch.parse(row), children: child.array().parse(children) };
}

export type Handoff = ReturnType<typeof readHandoff>;

function parentOf(db: Db, operation: string) {
  const row = db
    .prepare("SELECT batch FROM bot_handoff_children WHERE operation = ?")
    .pluck()
    .get(operation);

  if (typeof row !== "string") throw new Error("Unknown handoff origin.");

  return readHandoff(db, row);
}

export function lineage(db: Db, plan: HandoffPlan) {
  const plans = [plan];

  if (plan.parent !== rootParent) plans.push(parentOf(db, plan.parent).plan);

  return plans;
}

function inheritance(db: Db, threadId: string, authority: HandoffAuthority) {
  const { origin, source } = authority;

  if (origin.kind === "root") {
    return {
      parent: rootParent,
      correlation: origin.correlation,
      budgetId: origin.budgetId,
      visited: [source.botId],
      permissions: source.actions,
      deadline: origin.startedAt + 15 * 60_000,
      allowance: source.transfers,
    };
  }

  const parent = parentOf(db, origin.operationId);
  const peer = parent.plan.authority.recipients[0]!.peer;
  const receipt = parent.children[0]?.receipt;

  if (parent.plan.request.kind !== "peer" || parent.plan.parent !== rootParent)
    throw new Error("No further transfers allowed.");

  if (
    !receipt ||
    receipt.submissionId !== origin.submissionId ||
    receipt.invocationId !== origin.invocationId ||
    receipt.workerId !== threadId ||
    !sameScope(source, peer)
  )
    throw new Error("Handoff origin changed.");

  return {
    parent: origin.operationId,
    correlation: parent.plan.correlation,
    budgetId: parent.plan.budgetId,
    visited: [...parent.plan.visited, source.botId],
    permissions: parent.plan.permissions[0]!,
    deadline: parent.plan.deadline,
    allowance: parent.plan.allowance - 1,
  };
}

export function makeHandoffPlan(
  db: Db,
  threadId: string,
  request: HandoffRequest,
  authority: HandoffAuthority,
) {
  const { source, recipients, selection } = authority;
  const targets = request.kind === "peer" ? [request.target] : request.targets;

  if (
    selection.id !== request.selectionId ||
    targets.length !== recipients.length ||
    new Set(targets).size !== targets.length ||
    new Set(recipients.map(({ peer }) => peer.botId)).size !== targets.length
  )
    throw new Error("Choose distinct recipients and a current excerpt.");

  const prior = inheritance(db, threadId, authority);

  if (request.kind === "broadcast" && prior.parent !== rootParent)
    throw new Error("Only the original requester can broadcast.");

  let allowance = Math.min(
    request.kind === "peer" ? 2 : 3,
    prior.allowance,
    source.transfers,
  );

  let deadline = Math.min(prior.deadline, source.deadline);
  const size = Array.from(selection.text).length;

  const permissions = recipients.map(({ peer, edge }, index) => {
    if (
      peer.assignmentId !== targets[index] ||
      edge.source !== source.assignmentId ||
      edge.target !== peer.assignmentId ||
      edge.purpose !== request.purpose ||
      edge.audienceId !== source.scope.audienceId ||
      !sameScope(peer.scope, source.scope)
    )
      throw new Error("This handoff is outside the approved scope.");

    if (prior.visited.includes(peer.botId)) {
      if (prior.parent !== rootParent)
        db.prepare(
          "UPDATE bot_handoffs SET blocked='loop' WHERE phase='active' AND id=(SELECT batch FROM bot_handoff_children WHERE operation=?)",
        ).run(prior.parent);
      throw new Error("This handoff would form a loop.");
    }

    if (
      size >
      Math.min(
        4000,
        source.maxCharacters,
        peer.maxCharacters,
        edge.maxCharacters,
      )
    )
      throw new Error("The excerpt is too long. Select a smaller excerpt.");

    deadline = Math.min(deadline, peer.deadline);

    if (request.kind === "peer")
      allowance = Math.min(allowance, peer.transfers);
    else if (peer.transfers < 1)
      throw new Error("Recipient has no transfers available.");

    return prior.permissions.filter(
      (action) =>
        source.actions.includes(action) &&
        peer.actions.includes(action) &&
        edge.actions.includes(action),
    );
  });

  if (allowance < targets.length) throw new Error("Insufficient transfers.");

  return handoffPlan.parse({
    threadId,
    request,
    authority,
    ...prior,
    permissions,
    deadline,
    allowance,
  });
}

export function saveReview(db: Db, plan: HandoffPlan) {
  const id = digest(plan);

  db.prepare(
    "INSERT INTO bot_handoffs(id, plan, phase) VALUES (?, ?, 'review') ON CONFLICT(id) DO NOTHING",
  ).run(id, JSON.stringify(plan));

  return readHandoff(db, id);
}

function rootKey(plan: HandoffPlan) {
  return [plan.authority.source.scope.projectId, plan.correlation] as const;
}

export function transfersLeft(db: Db, plan: HandoffPlan) {
  const left = db
    .prepare(
      "SELECT remaining FROM bot_handoff_roots WHERE project=? AND correlation=?",
    )
    .pluck()
    .get(...rootKey(plan));

  return left === undefined
    ? plan.allowance
    : Math.min(plan.allowance, z.int().nonnegative().parse(left));
}

export function parentActive(db: Db, plan: HandoffPlan) {
  if (plan.parent === rootParent) return true;
  const parent = parentOf(db, plan.parent);

  return (
    parent.phase === "active" &&
    parent.children[0]?.state === "running" &&
    !parent.children[0].receipt?.reply
  );
}

export function reserveTransfers(db: Db, id: string, now: number) {
  return db
    .transaction(() => {
      const { plan, phase } = readHandoff(db, id);

      if (phase !== "review") return;

      const { source, recipients } = plan.authority;

      if (now >= plan.deadline || !parentActive(db, plan))
        throw new Error("Request is no longer active.");

      const key = rootKey(plan);
      const root = lineage(db, plan).at(-1)!;

      const identity = digest([
        root.threadId,
        root.authority.origin,
        root.authority.destination,
        root.authority.source,
      ]);

      const left = transfersLeft(db, plan);

      if (left < recipients.length) throw new Error("Insufficient transfers.");

      const outstanding = db
        .prepare(`SELECT 1 FROM bot_handoff_children c
        JOIN bot_handoffs h ON h.id=c.batch
        WHERE c.project=? AND c.correlation=? AND c.operation<>?
        AND h.settlement='pending' LIMIT 1`)
        .get(...key, plan.parent);

      if (outstanding)
        throw new Error("Wait for the existing handoff to settle.");

      const remaining = plan.request.kind === "broadcast" ? 0 : left - 1;

      const updated = db
        .prepare(`INSERT INTO bot_handoff_roots(project,correlation,identity,remaining)
      VALUES (?,?,?,?) ON CONFLICT(project,correlation) DO UPDATE SET remaining = excluded.remaining
      WHERE identity = excluded.identity`)
        .run(...key, identity, remaining);

      if (updated.changes !== 1) throw new Error("Root assignment changed.");

      const insert = db.prepare(`INSERT INTO bot_handoff_children
      (operation,batch,ordinal,project,correlation,parent,source,target) VALUES (?,?,?,?,?,?,?,?)`);

      recipients.forEach(({ peer }, ordinal) => {
        insert.run(
          digest([id, ordinal]),
          id,
          ordinal,
          ...key,
          plan.parent,
          source.assignmentId,
          peer.assignmentId,
        );
      });
      db.prepare("UPDATE bot_handoffs SET phase = 'active' WHERE id = ?").run(
        id,
      );
    })
    .immediate();
}

function persist(db: Db, handoff: Handoff) {
  if (
    (handoff.phase === "cancelled" || handoff.phase === "revoked") &&
    handoff.withdrawal === "none"
  )
    handoff.withdrawal = "pending";

  const finished =
    handoff.withdrawal !== "pending" &&
    !["active", "returning", "review"].includes(handoff.phase) &&
    handoff.children.every((row) =>
      ["completed", "failed", "stopped", "unavailable"].includes(row.state),
    );

  db.prepare(
    "UPDATE bot_handoffs SET phase=?, withdrawal=?, results=?, settlement=? WHERE id=?",
  ).run(
    handoff.phase,
    handoff.withdrawal,
    JSON.stringify(handoff.results),
    finished ? "resolved" : "pending",
    handoff.id,
  );

  const update = db.prepare(
    "UPDATE bot_handoff_children SET state=?, receipt=? WHERE operation=?",
  );

  for (const row of handoff.children) {
    update.run(
      row.state,
      row.receipt && JSON.stringify(row.receipt),
      row.operation,
    );
  }
}

export function changeHandoff(
  db: Db,
  id: string,
  change: (item: Handoff) => void,
) {
  return db
    .transaction(() => {
      const item = readHandoff(db, id);
      const before = JSON.stringify(item);
      change(item);

      if (JSON.stringify(item) !== before) persist(db, item);

      return item;
    })
    .immediate();
}

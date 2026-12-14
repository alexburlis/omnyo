import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Db } from "./data.js";
import {
  routingRule,
  routeState,
  type RouteState,
} from "./luna-routing-contract.js";
import type {
  RoutingFrame,
  RoutingOrigin,
  Proposal,
  RoutingSource,
} from "./luna-routing-policy.js";

export const routingMigration = `
  CREATE TABLE luna_routes (
    obligation TEXT NOT NULL, operation TEXT PRIMARY KEY, binding TEXT NOT NULL,
    phase TEXT NOT NULL, receipt TEXT, issued INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX luna_routes_owner ON luna_routes(obligation) WHERE phase != 'denied';
`;

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function obligationKey(frame: RoutingFrame) {
  return digest([
    frame.workspaceId,
    frame.projectId,
    frame.obligation,
    frame.authority.responsibility,
  ]);
}

const id = z.string().min(1);

const revision = z.int().positive();

const bindingSchema = z.strictObject({
  workspaceId: id,
  ownerId: id,
  projectId: id,
  reference: id,
  profileId: id,
  assignmentId: id,
  generation: revision,
  audienceId: id,
  audienceEpoch: z.int().nonnegative(),
  grantId: id,
  grantRevision: revision,
  coverageRevision: revision,
  mandateRevision: id,
  origin: z.enum(["interactive", "event", "scheduled"]),
  occurrenceId: id.nullable(),
  schedule: z
    .strictObject({
      id,
      version: revision,
      receipt: id,
      evidence: id,
      expiresAt: revision,
    })
    .optional(),
  correlation: id,
  budgetId: id,
  purpose: id,
  destination: id,
  deadline: revision,
  target: id,
  targetGeneration: revision,
  targetGrantRevision: revision,
  selectionId: id,
  rule: routingRule.extend({ approvalId: id }).nullable(),
  refs: z
    .array(
      z.strictObject({ ref: id, revision: id, grantRevision: id, binding: id }),
    )
    .min(1),
  excerptDigest: id,
  proof: id,
});

export type RouteBinding = z.infer<typeof bindingSchema>;

export function bindRoute(
  frame: RoutingFrame,
  evidence: RoutingSource[],
  origin: RoutingOrigin,
  plan: Pick<Proposal, "peer" | "rule" | "deadline">,
  occurrenceId: string | null = null,
): RouteBinding {
  const { peer, rule, deadline } = plan;

  const {
    remaining: _peerRemaining,
    available: _available,
    ...recipient
  } = peer;

  const { remaining: _rootRemaining, ...root } = frame.root;

  return bindingSchema.parse({
    workspaceId: frame.workspaceId,
    ownerId: frame.ownerId,
    projectId: frame.projectId,
    reference: frame.reference,
    profileId: frame.profileId,
    assignmentId: frame.assignmentId,
    generation: frame.generation,
    audienceId: frame.audienceId,
    audienceEpoch: frame.audienceEpoch,
    grantId: frame.grantId,
    grantRevision: frame.grantRevision,
    coverageRevision: frame.coverageRevision,
    mandateRevision: frame.mandateRevision,
    origin,
    occurrenceId,
    ...(frame.schedule && { schedule: frame.schedule }),
    correlation: frame.root.correlation,
    budgetId: frame.root.budgetId,
    purpose: frame.authority.responsibility,
    destination: frame.root.privateDestination,
    deadline,
    target: peer.id,
    targetGeneration: peer.generation,
    targetGrantRevision: peer.grantRevision,
    selectionId: frame.selection.id,
    rule: rule && {
      id: rule.id,
      revision: rule.revision,
      actionId: rule.actionId,
      actionRevision: rule.actionRevision,
      approvalId: rule.approvalId,
      ceiling: rule.ceiling,
    },
    refs: evidence.map(
      ({ ref, revision, grantRevision, source, claim, question }) => ({
        ref,
        revision,
        grantRevision,
        binding: digest([source, claim, question]),
      }),
    ),
    excerptDigest: digest(frame.selection.text),
    proof: digest([
      frame.obligation,
      frame.authority,
      frame.selection,
      recipient,
      rule,
      root,
      frame.requiredRefs,
      deadline,
    ]),
  });
}

const identity = z.strictObject({
  id,
  invocationId: id,
  operation: id,
  charged: z.int().min(0).max(1),
});

export type RouteReceipt = z.infer<typeof identity>;

const rowSchema = z.object({
  operation: id,
  obligation: id,
  issued: z.int(),
  phase: routeState,
  binding: z
    .string()
    .transform((value) => bindingSchema.parse(JSON.parse(value))),
  receipt: z
    .string()
    .transform((value) => identity.parse(JSON.parse(value)))
    .nullable(),
});

export type RouteRow = z.infer<typeof rowSchema>;

const finished = new Set<RouteState>([
  "stopped",
  "revoked",
  "delivered",
  "failed",
  "timeout",
  "takeover",
  "declined",
  "denied",
]);

export function terminal(row: RouteRow) {
  return finished.has(row.phase);
}

export function routeStore(db: Db, now: () => number) {
  const lookup = db.prepare("SELECT * FROM luna_routes WHERE operation=?");

  const find = db.prepare(
    "SELECT * FROM luna_routes WHERE obligation=? AND phase!='denied'",
  );

  function read(operation: string) {
    return rowSchema.parse(lookup.get(operation));
  }

  function active(key: string) {
    const row = find.get(key);

    return row ? rowSchema.parse(row) : null;
  }

  function claim(key: string, binding: RouteBinding) {
    return db
      .transaction(() => {
        const previous = active(key);

        if (previous) return null;
        const operation = randomUUID();

        db.prepare(
          "INSERT INTO luna_routes(obligation,operation,binding,phase,updated) VALUES(?,?,?,'reserving',?)",
        ).run(key, operation, JSON.stringify(binding), now());

        return read(operation);
      })
      .immediate();
  }

  function move(
    row: RouteRow,
    phase: RouteState,
    receipt: RouteReceipt | null = row.receipt,
  ) {
    if (terminal(row)) return row;

    if (
      receipt &&
      (receipt.operation !== row.operation ||
        (row.receipt &&
          (row.receipt.id !== receipt.id ||
            row.receipt.invocationId !== receipt.invocationId ||
            (row.receipt.charged !== receipt.charged &&
              !(
                row.issued &&
                row.receipt.charged === 0 &&
                receipt.charged === 1
              )))))
    )
      throw new Error("Unrelated Luna receipt.");

    db.prepare(
      "UPDATE luna_routes SET phase=?,receipt=?,updated=? WHERE operation=? AND phase=? AND receipt IS ?",
    ).run(
      phase,
      receipt && JSON.stringify(identity.parse(receipt)),
      now(),
      row.operation,
      row.phase,
      row.receipt && JSON.stringify(row.receipt),
    );

    return read(row.operation);
  }

  function claimSubmission(row: RouteRow) {
    const changed = db
      .prepare(
        "UPDATE luna_routes SET phase='submitting',issued=1,updated=? WHERE operation=? AND phase='reserved' AND issued=0",
      )
      .run(now(), row.operation);

    return changed.changes === 1 ? read(row.operation) : null;
  }

  function pending() {
    return db
      .prepare(
        "SELECT * FROM luna_routes WHERE phase NOT IN (" +
          Array.from(finished, () => "?").join(",") +
          ")",
      )
      .all(...finished)
      .map((row) => rowSchema.parse(row));
  }

  return { read, active, claim, claimSubmission, move, pending };
}

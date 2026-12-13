import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
  defineRpcContract,
  type ExperimentalPluginRpcHandlerContext as Context,
} from "@omnyo/plugin-sdk";
import { z } from "zod";

export const followMigration = `
CREATE TABLE github_review_heads (
  scope TEXT PRIMARY KEY, head TEXT NOT NULL, watch_epoch INTEGER NOT NULL, observed INTEGER NOT NULL, activity INTEGER NOT NULL,
  fingerprint TEXT NOT NULL, suspended TEXT, epoch INTEGER NOT NULL, decision TEXT,
  review TEXT NOT NULL, merge_sha TEXT, merged_at TEXT
);
CREATE TABLE github_review_operations (
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, target TEXT NOT NULL,
  kind TEXT NOT NULL, evidence TEXT NOT NULL, phase TEXT NOT NULL, receipt TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX github_review_held ON github_review_operations(target) WHERE phase='held';
CREATE INDEX github_review_scope ON github_review_operations(scope,target);
CREATE INDEX github_review_budget ON github_review_operations(target,kind,phase);
CREATE TABLE github_review_events (
  target TEXT NOT NULL, event TEXT NOT NULL, operation TEXT NOT NULL REFERENCES github_review_operations(id),
  PRIMARY KEY(target,event)
);`;

const id = z.string().min(1).max(256);

const sha = z.string().regex(/^[a-f0-9]{40}$/);

const instant = z.int().nonnegative();

const kind = z.enum(["comment", "ci", "conflict"]);

const ref = z.object({
  id,
  revision: id,
  kind,
  summary: z.string().max(4096),
  url: z.url(),
  at: instant,
});

const worker = z.object({ id, label: id });

const obligation = z.object({
  kind: z.enum(["worker", "approval", "wait", "draft", "question"]),
  id,
  revision: id,
  label: id,
  threadId: id.nullable(),
});

const timestamp = z.iso.datetime({ offset: true });

const deployment = z
  .object({
    environment: id,
    deploymentId: z.int().positive(),
    deploySha: sha,
    deployedAt: timestamp,
    ancestry: z.enum(["exact", "descendant"]),
    mergeSha: sha,
    mergedAt: timestamp,
  })
  .refine(
    (p) =>
      Date.parse(p.deployedAt) > Date.parse(p.mergedAt) &&
      (p.ancestry === "exact") === (p.mergeSha === p.deploySha),
  );

const merge = z.object({ sha, at: timestamp });

const linked = z.object({ key: id, stage: id, at: id });

const choice = z.enum(["keep", "take-over", "close-after-settlement"]);

const detail = z.object({
  watchId: id,
  project: id,
  head: sha,
  observedAt: instant,
  version: id,
  review: id,
  merge: merge.nullable(),
  work: linked.nullable(),
  deploymentSource: z
    .object({ id, revision: z.int().positive(), projectId: id, project: id, environment: id })
    .optional(),
  deployment: deployment.nullable(),
  history: z.array(deployment),
  workers: z.array(worker),
  obligations: z.array(obligation),
  events: z.array(ref),
  remaining: z.object({ comment: instant, cycles: instant }),
  hold: z.string().nullable(),
  canResume: z.boolean(),
  canTakeOver: z.boolean(),
  canClose: z.boolean(),
  held: id.nullable(),
  delivery: z.enum(["admitted", "verified-nonstart"]).nullable(),
  answer: z.string().max(4096).optional(),
  decision: choice.nullable(),
});

const reviewed = z.strictObject({ watchId: id, version: id });

const command = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("status") }),
  reviewed.extend({ kind: z.literal("check-deployment") }),
  reviewed.extend({ kind: z.literal("resume") }),
  reviewed.extend({ kind: z.literal("continue"), workerId: id, batch: kind }),
  reviewed.extend({ kind: z.literal("reconcile"), operationId: id }),
  reviewed.extend({ kind: z.literal("disposition"), choice }),
]);

export const followContract = defineRpcContract({
  reviewFollowUp: {
    input: z.strictObject({ repo: id, number: z.int().positive(), command }),
    output: z.object({ rows: z.array(detail) }),
  },
});

export type FollowCommand = z.infer<typeof command>;

export type FollowDetail = z.infer<typeof detail>;

type Input = z.infer<typeof followContract.reviewFollowUp.input>;

type Event = z.infer<typeof ref>;

export interface FollowObservation {
  principalId: string;
  workspaceId: string;
  assignmentId: string;
  generation: number;
  issuerRevision: number;
  grantId?: string;
  watchId: string;
  project: string;
  repo: string;
  repositoryId: number;
  number: number;
  prNodeId: string;
  head: string;
  watchEpoch: number;
  observedAt: number;
  freshUntil: number;
  complete: boolean;
  state: "open" | "draft" | "closed" | "merged";
  review: string;
  merge: FollowDetail["merge"];
  work: FollowDetail["work"];
  deploymentSource?: FollowDetail["deploymentSource"];
  refreshDeployment?: () => Promise<void>;
  deployment: FollowDetail["deployment"];
  history: FollowDetail["history"];
  workers: FollowDetail["workers"];
  obligations: FollowDetail["obligations"];
  canTakeOver: boolean;
  canClose: boolean;
  limits: { comment: number; cycles: number; hold: string | null };
  selfLogins: readonly string[];
  threads: readonly {
    id: string;
    resolved: boolean;
    comments: readonly {
      id: string;
      revision: string;
      author: string;
      at: number;
      summary: string;
      url: string;
      superseded: boolean;
    }[];
  }[];
  failures: readonly (Event & { kind: "ci" | "conflict" })[];
}

type Receipt =
  | { state: "unknown" }
  | { state: "admitted" | "verified-nonstart"; id: string; answer?: string };

const intentIdentity = z.object({
  operationId: id,
  watchId: id,
  principalId: id,
  workspaceId: id,
  assignmentId: id,
  generation: z.int().positive(),
  issuerRevision: z.int().positive(),
  repo: id,
  repositoryId: z.int().positive(),
  prNumber: z.int().positive(),
  prNodeId: id,
  head: sha,
  watchEpoch: z.int().positive(),
  version: id,
});

const intentSchema = z.discriminatedUnion("kind", [
  intentIdentity.extend({
    kind: z.literal("continue"),
    mode: z.literal("diagnose"),
    workerId: id,
    events: z.array(ref).min(1),
  }),
  intentIdentity.extend({
    kind: z.literal("disposition"),
    choice,
    obligations: z.array(obligation),
  }),
]);

export type FollowIntent = z.infer<typeof intentSchema>;

// Only the protected owner may supply observations, revalidate an intent at admission,
// and return durable receipts. No provider text or client input grants access.
export interface FollowOwner {
  current(
    principalId: string,
    repo: string,
    number: number,
    workspaceId: string,
  ): readonly FollowObservation[];
  refreshChecks(snapshot: FollowObservation): Promise<void>;
  submit(intent: FollowIntent, context: Context): Promise<Receipt>;
  receipt(operationId: string, context: Context): Promise<Receipt>;
}

type Head = {
  head: string;
  observed: number;
  watch_epoch: number;
  activity: number;
  fingerprint: string;
  suspended: string | null;
  epoch: number;
  decision: FollowDetail["decision"];
};

// Settlement needs event keys and the selected disposition, never the private comment text.
const receiptEvidence = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("continue"), keys: z.array(id).min(1) }),
  z.object({ kind: z.literal("disposition"), choice, head: sha, watchEpoch: z.int().positive() }),
]);

type Operation = { id: string; target: string; scope: string; evidence: string };

const digest = <T>(input: readonly T[]) =>
  createHash("sha256").update(JSON.stringify(input)).digest("hex");

const inactivity = 3 * 24 * 60 * 60 * 1000;

const eventKey = (event: Event) => digest([event.kind, event.id, event.revision]);

function outstanding(snapshot: FollowObservation) {
  const self = new Set(snapshot.selfLogins.map((login) => login.toLowerCase()));
  const events = new Map<string, Event>();

  const add = (event: Event) => {
    const source = new URL(event.url);

    if (source.origin !== "https://github.com" || source.username || source.password)
      throw new Error("Check the GitHub evidence link.");
    const key = JSON.stringify([event.kind, event.id]);
    const prior = events.get(key);

    if (!prior || prior.at < event.at) events.set(key, ref.parse(event));
  };

  for (const thread of snapshot.threads) {
    if (thread.resolved) continue;

    for (const comment of thread.comments) {
      if (comment.superseded || !comment.author || self.has(comment.author.toLowerCase())) continue;
      add({ ...comment, id: JSON.stringify([thread.id, comment.id]), kind: "comment" });
    }
  }

  for (const failure of snapshot.failures) add(failure);

  return [...events.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function reviewPrincipal(context: Context, now: number) {
  const user = context.experimental_callerUser;
  const session = context.experimental_humanActionContext;

  const workspaceId = id.safeParse(
    session && "ownerKey" in session ? session.ownerKey : undefined,
  ).data;

  if (
    context.experimental_caller.kind !== "client" ||
    context.callerSurface !== "app" ||
    context.experimental_signal.aborted ||
    user?.role !== "owner" ||
    !session?.ownerInteractive ||
    !session.sessionId ||
    !workspaceId ||
    workspaceId.trim() !== workspaceId ||
    !(session.expiresAt > now)
  )
    throw new Error("Open a verified owner session for private reviews.");

  return { user: user.userId, workspaceId };
}

export function createReviewFollowUp(db: Database.Database, owner: FollowOwner, clock = Date.now) {
  function observe(snapshot: FollowObservation, now: number) {
    const {
      watchId,
      principalId,
      assignmentId,
      generation,
      issuerRevision,
      repositoryId,
      prNodeId,
      head,
      watchEpoch,
      observedAt,
    } = snapshot;

    const scope = digest([
      snapshot.workspaceId,
      principalId,
      assignmentId,
      generation,
      watchId,
      repositoryId,
      prNodeId,
    ]);

    const target = digest([repositoryId, prNodeId, head]);

    const old = db
      .prepare<[string], Head>("SELECT * FROM github_review_heads WHERE scope=?")
      .get(scope);

    if (
      !principalId ||
      !assignmentId ||
      !prNodeId ||
      !Number.isSafeInteger(repositoryId) ||
      repositoryId <= 0 ||
      !Number.isSafeInteger(generation) ||
      generation < 1 ||
      !Number.isSafeInteger(issuerRevision) ||
      issuerRevision < 1 ||
      !Number.isSafeInteger(watchEpoch) ||
      watchEpoch < 1 ||
      (old && old.watch_epoch > watchEpoch) ||
      observedAt > now ||
      !Number.isSafeInteger(observedAt) ||
      (old && old.observed > observedAt)
    )
      throw new Error("Refresh the private watch before continuing.");
    const events = outstanding(snapshot);
    const merged = snapshot.state === "merged" ? snapshot.merge : null;
    const proof = deployment.safeParse(snapshot.deployment);

    const verified =
      merged &&
      proof.success &&
      proof.data.mergeSha === merged.sha &&
      proof.data.mergedAt === merged.at &&
      Date.parse(proof.data.deployedAt) <= now
        ? proof.data
        : null;

    const fingerprint = digest([
      head,
      snapshot.state,
      snapshot.review,
      snapshot.merge,
      events.map(eventKey),
    ]);

    const pushed = old && (old.head !== head || old.watch_epoch !== watchEpoch);
    const inactive = now - (old?.activity ?? observedAt) >= inactivity;

    const suspended = pushed
      ? "The head changed. Review the new commit."
      : (old?.suspended ??
        (inactive ? "Paused after three inactive days. Review fresh evidence." : null));

    const activity = old?.fingerprint === fingerprint ? old.activity : observedAt;

    const epoch =
      (old?.epoch ?? 0) + Number(old?.fingerprint !== fingerprint || old?.suspended !== suspended);

    const decision = pushed ? null : (old?.decision ?? null);
    db.prepare(`INSERT INTO github_review_heads(scope,head,watch_epoch,observed,activity,fingerprint,suspended,epoch,decision,review,merge_sha,merged_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(scope) DO UPDATE SET head=excluded.head,watch_epoch=excluded.watch_epoch,observed=excluded.observed,
      activity=excluded.activity,fingerprint=excluded.fingerprint,suspended=excluded.suspended,epoch=excluded.epoch,decision=excluded.decision,
      review=excluded.review,merge_sha=excluded.merge_sha,merged_at=excluded.merged_at`).run(
      scope,
      head,
      watchEpoch,
      observedAt,
      activity,
      fingerprint,
      suspended,
      epoch,
      decision,
      snapshot.review,
      merged?.sha ?? null,
      merged?.at ?? null,
    );

    const counts = db
      .prepare<
        [string],
        { kind: string; n: number }
      >(`SELECT kind,count(*) AS n FROM github_review_operations
      WHERE target=? AND phase='admitted' GROUP BY kind`)
      .all(target);

    const used = (name: string) => counts.find((row) => row.kind === name)?.n ?? 0;

    const remaining = {
      comment: Math.max(0, Math.min(10, snapshot.limits.comment) - used("comment")),
      cycles: Math.max(0, Math.min(3, snapshot.limits.cycles) - used("ci") - used("conflict")),
    };

    const pending = db
      .prepare<[string, string], Operation>(`SELECT * FROM github_review_operations
      WHERE (target=? OR scope=?) AND phase='held' LIMIT 1`)
      .get(target, scope);

    const delivery =
      db
        .prepare<[string, string], { phase: string }>(`SELECT phase FROM github_review_operations
      WHERE scope=? AND target=? AND phase<>'held' ORDER BY rowid DESC LIMIT 1`)
        .get(scope, target)?.phase ?? null;

    const seen = new Set(
      db
        .prepare<[string], { event: string }>(
          "SELECT event FROM github_review_events WHERE target=?",
        )
        .all(target)
        .map((r) => r.event),
    );

    const batch = events.filter((event) => !seen.has(eventKey(event)));
    const stale = !snapshot.complete || !(snapshot.freshUntil > now);

    const hold = pending
      ? "Delivery is unconfirmed. Check its receipt before continuing."
      : stale
        ? "Refresh the review and check evidence."
        : snapshot.state !== "open"
          ? "Only open, ready pull requests can continue."
          : (snapshot.limits.hold ??
            suspended ??
            (!remaining.comment || !remaining.cycles
              ? "The follow-up limit for this commit has been reached."
              : !snapshot.workers.length
                ? "No current worker. Review the assignment."
                : null));

    const version = digest([
      scope,
      snapshot.grantId,
      issuerRevision,
      watchEpoch,
      epoch,
      fingerprint,
      batch.map(({ at, ...event }) => (event.kind === "ci" ? event : { ...event, at })),
      remaining,
      pending?.id,
      snapshot.workers,
      snapshot.obligations,
      snapshot.limits,
      snapshot.work,
      snapshot.deploymentSource,
      verified,
      snapshot.canTakeOver,
      snapshot.canClose,
    ]);

    const row = detail.parse({
      ...snapshot,
      merge: merged,
      deployment: verified,
      events: batch,
      version,
      hold,
      remaining,
      decision,
      delivery,
      held: pending?.scope === scope ? pending.id : null,
      canResume:
        !!suspended && !pending && !stale && snapshot.state === "open" && !snapshot.limits.hold,
      canTakeOver: !pending && !stale && snapshot.canTakeOver,
      canClose: !pending && !stale && snapshot.canClose,
    });

    return { snapshot, scope, target, row, pending };
  }

  const settle = db.transaction((operation: Operation, receipt: Receipt) => {
    if (receipt.state === "unknown") return;
    const evidence = receiptEvidence.parse(JSON.parse(operation.evidence));

    const changed = db
      .prepare("UPDATE github_review_operations SET phase=?,receipt=? WHERE id=? AND phase='held'")
      .run(receipt.state, id.parse(receipt.id), operation.id).changes;

    if (!changed) return;

    if (receipt.state === "admitted") {
      if (evidence.kind === "continue") {
        const record = db.prepare(
          "INSERT INTO github_review_events(target,event,operation) VALUES(?,?,?)",
        );

        for (const key of evidence.keys) record.run(operation.target, key, operation.id);
      } else {
        db.prepare(
          "UPDATE github_review_heads SET decision=? WHERE scope=? AND head=? AND watch_epoch=?",
        ).run(evidence.choice, operation.scope, evidence.head, evidence.watchEpoch);
      }
    }

    db.prepare("UPDATE github_review_heads SET epoch=epoch+1 WHERE scope=?").run(operation.scope);
  });

  return async function follow(input: Input, context: Context) {
    function load() {
      const now = clock();
      const { user, workspaceId } = reviewPrincipal(context, now);

      return owner.current(user, input.repo, input.number, workspaceId).map((snapshot) => {
        if (
          snapshot.principalId !== user ||
          snapshot.workspaceId !== workspaceId ||
          snapshot.repo.toLowerCase() !== input.repo.toLowerCase() ||
          snapshot.number !== input.number
        )
          throw new Error("The pull request is outside this watch.");

        return observe(snapshot, now);
      });
    }

    const { command } = input;

    function select(review: Exclude<FollowCommand, { kind: "status" }>) {
      const selection = load().find((item) => item.row.watchId === review.watchId);

      if (!selection || selection.row.version !== review.version)
        throw new Error("Review the current evidence before deciding.");
      const { row } = selection;

      if (review.kind === "resume" && !row.canResume)
        throw new Error("Refresh this watch before resuming.");

      if (
        review.kind === "continue" &&
        (row.hold ||
          !row.events.some((event) => event.kind === review.batch) ||
          !row.workers.some((worker) => worker.id === review.workerId))
      )
        throw new Error(row.hold ?? "Select a current worker and review the outstanding batch.");

      return selection;
    }

    if (command.kind === "check-deployment") {
      const { snapshot } = db.transaction(select)(command);

      if (
        !snapshot.complete ||
        !snapshot.merge ||
        !snapshot.deploymentSource ||
        !snapshot.refreshDeployment ||
        snapshot.freshUntil <= clock()
      )
        throw new Error("Review the current deployment source.");
      await snapshot.refreshDeployment();

      return {
        rows: db
          .transaction(load)()
          .map((item) => item.row),
      };
    }

    // INVARIANT: Never reserve or charge against the version from before a provider read.
    if (command.kind === "continue" || command.kind === "resume") {
      const { snapshot } = db.transaction(select)(command);
      await owner.refreshChecks(snapshot);
    }

    const start = db.transaction(() => {
      if (command.kind === "status") return null;
      const { scope, target, snapshot, row, pending } = select(command);

      if (command.kind === "reconcile") {
        if (!pending || row.held !== command.operationId)
          throw new Error("This receipt does not belong to the watch.");

        return { kind: "reconcile", operation: pending } as const;
      }

      if (command.kind === "resume") {
        db.prepare(
          "UPDATE github_review_heads SET suspended=NULL,activity=?,epoch=epoch+1 WHERE scope=?",
        ).run(clock(), scope);

        return null;
      }

      if (pending) throw new Error("Check the outstanding delivery first.");

      const {
        watchId,
        principalId,
        assignmentId,
        generation,
        issuerRevision,
        repositoryId,
        prNodeId,
        head,
        repo,
        number,
      } = snapshot;

      const base = {
        operationId: randomUUID(),
        watchId,
        principalId,
        workspaceId: snapshot.workspaceId,
        assignmentId,
        generation,
        issuerRevision,
        repositoryId,
        prNodeId,
        head,
        watchEpoch: snapshot.watchEpoch,
        repo,
        prNumber: number,
        version: row.version,
      };

      let intent: FollowIntent;

      if (command.kind === "continue") {
        const events = row.events.filter((event) => event.kind === command.batch);

        intent = {
          ...base,
          kind: "continue",
          mode: "diagnose",
          workerId: command.workerId,
          events,
        };
      } else {
        if (
          (command.choice === "take-over" && !row.canTakeOver) ||
          (command.choice === "close-after-settlement" && !row.canClose)
        )
          throw new Error("Review the outstanding obligations with their owner.");
        intent = {
          ...base,
          kind: "disposition",
          choice: command.choice,
          obligations: row.obligations,
        };
      }

      const checked = intentSchema.parse(intent);

      const evidence =
        checked.kind === "continue"
          ? { kind: checked.kind, keys: checked.events.map(eventKey) }
          : {
              kind: checked.kind,
              choice: checked.choice,
              head: checked.head,
              watchEpoch: checked.watchEpoch,
            };

      const operation = {
        id: checked.operationId,
        target,
        scope,
        evidence: JSON.stringify(evidence),
      };

      db.prepare(`INSERT INTO github_review_operations(id,scope,target,kind,evidence,phase,created_at)
        VALUES(?,?,?,?,?,'held',?)`).run(
        operation.id,
        scope,
        target,
        command.kind === "continue" ? command.batch : "disposition",
        operation.evidence,
        clock(),
      );
      db.prepare("UPDATE github_review_heads SET activity=?,epoch=epoch+1 WHERE scope=?").run(
        clock(),
        scope,
      );

      return { kind: "submit", operation, intent: checked } as const;
    });

    if (command.kind === "status")
      return {
        rows: db
          .transaction(load)()
          .map((item) => item.row),
      };
    const action = start.immediate();

    let explanation: { workerId: string; answer: string } | undefined;

    if (action) {
      reviewPrincipal(context, clock());

      const receipt =
        action.kind === "reconcile"
          ? await owner.receipt(action.operation.id, context)
          : await owner.submit(action.intent, context);

      settle(action.operation, receipt);

      if (
        action.kind === "submit" &&
        action.intent.kind === "continue" &&
        receipt.state === "admitted" &&
        receipt.answer
      ) {
        explanation = { workerId: action.intent.workerId, answer: receipt.answer };
      }
    }

    // Only return a private explanation in this owner call, while the same
    // worker and review grant are still visible. No comment bodies in this journal.
    return {
      rows: db
        .transaction(load)()
        .map(({ row }) =>
          explanation && row.workers.some((w) => w.id === explanation?.workerId)
            ? { ...row, answer: explanation.answer }
            : row,
        ),
    };
  };
}

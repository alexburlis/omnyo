import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type Database from "better-sqlite3";
import type { createPrWatches } from "./bot-watch.js";
import type { createWatchStore } from "./bot-watch-store.js";
import type {
  WatchAccess,
  WatchCall,
  WatchConnection,
  WatchGrant,
  WatchScope,
} from "./bot-watch-access.js";
import { WatchHold } from "./bot-checks.js";
import { readPrivateReview } from "./review-source.js";
import type { ReviewAuthority } from "./review-watch.js";

type Watch = NonNullable<ReturnType<ReturnType<typeof createPrWatches>["reviewEvidence"]>>;

type Snapshot = ReturnType<ReviewAuthority["current"]>[number];

interface Delivery {
  snapshot?: Snapshot;
}

interface Dependencies {
  db: Database.Database;
  access: WatchAccess | undefined;
  connection: (scope: WatchScope, signal: AbortSignal) => Promise<WatchConnection>;
  list: ReturnType<typeof createWatchStore>["list"];
  evidence: (owner: string, id: string) => Watch | null;
  signal: AbortSignal;
  now: () => number;
}

const changed = "Refresh the watch and review access before opening comments.";

// Only an active owner request may receive the comment bodies. The access
// journal keeps a receipt, never the transient response or provider text.
export function createReviewReads({
  db,
  access,
  connection,
  list,
  evidence,
  signal,
  now,
}: Dependencies) {
  const pending = new Map<
    string,
    {
      call: WatchCall;
      controller: AbortController;
      read: (authorize: () => void) => Promise<{ receiptId: string }>;
    }
  >();

  function matches(checked: Watch, grant: WatchGrant) {
    return (
      grant.duration === "project" &&
      grant.connectionRevision === checked.connectionRevision &&
      isDeepStrictEqual(grant.scope, {
        ...checked.scope,
        operation: "github.reviews.read",
        purpose: "private-review",
        rule: null,
        unattended: false,
      })
    );
  }

  function authorized(checked: Watch, grant: WatchGrant) {
    const current = evidence(checked.scope.principalId, checked.watchId);

    return (
      !signal.aborted &&
      !!current &&
      current.epoch === checked.epoch &&
      current.head === checked.head &&
      current.node === checked.node &&
      current.grantId === checked.grantId &&
      current.grantRevision === checked.grantRevision &&
      matches(current, grant) &&
      access?.current(grant) === true
    );
  }

  async function load(checked: Watch, grant: WatchGrant, caller: AbortSignal) {
    const operationKey = randomUUID();
    const { grantId, grantRevision, scope, connectionRevision } = grant;
    const call = { grantId, grantRevision, scope, connectionRevision, operationKey };
    const controller = new AbortController();
    const abort = AbortSignal.any([signal, caller, controller.signal]);

    const guard = () => {
      abort.throwIfAborted();

      if (!authorized(checked, grant)) throw new WatchHold(changed);
    };

    const value: Delivery = {};
    const receiptId = randomUUID();
    pending.set(operationKey, {
      call,
      controller,
      async read(authorize) {
        guard();
        const source = await connection(scope, abort);

        if (!source.review || source.connectionRevision !== connectionRevision)
          throw new WatchHold(changed);
        guard();
        authorize();
        const target = { ...checked.target, prNodeId: checked.node, head: checked.head };
        const review = await readPrivateReview(target, source.review, abort);
        guard();

        if (review.state !== checked.state) throw new WatchHold(changed);
        const observedAt = now();
        value.snapshot = {
          ...target,
          ...review,
          watchId: checked.watchId,
          watchEpoch: checked.epoch,
          principalId: scope.principalId,
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          assignmentId: scope.assignmentId,
          assignmentRevision: scope.assignmentRevision,
          generation: scope.generation,
          issuerRevision: grantRevision,
          grantId,
          project: grant.project,
          observedAt,
          freshUntil: observedAt + 60000,
          work: null,
          deployment: null,
          history: [],
          workers: [],
          obligations: [],
          canClose: false,
          canTakeOver: false,
          selfLogins: [source.accountLabel, source.accountLabel + "[bot]", grant.bot],
          limits: { comment: 10, cycles: 3, hold: null },
        };

        return { receiptId };
      },
    });

    try {
      guard();
      const result = await access?.read(call);
      guard();

      if (result?.state !== "completed" || result.receiptId !== receiptId || !value.snapshot)
        throw new WatchHold(changed);

      return { checked, grant, snapshot: value.snapshot };
    } finally {
      controller.abort();
      pending.delete(operationKey);
    }
  }

  function request(call: WatchCall) {
    const entry = pending.get(call.operationKey);

    if (entry && !isDeepStrictEqual(entry.call, call)) throw new WatchHold(changed);

    return entry;
  }

  function keepReceipt(id: string) {
    const row = db
      .prepare(
        "SELECT 1 FROM github_review_operations WHERE id=? AND kind='disposition' AND json_extract(evidence,'$.choice')='keep'",
      )
      .get(id);

    return row ? { state: "admitted" as const, id } : { state: "unknown" as const };
  }

  return {
    async read(call: WatchCall, authorize: () => void) {
      const entry = request(call);

      if (!entry) throw new WatchHold(changed);

      return entry.read(authorize);
    },
    cancel(call: WatchCall) {
      request(call)?.controller.abort();
    },
    reconcile(call: WatchCall) {
      return request(call) ? ("unknown" as const) : ("cancelled" as const);
    },
    async prepare(
      principal: string,
      workspace: string,
      repo: string,
      number: number,
      caller: AbortSignal,
      onlyWatchId?: string,
    ): Promise<ReviewAuthority> {
      const grants = access?.grants(principal, repo, number, "github.reviews.read") ?? [];

      const rows = list(principal, repo, number).flatMap(({ id }) => {
        if (onlyWatchId && onlyWatchId !== id) return [];
        const checked = evidence(principal, id);

        if (!checked || checked.scope.workspaceId !== workspace) return [];
        const selected = grants.filter((g) => matches(checked, g));

        return selected.length === 1 ? [{ checked, grant: selected[0]! }] : [];
      });

      const observations = await Promise.all(
        rows.map(({ checked, grant }) => load(checked, grant, caller)),
      );

      return {
        current(user, name, n, key) {
          if (
            user !== principal ||
            key !== workspace ||
            name !== repo ||
            n !== number ||
            caller.aborted
          )
            return [];

          return observations.flatMap(({ checked, grant, snapshot }) =>
            authorized(checked, grant) ? [snapshot] : [],
          );
        },
        async submit(intent) {
          if (intent.kind !== "disposition" || intent.choice !== "keep")
            throw new WatchHold("Review the current worker before continuing.");

          return keepReceipt(intent.operationId);
        },
        async receipt(id) {
          return keepReceipt(id);
        },
      };
    },
  };
}

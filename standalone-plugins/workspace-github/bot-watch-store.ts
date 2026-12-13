import type Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import {
  failed,
  reconcile,
  revision,
  WatchHold,
  type Snapshot,
  type Check,
  type Target,
} from "./bot-checks.js";
import type { WatchCall, WatchGrant } from "./bot-watch-access.js";
import type { WatchRow } from "./bot-watch-contract.js";

export const watchMigration = `
CREATE TABLE bot_pr_watches(
 id TEXT PRIMARY KEY, principal TEXT NOT NULL, assignment TEXT NOT NULL,
 repo TEXT COLLATE NOCASE NOT NULL, repositoryId INTEGER NOT NULL, number INTEGER NOT NULL,
 binding TEXT NOT NULL, state TEXT NOT NULL, attemptedAt INTEGER, completeAt INTEGER, hold TEXT,
 head TEXT, epoch INTEGER NOT NULL DEFAULT 1, reviewed INTEGER NOT NULL DEFAULT 0, pending TEXT
);
CREATE UNIQUE INDEX bot_current_watch ON bot_pr_watches(principal,assignment,repositoryId,number)
 WHERE state='watching';
CREATE TABLE bot_pr_findings(
 watchId TEXT NOT NULL REFERENCES bot_pr_watches(id), head TEXT NOT NULL,
 snapshot TEXT NOT NULL, PRIMARY KEY(watchId,head)
);
CREATE TABLE bot_pr_check_attempts(
 watchId TEXT NOT NULL, head TEXT NOT NULL, revision TEXT NOT NULL, checkJson TEXT NOT NULL,
 observedAt INTEGER NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(watchId,head,revision), FOREIGN KEY(watchId,head) REFERENCES bot_pr_findings(watchId,head)
);
CREATE TABLE bot_pr_reads(
 operationKey TEXT PRIMARY KEY, watchId TEXT NOT NULL REFERENCES bot_pr_watches(id),
 receiptId TEXT UNIQUE, cancelled INTEGER NOT NULL DEFAULT 0, result TEXT
);
CREATE TABLE bot_pr_backoff(account TEXT PRIMARY KEY,retryAt INTEGER NOT NULL);`;

export type Watch = Target &
  Pick<WatchRow, "attemptedAt" | "completeAt" | "state" | "hold" | "epoch"> & {
    id: string;
    grant: WatchGrant;
    head: string | null;
    reviewed: number;
    pending: string | null;
  };

type Stored = Omit<Watch, "grant"> & { binding: string };

type Result = { snapshot: Snapshot; observedAt: number } | { error: string };

type Evidence = {
  head: string;
  revision: string;
  checkJson: string;
  observedAt: number;
  dismissed: number;
};

function decode({ binding, ...row }: Stored): Watch {
  return { ...row, grant: JSON.parse(binding) };
}

export function callFor(w: Watch): WatchCall {
  const { scope, grantId, grantRevision, connectionRevision } = w.grant;

  if (!w.pending) throw new Error("No pending GitHub read.");

  return { scope, grantId, grantRevision, connectionRevision, operationKey: w.pending };
}

export function createWatchStore(db: Database.Database) {
  function find(id: string) {
    const row = db.prepare<[string], Stored>("SELECT * FROM bot_pr_watches WHERE id=?").get(id);

    return row && decode(row);
  }

  function get(id: string) {
    const row = find(id);

    if (!row) throw new WatchHold("This watch ended.");

    return row;
  }

  const snapshot = (id: string, head: string | null): Snapshot | null => {
    const row = db
      .prepare<[string, string | null], { snapshot: string }>(
        "SELECT snapshot FROM bot_pr_findings WHERE watchId=? AND head=?",
      )
      .get(id, head);

    return row ? JSON.parse(row.snapshot) : null;
  };

  const retryAt = (account: string) =>
    db
      .prepare<[string], { retryAt: number }>("SELECT retryAt FROM bot_pr_backoff WHERE account=?")
      .get(account)?.retryAt ?? null;

  const cancel = (key: string) => {
    db.prepare(
      "UPDATE bot_pr_reads SET cancelled=1,result=NULL WHERE operationKey=? AND receiptId IS NULL",
    ).run(key);
  };

  const receipt = (key: string) =>
    db
      .prepare<
        [string],
        { receiptId: string | null; cancelled: number; result: string | null; watchId: string }
      >("SELECT * FROM bot_pr_reads WHERE operationKey=?")
      .get(key);

  function settle(w: Watch, result: Result) {
    const prior = snapshot(w.id, w.head);

    if ("error" in result) {
      db.prepare("UPDATE bot_pr_watches SET hold=?,pending=NULL WHERE id=?").run(
        result.error,
        w.id,
      );

      return;
    }

    const now = result.observedAt;
    const received = reconcile(prior, result.snapshot);
    const previousHead = prior?.head !== received.head ? snapshot(w.id, received.head) : prior;
    const next = previousHead === prior ? received : reconcile(previousHead, received);
    const closed = next.state === "closed" || next.state === "merged";

    const changed =
      prior &&
      (prior.head !== next.head || prior.state !== next.state || prior.branch !== next.branch);

    const epoch = changed ? w.epoch + 1 : w.epoch;
    db.prepare(
      `UPDATE bot_pr_watches SET head=?,epoch=?,reviewed=?,completeAt=?,hold=NULL,pending=NULL,state=? WHERE id=?`,
    ).run(
      next.head,
      epoch,
      prior ? w.reviewed : epoch,
      now,
      closed ? next.state : "watching",
      w.id,
    );

    if (closed && previousHead) next.checks = previousHead.checks;
    db.prepare(
      `INSERT INTO bot_pr_findings VALUES(?,?,?) ON CONFLICT(watchId,head) DO UPDATE SET snapshot=excluded.snapshot`,
    ).run(w.id, next.head, JSON.stringify(next));

    if (!closed) {
      const insert =
        db.prepare(`INSERT INTO bot_pr_check_attempts(watchId,head,revision,checkJson,observedAt)
         VALUES(?,?,?,?,?) ON CONFLICT(watchId,head,revision) DO UPDATE SET observedAt=excluded.observedAt`);

      for (const check of next.checks) {
        const key = revision(next.head, check);

        const retained =
          check.provider === "actions" &&
          next.checks.some(
            (c) => c.provider === "actions" && c.runId === check.runId && c.attempt > check.attempt,
          );

        if (
          retained &&
          previousHead &&
          previousHead.checks.some((c) => revision(next.head, c) === key)
        )
          continue;
        insert.run(w.id, next.head, key, JSON.stringify(check), now);
      }
    }
  }

  return {
    get,
    find,
    snapshot,
    failures(w: Watch, latest: Snapshot) {
      const lookup = db.prepare<[string, string, string], Evidence>(
        "SELECT * FROM bot_pr_check_attempts WHERE watchId=? AND head=? AND revision=?",
      );

      return latest.checks.flatMap((item) => {
        if (!failed(item)) return [];
        const key = revision(latest.head, item);
        const row = lookup.get(w.id, latest.head, key);

        if (!row || revision(latest.head, JSON.parse(row.checkJson)) !== key) throw new WatchHold();

        if (row.dismissed) return [];
        const { id, provider, name, runId, attempt, conclusion, url } = item;

        const stream = createHash("sha256")
          .update(JSON.stringify([item.stream, id]))
          .digest("hex");

        return [
          {
            observedAt: row.observedAt,
            completedAt: item.completedAt,
            sourceStream: item.stream,
            check: {
              stream,
              id,
              provider,
              name,
              runId,
              attempt,
              conclusion,
              pending: false as const,
              url,
              revision: key,
            },
          },
        ];
      });
    },
    receipt,
    cancel,
    retryAt,
    active: () =>
      db
        .prepare<[], Stored>("SELECT * FROM bot_pr_watches WHERE state='watching'")
        .all()
        .map(decode),
    list: (principal: string, repo: string, number: number) =>
      db
        .prepare<[string, string, number], Stored>(
          "SELECT * FROM bot_pr_watches WHERE principal=? AND repo=? AND number=? ORDER BY rowid DESC",
        )
        .all(principal, repo, number)
        .map(decode),
    start(grant: WatchGrant, target: Target) {
      const { principalId, assignmentId } = grant.scope;
      const id = randomUUID();
      db.prepare(`INSERT INTO bot_pr_watches(id,principal,assignment,repo,repositoryId,number,binding,state,hold)
      VALUES (?,?,?,?,?,?,?,'watching','Waiting for the first complete refresh.')
      ON CONFLICT DO NOTHING`).run(
        id,
        principalId,
        assignmentId,
        target.repo,
        target.repositoryId,
        target.number,
        JSON.stringify(grant),
      );

      const w = decode(
        db
          .prepare<[string, string, number, number], Stored>(
            "SELECT * FROM bot_pr_watches WHERE state='watching' AND principal=? AND assignment=? AND repositoryId=? AND number=?",
          )
          .get(principalId, assignmentId, target.repositoryId, target.number)!,
      );

      if (w.grant.grantId !== grant.grantId || w.grant.grantRevision !== grant.grantRevision)
        throw new WatchHold("Stop the previous watch before changing access.");

      return w;
    },
    begin: db.transaction((id: string, now: number) => {
      const w = get(id);

      if (w.state !== "watching") throw new WatchHold("This watch ended.");

      if (w.pending) return w;
      const key = randomUUID();
      db.prepare("INSERT INTO bot_pr_reads(operationKey,watchId) VALUES(?,?)").run(key, id);
      db.prepare("UPDATE bot_pr_watches SET pending=?,attemptedAt=?,hold=? WHERE id=?").run(
        key,
        now,
        "Waiting for a complete GitHub refresh.",
        id,
      );

      return get(id);
    }).immediate,
    backoff(account: string, until: number) {
      db.prepare(
        "INSERT INTO bot_pr_backoff VALUES(?,?) ON CONFLICT(account) DO UPDATE SET retryAt=max(retryAt,excluded.retryAt)",
      ).run(account, until);
    },
    hold(id: string, reason: string, now: number) {
      db.prepare(
        "UPDATE bot_pr_watches SET hold=?,attemptedAt=? WHERE id=? AND state='watching'",
      ).run(reason, now, id);
    },
    stage(key: string, result: Result) {
      const receiptId = randomUUID();

      const row = db
        .prepare(
          "UPDATE bot_pr_reads SET receiptId=?,result=? WHERE operationKey=? AND cancelled=0 AND receiptId IS NULL",
        )
        .run(receiptId, JSON.stringify(result), key);

      if (!row.changes) throw new WatchHold();

      return { receiptId };
    },
    deliver: db.transaction((key: string, receiptId: string) => {
      const row = receipt(key);

      if (!row?.result || row.receiptId !== receiptId) throw new WatchHold();
      const w = get(row.watchId);

      if (w.pending !== key || w.state !== "watching") throw new WatchHold();

      try {
        settle(w, JSON.parse(row.result));
      } catch (error) {
        if (!(error instanceof WatchHold)) throw error;
        settle(w, { error: error.message });
      }

      db.prepare("UPDATE bot_pr_reads SET result=NULL WHERE operationKey=?").run(key);
    }).immediate,
    stop: db.transaction((id: string) => {
      const w = get(id);

      if (w.pending) cancel(w.pending);
      db.prepare(
        "UPDATE bot_pr_watches SET state='stopped',pending=NULL,hold=NULL,epoch=epoch+1 WHERE id=? AND state='watching'",
      ).run(id);
    }).immediate,
    review(w: Watch) {
      db.prepare(
        "UPDATE bot_pr_watches SET reviewed=epoch WHERE id=? AND epoch=? AND state='watching' AND hold IS NULL",
      ).run(w.id, w.epoch);
    },
    dismiss(w: Watch, key: string) {
      const current = snapshot(w.id, w.head);

      if (!current?.checks.some((check) => revision(current.head, check) === key && failed(check)))
        throw new WatchHold();
      db.prepare(
        "UPDATE bot_pr_check_attempts SET dismissed=1 WHERE watchId=? AND head=? AND revision=?",
      ).run(w.id, w.head, key);
    },
    view(w: Watch, allowed: boolean, now: number): WatchRow {
      const { scope, bot, project, account } = w.grant;
      const until = retryAt(scope.accountId);
      const retry = until && until > now ? until : null;

      const hold = !allowed
        ? "Check access is unavailable. Review this assignment in Bots."
        : retry
          ? "GitHub has paused reads. Wait until the retry time."
          : w.hold;

      const summary = {
        watchId: w.id,
        bot: allowed ? bot : "Access required",
        project: allowed ? project : "Private watch",
        account: allowed ? account : "Account unavailable",
        projectId: scope.projectId,
        state: w.state,
        completeAt: w.completeAt,
        attemptedAt: w.attemptedAt,
        epoch: w.epoch,
        reviewRequired: w.reviewed !== w.epoch,
        hold,
        retryAt: retry,
      };

      const latest = allowed ? snapshot(w.id, w.head) : null;

      if (!latest) return { ...summary, evidence: null };
      const keys = new Set(latest.checks.map((check) => revision(latest.head, check)));

      const attempts = db
        .prepare<[string], Evidence>(
          `SELECT * FROM bot_pr_check_attempts WHERE watchId=? ORDER BY observedAt DESC,rowid DESC`,
        )
        .all(w.id)
        .map((row) => {
          const item: Check = JSON.parse(row.checkJson);
          const { name, provider, attempt, id, runId, conclusion, url } = item;

          return {
            name,
            provider,
            attempt,
            id,
            runId,
            conclusion,
            url,
            revision: row.revision,
            head: row.head,
            observedAt: row.observedAt,
            dismissed: Boolean(row.dismissed),
            failure: failed(item),
          };
        });

      return {
        ...summary,
        evidence: {
          head: latest.head,
          branch: latest.branch,
          draft: latest.state === "draft",
          checks: attempts
            .filter((item) => keys.has(item.revision))
            .map(({ head: _head, ...item }) => item),
          history: attempts.filter((item) => !keys.has(item.revision)).slice(0, 40),
        },
      };
    },
  };
}

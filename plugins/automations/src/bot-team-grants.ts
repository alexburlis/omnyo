import type {
  ExperimentalPluginRpcHandlerContext,
  TeamBotGrant,
  TeamBotScope,
} from "@omnyo/plugin-sdk";
import { isDeepStrictEqual } from "node:util";
import type Database from "better-sqlite3";

export const teamBotGrantMigration = `
  CREATE TABLE bot_team_scopes (
    grant_id TEXT PRIMARY KEY REFERENCES bot_grants(id),
    revision INTEGER NOT NULL,
    review_id TEXT NOT NULL UNIQUE,
    member_id TEXT NOT NULL,
    issued_by TEXT NOT NULL,
    scope TEXT NOT NULL,
    last_used_at INTEGER,
    withdrawal TEXT UNIQUE,
    state TEXT NOT NULL CHECK(state IN ('active','stopping','unknown','stopped'))
  );
  CREATE INDEX bot_team_member ON bot_team_scopes(member_id, state);
`;

interface TeamGrantIssuer {
  issue(
    scope: TeamBotScope,
    reviewId: string,
    sessionId: string,
    owner: string,
  ): Pick<TeamBotGrant, "id" | "revision">;
  current(id: string, revision: number): boolean;
  revoke(id: string, revision: number, reason: string): void;
}

type Row = Pick<
  TeamBotGrant,
  "id" | "revision" | "lastUsedAt" | "state" | "issuedBy"
> & { scope: string; withdrawal: string | null };

const select = `SELECT grant_id AS id, revision, scope, issued_by AS issuedBy, last_used_at AS lastUsedAt, state, withdrawal FROM bot_team_scopes`;

function decode({ scope, withdrawal: _withdrawal, ...row }: Row): TeamBotGrant {
  return { ...JSON.parse(scope), ...row };
}

export function teamBotGrants(db: Database.Database, issuer: TeamGrantIssuer) {
  function list(memberId: string | null) {
    return db
      .prepare<[string | null, string | null], Row>(
        select + " WHERE (? IS NULL OR member_id=?) ORDER BY rowid DESC",
      )
      .all(memberId, memberId)
      .map(decode);
  }

  function issue(
    scope: TeamBotScope,
    reviewId: string,
    context: ExperimentalPluginRpcHandlerContext,
  ) {
    db.transaction(() => {
      const session = context.experimental_humanActionContext;
      const owner = context.experimental_callerUser;

      if (
        context.experimental_caller.kind !== "client" ||
        context.callerSurface !== "app" ||
        context.experimental_signal.aborted ||
        owner?.role !== "owner" ||
        !session?.ownerAdminInteractive ||
        !session.ownerInteractive ||
        !session.sessionId ||
        !("ownerKey" in session) ||
        session.ownerKey !== scope.assignment.workspaceId ||
        session.expiresAt <= Date.now() ||
        scope.expiresAt <= Date.now()
      )
        throw new Error("Open a verified owner app to manage bot access.");

      const prior = db
        .prepare<[string], Row>(select + " WHERE review_id=?")
        .get(reviewId);

      const encoded = JSON.stringify(scope);

      if (prior) {
        if (
          prior.issuedBy !== owner.userId ||
          prior.scope !== encoded ||
          prior.state !== "active" ||
          !issuer.current(prior.id, prior.revision)
        )
          throw new Error("This access review is no longer current.");

        return;
      }

      const parent = issuer.issue(
        scope,
        reviewId,
        session.sessionId,
        owner.userId,
      );

      db.prepare(
        `INSERT INTO bot_team_scopes (grant_id,revision,review_id,member_id,issued_by,scope,state) VALUES (?,?,?,?,?,?,'active')`,
      ).run(
        parent.id,
        parent.revision,
        reviewId,
        scope.memberId,
        owner.userId,
        encoded,
      );
    }).immediate();
  }

  function current(grant: TeamBotGrant) {
    const row = db
      .prepare<[string], Row>(select + " WHERE grant_id=?")
      .get(grant.id);

    return (
      !!row &&
      row.revision === grant.revision &&
      row.state === "active" &&
      isDeepStrictEqual(
        { ...decode(row), lastUsedAt: grant.lastUsedAt },
        grant,
      ) &&
      issuer.current(row.id, row.revision)
    );
  }

  function used(grant: TeamBotGrant) {
    db.prepare(
      "UPDATE bot_team_scopes SET last_used_at=? WHERE grant_id=? AND revision=? AND state='active'",
    ).run(Date.now(), grant.id, grant.revision);
  }

  function withdraw(grant: TeamBotGrant, operationId: string, reason: string) {
    db.transaction(() => {
      const change = db
        .prepare(
          `UPDATE bot_team_scopes SET state='stopping', withdrawal=? WHERE grant_id=? AND revision=? AND state='active'`,
        )
        .run(operationId, grant.id, grant.revision);

      if (change.changes && issuer.current(grant.id, grant.revision))
        issuer.revoke(grant.id, grant.revision, reason);
    }).immediate();
  }

  function pending() {
    return db
      .prepare<[], Row>(select + " WHERE state IN ('stopping','unknown')")
      .all()
      .map((row) => ({ grant: decode(row), operationId: row.withdrawal! }));
  }

  function reconcile(operationId: string, state: "stopped" | "unknown") {
    db.prepare(
      `UPDATE bot_team_scopes SET state=? WHERE withdrawal=? AND state IN ('stopping','unknown')`,
    ).run(state, operationId);
  }

  return { issue, list, current, used, withdraw, pending, reconcile };
}

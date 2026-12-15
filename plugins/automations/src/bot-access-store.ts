import { randomUUID } from "node:crypto";
import type { BotSourceCall, BotSourceScope } from "@omnyo/plugin-sdk";
import {
  accessRequest,
  type AccessApproval,
  type AccessGrant,
  type AccessKey,
  type AccessRequest,
} from "./bot-access-contract.js";
import type { Db } from "./data.js";

export const botAccessMigration = `
CREATE TABLE bot_access_drafts (
  principal TEXT NOT NULL, operation TEXT NOT NULL, revision INTEGER NOT NULL,
  request TEXT NOT NULL, PRIMARY KEY (principal, operation, revision)
);
CREATE TABLE bot_grants (
  id TEXT PRIMARY KEY, revision INTEGER NOT NULL, principal TEXT NOT NULL,
  operation TEXT NOT NULL, draft_revision INTEGER NOT NULL,
  review_id TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL, issued_at INTEGER NOT NULL,
  issuer TEXT NOT NULL, version TEXT NOT NULL, artifact TEXT NOT NULL, contract TEXT NOT NULL,
  connection_revision TEXT NOT NULL, account_label TEXT NOT NULL, resource_label TEXT NOT NULL,
  duration TEXT NOT NULL CHECK(duration IN ('once','rule','project')), expires_at INTEGER,
  state TEXT NOT NULL CHECK(state IN ('active','reserved','consumed','revoked')),
  revoked_at INTEGER, revoked_reason TEXT,
  FOREIGN KEY (principal, operation, draft_revision)
    REFERENCES bot_access_drafts(principal, operation, revision)
);
CREATE UNIQUE INDEX bot_current_grant ON bot_grants(principal,operation,draft_revision)
  WHERE state IN ('active','reserved');
CREATE INDEX bot_grant_connection ON bot_grants(principal,issuer);
CREATE TABLE bot_grant_calls (
  principal TEXT NOT NULL, operation_key TEXT NOT NULL,
  grant_id TEXT NOT NULL REFERENCES bot_grants(id), grant_revision INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('reserved','completed','cancelled')),
  receipt TEXT, PRIMARY KEY (principal,operation_key)
);
CREATE INDEX bot_grant_pending ON bot_grant_calls(grant_id,state);`;

export interface Binding {
  issuer: string;
  version: string;
  artifact: string;
  contract: string;
  connectionRevision: string;
  accountLabel: string;
  resourceLabel: string;
}

export type StoredGrant = AccessGrant &
  Binding & {
    pending: number;
    sessionId: string;
    principal: string;
    request: AccessRequest;
  };

type GrantRow = Omit<StoredGrant, "request"> & { request: string };

type CallRecord = {
  grantId: string;
  grantRevision: number;
  operationKey: string;
} & (
  | { state: "completed"; receipt: string }
  | { state: "cancelled" | "reserved"; receipt: null }
);

const grants = `SELECT g.id, g.revision, g.principal, g.session_id AS sessionId, g.issuer, g.version,
  g.contract, g.artifact, g.connection_revision AS connectionRevision, g.account_label AS accountLabel,
  g.resource_label AS resourceLabel, g.duration, g.expires_at AS expiresAt, g.state, d.request,
  EXISTS (SELECT 1 FROM bot_grant_calls c WHERE c.grant_id=g.id AND c.state='reserved') AS pending
  FROM bot_grants g JOIN bot_access_drafts d ON
    g.principal=d.principal AND g.operation=d.operation AND g.draft_revision=d.revision`;

const calls = `SELECT operation_key AS operationKey, grant_id AS grantId,
  grant_revision AS grantRevision, state, receipt FROM bot_grant_calls`;

function decode(row: GrantRow): StoredGrant {
  return { ...row, request: accessRequest.parse(JSON.parse(row.request)) };
}

export function scopeFor(
  principalId: string,
  request: AccessRequest,
): BotSourceScope {
  return { principalId, projectId: request.projectId, ...request.scope };
}

export function publicGrant(grant: StoredGrant, now: number): AccessGrant {
  const {
    id,
    revision,
    duration,
    expiresAt,
    state,
    issuer,
    version,
    accountLabel,
    resourceLabel,
  } = grant;

  return {
    id,
    revision,
    duration,
    expiresAt,
    issuer,
    version,
    accountLabel,
    resourceLabel,
    state:
      state === "revoked" && grant.pending
        ? "reconciling"
        : state === "active" && expiresAt !== null && expiresAt <= now
          ? "expired"
          : state,
  };
}

export function callFor(
  grant: StoredGrant,
  call: Pick<CallRecord, "grantRevision" | "operationKey">,
): BotSourceCall {
  return {
    scope: scopeFor(grant.principal, grant.request),
    connectionRevision: grant.connectionRevision,
    grantId: grant.id,
    grantRevision: call.grantRevision,
    operationKey: call.operationKey,
  };
}

export function createAccessStore(db: Db) {
  function request(principal: string, key: AccessKey) {
    const row = db
      .prepare<
        [string, string],
        { request: string }
      >(`SELECT request FROM bot_access_drafts
      WHERE principal=? AND operation=? ORDER BY revision DESC LIMIT 1`)
      .get(principal, key.operationId);

    if (!row) throw new Error("Access request unavailable.");
    const result = accessRequest.parse(JSON.parse(row.request));

    if (result.revision !== key.revision || result.projectId !== key.projectId)
      throw new Error("Access request changed. Reopen the current request.");

    return result;
  }

  function save(principal: string, input: AccessRequest) {
    const draft = accessRequest.parse(input);
    const { operationId, revision, projectId } = draft;

    return db
      .transaction(() => {
        const current = db
          .prepare<
            [string, string],
            { request: string }
          >(`SELECT request FROM bot_access_drafts
          WHERE principal=? AND operation=? ORDER BY revision DESC LIMIT 1`)
          .get(principal, operationId);

        if (current) {
          const prior = accessRequest.parse(JSON.parse(current.request));
          const grant = latest(principal, prior);

          if (
            prior.scope.workspaceId !== draft.scope.workspaceId ||
            prior.scope.assignmentId !== draft.scope.assignmentId ||
            prior.projectId !== projectId ||
            prior.scope.profileId !== draft.scope.profileId ||
            (revision !== prior.revision &&
              (grant?.pending ||
                grant?.state === "active" ||
                grant?.state === "reserved" ||
                revision !== prior.revision + 1))
          )
            throw new Error("Create a new request for this scope.");
        }

        db.prepare(
          `INSERT INTO bot_access_drafts VALUES (?,?,?,?) ON CONFLICT DO NOTHING`,
        ).run(principal, operationId, revision, JSON.stringify(draft));

        if (JSON.stringify(request(principal, draft)) !== JSON.stringify(draft))
          throw new Error("This revision belongs to another request.");

        return { operationId, revision, projectId };
      })
      .immediate();
  }

  function list(
    principal: string,
    owner: string,
    projectId: string,
    assignmentId: string,
  ) {
    if (
      !db
        .prepare(`SELECT 1 FROM bot_assignments a JOIN bot_profiles p ON a.profile_id=p.id
         WHERE a.id=? AND a.project_id=? AND p.owner=? AND a.state <> 'removed' AND p.state <> 'archived'`)
        .get(assignmentId, projectId, owner)
    )
      throw new Error("Assignment unavailable.");

    return db
      .prepare<[string, string, string], { request: string }>(
        `SELECT d.request FROM bot_access_drafts d WHERE d.principal=?
         AND json_extract(d.request,'$.scope.workspaceId')=? AND json_extract(d.request,'$.scope.assignmentId')=?
         AND d.revision=(SELECT max(x.revision) FROM bot_access_drafts x WHERE x.principal=d.principal AND x.operation=d.operation)
         ORDER BY d.rowid DESC`,
      )
      .all(principal, owner, assignmentId)
      .map((row) => accessRequest.parse(JSON.parse(row.request)));
  }

  function latest(principal: string, key: AccessKey) {
    const row = db
      .prepare<[string, string, number], GrantRow>(
        grants +
          `
      WHERE g.principal=? AND g.operation=? AND g.draft_revision=? ORDER BY g.rowid DESC LIMIT 1`,
      )
      .get(principal, key.operationId, key.revision);

    return row && decode(row);
  }

  function find(id: string) {
    const row = db
      .prepare<[string], GrantRow>(grants + " WHERE g.id=?")
      .get(id);

    return row && decode(row);
  }

  function get(id: string) {
    const grant = find(id);

    if (!grant) throw new Error("Unknown grant.");

    return grant;
  }

  function issue(
    principal: string,
    session: string,
    input: AccessApproval,
    binding: Binding,
    now: number,
  ) {
    db.prepare(`INSERT INTO bot_grants
      (id,revision,principal,operation,draft_revision,review_id,session_id,issued_at,issuer,version,
       artifact,contract,connection_revision,account_label,resource_label,duration,expires_at,state)
       VALUES (?,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'active')`).run(
      randomUUID(),
      principal,
      input.operationId,
      input.revision,
      input.reviewId,
      session,
      now,
      binding.issuer,
      binding.version,
      binding.artifact,
      binding.contract,
      binding.connectionRevision,
      binding.accountLabel,
      binding.resourceLabel,
      input.duration,
      input.expiresAt,
    );
  }

  function revoke(grant: StoredGrant, reason: string, now: number) {
    const change = db
      .prepare(`UPDATE bot_grants SET revision=revision+1, state='revoked', revoked_reason=?, revoked_at=?
      WHERE id=? AND revision=? AND state IN ('active','reserved')`)
      .run(reason, now, grant.id, grant.revision);

    if (!change.changes) throw new Error("Grant changed.");
  }

  function usage(principal: string, issuer: string) {
    return db
      .prepare<[string, string], GrantRow>(
        grants +
          " WHERE g.principal=? AND g.issuer=? AND g.state IN ('active','reserved')",
      )
      .all(principal, issuer)
      .map(decode);
  }

  function lookup(principal: string, key: string) {
    return db
      .prepare<[string, string], CallRecord>(
        calls + " WHERE principal=? AND operation_key=?",
      )
      .get(principal, key);
  }

  function pending(grant: StoredGrant) {
    return db
      .prepare<[string], CallRecord>(
        calls + " WHERE grant_id=? AND state='reserved'",
      )
      .all(grant.id);
  }

  function reserve(grant: StoredGrant, key: string) {
    if (grant.duration === "once") {
      const row = db
        .prepare(
          `UPDATE bot_grants SET state='reserved' WHERE id=? AND revision=? AND state='active'`,
        )
        .run(grant.id, grant.revision);

      if (!row.changes) throw new Error("This permission is already in use.");
    }

    db.prepare(
      "INSERT INTO bot_grant_calls VALUES (?,?,?,?,'reserved',NULL)",
    ).run(grant.principal, key, grant.id, grant.revision);
  }

  function settle(call: BotSourceCall, receipt: string | null) {
    db.transaction(() => {
      const changed = db
        .prepare(`UPDATE bot_grant_calls SET state=?,receipt=?
        WHERE principal=? AND operation_key=? AND grant_id=? AND grant_revision=? AND state='reserved'`)
        .run(
          receipt === null ? "cancelled" : "completed",
          receipt,
          call.scope.principalId,
          call.operationKey,
          call.grantId,
          call.grantRevision,
        );

      if (changed.changes)
        db.prepare(`UPDATE bot_grants SET state='consumed'
        WHERE id=? AND revision=? AND state='reserved'`).run(
          call.grantId,
          call.grantRevision,
        );
    }).immediate();
  }

  return {
    request,
    list,
    save,
    latest,
    get,
    find,
    issue,
    revoke,
    usage,
    lookup,
    pending,
    reserve,
    settle,
  };
}

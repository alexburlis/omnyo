import { createHash, randomUUID } from "node:crypto";
import type { BotSourceDirectory, TeamBotOwner } from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import { listProfiles } from "./bot-profile-store.js";
import { createAccessStore } from "./bot-access-store.js";
import { teamSlots } from "./team-slots.js";
import { teamBotGrants } from "./bot-team-grants.js";

export function teamBotOwner(
  db: Db,
  directory: Pick<BotSourceDirectory, "activeGrantSession" | "inspect">,
): TeamBotOwner {
  const access = createAccessStore(db);

  const grants = teamBotGrants(db, {
    issue(scope, reviewId, sessionId, owner) {
      if (!directory.activeGrantSession(owner, sessionId))
        throw new Error("Verify the owner session again.");
      const { assignment: a } = scope;
      const source = directory.inspect("automations", "0.1.0");

      const selected = candidates(a.workspaceId).find(
        (c) =>
          c.assignment.assignmentId === a.assignmentId &&
          c.assignment.assignmentRevision === a.assignmentRevision &&
          c.assignment.roleRevision === a.roleRevision &&
          c.assignment.generation === a.generation,
      );

      if (!selected || source.kind !== "active")
        throw new Error("Team assignment changed.");

      const audience =
        "team:" +
        createHash("sha256").update(JSON.stringify(scope)).digest("hex");

      const key = access.save(owner, {
        projectId: a.projectId,
        operationId: "team-" + randomUUID(),
        revision: 1,
        required: true,
        scope: {
          workspaceId: a.workspaceId,
          profileId: a.profileId,
          assignmentId: a.assignmentId,
          generation: a.generation,
          assignmentRevision: a.assignmentRevision,
          audience,
          hostId: selected.hostId,
          operation: "team.ask",
          resourceId: audience,
          accountId: a.routeRevision,
          organizationId: "automations",
          purpose: "Team Chat access",
          unattended: false,
          rule: null,
        },
      });

      access.issue(
        owner,
        sessionId,
        { ...key, reviewId, duration: "project", expiresAt: scope.expiresAt },
        {
          issuer: "automations",
          version: source.version,
          artifact: source.artifact,
          contract: "team.ask",
          connectionRevision: a.routeRevision,
          accountLabel: a.routeLabel,
          resourceLabel: "@" + a.handle + " in " + a.project,
        },
        Date.now(),
      );
      const parent = access.latest(owner, key);

      if (!parent) throw new Error("Team access could not be recorded.");

      return { id: parent.id, revision: parent.revision };
    },
    current(id, revision) {
      const g = access.find(id);
      const source = directory.inspect("automations", "0.1.0");

      return (
        !!g &&
        source.kind === "active" &&
        source.artifact === g.artifact &&
        source.version === g.version &&
        g.issuer === "automations" &&
        g.contract === "team.ask" &&
        g.revision === revision &&
        g.state === "active" &&
        g.expiresAt !== null &&
        g.expiresAt > Date.now() &&
        directory.activeGrantSession(g.principal, g.sessionId)
      );
    },
    revoke(id, revision, reason) {
      const grant = access.get(id);

      if (grant.revision !== revision || grant.contract !== "team.ask")
        throw new Error("Team access changed.");
      access.revoke(grant, reason, Date.now());
    },
  });

  function candidates(workspaceId: string) {
    const projects = db
      .prepare<[string], { projectId: string }>(
        "SELECT DISTINCT a.project_id AS projectId FROM bot_assignments a JOIN bot_profiles p ON a.profile_id=p.id WHERE p.owner=? AND p.state='active' AND a.state='active'",
      )
      .all(workspaceId);

    return projects.flatMap(({ projectId }) =>
      listProfiles(db, workspaceId, new Set([projectId]), projectId).flatMap(
        (p) =>
          p.assignments.flatMap((a) => {
            const local = a.local;

            if (
              p.state !== "active" ||
              a.state !== "active" ||
              !local?.hostId ||
              !local.providerId ||
              !local.model
            )
              return [];
            const { hostId, providerId, model, reasoning } = local;

            return [
              {
                hostId,
                backgroundLimit:
                  local.ceiling === "schedule" ? local.backgroundLimit : 0,
                providerId,
                model,
                reasoning,
                assignment: {
                  workspaceId,
                  projectId,
                  profileId: p.profileId,
                  handle: (a.pinnedRole ?? p).handle,
                  assignmentId: a.assignmentId,
                  generation: a.generation,
                  assignmentRevision: a.revision,
                  roleRevision: a.roleRevision,
                },
              },
            ];
          }),
      ),
    );
  }

  const runs: NonNullable<TeamBotOwner["runs"]> = {
    claim(key, grantId, audience, digest, fact) {
      return (
        db
          .prepare(
            "INSERT INTO bot_team_runs (id,grant_id,audience,digest,selected_fact) VALUES (?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
          )
          .run(
            key,
            grantId,
            audience,
            digest,
            fact
              ? JSON.stringify({
                  id: fact.id,
                  version: fact.version,
                  deletionGeneration: fact.deletionGeneration,
                })
              : null,
          ).changes === 1
      );
    },
    load(key) {
      const row = db
        .prepare<
          [string],
          {
            grantId: string;
            audience: string;
            digest: string;
            result: string | null;
            selected_fact: string | null;
          }
        >(
          "SELECT grant_id AS grantId,audience,digest,result,selected_fact FROM bot_team_runs WHERE id=?",
        )
        .get(key);

      if (!row) return;

      const { selected_fact, ...rest } = row;

      return {
        ...rest,
        ...(selected_fact && { selectedFact: JSON.parse(selected_fact) }),
        result:
          row.result === null ? { state: "running" } : JSON.parse(row.result),
      };
    },
    finish(key, digest, result) {
      return (
        db
          .prepare(
            "UPDATE bot_team_runs SET result=? WHERE id=? AND digest=? AND result IS NULL",
          )
          .run(JSON.stringify(result), key, digest).changes === 1
      );
    },
    pending(grantId) {
      return db
        .prepare<[string], { id: string }>(
          "SELECT id FROM bot_team_runs WHERE grant_id=? AND (result IS NULL OR json_extract(result,'$.state')='unknown')",
        )
        .all(grantId)
        .map((row) => row.id);
    },
  };

  const slots = teamSlots(db, { grants, candidates, runs }, directory);

  return {
    grants: {
      ...grants,
      withdraw(grant, id, reason) {
        db.transaction(() => {
          grants.withdraw(grant, id, reason);
          slots.cancel(grant);
        }).immediate();
      },
    },
    candidates,
    runs,
    slots,
  };
}

export const teamBotRunMigration = `
CREATE TABLE bot_team_runs (
  id TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES bot_team_scopes(grant_id),
  audience TEXT NOT NULL,
  digest TEXT NOT NULL,
  selected_fact TEXT,
  result TEXT
);
CREATE INDEX bot_team_pending ON bot_team_runs(grant_id) WHERE result IS NULL;
`;

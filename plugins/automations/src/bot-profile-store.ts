import { createHash, randomUUID } from "node:crypto";
import type { Db } from "./data.js";
import {
  assignmentRef,
  localSchema,
  roleSchema,
  profileContract,
  type BotLocal,
  type BotRole,
  type BotProfile,
  type BotAssignment,
  type AssignmentRef,
  type ProfileCommand,
  type ProfileReceipt,
  type ProfileResult,
} from "./bot-profile-contract.js";

export const learningConsentMigration = `CREATE TABLE bot_learning_consent(
  assignment_id TEXT PRIMARY KEY REFERENCES bot_assignments(id),
  registration TEXT NOT NULL
)`;

export const profileMigration = `
CREATE TABLE bot_profiles (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL,
 role_revision INTEGER NOT NULL, handle TEXT NOT NULL UNIQUE);
CREATE TABLE bot_handles (handle TEXT PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES bot_profiles(id));
CREATE TABLE bot_roles (profile_id TEXT NOT NULL REFERENCES bot_profiles(id), revision INTEGER NOT NULL,
 role TEXT NOT NULL, PRIMARY KEY(profile_id,revision));
CREATE TABLE bot_assignments (
 id TEXT PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES bot_profiles(id), project_id TEXT NOT NULL,
 generation INTEGER NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL, pause_group TEXT,
 pinned_revision INTEGER, local TEXT NOT NULL, UNIQUE(profile_id, project_id, generation));
CREATE UNIQUE INDEX bot_current_assignment ON bot_assignments(profile_id,project_id) WHERE state <> 'removed';
CREATE TABLE bot_profile_bindings (
 assignment_id TEXT NOT NULL REFERENCES bot_assignments(id), project_id TEXT NOT NULL, source TEXT NOT NULL,
 source_id TEXT NOT NULL, role_revision INTEGER NOT NULL, bound_at INTEGER NOT NULL, released_at INTEGER);
CREATE UNIQUE INDEX bot_current_binding ON bot_profile_bindings(project_id,source,source_id) WHERE released_at IS NULL;
CREATE TABLE bot_profile_receipts (owner TEXT NOT NULL, request_id TEXT NOT NULL, digest TEXT NOT NULL,
 result TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(owner,request_id));
CREATE TABLE bot_profile_drafts (owner TEXT NOT NULL, id TEXT NOT NULL, project_id TEXT NOT NULL,
 name TEXT NOT NULL, draft TEXT NOT NULL, expires_at INTEGER NOT NULL, accepted_by TEXT REFERENCES bot_profiles(id),
 PRIMARY KEY(owner,id));
CREATE TABLE bot_profile_proposals (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, id TEXT NOT NULL UNIQUE,
 owner TEXT NOT NULL, draft TEXT NOT NULL, expires_at INTEGER NOT NULL, accepted_by TEXT REFERENCES bot_profiles(id));
`;

interface ProfileRow {
  profileId: string;
  owner: string;
  revision: number;
  roleRevision: number;
  state: BotProfile["state"];
  role: string;
}

interface AssignmentRow extends AssignmentRef {
  profileId: string;
  state: BotAssignment["state"];
  local: string;
  pauseGroup: string | null;
  pinnedRevision: number | null;
}

const profiles = `SELECT p.id profileId,p.owner,p.revision,p.role_revision roleRevision,p.state,r.role
 FROM bot_profiles p JOIN bot_roles r ON p.id=r.profile_id AND p.role_revision=r.revision
 WHERE p.owner=? AND p.state <> 'archived'`;

const assignments = `SELECT id assignmentId,profile_id profileId,project_id projectId,generation,revision,
 state,local,pause_group pauseGroup,pinned_revision pinnedRevision FROM bot_assignments WHERE state <> 'removed'`;

export function listProfiles(
  db: Db,
  owner: string,
  projects: ReadonlySet<string>,
  projectId: string | null,
): BotProfile[] {
  const rows = db
    .prepare<[string], ProfileRow>(profiles + " ORDER BY p.handle")
    .all(owner);

  const links = db.prepare<[string], BotAssignment["bindings"][number]>(
    "SELECT source,source_id sourceId,role_revision roleRevision FROM bot_profile_bindings WHERE assignment_id=? AND released_at IS NULL",
  );

  const role = db.prepare<[string, number], { role: string }>(
    "SELECT role FROM bot_roles WHERE profile_id=? AND revision=?",
  );

  const active = db.prepare<[string], AssignmentRow>(
    assignments + " AND profile_id=? ORDER BY project_id",
  );

  return rows.flatMap((p) => {
    const live = active.all(p.profileId);

    const scoped = live.filter(
      (a) =>
        projects.has(a.projectId) &&
        (projectId === null || projectId === a.projectId),
    );

    if (!scoped.length && (projectId !== null || live.length)) return [];

    return [
      {
        ...roleSchema.parse(JSON.parse(p.role)),
        profileId: p.profileId,
        revision: p.revision,
        roleRevision: p.roleRevision,
        state: p.state,
        assignments: scoped.map((a) => ({
          ...assignmentRef(a),
          state: a.state,
          pauseGroup: a.pauseGroup,
          pinned: a.pinnedRevision !== null,
          pinnedRole:
            a.pinnedRevision !== null && projectId === a.projectId
              ? roleSchema.parse(
                  JSON.parse(role.get(p.profileId, a.pinnedRevision)!.role),
                )
              : null,
          local:
            projectId === a.projectId
              ? localSchema.parse(JSON.parse(a.local))
              : null,
          roleRevision: a.pinnedRevision ?? p.roleRevision,
          bindings: links.all(a.assignmentId),
        })),
      },
    ];
  });
}

function failure(
  reason: Exclude<ProfileResult, ProfileReceipt>["reason"],
  profileId: string | null = null,
): ProfileResult {
  return { ok: false, reason, profileId };
}

export function readReceipt(db: Db, owner: string, key: string) {
  const row = db
    .prepare<[string, string], { digest: string; result: string }>(
      "SELECT digest,result FROM bot_profile_receipts WHERE owner=? AND request_id=?",
    )
    .get(owner, key);

  return (
    row && {
      digest: row.digest,
      receipt: profileContract.bot_profile_receipt.output
        .unwrap()
        .parse(JSON.parse(row.result)),
    }
  );
}

export function applyProfile(
  db: Db,
  owner: string,
  key: string,
  cmd: ProfileCommand,
  projects: ReadonlySet<string>,
): ProfileResult {
  const digest = createHash("sha256").update(JSON.stringify(cmd)).digest("hex");

  return db
    .transaction((): ProfileResult => {
      const previous = readReceipt(db, owner, key);

      if (previous)
        return previous.digest === digest
          ? previous.receipt
          : failure("changed");
      const changed: AssignmentRef[] = [];
      const conflicts: string[] = [];
      const now = Date.now();

      function commit(profileId: string | null): ProfileReceipt {
        const result: ProfileReceipt = {
          ok: true,
          profileId,
          changed,
          conflicts,
        };

        db.prepare("INSERT INTO bot_profile_receipts VALUES(?,?,?,?,?)").run(
          owner,
          key,
          digest,
          JSON.stringify(result),
          now,
        );

        return result;
      }

      const bump = db.prepare(
        "UPDATE bot_profiles SET revision=revision+1 WHERE id=?",
      );

      const byId = db.prepare<[string, string], ProfileRow>(
        profiles + " AND p.id=?",
      );

      const find = (id: string) => byId.get(owner, id);

      const get = db.prepare<[string], AssignmentRow>(
        assignments + " AND id=?",
      );

      function match(ref: AssignmentRef) {
        const row = get.get(ref.assignmentId);

        return row &&
          row.projectId === ref.projectId &&
          row.generation === ref.generation &&
          row.revision === ref.revision &&
          projects.has(row.projectId)
          ? row
          : null;
      }

      function transition(
        row: AssignmentRow,
        state: AssignmentRow["state"] | "removed",
        group: string | null = null,
      ) {
        db.prepare(
          "UPDATE bot_assignments SET revision=revision+1,state=?,pause_group=? WHERE id=?",
        ).run(state, group, row.assignmentId);

        if (state === "removed")
          db.prepare(
            "UPDATE bot_profile_bindings SET released_at=? WHERE assignment_id=? AND released_at IS NULL",
          ).run(now, row.assignmentId);
        changed.push({ ...assignmentRef(row), revision: row.revision + 1 });
      }

      function assign(
        profileId: string,
        projectId: string,
        roleRevision: number,
        local: BotLocal,
      ) {
        const assignmentId = randomUUID();
        db.prepare(`INSERT INTO bot_assignments SELECT ?,?,?,coalesce(max(generation),0)+1,1,'active',NULL,?,?
    FROM bot_assignments WHERE profile_id=? AND project_id=?`).run(
          assignmentId,
          profileId,
          projectId,
          local.pinned ? roleRevision : null,
          JSON.stringify(local),
          profileId,
          projectId,
        );
        changed.push(assignmentRef(get.get(assignmentId)!));

        return assignmentId;
      }

      function saveRole(profileId: string, revision: number, role: BotRole) {
        db.prepare("INSERT INTO bot_roles VALUES(?,?,?)").run(
          profileId,
          revision,
          JSON.stringify(role),
        );
        db.prepare("INSERT OR IGNORE INTO bot_handles VALUES(?,?)").run(
          role.handle,
          profileId,
        );
      }

      if ("projectId" in cmd && !projects.has(cmd.projectId))
        return failure("unavailable");

      if ("assignments" in cmd) {
        const pause = cmd.action === "pauseProject";

        if (pause !== (cmd.group === null)) return failure("stale");

        for (const ref of cmd.assignments) {
          const a = match(ref);

          if (
            !a ||
            a.projectId !== cmd.projectId ||
            find(a.profileId)?.state !== "active" ||
            (pause ? a.state !== "active" : a.pauseGroup !== cmd.group)
          ) {
            conflicts.push(ref.assignmentId);
            continue;
          }

          transition(a, pause ? "paused" : "active", pause ? key : null);
          bump.run(a.profileId);
        }

        return commit(null);
      }

      const profile = cmd.action === "create" ? null : find(cmd.profileId);

      if (
        cmd.action !== "create" &&
        (!profile || profile.revision !== cmd.revision)
      )
        return failure("stale");

      if (cmd.action === "create") {
        if (cmd.draftId) {
          const handoff = db
            .prepare<[string, string, string, number], { draft: string }>(
              "SELECT draft FROM bot_profile_drafts WHERE owner=? AND id=? AND project_id=? AND expires_at>? AND accepted_by IS NULL",
            )
            .get(owner, cmd.draftId, cmd.projectId, now);

          if (!handoff) return failure("stale");

          const original = profileContract.bot_profile_open_draft.output.parse(
            JSON.parse(handoff.draft),
          );

          if (
            original.starter?.recipeId !== cmd.starter?.recipeId ||
            original.starter?.version !== cmd.starter?.version
          )
            return failure("changed");
        }

        if (
          cmd.proposalId &&
          !db
            .prepare(
              "SELECT 1 FROM bot_profile_proposals WHERE id=? AND accepted_by IS NULL AND expires_at>?",
            )
            .get(cmd.proposalId, now)
        )
          return failure("stale");
      }

      if ("role" in cmd) {
        const taken = db
          .prepare<[string], { id: string }>(
            "SELECT profile_id id FROM bot_handles WHERE handle=?",
          )
          .get(cmd.role.handle);

        if (taken && taken.id !== profile?.profileId) {
          const visible = find(taken.id);

          return failure(
            "duplicate",
            visible &&
              roleSchema.parse(JSON.parse(visible.role)).handle ===
                cmd.role.handle &&
              listProfiles(db, owner, projects, null).some(
                (p) => p.profileId === taken.id,
              )
              ? taken.id
              : null,
          );
        }
      }

      if (cmd.action === "create") {
        const id = randomUUID();

        db.prepare("INSERT INTO bot_profiles VALUES(?,?,'draft',1,1,?)").run(
          id,
          owner,
          cmd.role.handle,
        );
        saveRole(id, 1, cmd.role);
        const assigned = assign(id, cmd.projectId, 1, cmd.local);

        if (cmd.automaticLearning)
          db.prepare("INSERT INTO bot_learning_consent VALUES (?,?)").run(
            assigned,
            cmd.automaticLearning,
          );

        if (cmd.draftId)
          db.prepare(
            "UPDATE bot_profile_drafts SET accepted_by=? WHERE owner=? AND id=?",
          ).run(id, owner, cmd.draftId);

        if (cmd.proposalId)
          db.prepare(
            "UPDATE bot_profile_proposals SET accepted_by=? WHERE id=?",
          ).run(id, cmd.proposalId);

        return commit(id);
      }

      if (!profile) return failure("stale");
      const id = profile.profileId;

      if ("assignment" in cmd) {
        const a = match(cmd.assignment);

        if (!a || a.profileId !== id) return failure("stale");

        switch (cmd.action) {
          case "remove":
            transition(a, "removed");
            break;
          case "pauseAssignment":
          case "resumeAssignment": {
            const pause = cmd.action === "pauseAssignment";

            if (pause !== (a.state === "active")) return failure("stale");
            transition(a, pause ? "paused" : "active");
            break;
          }

          case "edit":
            db.prepare(
              "UPDATE bot_assignments SET local=?,pinned_revision=? WHERE id=?",
            ).run(
              JSON.stringify(cmd.local),
              cmd.local.pinned
                ? (a.pinnedRevision ?? profile.roleRevision)
                : null,
              a.assignmentId,
            );
            transition(a, a.state, a.pauseGroup);
            break;
          case "bind":
          case "unbind": {
            const { source, sourceId } = cmd.job;

            if (cmd.action === "bind") {
              const insert = db
                .prepare(`INSERT INTO bot_profile_bindings VALUES(?,?,?,?,?,?,NULL)
          ON CONFLICT(project_id,source,source_id) WHERE released_at IS NULL DO NOTHING`)
                .run(
                  a.assignmentId,
                  a.projectId,
                  source,
                  sourceId,
                  a.pinnedRevision ?? profile.roleRevision,
                  now,
                );

              if (!insert.changes) return failure("bound");
            } else {
              const release = db
                .prepare(
                  "UPDATE bot_profile_bindings SET released_at=? WHERE assignment_id=? AND source=? AND source_id=? AND released_at IS NULL",
                )
                .run(now, a.assignmentId, source, sourceId);

              if (!release.changes) return failure("stale");
            }

            transition(a, a.state, a.pauseGroup);
            break;
          }
        }
      } else {
        const live = db
          .prepare<[string], AssignmentRow>(assignments + " AND profile_id=?")
          .all(id);

        if (live.some((a) => !projects.has(a.projectId)))
          return failure("unavailable");

        switch (cmd.action) {
          case "assign":
            if (live.some((a) => a.projectId === cmd.projectId))
              return failure("bound");
            assign(id, cmd.projectId, profile.roleRevision, cmd.local);
            break;
          case "update":
            saveRole(id, profile.roleRevision + 1, cmd.role);
            db.prepare(
              "UPDATE bot_profiles SET handle=?,role_revision=role_revision+1 WHERE id=?",
            ).run(cmd.role.handle, id);
            break;
          case "archive":
            for (const a of live) transition(a, "removed");
            db.prepare(
              "UPDATE bot_profiles SET state='archived' WHERE id=?",
            ).run(id);
            break;
          case "enable":
          case "pause":
          case "resume": {
            const from = {
              enable: "draft",
              pause: "active",
              resume: "paused",
            } as const;

            if (
              profile.state !== from[cmd.action] ||
              (cmd.action !== "pause" && !live.length)
            )
              return failure("stale");
            db.prepare("UPDATE bot_profiles SET state=? WHERE id=?").run(
              cmd.action === "pause" ? "paused" : "active",
              id,
            );
            break;
          }
        }
      }

      bump.run(id);

      return commit(id);
    })
    .immediate();
}

import type { PluginApi } from "@omnyo/plugin-sdk";

import { createAccessStore, scopeFor } from "./bot-access-store.js";
import type { createBotAccess } from "./bot-access.js";
import { listProfiles } from "./bot-profile-store.js";

import type { Db } from "./data.js";
import type { ScheduleTarget } from "./bot-schedule-contract.js";
import { grantRef } from "./bot-schedule-delivery.js";

export type Background = NonNullable<
  NonNullable<PluginApi["experimental_botSubmissions"]>["scheduled"]
>;

type Access = ReturnType<typeof createBotAccess>;

function hold(): never {
  throw new Error(
    "Review the current assignment, background grant, host, and destination.",
  );
}

export function backgroundAssignment(
  db: Db,
  target: ScheduleTarget,
  workspace?: string,
) {
  const { assignmentId, generation, projectId } = target;

  const row = db
    .prepare<
      [string, string, number],
      { owner: string }
    >(`SELECT p.owner FROM bot_assignments a JOIN bot_profiles p ON a.profile_id=p.id
    WHERE a.id=? AND a.project_id=? AND a.generation=? AND p.state='active' AND a.state='active'`)
    .get(assignmentId, projectId, generation);

  if (!row || (workspace !== undefined && row.owner !== workspace))
    return hold();

  const profile = listProfiles(
    db,
    row.owner,
    new Set([projectId]),
    projectId,
  ).find((p) => p.assignments.some((a) => a.assignmentId === assignmentId));

  const assignment = profile?.assignments.find(
    (a) => a.assignmentId === assignmentId,
  );

  if (!profile || !assignment?.local || assignment.generation !== generation)
    return hold();
  const role = assignment.pinnedRole ?? profile;
  const local = assignment.local;

  return { workspaceId: row.owner, profile, assignment, local, role };
}

export function backgroundGrant(
  db: Db,
  user: string,
  target: ScheduleTarget,
  issuer: string,
  operation: string,
  resourceId: string,
) {
  const { workspaceId, profile, assignment, local } = backgroundAssignment(
    db,
    target,
  );

  const grants = createAccessStore(db)
    .usage(user, issuer)
    .filter((g) => {
      const s = scopeFor(user, g.request);

      return (
        g.state === "active" &&
        g.duration === "project" &&
        !!g.expiresAt &&
        g.expiresAt > Date.now() &&
        s.operation === operation &&
        s.resourceId === resourceId &&
        s.audience === "private" &&
        s.workspaceId === workspaceId &&
        s.projectId === target.projectId &&
        s.generation === target.generation &&
        s.profileId === profile.profileId &&
        s.assignmentId === target.assignmentId &&
        s.assignmentRevision === assignment.revision &&
        (!local.hostId || s.hostId === local.hostId) &&
        s.unattended &&
        !s.rule
      );
    });

  return grants.length === 1 ? grants[0]! : hold();
}

export function approvedModel(
  db: Db,
  access: Access,
  background: Background,
  user: string,
  target: ScheduleTarget,
) {
  const { local, assignment, role } = backgroundAssignment(db, target);

  const grant = backgroundGrant(
    db,
    user,
    target,
    "automations",
    "private.ask",
    target.projectId,
  );

  const { providerId, model, reasoning, hostId, backgroundLimit: cap } = local;

  if (
    local.ceiling !== "schedule" ||
    !cap ||
    providerId !== "codex" ||
    !model ||
    !reasoning ||
    !hostId
  )
    return hold();

  const core = background(user, grant.sessionId);
  const route = core.host(hostId, model);

  if (
    !route.launcherRevision ||
    !core.upkeep ||
    !/^([a-f0-9]{64})$/u.test(grant.connectionRevision)
  )
    return hold();
  const scope = scopeFor(user, grant.request);
  access.verifyForExecution(
    grant.id,
    grant.revision,
    scope,
    "inspect",
    assignment.roleRevision,
    { providerId, model, reasoningLevel: reasoning },
  );

  return {
    core,
    grant,
    hostId,
    route,
    reasoning,
    role: [role.role, role.playbook, local.instructions]
      .filter(Boolean)
      .join("\n\n"),
    model: {
      providerId,
      model,
      profileId: null,
      accountId: scope.accountId,

      launcherRevision: route.launcherRevision,
      allowanceId: grant.connectionRevision,
      cap,
      included: true as const,
    },
    grants: [grantRef(grant)],
  };
}

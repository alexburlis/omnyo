import type { BotSourceDirectory } from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import { listProfiles } from "./bot-profile-store.js";

type Assignments = NonNullable<
  Parameters<BotSourceDirectory["registerReader"]>[2]
>;

export function knowledgeAssignments(db: Db): Assignments {
  const visible = db.prepare<[string], { projectId: string }>(
    `SELECT DISTINCT a.project_id AS projectId
      FROM bot_assignments a JOIN bot_profiles p ON a.profile_id=p.id
      WHERE p.owner=? AND p.state <> 'archived' AND a.state <> 'removed'`,
  );

  return (workspaceId) => {
    const projects = new Set(
      visible.all(workspaceId).map((row) => row.projectId),
    );

    return listProfiles(db, workspaceId, projects, null).flatMap((profile) =>
      profile.assignments.map((a) => ({
        projectId: a.projectId,
        profileId: profile.profileId,
        assignmentId: a.assignmentId,
        name: profile.name,
        generation: a.generation,
        assignmentRevision: a.revision,
        profileRevision: profile.revision,
        active: profile.state === "active" && a.state === "active",
      })),
    );
  };
}

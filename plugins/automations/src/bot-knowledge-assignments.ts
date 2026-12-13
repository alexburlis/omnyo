import type { BotSourceDirectory } from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";

type Assignments = NonNullable<
  Parameters<BotSourceDirectory["registerReader"]>[2]
>;

export function knowledgeAssignments(db: Db): Assignments {
  const query = `SELECT a.id assignmentId,a.project_id projectId,p.id profileId,
    a.generation,a.revision assignmentRevision,p.revision profileRevision,
    json_extract(r.role,'$.name') name,
    (p.state='active' AND a.state='active') enabled,
    c.assignment_id IS NOT NULL consent
    FROM bot_assignments a JOIN bot_profiles p ON a.profile_id=p.id
    JOIN bot_roles r ON p.id=r.profile_id AND r.revision=coalesce(a.pinned_revision,p.role_revision)
    LEFT JOIN bot_learning_consent c ON c.assignment_id=a.id
    WHERE p.owner=? AND p.state <> 'archived' AND a.state <> 'removed'`;

  type Row = Omit<
    ReturnType<Assignments>[number],
    "active" | "automaticLearning"
  > & { enabled: number; consent: number };

  const all = db.prepare<[string], Row>(
    query + " ORDER BY p.handle,a.project_id",
  );

  const one = db.prepare<[string, string], Row>(query + " AND a.id=?");

  return (workspaceId, assignmentId) => {
    const rows = assignmentId
      ? one.all(workspaceId, assignmentId)
      : all.all(workspaceId);

    return rows.map(({ enabled, consent, ...item }) => ({
      ...item,
      active: !!enabled,
      automaticLearning: !!consent,
    }));
  };
}

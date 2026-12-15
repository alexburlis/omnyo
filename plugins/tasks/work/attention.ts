import { randomUUID } from "node:crypto";
import type { PluginApi } from "@omnyo/plugin-sdk";
import type { WorkActor } from "../access";
import type { WorkReviewAttentionItem } from "../shared/work-contract";

type Database = ReturnType<PluginApi["storage"]["database"]>;

type AttentionRow = Omit<
  WorkReviewAttentionItem,
  "key" | "appProjectIds" | "dismissed" | "observedOnly"
> & {
  prId: string;
  workProjectId: string;
  observedOnly: number;
  dismissed: number;
};

export function listWorkReviewAttention(
  db: Database,
  actor: Pick<WorkActor, "userId" | "githubLogin">,
  allowedWorkProjects?: ReadonlySet<string>,
) {
  return reviewAttention(db, actor, undefined, allowedWorkProjects);
}

type ProjectAccess = {
  id: string;
  repositories: readonly string[];
  pulls?: readonly { repo: string; number: number }[];
};

export function scopedReviewAttention(
  db: Database,
  actor: Pick<WorkActor, "userId" | "githubLogin">,
  projectId: string,
  projects: readonly ProjectAccess[],
) {
  return reviewAttention(db, actor, { projectId, projects });
}

function reviewAttention(
  db: Database,
  actor: Pick<WorkActor, "userId" | "githubLogin">,
  scope?: { projectId: string; projects: readonly ProjectAccess[] },
  allowedWorkProjects?: ReadonlySet<string>,
): WorkReviewAttentionItem[] {
  if (actor.githubLogin === null) return [];

  const rows = db
    .prepare<
      [string, string, string | null, string | null, string],
      AttentionRow
    >(`SELECT pr.id AS prId, t.project_id AS workProjectId, r.requested_at IS NULL AS observedOnly,
    lower(pr.repo) AS repo, pr.number, pr.url, p.prefix || '-' || t.number AS taskKey,
    t.title, p.linked_app_project_id AS appProjectId, r.login AS reviewerLogin,
    COALESCE(r.requested_at, r.first_seen_at) AS requestedAt,
    CASE WHEN d.token IS NULL THEN 0 ELSE 1 END AS dismissed
    FROM work_pr_review_requests r
    JOIN work_pull_requests pr ON pr.id = r.pr_id
    JOIN work_repositories approved ON approved.repo = pr.repo
    JOIN shared_work_prs l ON l.pr_id = pr.id
    JOIN tasks t ON t.id = l.task_id
    JOIN projects p ON p.id = t.project_id
    LEFT JOIN work_needs_you_dismissals d ON d.pr_id = pr.id AND d.user_id = ?
      AND d.reviewer_login = r.login COLLATE NOCASE
    WHERE r.kind = 'user' AND r.login = ? COLLATE NOCASE
      AND (? IS NULL OR (p.linked_app_project_id = ?
        AND EXISTS (SELECT 1 FROM json_each(?) allowed,
        json_each(allowed.value, '$.repositories') repositories
        WHERE json_extract(allowed.value,'$.id')=p.id AND repositories.value=pr.repo COLLATE NOCASE
          AND (json_type(allowed.value,'$.pulls') IS NULL OR EXISTS (
             SELECT 1 FROM json_each(allowed.value,'$.pulls') pull
             WHERE json_extract(pull.value,'$.repo')=pr.repo COLLATE NOCASE AND json_extract(pull.value,'$.number')=pr.number)))))
      AND pr.state IN ('open', 'draft') AND t.status <> 'canceled'
    ORDER BY lower(pr.repo), pr.number, p.prefix, t.number, t.id`)
    .all(
      actor.userId,
      actor.githubLogin,
      scope?.projectId ?? null,
      scope?.projectId ?? null,
      JSON.stringify(scope?.projects ?? []),
    );

  const items = new Map<string, WorkReviewAttentionItem>();

  for (const row of rows) {
    if (allowedWorkProjects && !allowedWorkProjects.has(row.workProjectId))
      continue;
    const key = `review:github:${row.repo}#${row.number}:${actor.userId}`;
    const existing = items.get(key);

    if (existing) {
      if (
        row.appProjectId !== null &&
        !existing.appProjectIds.includes(row.appProjectId)
      )
        existing.appProjectIds.push(row.appProjectId);
      continue;
    }

    items.set(key, {
      key,
      repo: row.repo,
      number: row.number,
      url: row.url,
      taskKey: row.taskKey,
      title: row.title,
      appProjectId: row.appProjectId,
      appProjectIds: row.appProjectId === null ? [] : [row.appProjectId],
      reviewerLogin: row.reviewerLogin,
      requestedAt: row.requestedAt,
      observedOnly: Boolean(row.observedOnly),
      dismissed: row.dismissed === 1,
    });
  }

  return [...items.values()];
}

export function dismissWorkReviewAttention(
  db: Database,
  actor: Pick<WorkActor, "userId" | "githubLogin">,
  key: string,
  requestedAt: string,
  at: string,
  allowedWorkProjects?: ReadonlySet<string>,
): string | null {
  return db.transaction(() => {
    const item = listWorkReviewAttention(db, actor, allowedWorkProjects).find(
      (entry) => entry.key === key,
    );

    if (!item || item.requestedAt !== requestedAt)
      throw new Error("This review request is no longer available.");
    const token = randomUUID();

    const result = db
      .prepare<[string, string, string, string, string, string, number]>(`
      INSERT INTO work_needs_you_dismissals
        (user_id, item_key, reviewer_login, dismissed_at, token, pr_id)
      SELECT ?, ?, ?, ?, ?, id FROM work_pull_requests WHERE repo = ? AND number = ?
      ON CONFLICT(user_id, item_key) DO UPDATE SET
        reviewer_login = excluded.reviewer_login, dismissed_at = excluded.dismissed_at,
        token = excluded.token, pr_id = excluded.pr_id
      WHERE work_needs_you_dismissals.reviewer_login <> excluded.reviewer_login COLLATE NOCASE
    `)
      .run(
        actor.userId,
        key,
        item.reviewerLogin,
        at,
        token,
        item.repo,
        item.number,
      );

    return result.changes > 0 ? token : null;
  })();
}

export function restoreWorkReviewAttention(
  db: Database,
  userId: string,
  key: string,
  token: string,
): boolean {
  return (
    db
      .prepare<[string, string, string]>(`DELETE FROM work_needs_you_dismissals
    WHERE user_id = ? AND item_key = ? AND token = ?`)
      .run(userId, key, token).changes > 0
  );
}

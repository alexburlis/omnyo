import { randomUUID } from "node:crypto";
import type { PluginApi } from "@omnyo/plugin-sdk";
import type {
  WorkPullRequestRecord,
  TaskPullRequestLink,
  WorkReviewRequestRecord,
  WorkDeploySourceRecord,
  WorkPrDeployRecord,
  WorkRepositoryRecord,
} from "./types";

type Database = ReturnType<PluginApi["storage"]["database"]>;

type Parameter = string | number | null;

export type PullRequestSnapshot = Pick<
  WorkPullRequestRecord,
  | "title"
  | "state"
  | "headRef"
  | "baseRef"
  | "mergeCommitSha"
  | "mergedAt"
  | "checksState"
  | "checksFailed"
  | "checksTotal"
  | "reviewDecision"
  | "ghUpdatedAt"
> &
  Partial<
    Pick<WorkPullRequestRecord, "repositoryId" | "prNodeId" | "reviewSummary">
  >;

export type PullRequestChange = {
  [K in keyof PullRequestSnapshot]-?: {
    field: K;
    before: PullRequestSnapshot[K];
    after: PullRequestSnapshot[K];
  };
}[keyof PullRequestSnapshot];

const prColumns = `id, repository_id AS repositoryId, pr_node_id AS prNodeId, review_summary AS reviewSummary, repo, number, url, title, state, head_ref AS headRef,
base_ref AS baseRef, merge_commit_sha AS mergeCommitSha, merged_at AS mergedAt,
checks_state AS checksState, checks_failed AS checksFailed, checks_total AS checksTotal,
review_decision AS reviewDecision, gh_updated_at AS ghUpdatedAt,
first_seen_at AS firstSeenAt, fetched_at AS fetchedAt, fetch_error AS fetchError`;

const linkColumns = `task_id AS taskId, pr_id AS prId, source, thread_id AS threadId,
linked_by_user_id AS linkedByUserId, linked_at AS linkedAt`;

const reviewColumns = `pr_id AS prId, kind, login, requested_at AS requestedAt, first_seen_at AS firstSeenAt`;

const sourceColumns = `project_id AS projectId, source_id AS sourceId, revision, repository_id AS repositoryId, provider, repo, environment,
set_by_user_id AS setByUserId, set_at AS setAt, last_checked_at AS lastCheckedAt, last_error AS lastError`;

const deployColumns = `pr_id AS prId, environment, state, deployment_id AS deploymentId,
deploy_sha AS deploySha, environment_url AS environmentUrl, live_at AS liveAt,
checked_at AS checkedAt, error`;

const repositoryColumns = `repo, reason, approved_by_user_id AS approvedByUserId, approved_at AS approvedAt`;

const placeholders = (values: readonly unknown[]) =>
  values.map(() => "?").join(", ");

export function reviewIds(db: Database, taskId: string) {
  return db
    .prepare<[string], { id: string }>(
      "SELECT review_id AS id FROM work_bot_review_links WHERE task_id=?",
    )
    .all(taskId)
    .map((row) => row.id);
}

export function createWorkStore(db: Database) {
  function getPullRequest(repo: string, number: number) {
    return (
      db
        .prepare<[string, number], WorkPullRequestRecord>(
          `SELECT ${prColumns} FROM work_pull_requests WHERE repo = ? AND number = ?`,
        )
        .get(repo, number) ?? null
    );
  }

  function requirePullRequest(id: string) {
    const pr = db
      .prepare<[string], WorkPullRequestRecord>(
        `SELECT ${prColumns} FROM work_pull_requests WHERE id = ?`,
      )
      .get(id);

    if (!pr) throw new Error("Pull request not found");

    return pr;
  }

  function upsertPullRequest(
    input: Pick<WorkPullRequestRecord, "repo" | "number" | "url">,
  ) {
    db.prepare<[string, string, number, string, string]>(
      `INSERT INTO work_pull_requests (id, repo, number, url, first_seen_at)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT(repo, number) DO UPDATE SET url = excluded.url`,
    ).run(
      randomUUID(),
      input.repo,
      input.number,
      input.url,
      new Date().toISOString(),
    );
    const pr = getPullRequest(input.repo, input.number);

    if (!pr) throw new Error("Pull request was not stored");

    return pr;
  }

  function linkPullRequest(input: Omit<TaskPullRequestLink, "linkedAt">) {
    db.prepare<Parameter[]>(`INSERT INTO task_pull_requests
      (task_id, pr_id, source, thread_id, linked_by_user_id, linked_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(task_id, pr_id) DO NOTHING`).run(
      input.taskId,
      input.prId,
      input.source,
      input.threadId,
      input.linkedByUserId,
      new Date().toISOString(),
    );

    const link = db
      .prepare<[string, string], TaskPullRequestLink>(
        `SELECT ${linkColumns} FROM shared_work_prs WHERE task_id = ? AND pr_id = ?`,
      )
      .get(input.taskId, input.prId);

    if (!link) throw new Error("Pull request link was not stored");

    return link;
  }

  function unlinkPullRequest(taskId: string, prId: string) {
    return (
      db
        .prepare<[string, string]>(
          "DELETE FROM task_pull_requests WHERE task_id = ? AND pr_id = ?",
        )
        .run(taskId, prId).changes > 0
    );
  }

  function listPullRequestsForTasks(taskIds: string[]) {
    if (!taskIds.length) return [];

    const ids = JSON.stringify(taskIds);

    const links = db
      .prepare<[string], TaskPullRequestLink>(
        `SELECT ${linkColumns} FROM shared_work_prs
       WHERE task_id IN (SELECT value FROM json_each(?))
       ORDER BY linked_at, task_id, pr_id`,
      )
      .all(ids);

    const prs = db
      .prepare<[string], WorkPullRequestRecord>(
        `SELECT ${prColumns} FROM work_pull_requests WHERE id IN (
         SELECT pr_id FROM shared_work_prs
         WHERE task_id IN (SELECT value FROM json_each(?))
       )`,
      )
      .all(ids);

    const byId = new Map(prs.map((pr) => [pr.id, pr]));

    return links.flatMap((link) => {
      const pr = byId.get(link.prId);

      return pr ? [{ link, pr }] : [];
    });
  }

  function listPullRequestsToRefresh(input: {
    now: string;
    freshForMs: number;
    limit: number;
    onlyTaskId?: string | null;
    watchedPrIds?: readonly string[];
  }) {
    const watched = JSON.stringify(input.watchedPrIds ?? []);
    const onlyTaskId = input.onlyTaskId ?? null;

    const staleBefore = new Date(
      Date.parse(input.now) - input.freshForMs,
    ).toISOString();

    return db
      .prepare<
        [string | null, string | null, string, string, string, number],
        WorkPullRequestRecord
      >(
        `SELECT ${prColumns} FROM work_pull_requests
       WHERE repo IN (SELECT repo FROM work_repositories)
         AND EXISTS (SELECT 1 FROM shared_work_prs
           WHERE pr_id = work_pull_requests.id AND (? IS NULL OR task_id = ?))
         AND (state IS NULL
           OR ((state IN ('open', 'draft') OR id IN (SELECT value FROM json_each(?))) AND (fetched_at IS NULL OR fetched_at <= ?))
           OR (state = 'merged' AND (merge_commit_sha IS NULL OR pr_node_id IS NULL OR repository_id IS NULL)))
       ORDER BY id IN (SELECT value FROM json_each(?)) DESC, fetched_at IS NOT NULL, fetched_at, id LIMIT ?`,
      )
      .all(onlyTaskId, onlyTaskId, watched, staleBefore, watched, input.limit);
  }

  const applyPullRequestSnapshot = db.transaction(
    (prId: string, snapshot: PullRequestSnapshot, fetchedAt: string) => {
      const before = requirePullRequest(prId);
      const changed: PullRequestChange[] = [];

      if (
        (before.repositoryId &&
          snapshot.repositoryId &&
          before.repositoryId !== snapshot.repositoryId) ||
        (before.prNodeId &&
          snapshot.prNodeId &&
          before.prNodeId !== snapshot.prNodeId)
      ) {
        throw new Error("The linked GitHub pull request changed identity.");
      }

      function change<K extends keyof PullRequestSnapshot>(field: K) {
        if (before[field] !== snapshot[field]) {
          return { field, before: before[field], after: snapshot[field] };
        }

        return null;
      }

      const title = change("title");

      if (title) changed.push(title);
      const state = change("state");

      if (state) changed.push(state);
      const headRef = change("headRef");

      if (headRef) changed.push(headRef);
      const baseRef = change("baseRef");

      if (baseRef) changed.push(baseRef);
      const mergeCommitSha = change("mergeCommitSha");

      if (mergeCommitSha) changed.push(mergeCommitSha);
      const mergedAt = change("mergedAt");

      if (mergedAt) changed.push(mergedAt);
      const checksState = change("checksState");

      if (checksState) changed.push(checksState);
      const checksFailed = change("checksFailed");

      if (checksFailed) changed.push(checksFailed);
      const checksTotal = change("checksTotal");

      if (checksTotal) changed.push(checksTotal);
      const reviewDecision = change("reviewDecision");

      if (reviewDecision) changed.push(reviewDecision);
      const ghUpdatedAt = change("ghUpdatedAt");

      if (ghUpdatedAt) changed.push(ghUpdatedAt);
      db.prepare<
        Parameter[]
      >(`UPDATE work_pull_requests SET repository_id = ?, pr_node_id = ?, review_summary = ?, title = ?, state = ?, head_ref = ?, base_ref = ?,
      merge_commit_sha = ?, merged_at = ?, checks_state = ?, checks_failed = ?, checks_total = ?,
      review_decision = ?, gh_updated_at = ?, fetched_at = ?, fetch_error = NULL WHERE id = ?`).run(
        snapshot.repositoryId ?? before.repositoryId ?? null,
        snapshot.prNodeId ?? before.prNodeId ?? null,
        snapshot.reviewSummary ?? null,
        snapshot.title,
        snapshot.state,
        snapshot.headRef,
        snapshot.baseRef,
        snapshot.mergeCommitSha,
        snapshot.mergedAt,
        snapshot.checksState,
        snapshot.checksFailed,
        snapshot.checksTotal,
        snapshot.reviewDecision,
        snapshot.ghUpdatedAt,
        fetchedAt,
        prId,
      );

      return { changed };
    },
  );

  function recordPullRequestError(
    prIds: string[],
    message: string,
    at: string,
  ) {
    if (!prIds.length) return;
    db.prepare<Parameter[]>(
      `UPDATE work_pull_requests SET fetch_error = ?, fetched_at = ? WHERE id IN (${placeholders(prIds)})`,
    ).run(message, at, ...prIds);
  }

  const replaceReviewRequests = db.transaction(
    (
      prId: string,
      requests: Pick<
        WorkReviewRequestRecord,
        "kind" | "login" | "requestedAt"
      >[],
      at: string,
    ) => {
      const previous = listReviewRequestsForPullRequests([prId]);
      db.prepare<[string]>(
        "DELETE FROM work_pr_review_requests WHERE pr_id = ?",
      ).run(prId);

      for (const request of requests) {
        const prior = previous.find(
          (row) =>
            row.kind === request.kind &&
            row.login.toLowerCase() === request.login.toLowerCase(),
        );

        const firstSeenAt = prior?.firstSeenAt ?? at;

        const requestedAt =
          request.requestedAt &&
          Number.isFinite(Date.parse(request.requestedAt)) &&
          (!prior?.requestedAt ||
            Date.parse(request.requestedAt) >= Date.parse(prior.requestedAt))
            ? request.requestedAt
            : (prior?.requestedAt ?? null);

        if (prior?.requestedAt && requestedAt !== prior.requestedAt) {
          db.prepare<[string, string]>(
            "DELETE FROM work_needs_you_dismissals WHERE pr_id=? AND reviewer_login=? COLLATE NOCASE",
          ).run(prId, request.login);
        }

        db.prepare<
          Parameter[]
        >(`INSERT INTO work_pr_review_requests (pr_id, kind, login, requested_at, first_seen_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(pr_id, kind, login) DO UPDATE SET requested_at = excluded.requested_at`).run(
          prId,
          request.kind,
          request.login,
          requestedAt,
          firstSeenAt,
        );
      }

      db.prepare<[string]>(`DELETE FROM work_needs_you_dismissals
        WHERE pr_id = ? AND NOT EXISTS (
          SELECT 1 FROM work_pr_review_requests r
          WHERE r.pr_id = work_needs_you_dismissals.pr_id AND r.kind = 'user'
            AND r.login = work_needs_you_dismissals.reviewer_login COLLATE NOCASE
        )`).run(prId);
      db.prepare<[string]>(`DELETE FROM work_needs_you_dismissals
        WHERE pr_id = ? AND EXISTS (
          SELECT 1 FROM work_pr_review_requests r
          WHERE r.pr_id = work_needs_you_dismissals.pr_id AND r.kind = 'user'
            AND r.login = work_needs_you_dismissals.reviewer_login COLLATE NOCASE
            AND julianday(r.requested_at) > julianday(work_needs_you_dismissals.dismissed_at)
        )`).run(prId);
    },
  );

  function listReviewRequestsForPullRequests(prIds: string[]) {
    if (!prIds.length) return [];

    return db
      .prepare<string[], WorkReviewRequestRecord>(
        `SELECT ${reviewColumns} FROM work_pr_review_requests WHERE pr_id IN (${placeholders(prIds)}) ORDER BY pr_id, kind, login`,
      )
      .all(...prIds);
  }

  function getDeploySource(projectId: string) {
    return (
      db
        .prepare<[string], WorkDeploySourceRecord>(
          `SELECT ${sourceColumns} FROM work_deploy_sources WHERE project_id = ?`,
        )
        .get(projectId) ?? null
    );
  }

  function listDeploySources() {
    return db
      .prepare<[], WorkDeploySourceRecord>(
        `SELECT ${sourceColumns} FROM work_deploy_sources ORDER BY project_id`,
      )
      .all();
  }

  function deletePrDeploysForProject(projectId: string) {
    db.prepare<[string, string]>(
      `DELETE FROM work_pr_deploys AS deploy
       WHERE EXISTS (
         SELECT 1 FROM tasks
         JOIN shared_work_prs link ON link.task_id = tasks.id AND link.pr_id = deploy.pr_id
         WHERE tasks.project_id = ?
       )
       AND NOT EXISTS (
         SELECT 1 FROM work_deploy_sources source
         JOIN tasks ON tasks.project_id = source.project_id
         JOIN shared_work_prs link ON link.task_id = tasks.id AND link.pr_id = deploy.pr_id
         JOIN work_pull_requests pr ON pr.id = deploy.pr_id AND pr.repo = source.repo
         WHERE source.project_id <> ? AND source.environment = deploy.environment
       )`,
    ).run(projectId, projectId);
  }

  const setDeploySource = db.transaction(
    (
      projectId: string,
      source: {
        repo: string;
        environment: string;
        repositoryId?: number;
      } | null,
      userId: string,
      at: string,
    ) => {
      const previous = getDeploySource(projectId);

      if (
        !source ||
        previous?.repo.toLowerCase() !== source.repo.toLowerCase() ||
        previous.environment !== source.environment
      ) {
        deletePrDeploysForProject(projectId);
      }

      if (!source) {
        db.prepare<[string]>(
          "DELETE FROM work_deploy_sources WHERE project_id = ?",
        ).run(projectId);

        return null;
      }

      db.prepare<Parameter[]>(`INSERT INTO work_deploy_sources
      (project_id, repo, environment, set_by_user_id, set_at, source_id, repository_id) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id) DO UPDATE SET repo = excluded.repo, environment = excluded.environment,
      revision = revision + 1, repository_id = excluded.repository_id, set_by_user_id = excluded.set_by_user_id, set_at = excluded.set_at, last_checked_at = NULL, last_error = NULL`).run(
        projectId,
        source.repo,
        source.environment,
        userId,
        at,
        randomUUID(),
        source.repositoryId ?? null,
      );
      approveRepository(source.repo, "deploy_source", userId, at);

      return getDeploySource(projectId);
    },
  );

  function recordDeploySourceCheck(
    projectId: string,
    input: { checkedAt: string; error: string | null },
  ) {
    db.prepare<Parameter[]>(
      "UPDATE work_deploy_sources SET last_checked_at = ?, last_error = ? WHERE project_id = ?",
    ).run(input.checkedAt, input.error, projectId);
  }

  function listMergedPullRequestsForSource(
    projectId: string,
    repo: string,
    mergedAfter: string,
    watched: readonly string[] = [],
  ) {
    return db
      .prepare<
        [string, string, string, string, string],
        WorkPullRequestRecord
      >(`SELECT ${prColumns} FROM work_pull_requests
      WHERE repo = ? AND state = 'merged' AND merge_commit_sha IS NOT NULL AND (merged_at >= ? OR id IN (SELECT value FROM json_each(?)))
      AND id IN (SELECT pr_id FROM shared_work_prs JOIN tasks ON tasks.id = task_id WHERE project_id = ?)
      ORDER BY id IN (SELECT value FROM json_each(?)) DESC, merged_at DESC, id LIMIT 200`)
      .all(
        repo,
        mergedAfter,
        JSON.stringify(watched),
        projectId,
        JSON.stringify(watched),
      );
  }

  function upsertPrDeploy(record: WorkPrDeployRecord) {
    db.prepare<Parameter[]>(`INSERT INTO work_pr_deploys
      (pr_id, environment, state, deployment_id, deploy_sha, environment_url, live_at, checked_at, error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(pr_id, environment) DO UPDATE SET
      state = excluded.state, deployment_id = excluded.deployment_id, deploy_sha = excluded.deploy_sha,
      environment_url = excluded.environment_url, live_at = excluded.live_at,
      checked_at = excluded.checked_at, error = excluded.error`).run(
      record.prId,
      record.environment,
      record.state,
      record.deploymentId,
      record.deploySha,
      record.environmentUrl,
      record.liveAt,
      record.checkedAt,
      record.error,
    );
  }

  function listPrDeploys(prIds: string[]) {
    if (!prIds.length) return [];

    return db
      .prepare<
        string[],
        WorkPrDeployRecord
      >(`SELECT ${deployColumns} FROM work_pr_deploys
      WHERE pr_id IN (${placeholders(prIds)}) ORDER BY pr_id, environment`)
      .all(...prIds);
  }

  function listCurrentDeploys(projectId: string, prIds: string[]) {
    return db
      .prepare<[string, string], WorkPrDeployRecord>(`SELECT ${deployColumns}
      FROM work_current_deploys WHERE project_id=? AND pr_id IN (SELECT value FROM json_each(?))`)
      .all(projectId, JSON.stringify(prIds));
  }

  function bindReview(taskId: string, reviewId: string) {
    if (!reviewId.trim()) throw new Error("A review reference is required.");
    db.prepare<[string, string]>(
      "INSERT INTO work_bot_review_links(task_id,review_id) VALUES(?,?) ON CONFLICT DO NOTHING",
    ).run(taskId, reviewId);
  }

  function linkedTaskIds(prId: string) {
    return db
      .prepare<[string], { taskId: string }>(
        "SELECT task_id AS taskId FROM shared_work_prs WHERE pr_id = ? ORDER BY task_id",
      )
      .all(prId)
      .map((row) => row.taskId);
  }

  function approveRepository(
    repo: string,
    reason: WorkRepositoryRecord["reason"],
    userId: string,
    at: string,
  ) {
    db.prepare<
      Parameter[]
    >(`INSERT INTO work_repositories (repo, reason, approved_by_user_id, approved_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(repo) DO NOTHING`).run(
      repo,
      reason,
      userId,
      at,
    );

    const record = db
      .prepare<[string], WorkRepositoryRecord>(
        `SELECT ${repositoryColumns} FROM work_repositories WHERE repo = ?`,
      )
      .get(repo);

    if (!record) throw new Error("Repository approval was not stored");

    return record;
  }

  function isRepositoryApproved(repo: string) {
    return Boolean(
      db
        .prepare<[string], { found: number }>(
          "SELECT 1 AS found FROM work_repositories WHERE repo = ?",
        )
        .get(repo),
    );
  }

  function listApprovedRepositories() {
    return db
      .prepare<[], WorkRepositoryRecord>(
        `SELECT ${repositoryColumns} FROM work_repositories ORDER BY repo`,
      )
      .all();
  }

  return {
    upsertPullRequest,
    getPullRequest,
    linkPullRequest,
    unlinkPullRequest,
    listPullRequestsForTasks,
    listPullRequestsToRefresh,
    applyPullRequestSnapshot,
    recordPullRequestError,
    replaceReviewRequests,
    listReviewRequestsForPullRequests,
    getDeploySource,
    listDeploySources,
    setDeploySource,
    recordDeploySourceCheck,
    listMergedPullRequestsForSource,
    upsertPrDeploy,
    listPrDeploys,
    listCurrentDeploys,
    deletePrDeploysForProject,
    bindReview,
    reviewIds: (taskId: string) => reviewIds(db, taskId),
    linkedTaskIds,
    approveRepository,
    isRepositoryApproved,
    listApprovedRepositories,
  };
}

export type WorkStore = ReturnType<typeof createWorkStore>;

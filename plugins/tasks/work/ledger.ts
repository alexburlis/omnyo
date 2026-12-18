import type { PluginApi } from "@omnyo/plugin-sdk";
import type { WorkActor } from "../access";
import { canDeleteTask } from "../access";
import type {
  Task,
  TaskThread,
  WorkPullRequestRecord,
  WorkReviewRequestRecord,
  WorkPrDeployRecord,
  WorkDeploySourceRecord,
} from "../db";
import type {
  WorkItem,
  WorkItemDetail,
  WorkLedger,
  WorkLedgerFilters,
  WorkMember,
  WorkPullRequest,
  WorkStage,
  WorkSummary,
  WorkWindowDays,
} from "../shared/work-contract";
import { workHistory } from "../shared/work-contract";
import { byAttention } from "../shared/work-order";
import { workStage } from "./stage";
import { presentWorkPullRequest } from "./pull-request-view";

export type { WorkLedgerFilters } from "../shared/work-contract";

type Database = ReturnType<PluginApi["storage"]["database"]>;

type Parameter = string | number | null;

type TaskRow = Omit<Task, "milestone"> & {
  projectName: string;
  projectColor: string;
  projectPrefix: string;
  appProjectId: string | null;
  milestoneId: string | null;
  milestoneName: string | null;
  inWindow: number;
  history?: string | null;
  pending?: string | null;
  bot?: string | null;
  proposal?: string | null;
  human?: string | null;
};

type PrRow = WorkPullRequestRecord & { taskId: string; approved: number };

interface ProjectRow {
  sourceId: string | null;
  revision: number | null;
  repositoryId: number | null;
  projectId: string;
  name: string;
  prefix: string;
  color: string;
  appProjectId: string | null;
  sourceRepo: string | null;
  environment: string | null;
  setByUserId: string | null;
  setAt: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  milestonesJson: string;
  /** Non-canceled tasks, owner-filtered for Me; read only for the summary. */
  taskCount: number;
}

interface MilestoneRow {
  id: string;
  name: string;
  targetDate: string | null;
  position: number;
}

interface Rows {
  tasks: TaskRow[];
  milestoneTasks: TaskRow[];
  threads: TaskThread[];
  prs: PrRow[];
  reviews: WorkReviewRequestRecord[];
  deploys: (WorkPrDeployRecord & { projectId: string })[];
  projects: ProjectRow[];
  truncated: boolean;
  history: NonNullable<WorkItemDetail["deploymentHistory"]>;
}

const LOADED_AT = new Date().toISOString();

const DAY_MS = 24 * 60 * 60 * 1_000;

const DEFAULT_WINDOW_DAYS = 7;

const priorityOrder = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };

const taskColumns = `t.id, t.project_id AS projectId, t.number,
p.prefix || '-' || t.number AS key, t.title, t.description, t.status, t.priority,
t.due_date AS dueDate, t.parent_task_id AS parentTaskId, t.position,
t.created_at AS createdAt, t.updated_at AS updatedAt, t.owner_user_id AS ownerUserId,
t.creator_user_id AS creatorUserId, t.status_source AS statusSource,
t.status_changed_at AS statusChangedAt, p.name AS projectName, p.color AS projectColor,
p.prefix AS projectPrefix, p.linked_app_project_id AS appProjectId,
t.milestone_id AS milestoneId, m.name AS milestoneName`;

const prColumns = `p.id,p.repository_id AS repositoryId,p.pr_node_id AS prNodeId,p.review_summary AS reviewSummary, p.repo, p.number, p.url, p.title, p.state, p.head_ref AS headRef,
p.base_ref AS baseRef, p.merge_commit_sha AS mergeCommitSha, p.merged_at AS mergedAt,
p.checks_state AS checksState, p.checks_failed AS checksFailed, p.checks_total AS checksTotal,
p.review_decision AS reviewDecision, p.gh_updated_at AS ghUpdatedAt,
p.first_seen_at AS firstSeenAt, p.fetched_at AS fetchedAt, p.fetch_error AS fetchError`;

const taskScope = `t.status <> 'canceled'
      AND (? IS NULL OR t.project_id = ?) AND (? IS NULL OR p.linked_app_project_id = ?)`;

const taskSource = `FROM tasks t
      JOIN projects p ON p.id = t.project_id
      LEFT JOIN milestones m ON m.id = t.milestone_id`;

function readRows(
  db: Database,
  filters: Pick<WorkLedgerFilters, "projectId" | "appProjectId"> & {
    milestoneId?: string | null | undefined;
    windowDays?: WorkWindowDays | undefined;
  },
  now: Date,
  taskKey?: string,
  summary: { ownerId: string | null } | null = null,
): Rows {
  const withMilestoneTasks = summary !== null;

  const windowDays =
    filters.windowDays === undefined ? DEFAULT_WINDOW_DAYS : filters.windowDays;

  const cutoff =
    windowDays === null
      ? null
      : new Date(now.getTime() - windowDays * DAY_MS).toISOString();

  return db.transaction(() => {
    const scope: Parameter[] = [
      filters.projectId,
      filters.projectId,
      filters.appProjectId,
      filters.appProjectId,
    ];

    const milestoneId = filters.milestoneId ?? null;
    const params: Parameter[] = [...scope, milestoneId, milestoneId];

    // INVARIANT: without a window every non-canceled task is a candidate, still under the 500-item cap.
    const keyFilter =
      taskKey === undefined && cutoff === null
        ? ""
        : taskKey === undefined
          ? `AND (
      t.status IN ('backlog', 'todo', 'in_progress', 'in_review') OR t.status_changed_at >= ?
      OR EXISTS (
        SELECT 1 FROM shared_work_prs l JOIN work_pull_requests pr ON pr.id = l.pr_id
        JOIN work_repositories approved ON approved.repo = pr.repo
        WHERE l.task_id = t.id AND (
          pr.state IN ('open', 'draft') OR (pr.state = 'merged' AND pr.merged_at >= ?)
          OR EXISTS (SELECT 1 FROM work_current_deploys d
            WHERE d.pr_id = pr.id AND d.state = 'live' AND d.live_at >= ?
              AND d.project_id = t.project_id)
        )
      )
    )`
          : `AND (t.id = ? OR p.prefix || '-' || t.number = ? COLLATE NOCASE
      OR EXISTS (SELECT 1 FROM task_key_aliases a WHERE a.task_id = t.id
        AND a.prefix || '-' || a.number = ? COLLATE NOCASE))`;

    if (taskKey === undefined) {
      if (cutoff !== null) params.push(cutoff, cutoff, cutoff);
    } else params.push(taskKey.trim(), taskKey.trim(), taskKey.trim());

    const rank =
      taskKey === undefined
        ? ""
        : "(t.id = ? OR p.prefix || '-' || t.number = ? COLLATE NOCASE) DESC, ";

    if (taskKey !== undefined) params.push(taskKey.trim(), taskKey.trim());

    const detail =
      taskKey === undefined
        ? ""
        : `, a.profile_name AS bot, a.responsible_name AS human,
      a.proposal, a.pending, CASE WHEN a.task_id IS NOT NULL THEN (
        SELECT json_group_array(json_object('actor', actor, 'action', action, 'at', at, 'fields', json(fields))
          ORDER BY at DESC, rowid DESC)
        FROM work_publications WHERE task_id = t.id
      ) END AS history`;

    const windowed = `SELECT ${taskColumns}, 1 AS inWindow ${detail} ${taskSource}
      ${taskKey === undefined ? "" : "LEFT JOIN task_bot_assignments a ON a.task_id=t.id"}
      WHERE ${taskScope} AND (? IS NULL OR t.milestone_id = ?)
      ${keyFilter} ORDER BY ${rank}t.updated_at DESC, t.id LIMIT 501`;

    const read = withMilestoneTasks
      ? db
          .prepare<
            Parameter[],
            TaskRow
          >(`SELECT * FROM (${windowed}) UNION ALL SELECT ${taskColumns}, 0 AS inWindow ${taskSource}
      WHERE ${taskScope} AND t.milestone_id IS NOT NULL`)
          .all(...params, ...scope)
      : db.prepare<Parameter[], TaskRow>(windowed).all(...params);

    const candidates = read.filter((task) => task.inWindow === 1);
    const tasks = candidates.slice(0, 500);

    const milestoneTasks = [
      ...new Map(
        read
          .filter((task) => task.milestoneId !== null)
          .map((task) => [task.id, task]),
      ).values(),
    ];

    const ids = JSON.stringify([
      ...new Set([...tasks, ...milestoneTasks].map((task) => task.id)),
    ]);

    const threads = db
      .prepare<
        [string],
        TaskThread
      >(`SELECT id, task_id AS taskId, thread_id AS threadId,
      preset_name AS presetName, title, live_status AS liveStatus, owner_user_id AS ownerUserId,
      provider_id AS providerId, branch_name AS branchName, branch_seen_at AS branchSeenAt,
      status_reported_at AS statusReportedAt, attached_at AS attachedAt, updated_at AS updatedAt
      FROM shared_work_threads WHERE task_id IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC, id`)
      .all(ids);

    const prs = db
      .prepare<[string], PrRow>(`SELECT ${prColumns}, l.task_id AS taskId,
      CASE WHEN approved.repo IS NULL THEN 0 ELSE 1 END AS approved
      FROM shared_work_prs l JOIN work_pull_requests p ON p.id = l.pr_id
      LEFT JOIN work_repositories approved ON approved.repo = p.repo
      WHERE l.task_id IN (SELECT value FROM json_each(?))
      ORDER BY COALESCE(p.gh_updated_at, p.first_seen_at) DESC, p.id`)
      .all(ids);

    const reviews = db
      .prepare<
        [string],
        WorkReviewRequestRecord
      >(`SELECT pr_id AS prId, kind, login,
      requested_at AS requestedAt, first_seen_at AS firstSeenAt FROM work_pr_review_requests
      WHERE pr_id IN (SELECT pr_id FROM shared_work_prs WHERE task_id IN (SELECT value FROM json_each(?)))`)
      .all(ids);

    const proofs = db
      .prepare<
        [string, number],
        WorkPrDeployRecord & {
          projectId: string;
          repo: string;
          number: number;
          mergeSha: string;
          ancestry: "exact" | "descendant" | null;
          status: "verified" | "historical";
        }
      >(`SELECT d.project_id AS projectId,d.pr_id AS prId,d.repo,d.number,d.environment,
      d.deployment_id AS deploymentId,d.merge_sha AS mergeSha,d.deploy_sha AS deploySha,
      d.ancestry,d.live_at AS liveAt,d.environment_url AS environmentUrl,d.checked_at AS checkedAt,d.error,
      CASE WHEN d.deployment_id IS NULL THEN 'pending' ELSE 'live' END AS state,
      CASE WHEN d.rowid=c.proof_id THEN 'verified' ELSE 'historical' END AS status
      FROM work_bot_deploy_proofs d
      JOIN work_repositories a ON a.repo=d.repo
      LEFT JOIN work_current_deploys c ON c.project_id=d.project_id AND c.pr_id=d.pr_id
      WHERE (d.project_id,d.pr_id) IN (SELECT t.project_id,l.pr_id FROM shared_work_prs l
        JOIN tasks t ON t.id=l.task_id WHERE t.id IN (SELECT value FROM json_each(?)))
      AND (c.proof_id=d.rowid OR (? AND d.live_at IS NOT NULL)) ORDER BY d.live_at DESC`)
      .all(ids, Number(taskKey !== undefined));

    const deploys = proofs.filter((d) => d.status === "verified");

    const history = proofs.flatMap((d) =>
      d.deploySha && d.liveAt && d.deploymentId && d.ancestry
        ? [
            {
              status: d.status,
              repo: d.repo,
              number: d.number,
              environment: d.environment,
              deploymentId: d.deploymentId,
              mergeSha: d.mergeSha,
              deploySha: d.deploySha,
              ancestry: d.ancestry,
              deployedAt: d.liveAt,
            },
          ]
        : [],
    );

    // INVARIANT: every non-canceled task has a stage, so All items counts tasks without reading their evidence.
    const taskCount = summary
      ? `(SELECT COUNT(*) FROM tasks ct WHERE ct.project_id = p.id
      AND ct.status <> 'canceled' AND (? IS NULL OR ct.owner_user_id = ?))`
      : "0";

    const projects = db
      .prepare<
        Parameter[],
        ProjectRow
      >(`SELECT p.id AS projectId, p.name, p.prefix, p.color, ${taskCount} AS taskCount,
      p.linked_app_project_id AS appProjectId, s.repo AS sourceRepo,s.source_id AS sourceId,s.repository_id AS repositoryId,s.revision,s.environment,
      s.set_by_user_id AS setByUserId, s.set_at AS setAt, s.last_checked_at AS lastCheckedAt,
      s.last_error AS lastError, (SELECT json_group_array(json_object('id', ms.id,
      'name', ms.name, 'targetDate', ms.target_date, 'position', ms.position))
      FROM milestones ms WHERE ms.project_id = p.id) AS milestonesJson
      FROM projects p LEFT JOIN work_deploy_sources s ON s.project_id = p.id
      ORDER BY p.name COLLATE NOCASE, p.id`)
      .all(...(summary ? [summary.ownerId, summary.ownerId] : []));

    return {
      tasks,
      milestoneTasks,
      history,
      threads,
      prs,
      reviews,
      deploys,
      projects,
      truncated: candidates.length > 500,
    };
  })();
}

function grouped<T>(rows: T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();

  for (const row of rows) {
    const id = key(row);
    const group = groups.get(id);

    if (group) group.push(row);
    else groups.set(id, [row]);
  }

  return groups;
}

function latest(values: Array<string | null>): string | null {
  return values.reduce<string | null>(
    (value, next) =>
      next !== null && (value === null || next > value) ? next : value,
    null,
  );
}

function sourceFor(
  project: ProjectRow | undefined,
): WorkDeploySourceRecord | null {
  if (
    !project ||
    !project.sourceId ||
    !project.revision ||
    project.sourceRepo === null ||
    project.environment === null ||
    project.setByUserId === null ||
    project.setAt === null
  )
    return null;

  return {
    projectId: project.projectId,
    provider: "github-deployments",
    sourceId: project.sourceId,
    revision: project.revision,
    repositoryId: project.repositoryId,
    repo: project.sourceRepo,
    environment: project.environment,
    setByUserId: project.setByUserId,
    setAt: project.setAt,
    lastCheckedAt: project.lastCheckedAt,
    lastError: project.lastError,
  };
}

function deployLabel(row: WorkPrDeployRecord) {
  if (row.environmentUrl) {
    try {
      return new URL(row.environmentUrl).host || row.environment;
    } catch {
      return row.environment;
    }
  }

  return row.environment;
}

function known(thread: TaskThread, loadedAt: string) {
  return (
    thread.ownerUserId === "local-owner" ||
    (thread.statusReportedAt !== null && thread.statusReportedAt >= loadedAt)
  );
}

function running(thread: TaskThread, loadedAt: string) {
  return (
    known(thread, loadedAt) &&
    (thread.liveStatus === "starting" || thread.liveStatus === "working")
  );
}

interface Assembled {
  item: WorkItem;
  task: TaskRow;
  threads: TaskThread[];
  prs: PrRow[];
  pullRequests: WorkPullRequest[];
  deploys: (WorkPrDeployRecord & { projectId: string })[];
  source: WorkDeploySourceRecord | null;
}

function assemble(
  rows: Pick<
    Rows,
    "tasks" | "threads" | "prs" | "reviews" | "deploys" | "projects"
  >,
  actor: WorkActor,
  roster: readonly WorkMember[],
  loadedAt: string,
): Assembled[] {
  const threadsByTask = grouped(rows.threads, (row) => row.taskId);
  const prsByTask = grouped(rows.prs, (row) => row.taskId);
  const reviewsByPr = grouped(rows.reviews, (row) => row.prId);
  const deploysByPr = grouped(rows.deploys, (row) => row.prId);

  const projects = new Map(
    rows.projects.map((project) => [project.projectId, project]),
  );

  const members = new Map(roster.map((member) => [member.userId, member]));
  const assembled: Assembled[] = [];

  for (const task of rows.tasks) {
    const threads = threadsByTask.get(task.id) ?? [];
    const prs = prsByTask.get(task.id) ?? [];
    const source = sourceFor(projects.get(task.projectId));
    const approved = prs.filter((pr) => pr.approved === 1);

    const deploys = approved.flatMap((pr) =>
      source?.repo.toLowerCase() === pr.repo.toLowerCase()
        ? (deploysByPr.get(pr.id) ?? []).filter(
            (deploy) =>
              deploy.projectId === task.projectId &&
              deploy.environment === source.environment,
          )
        : [],
    );

    const deployByPr = new Map(deploys.map((deploy) => [deploy.prId, deploy]));

    const stage = workStage(task, {
      runningChat: threads.some((thread) => running(thread, loadedAt)),
      branch: threads.some((thread) => Boolean(thread.branchName)),
      pullRequests: approved.map((pr) => ({
        state: pr.state,
        live: deployByPr.get(pr.id)?.state === "live",
      })),
    });

    if (stage === null) continue;

    const pullRequests = prs.map((pr) =>
      presentWorkPullRequest(
        pr,
        pr.approved === 1,
        reviewsByPr.get(pr.id) ?? [],
      ),
    );

    const primary = pullRequests.find((pr) => pr.state !== "closed") ?? null;

    const liveAt = latest(
      deploys
        .filter((deploy) => deploy.state === "live")
        .map((deploy) => deploy.liveAt),
    );

    const mergedAt = latest(
      approved.filter((pr) => pr.state === "merged").map((pr) => pr.mergedAt),
    );

    const stageAt =
      stage === "live"
        ? liveAt
        : stage === "merged"
          ? mergedAt
          : stage === "done"
            ? task.statusChangedAt
            : null;

    let needsReview: WorkItem["needsReview"] = null;

    if (actor.githubLogin !== null) {
      for (const pr of approved) {
        if (pr.state !== "open" && pr.state !== "draft") continue;

        const request = (reviewsByPr.get(pr.id) ?? []).find(
          (review) =>
            review.kind === "user" &&
            review.login.toLowerCase() === actor.githubLogin?.toLowerCase(),
        );

        if (request) {
          needsReview = {
            repo: pr.repo,
            number: pr.number,
            url: pr.url,
            requestedAt: request.requestedAt,
          };
          break;
        }
      }
    }

    const delegate =
      threads.find((thread) => running(thread, loadedAt)) ?? threads[0];

    const branchThread = [...threads]
      .filter((thread) => thread.branchName && thread.branchSeenAt)
      .sort((left, right) =>
        (right.branchSeenAt ?? "").localeCompare(left.branchSeenAt ?? ""),
      )[0];

    const owner =
      task.ownerUserId === null ? null : members.get(task.ownerUserId);

    const live = deploys
      .filter((deploy) => deploy.state === "live")
      .sort((a, b) => (b.liveAt ?? "").localeCompare(a.liveAt ?? ""))[0];

    const deploy: WorkItem["deploy"] = {
      state:
        mergedAt === null
          ? "not_applicable"
          : source === null
            ? "no_source"
            : live &&
                approved
                  .filter((pr) => pr.state === "merged")
                  .every((pr) => deployByPr.get(pr.id)?.state === "live")
              ? "live"
              : source.lastError || deploys.some((deploy) => deploy.error)
                ? "unavailable"
                : "not_released",
      environment: source?.environment ?? null,
      label: live ? deployLabel(live) : null,
      url: live?.environmentUrl ?? null,
      liveAt,
    };

    const item: WorkItem = {
      id: task.id,
      key: task.key,
      title: task.title,
      projectId: task.projectId,
      projectName: task.projectName,
      projectPrefix: task.projectPrefix,
      projectColor: task.projectColor,
      appProjectId: task.appProjectId,
      milestone:
        task.milestoneId !== null && task.milestoneName !== null
          ? { id: task.milestoneId, name: task.milestoneName }
          : null,
      priority: task.priority,
      status: task.status,
      statusSource: task.statusSource,
      stage,
      stageAt,
      updatedAt: task.updatedAt,
      creatorUserId: task.creatorUserId,
      owner:
        task.ownerUserId === null
          ? null
          : {
              userId: task.ownerUserId,
              displayName:
                owner?.displayName ??
                (task.ownerUserId === "local-owner"
                  ? "Owner"
                  : task.ownerUserId),
              avatarUrl: owner?.avatarUrl ?? null,
            },
      delegate: delegate
        ? {
            providerId: delegate.providerId,
            threadId: delegate.threadId,
            running: running(delegate, loadedAt),
            statusKnown: known(delegate, loadedAt),
          }
        : null,
      chats: {
        count: threads.length,
        running: threads.some((thread) => running(thread, loadedAt)),
        unknown: threads.some((thread) => !known(thread, loadedAt)),
      },
      branch:
        branchThread?.branchName && branchThread.branchSeenAt
          ? { name: branchThread.branchName, seenAt: branchThread.branchSeenAt }
          : null,
      pullRequest: primary
        ? {
            repo: primary.repo,
            number: primary.number,
            url: primary.url,
            state: primary.state,
            checks: primary.checks,
            baseRef: primary.baseRef,
            mergedAt: primary.mergedAt,
            fetchError: primary.fetchError,
            access: primary.access,
          }
        : null,
      pullRequestCount: prs.length,
      deploy,
      needsReview,
    };

    assembled.push({ item, task, threads, prs, pullRequests, deploys, source });
  }

  return assembled;
}

function recent(
  item: WorkItem,
  now: Date,
  windowDays: WorkWindowDays = DEFAULT_WINDOW_DAYS,
) {
  return (
    windowDays === null ||
    (item.stage !== "merged" &&
      item.stage !== "live" &&
      item.stage !== "done") ||
    (item.stageAt !== null &&
      Date.parse(item.stageAt) >= now.getTime() - windowDays * DAY_MS)
  );
}

const EARLIER_STAGES: readonly WorkStage[] = ["backlog", "todo"];

/**
 * The view's own rule. With `stages`, only Needs my review keeps a rule of its
 * own and the stages decide the rest; without it each view keeps its fixed
 * stages and Active work adds Backlog and To do only for `earlierStages`.
 */
function inView(
  item: WorkItem,
  filters: WorkLedgerFilters,
  actor: WorkActor,
): boolean {
  if (filters.view === "needs_review") {
    if (item.needsReview === null) return false;
  } else if (filters.who === "me" && item.owner?.userId !== actor.userId)
    return false;

  if (filters.stages !== undefined) return filters.stages.includes(item.stage);

  switch (filters.view) {
    case "everything":
      return true;
    case "backlog":
      return EARLIER_STAGES.includes(item.stage);
    case "needs_review":
      return true;
    case "all":
      return filters.earlierStages || !EARLIER_STAGES.includes(item.stage);
    default:
      return item.stage === filters.view;
  }
}

function sorted(items: WorkItem[]) {
  return items.sort(
    (left, right) =>
      byAttention(left, right) ||
      priorityOrder[left.priority] - priorityOrder[right.priority] ||
      (right.stageAt ?? right.updatedAt).localeCompare(
        left.stageAt ?? left.updatedAt,
      ) ||
      left.id.localeCompare(right.id),
  );
}

function scopedProjects(
  rows: Rows,
  filters: Pick<WorkLedgerFilters, "projectId" | "appProjectId">,
) {
  return rows.projects.filter(
    (project) =>
      (filters.projectId === null || project.projectId === filters.projectId) &&
      (filters.appProjectId === null ||
        project.appProjectId === filters.appProjectId),
  );
}

export function buildWorkLedger(
  db: Database,
  actor: WorkActor,
  roster: readonly WorkMember[],
  filters: WorkLedgerFilters,
  now: Date,
  options: { loadedAt?: string } = {},
): WorkLedger {
  const rows = readRows(db, filters, now);

  const items = assemble(rows, actor, roster, options.loadedAt ?? LOADED_AT)
    .map((row) => row.item)
    .filter(
      (item) =>
        recent(item, now, filters.windowDays) && inView(item, filters, actor),
    );

  const projects = scopedProjects(rows, filters);

  const projectByTask = new Map(
    rows.tasks.map((task) => [task.id, task.projectId]),
  );

  const repoCounts = new Map<string, Map<string, number>>();

  for (const pr of rows.prs) {
    const projectId = projectByTask.get(pr.taskId);

    if (projectId === undefined) continue;
    const counts = repoCounts.get(projectId) ?? new Map<string, number>();

    counts.set(pr.repo, (counts.get(pr.repo) ?? 0) + 1);
    repoCounts.set(projectId, counts);
  }

  function suggestedRepo(projectId: string) {
    return [...(repoCounts.get(projectId) ?? [])].sort(
      ([leftRepo, left], [rightRepo, right]) =>
        right - left || leftRepo.localeCompare(rightRepo),
    )[0]?.[0];
  }

  return {
    items: sorted(items),
    total: items.length,
    truncated: rows.truncated,
    generatedAt: now.toISOString(),
    deploySources: projects.flatMap((project) =>
      project.sourceRepo !== null && project.environment !== null
        ? [
            {
              projectId: project.projectId,
              projectName: project.name,
              repo: project.sourceRepo,
              environment: project.environment,
            },
          ]
        : [],
    ),
    projectsWithoutDeploySource: projects
      .filter((project) => project.sourceRepo === null)
      .map((project) => {
        const repo = suggestedRepo(project.projectId);

        return {
          projectId: project.projectId,
          name: project.name,
          ...(repo ? { suggestedRepo: repo } : {}),
        };
      }),
  };
}

/**
 * A completed task counts even without a verified merge; canceled
 * tasks never reach the stage rules, so they count in neither number.
 */
function milestoneProgress(
  rows: Rows,
  actor: WorkActor,
  roster: readonly WorkMember[],
  loadedAt: string,
) {
  const progress = new Map<string, { total: number; done: number }>();

  for (const { item } of assemble(
    { ...rows, tasks: rows.milestoneTasks },
    actor,
    roster,
    loadedAt,
  )) {
    if (item.milestone === null) continue;
    const entry = progress.get(item.milestone.id) ?? { total: 0, done: 0 };
    entry.total += 1;

    if (
      item.stage === "done" ||
      item.stage === "merged" ||
      item.stage === "live"
    )
      entry.done += 1;
    progress.set(item.milestone.id, entry);
  }

  return progress;
}

export function buildWorkSummary(
  db: Database,
  actor: WorkActor,
  roster: readonly WorkMember[],
  filters: Pick<WorkLedgerFilters, "who" | "appProjectId">,
  now: Date,
  options: { loadedAt?: string } = {},
): WorkSummary {
  const loadedAt = options.loadedAt ?? LOADED_AT;

  const rows = readRows(
    db,
    { projectId: null, appProjectId: filters.appProjectId },
    now,
    undefined,
    { ownerId: filters.who === "me" ? actor.userId : null },
  );

  const all = assemble(rows, actor, roster, loadedAt)
    .map((row) => row.item)
    .filter((item) => recent(item, now));

  const progress = milestoneProgress(rows, actor, roster, loadedAt);

  const scoped = scopedProjects(rows, {
    projectId: null,
    appProjectId: filters.appProjectId,
  });

  const items = all.filter(
    (item) => filters.who !== "me" || item.owner?.userId === actor.userId,
  );

  const active = items.filter(
    (item) => item.stage !== "backlog" && item.stage !== "todo",
  );

  return {
    counts: {
      all: active.length,
      needsReview: all.filter((item) => item.needsReview !== null).length,
      inProgress: items.filter((item) => item.stage === "in_progress").length,
      inReview: items.filter((item) => item.stage === "in_review").length,
      merged: items.filter((item) => item.stage === "merged").length,
      live: items.filter((item) => item.stage === "live").length,
      backlog: items.filter(
        (item) => item.stage === "backlog" || item.stage === "todo",
      ).length,
      everything: scoped.reduce((sum, project) => sum + project.taskCount, 0),
    },
    projects: scoped.map((project) => ({
      projectId: project.projectId,
      name: project.name,
      prefix: project.prefix,
      color: project.color,
      count: active.filter((item) => item.projectId === project.projectId)
        .length,
      milestones: (JSON.parse(project.milestonesJson) as MilestoneRow[])
        .sort(
          (left, right) =>
            left.position - right.position || left.id.localeCompare(right.id),
        )
        .map((milestone) => ({
          id: milestone.id,
          name: milestone.name,
          targetDate: milestone.targetDate,
          total: progress.get(milestone.id)?.total ?? 0,
          done: progress.get(milestone.id)?.done ?? 0,
        })),
    })),
  };
}

export function buildWorkItemDetail(
  db: Database,
  actor: WorkActor,
  roster: readonly WorkMember[],
  taskKey: string,
  now: Date,
  options: { loadedAt?: string } = {},
): WorkItemDetail | null {
  const rows = readRows(
    db,
    { projectId: null, appProjectId: null },
    now,
    taskKey,
  );

  const loadedAt = options.loadedAt ?? LOADED_AT;
  const assembled = assemble(rows, actor, roster, loadedAt)[0];

  if (!assembled) return null;
  const { item, task, threads, prs, pullRequests, deploys, source } = assembled;
  let lifecycleIndex = threads.length ? 1 : 0;

  if (item.branch) lifecycleIndex = 2;

  if (prs.length) lifecycleIndex = 3;

  if (pullRequests.some((pr) => pr.checks.state === "passing"))
    lifecycleIndex = 4;

  if (pullRequests.some((pr) => pr.reviewDecision === "APPROVED"))
    lifecycleIndex = 5;

  if (pullRequests.some((pr) => pr.state === "merged")) lifecycleIndex = 6;

  if (item.deploy.state === "live") lifecycleIndex = 7;

  return {
    ...item,
    ...(task.history
      ? {
          responsibility: {
            bot: task.bot ?? null,
            human: task.human ?? null,
            proposal: task.proposal ?? null,
            pending: task.pending != null,
            resume:
              actor.role === "owner" && actor.via === "app"
                ? (task.pending ?? null)
                : null,
            history: workHistory.parse(JSON.parse(task.history)),
          },
        }
      : {}),
    statusChangedAt: task.statusChangedAt,
    deploymentHistory: rows.history,
    description: task.description,
    chats: threads.map((thread) => ({
      threadId: thread.threadId,
      title: thread.title,
      providerId: thread.providerId,
      ownerUserId: thread.ownerUserId,
      ownerName:
        roster.find((member) => member.userId === thread.ownerUserId)
          ?.displayName ??
        (thread.ownerUserId === "local-owner"
          ? "Owner"
          : (thread.ownerUserId ?? "Unknown")),
      liveStatus: thread.liveStatus,
      statusKnown: known(thread, loadedAt),
      reportedAt: thread.statusReportedAt,
      canOpen: thread.ownerUserId === actor.userId,
    })),
    pullRequests,
    deploys: deploys.flatMap((deploy) => {
      const pr = prs.find((pr) => pr.id === deploy.prId);

      return pr
        ? [
            {
              repo: pr.repo,
              number: pr.number,
              environment: deploy.environment,
              state: deploy.state,
              label: deployLabel(deploy),
              url: deploy.environmentUrl,
              liveAt: deploy.liveAt,
              checkedAt: deploy.checkedAt,
              error: deploy.error,
            },
          ]
        : [];
    }),
    deploySourceIssue:
      source && !source.repositoryId
        ? "Verify and save the deployment source again."
        : (source?.lastError ?? null),
    deploySource: source
      ? { repo: source.repo, environment: source.environment }
      : null,
    lifecycleIndex,
    canDelete: canDeleteTask(actor, task),
  };
}

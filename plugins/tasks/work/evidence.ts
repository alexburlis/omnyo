import type { PluginApi } from "@omnyo/plugin-sdk";
import type { WorkActor } from "../access";
import type { TasksApiStore } from "../api";
import type { WorkPullRequestRecord } from "../db";
import type { WorkPullRequest } from "../shared/work-contract";
import { presentWorkPullRequest } from "./pull-request-view";
import { mapWithConcurrency } from "../shared/concurrency";
import {
  fetchPullRequests,
  ghFailureMessage,
  parseGitHubPullRequestUrl,
  type GhRunner,
} from "./github";
import {
  deriveEvidenceStage,
  statusForEvidenceStage,
  type StageEvidence,
} from "./stage";

const LOADED_AT = new Date().toISOString();

const WEEK_MS = 7 * 24 * 60 * 60 * 1_000;

const STATUS_DISPLAY = {
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
};

export function linkWorkPullRequest(
  store: TasksApiStore,
  input: {
    taskId: string;
    identity: { repo: string; number: number };
    source: "chat" | "agent" | "manual";
    threadId: string | null;
    userId: string;
    allowOwnerApproval: boolean;
    at: string;
  },
): { pr: WorkPullRequestRecord; created: boolean } {
  return store.transaction(() => {
    if (input.threadId && !store.tasks.canShare(input.threadId))
      throw new Error("This chat is unavailable to Work.");
    const { number } = input.identity;
    const repo = input.identity.repo.toLowerCase();

    const pr = store.work.upsertPullRequest({
      repo,
      number,
      url: `https://github.com/${repo}/pull/${number}`,
    });

    const created = !store.work.linkedTaskIds(pr.id).includes(input.taskId);

    if (input.allowOwnerApproval) {
      store.work.approveRepository(repo, "owner_link", input.userId, input.at);
    }

    store.work.linkPullRequest({
      taskId: input.taskId,
      prId: pr.id,
      source: input.source,
      threadId: input.threadId,
      linkedByUserId: input.userId,
    });

    return { pr, created };
  });
}

export function persistChatPullRequest(
  store: TasksApiStore,
  input: { taskId: string; threadId: string; url: string; at: string },
): WorkPullRequestRecord | null {
  const parsed = parseGitHubPullRequestUrl(input.url);

  if (!parsed) return null;

  return store.transaction(() => {
    const thread = store.tasks.getTaskThreadByThreadId(
      input.taskId,
      input.threadId,
    );

    if (thread?.ownerUserId !== "local-owner") return null;

    return linkWorkPullRequest(store, {
      taskId: input.taskId,
      identity: parsed,
      source: "chat",
      threadId: input.threadId,
      userId: "local-owner",
      allowOwnerApproval: true,
      at: input.at,
    }).pr;
  });
}

export function workPullRequestView(
  store: TasksApiStore,
  pr: WorkPullRequestRecord,
): WorkPullRequest {
  const approved = store.work.isRepositoryApproved(pr.repo);

  return presentWorkPullRequest(
    pr,
    approved,
    approved ? store.work.listReviewRequestsForPullRequests([pr.id]) : [],
  );
}

export function taskEvidence(
  store: TasksApiStore,
  taskId: string,
  options: { loadedAt?: string } = {},
): StageEvidence {
  const task = store.tasks.getTask(taskId);
  const threads = store.tasks.listTaskThreads(taskId);

  const prs = store.work
    .listPullRequestsForTasks([taskId])
    .map(({ pr }) => pr)
    .filter((pr) => store.work.isRepositoryApproved(pr.repo));

  const source = task ? store.work.getDeploySource(task.projectId) : null;

  const deploys = task
    ? store.work.listCurrentDeploys(
        task.projectId,
        prs.map((pr) => pr.id),
      )
    : [];

  const loadedAt = options.loadedAt ?? LOADED_AT;

  return {
    pullRequests: prs.map((pr) => ({
      state: pr.state,
      live:
        source !== null &&
        source.repo.toLowerCase() === pr.repo.toLowerCase() &&
        deploys.some(
          (deploy) =>
            deploy.prId === pr.id &&
            deploy.environment === source.environment &&
            deploy.state === "live",
        ),
    })),
    runningChat: threads.some(
      (thread) =>
        (thread.liveStatus === "starting" || thread.liveStatus === "working") &&
        (thread.ownerUserId === "local-owner" ||
          (thread.statusReportedAt !== null &&
            thread.statusReportedAt >= loadedAt)),
    ),
    branch: threads.some((thread) => Boolean(thread.branchName)),
  };
}

export function reconcileDerivedStatus(
  store: TasksApiStore,
  taskId: string,
  cause: string,
  actor: WorkActor,
  options: { now?: () => Date; loadedAt?: string } = {},
): boolean {
  return store.transaction(() => {
    const task = store.tasks.getTask(taskId);

    if (!task || task.statusSource !== "derived" || task.status === "canceled")
      return false;
    const stage = deriveEvidenceStage(taskEvidence(store, taskId, options));

    if (stage === null) return false;
    const status = statusForEvidenceStage(stage);

    if (
      status === task.status ||
      (status === "done" && !store.tasks.canSettleReview(task.id))
    )
      return false;
    store.tasks.updateTask(task.id, { status });
    store.tasks.createComment({
      taskId,
      kind: "system",
      authorName: "Work",
      authorUserId: actor.userId,
      body: `Status changed to ${STATUS_DISPLAY[status]} from evidence: ${cause}`,
    });

    return true;
  });
}

export async function discoverChatPullRequests(
  api: PluginApi,
  store: TasksApiStore,
  signal?: AbortSignal,
  options: { now?: () => Date } = {},
): Promise<Map<string, string>> {
  const now = options.now?.() ?? new Date();
  const at = now.toISOString();
  const cutoff = now.getTime() - WEEK_MS;
  const affected = new Map<string, string>();

  const threads = store.tasks
    .listTasks()
    .flatMap((task) => store.tasks.listTaskThreads(task.id))
    .filter(
      (thread) =>
        thread.ownerUserId === "local-owner" &&
        (thread.liveStatus !== "completed" ||
          Date.parse(thread.updatedAt) >= cutoff),
    );

  await mapWithConcurrency(threads, 4, async (tracked) => {
    signal?.throwIfAborted();

    try {
      const thread = await api.sdk.threads.get({
        threadId: tracked.threadId,
        signal,
      });

      if (!thread.environmentId || !store.tasks.canShare(tracked.threadId))
        return;

      const [pullRequestResult, environmentResult] = await Promise.allSettled([
        api.sdk.environments.pullRequest({
          environmentId: thread.environmentId,
          signal,
        }),
        api.sdk.environments.get({
          environmentId: thread.environmentId,
          signal,
        }),
      ]);

      signal?.throwIfAborted();

      if (!store.tasks.canShare(tracked.threadId)) return;

      if (
        pullRequestResult.status === "rejected" ||
        environmentResult.status === "rejected"
      ) {
        api.log.warn(
          `Could not read all Work environment evidence for chat ${tracked.threadId}`,
        );
      }

      if (
        pullRequestResult.status === "fulfilled" &&
        pullRequestResult.value.outcome === "available"
      ) {
        const pullRequest = pullRequestResult.value;

        const pr = persistChatPullRequest(store, {
          taskId: tracked.taskId,
          threadId: tracked.threadId,
          url: pullRequest.pullRequest.url,
          at,
        });

        if (pr)
          affected.set(
            tracked.taskId,
            `PR #${pr.number} ${pr.state === "merged" ? "merged" : pr.state === "draft" ? "marked draft" : pr.state === "closed" ? "closed" : "opened"}`,
          );
      }

      const environment =
        environmentResult.status === "fulfilled"
          ? environmentResult.value
          : null;

      if (
        environment?.branchName &&
        environment.branchName !== environment.defaultBranch
      ) {
        store.tasks.updateTaskThreadEvidence(tracked.id, {
          branchName: environment.branchName,
          branchSeenAt: at,
        });

        if (!affected.has(tracked.taskId))
          affected.set(tracked.taskId, `branch ${environment.branchName}`);
      }
    } catch {
      signal?.throwIfAborted();
      api.log.warn(
        `Could not discover Work evidence for chat ${tracked.threadId}`,
      );
    }
  });

  return affected;
}

export async function refreshPullRequests(
  store: TasksApiStore,
  runner: GhRunner,
  options: {
    now: () => Date;
    signal?: AbortSignal;
    onlyTaskId?: string | null;
    watchedPrIds?: readonly string[];
  },
): Promise<Map<string, string | null>> {
  const at = options.now().toISOString();

  const prs = store.work.listPullRequestsToRefresh({
    now: at,
    freshForMs: 4 * 60 * 1_000,
    limit: 200,
    onlyTaskId: options.onlyTaskId ?? undefined,
    watchedPrIds: options.watchedPrIds,
  });

  const groups = new Map<string, WorkPullRequestRecord[]>();

  for (const pr of prs) {
    if (!store.work.isRepositoryApproved(pr.repo)) continue;
    const group = groups.get(pr.repo) ?? [];
    group.push(pr);
    groups.set(pr.repo, group);
  }

  const affected = new Map<string, string | null>();
  await mapWithConcurrency([...groups], 4, async ([repo, group]) => {
    options.signal?.throwIfAborted();

    const results = await fetchPullRequests(
      runner,
      repo,
      group.map((pr) => pr.number),
      options.signal,
    );

    options.signal?.throwIfAborted();

    for (const pr of group) {
      const result = results.get(pr.number);

      const current = store.work.getPullRequest(pr.repo, pr.number);

      if (!current || (current.fetchedAt && current.fetchedAt > at)) continue;

      if (
        !result ||
        "ok" in result ||
        (current.repositoryId &&
          result.repositoryId !== current.repositoryId) ||
        (current.prNodeId && result.prNodeId !== current.prNodeId) ||
        (current.ghUpdatedAt &&
          (!result.ghUpdatedAt ||
            Date.parse(result.ghUpdatedAt) < Date.parse(current.ghUpdatedAt)))
      ) {
        store.work.recordPullRequestError(
          [pr.id],
          ghFailureMessage(result && "ok" in result ? result.kind : "http"),
          at,
        );

        for (const taskId of store.work.linkedTaskIds(pr.id)) {
          if (!affected.has(taskId)) affected.set(taskId, null);
        }

        continue;
      }

      store.transaction(() => {
        const previousReviews = store.work.listReviewRequestsForPullRequests([
          pr.id,
        ]);

        const { changed } = store.work.applyPullRequestSnapshot(
          pr.id,
          result,
          at,
        );

        const terminal = result.state === "merged" || result.state === "closed";

        const reviews = terminal
          ? []
          : result.reviewRequestsComplete
            ? result.reviewRequests
            : [
                ...result.reviewRequests,
                ...previousReviews.filter(
                  (previous) =>
                    !result.reviewRequests.some(
                      (current) =>
                        current.kind === previous.kind &&
                        current.login.toLowerCase() ===
                          previous.login.toLowerCase(),
                    ),
                ),
              ];

        store.work.replaceReviewRequests(pr.id, reviews, at);
        store.database
          .prepare(`INSERT INTO work_pr_review_proof(pr_id, observed, head, reviewed, complete)
          VALUES (?,?,?,?,?) ON CONFLICT(pr_id) DO UPDATE SET observed=excluded.observed, head=excluded.head,
          reviewed=excluded.reviewed, complete=excluded.complete`)
          .run(
            pr.id,
            at,
            result.reviewProof?.head ?? null,
            result.reviewProof ? Number(result.reviewProof.reviewed) : null,
            Number(result.reviewRequestsComplete),
          );
        const bodies: string[] = [];

        if (
          changed.some(
            (change) => change.field === "state" && change.after === "merged",
          )
        )
          bodies.push(
            `PR #${pr.number} merged into ${result.baseRef ?? "base branch"}`,
          );

        if (
          changed.some(
            (change) =>
              change.field === "checksState" && change.after === "passing",
          )
        )
          bodies.push(`Checks passed on PR #${pr.number}`);

        if (
          result.checksState === "failing" &&
          changed.some(
            (change) =>
              change.field === "checksState" || change.field === "checksFailed",
          )
        )
          bodies.push(
            `${result.checksFailed ?? 0} checks failed on PR #${pr.number}`,
          );

        for (const review of terminal ? [] : result.reviewRequests) {
          if (
            !previousReviews.some(
              (old) =>
                old.kind === review.kind &&
                old.login.toLowerCase() === review.login.toLowerCase(),
            )
          )
            bodies.push(
              `Review requested from ${review.login} on PR #${pr.number}`,
            );
        }

        const cause = `PR #${pr.number} ${result.state === "merged" ? "merged" : result.state === "draft" ? "marked draft" : result.state === "closed" ? "closed" : "opened"}`;

        for (const taskId of store.work.linkedTaskIds(pr.id)) {
          affected.set(taskId, cause);

          for (const body of bodies)
            store.tasks.createComment({
              taskId,
              kind: "system",
              authorName: "GitHub",
              body,
            });
        }
      });
    }
  });

  return affected;
}

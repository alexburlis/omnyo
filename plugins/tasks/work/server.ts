import type { PluginApi } from "@omnyo/plugin-sdk";
import { systemActor, type GuardedHandlers, type WorkActor } from "../access";
import { publishTasksSignal } from "../access/audience";
import {
  publishCommentsChanged,
  publishTasksChanged,
  writeSystemComments,
  type TasksApiStore,
} from "../api";
import type { workRpcMethods } from "../shared/contract";
import {
  checkDeploymentSource,
  checkDeploys,
  deployFailureMessage,
  fetchEnvironments,
} from "./deploys";
import {
  discoverChatPullRequests,
  linkWorkPullRequest,
  reconcileDerivedStatus,
  refreshPullRequests,
  workPullRequestView,
} from "./evidence";
import {
  createGhRunner,
  createWorkGitHubRunner,
  ghAuthStatus,
  parseGitHubPullRequestUrl,
  type GhRunner,
} from "./github";

import {
  dismissWorkReviewAttention,
  listWorkReviewAttention,
  restoreWorkReviewAttention,
} from "./attention";

import {
  buildWorkItemDetail,
  buildWorkLedger,
  buildWorkSummary,
} from "./ledger";

const REFRESH_INTERVAL_MS = 30_000;

export interface WorkDeps {
  gh: GhRunner;
  now: () => Date;
}

export function defaultWorkDeps(): WorkDeps {
  return { gh: createGhRunner(), now: () => new Date() };
}

export function createWorkServer(
  api: PluginApi,
  store: TasksApiStore,
  deps: WorkDeps = defaultWorkDeps(),
) {
  const gh = createWorkGitHubRunner(api, deps.gh);
  const loadedAt = deps.now().toISOString();
  let inFlight = false;
  let deploysInFlight = false;
  let lastRequestAt: number | null = null;

  function requireTask(taskId: string) {
    const task = store.tasks.getTask(taskId);

    if (!task) throw new Error("Work item not found.");

    return task;
  }

  function notifyTask(taskId: string) {
    const task = store.tasks.getTask(taskId);

    if (!task) return;

    publishTasksChanged(api, taskId, task.projectId);
    publishCommentsChanged(api, taskId);
    publishTasksSignal(api, "work:changed", { taskIds: [taskId] });
  }

  async function runEvidence(
    taskId: string | null,
    discover: boolean,
    signal?: AbortSignal,
  ): Promise<void> {
    inFlight = true;

    try {
      const now = deps.now();
      const clock = () => now;

      const changes: Map<string, string | null> = discover
        ? await discoverChatPullRequests(api, store, signal, { now: clock })
        : new Map<string, string | null>();

      for (const [id, cause] of await refreshPullRequests(store, gh, {
        now: clock,
        onlyTaskId: taskId,
        signal,
      })) {
        if (cause !== null || !changes.has(id)) changes.set(id, cause);
      }

      for (const [id, cause] of changes) {
        if (cause === null) continue;

        const changed = reconcileDerivedStatus(
          store,
          id,
          cause,
          systemActor(),
          {
            loadedAt,
            now: clock,
          },
        );

        const task = store.tasks.getTask(id);

        if (changed && task) publishTasksChanged(api, id, task.projectId);
        publishCommentsChanged(api, id);
      }

      if (changes.size > 0) {
        publishTasksSignal(api, "work:changed", {
          taskIds: [...changes.keys()],
        });
      }
    } finally {
      inFlight = false;
    }
  }

  async function requestEvidenceRefresh(
    taskId: string | null,
    signal?: AbortSignal,
  ) {
    const now = deps.now().getTime();

    const allowedAt =
      lastRequestAt === null ? null : lastRequestAt + REFRESH_INTERVAL_MS;

    if (inFlight || (allowedAt !== null && now < allowedAt)) {
      return {
        refreshed: false,
        reason: "rate_limited" as const,
        nextAllowedAt:
          allowedAt === null ? null : new Date(allowedAt).toISOString(),
      };
    }

    lastRequestAt = now;
    await runEvidence(taskId, false, signal);

    return { refreshed: true, reason: null, nextAllowedAt: null };
  }

  function queueRefresh(taskId: string | null): void {
    void requestEvidenceRefresh(taskId).catch(() => {
      api.log.warn("Work could not refresh pull request evidence.");
    });
  }

  async function authStatus() {
    return { ...(await ghAuthStatus(gh)), checkedAt: deps.now().toISOString() };
  }

  function notifyAttention(userId: string) {
    api.realtime.publish("work:changed", {}, { userIds: [userId] });
  }

  const handlers = {
    listWorkReviewAttention(_input, actor) {
      return { items: listWorkReviewAttention(store.database, actor) };
    },
    dismissNeedsYou({ key, requestedAt }, actor) {
      const token = dismissWorkReviewAttention(
        store.database,
        actor,
        key,
        requestedAt,
        deps.now().toISOString(),
      );

      if (token !== null) notifyAttention(actor.userId);

      return { token };
    },
    restoreNeedsYou({ key, token }, actor) {
      if (restoreWorkReviewAttention(store.database, actor.userId, key, token))
        notifyAttention(actor.userId);

      return { ok: true };
    },
    async workSession(_input, actor) {
      const roster = api.experimental_team?.listMembers() ?? [];

      const members = roster.map(
        ({ userId, displayName, avatarUrl, githubLogin }) => ({
          userId,
          displayName,
          avatarUrl,
          githubLogin,
        }),
      );

      const currentUser = {
        userId: actor.userId,
        displayName: actor.displayName,
        avatarUrl:
          members.find((member) => member.userId === actor.userId)?.avatarUrl ??
          null,
        githubLogin: actor.githubLogin,
        role: actor.role,
      };

      if (!members.some((member) => member.userId === currentUser.userId)) {
        members.push(currentUser);
      }

      const owner = actor.role === "owner";

      return {
        currentUser,
        members,
        capabilities: {
          manageProjects: owner,
          managePresets: owner,
          delegate: owner,
          configureDeploySources: owner,
          uploadAttachments: owner,
          manageMilestones: owner,
        },
        github: await authStatus(),
      };
    },
    setWorkStatusSource({ taskId, source }, actor) {
      requireTask(taskId);

      const task = store.transaction(() => {
        store.tasks.updateTask(taskId, { statusSource: source });
        writeSystemComments(store, taskId, actor, [
          `${actor.displayName} set status to follow evidence`,
        ]);
        reconcileDerivedStatus(
          store,
          taskId,
          "follow evidence",
          systemActor(),
          {
            loadedAt,
            now: deps.now,
          },
        );

        return requireTask(taskId);
      });

      notifyTask(taskId);

      return {
        task: {
          ...task,
          labelIds: store.taskLabelIds([taskId]).get(taskId) ?? [],
        },
      };
    },
    linkPullRequest({ taskId, url }, actor) {
      requireTask(taskId);
      const identity = parseGitHubPullRequestUrl(url);

      if (!identity) {
        throw new Error(
          "Paste a GitHub pull request link, like https://github.com/owner/repo/pull/12.",
        );
      }

      const pullRequest = store.transaction(() => {
        const { pr, created } = linkWorkPullRequest(store, {
          taskId,
          identity,
          source: "manual",
          threadId: null,
          userId: actor.userId,
          allowOwnerApproval: actor.role === "owner",
          at: deps.now().toISOString(),
        });

        if (created) {
          writeSystemComments(store, taskId, actor, [
            `${actor.displayName} linked PR #${pr.number}`,
          ]);
        }

        return workPullRequestView(store, pr);
      });

      notifyTask(taskId);

      if (pullRequest.access === "approved") queueRefresh(taskId);

      return { pullRequest };
    },
    unlinkPullRequest({ taskId, repo, number }, actor) {
      requireTask(taskId);
      const pr = store.work.getPullRequest(repo, number);

      if (!pr) return { unlinked: false };

      const unlinked = store.transaction(() => {
        if (!store.work.unlinkPullRequest(taskId, pr.id)) return false;
        writeSystemComments(store, taskId, actor, [
          `${actor.displayName} unlinked PR #${number}`,
        ]);

        return true;
      });

      if (unlinked) notifyTask(taskId);

      return { unlinked };
    },
    refreshWorkEvidence({ taskId }, _actor, ctx) {
      if (taskId !== null) requireTask(taskId);

      return requestEvidenceRefresh(taskId, ctx?.experimental_signal);
    },
    approveWorkRepository({ repo }, actor) {
      const repository = store.work.approveRepository(
        repo,
        "owner_approved",
        actor.userId,
        deps.now().toISOString(),
      );

      queueRefresh(null);

      return { repository };
    },
    setDeploySource({ projectId, source }, actor) {
      if (!store.tasks.getProject(projectId))
        throw new Error("Work project not found.");

      const saved = store.work.setDeploySource(
        projectId,
        source,
        actor.userId,
        deps.now().toISOString(),
      );

      publishTasksSignal(api, "work:changed", {
        taskIds: store.tasks.listTasks({ projectId }).map((task) => task.id),
      });

      return { source: saved };
    },
    checkDeploySource({ repo, environment }, _actor, ctx) {
      return checkDeploymentSource(
        gh,
        repo,
        environment,
        ctx?.experimental_signal,
      );
    },
    async listDeployEnvironments({ repo }, _actor, ctx) {
      const environments = await fetchEnvironments(
        gh,
        repo,
        ctx?.experimental_signal,
      );

      if (!Array.isArray(environments)) {
        throw new Error(deployFailureMessage(environments.kind));
      }

      return { environments };
    },
    listWorkItems(filters, actor) {
      return buildWorkLedger(
        store.database,
        actor,
        api.experimental_team?.listMembers() ?? [],
        filters,
        deps.now(),
        { loadedAt },
      );
    },
    workSummary(filters, actor) {
      return buildWorkSummary(
        store.database,
        actor,
        api.experimental_team?.listMembers() ?? [],
        filters,
        deps.now(),
        { loadedAt },
      );
    },
    getWorkItem({ taskKey }, actor) {
      const item = buildWorkItemDetail(
        store.database,
        actor,
        api.experimental_team?.listMembers() ?? [],
        taskKey,
        deps.now(),
        { loadedAt },
      );

      if (!item) throw new Error("Work item not found.");

      return { item };
    },
  } satisfies GuardedHandlers<typeof workRpcMethods>;

  return {
    handlers,
    register() {
      api.background.schedule("work-evidence", "*/5 * * * *", async () => {
        if (!inFlight) await runEvidence(null, true);
      });
      api.background.schedule("work-deploys", "*/10 * * * *", async () => {
        if (deploysInFlight) return;
        deploysInFlight = true;

        try {
          await checkDeploys(api, store, gh, { now: deps.now });
        } finally {
          deploysInFlight = false;
        }
      });
    },
    requestEvidenceRefresh,
    reconcile(taskId: string, cause: string, actor: WorkActor) {
      const changed = reconcileDerivedStatus(store, taskId, cause, actor, {
        loadedAt,
        now: deps.now,
      });

      if (changed) notifyTask(taskId);

      return changed;
    },
  };
}

export type WorkServer = ReturnType<typeof createWorkServer>;

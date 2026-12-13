import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import { createTasksStore } from "./store";
import { createWorkStore, type PullRequestSnapshot } from "./work-store";

const disposals: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(disposals.splice(0).map((dispose) => dispose()));
});

const at = "2026-12-05T12:00:00.000Z";

function setup() {
  const { api, harness } = createFakePluginHost({
    pluginId: "work-store-test",
  });

  disposals.push(() => harness.dispose());
  const db = api.storage.database();
  const store = createTasksStore(db);
  const work = createWorkStore(db);

  const project = store.createProject({
    name: "Work",
    prefix: "WK",
    color: "blue",
  });

  const task = store.createTask({ projectId: project.id, title: "Ship Work" });

  const pr = work.upsertPullRequest({
    repo: "alexburlis/omnyo",
    number: 9,
    url: "https://github.com/alexburlis/omnyo/pull/9",
  });

  const link = () =>
    work.linkPullRequest({
      taskId: task.id,
      prId: pr.id,
      source: "manual",
      threadId: null,
      linkedByUserId: "local-owner",
    });

  return { db, store, work, project, task, pr, link };
}

const snapshot: PullRequestSnapshot = {
  repositoryId: 34,
  prNodeId: "PR9",
  title: "Work",
  state: "merged",
  headRef: "feature",
  baseRef: "main",
  mergeCommitSha: "abc",
  mergedAt: at,
  checksState: "passing",
  checksFailed: 0,
  checksTotal: 1,
  reviewDecision: null,
  ghUpdatedAt: at,
};

describe("Work evidence storage", () => {
  it("upserts PRs and links idempotently without losing existing link provenance", () => {
    const { work, pr, task, link } = setup();
    expect(
      work.upsertPullRequest({
        repo: "AlexBurlis/Omnyo",
        number: 9,
        url: pr.url,
      }).id,
    ).toBe(pr.id);
    const original = link();
    expect(
      work.linkPullRequest({
        taskId: task.id,
        prId: pr.id,
        source: "agent",
        threadId: "thr_other",
        linkedByUserId: "other",
      }),
    ).toEqual(original);
    expect(work.listPullRequestsForTasks([task.id])).toEqual([
      { link: original, pr },
    ]);
    expect(work.linkedTaskIds(pr.id)).toEqual([task.id]);
    expect(work.unlinkPullRequest(task.id, pr.id)).toBe(true);
    expect(work.unlinkPullRequest(task.id, pr.id)).toBe(false);
  });
  it("replaces review requests while retaining first-seen time for existing identities", () => {
    const { work, pr } = setup();
    work.replaceReviewRequests(
      pr.id,
      [
        { kind: "user", login: "Alex", requestedAt: null },
        { kind: "team", login: "reviewers", requestedAt: at },
      ],
      at,
    );
    work.replaceReviewRequests(
      pr.id,
      [{ kind: "user", login: "alex", requestedAt: at }],
      "2026-12-05T13:00:00.000Z",
    );
    expect(work.listReviewRequestsForPullRequests([pr.id])).toEqual([
      {
        prId: pr.id,
        kind: "user",
        login: "alex",
        requestedAt: at,
        firstSeenAt: at,
      },
    ]);
    work.replaceReviewRequests(pr.id, [], at);
    expect(work.listReviewRequestsForPullRequests([pr.id])).toEqual([]);
  });
  it("preserves snapshots on fetch errors and clears the error after a successful fetch", () => {
    const { work, pr } = setup();
    expect(
      work.applyPullRequestSnapshot(pr.id, snapshot, at).changed,
    ).toContainEqual({ field: "state", before: null, after: "merged" });
    work.recordPullRequestError([pr.id], "PR status unavailable", at);
    expect(work.getPullRequest(pr.repo, pr.number)).toMatchObject({
      state: "merged",
      checksState: "passing",
      fetchError: "PR status unavailable",
    });
    expect(work.applyPullRequestSnapshot(pr.id, snapshot, at).changed).toEqual(
      [],
    );
    expect(work.getPullRequest(pr.repo, pr.number)?.fetchError).toBeNull();
  });
  it("refreshes only approved linked PRs that need evidence", () => {
    const { work, pr, link } = setup();
    link();

    const input = {
      now: at,
      freshForMs: 30_000,
      limit: 25,
    };

    expect(work.listPullRequestsToRefresh(input)).toEqual([]);
    work.approveRepository(
      "AlexBurlis/Omnyo",
      "owner_approved",
      "local-owner",
      at,
    );
    expect(work.isRepositoryApproved(pr.repo)).toBe(true);
    expect(work.listApprovedRepositories()).toHaveLength(1);
    expect(work.listPullRequestsToRefresh(input).map((row) => row.id)).toEqual([
      pr.id,
    ]);
    work.applyPullRequestSnapshot(pr.id, { ...snapshot, state: "open" }, at);
    expect(work.listPullRequestsToRefresh(input)).toEqual([]);
    const later = { ...input, now: "2026-12-05T13:00:00.000Z" };
    expect(work.listPullRequestsToRefresh(later)).toHaveLength(1);
    expect(
      work.listPullRequestsToRefresh({
        ...later,
        onlyTaskId: "different-task",
      }),
    ).toEqual([]);

    work.applyPullRequestSnapshot(pr.id, snapshot, at);
    expect(work.listPullRequestsToRefresh(later)).toEqual([]);
    expect(
      work
        .listPullRequestsToRefresh({ ...later, watchedPrIds: [pr.id] })
        .map((row) => row.id),
    ).toEqual([pr.id]);
    work.applyPullRequestSnapshot(
      pr.id,
      { ...snapshot, mergeCommitSha: null },
      at,
    );
    expect(
      work.listPullRequestsToRefresh({
        ...input,
        now: "2026-12-20T13:00:00.000Z",
      }),
    ).toHaveLength(1);
  });
  it("keeps shared deployment evidence until the last matching source is removed", () => {
    const { work, store, project, pr, link } = setup();
    link();

    const otherProject = store.createProject({
      name: "Other",
      prefix: "OT",
      color: "blue",
    });

    const otherTask = store.createTask({
      projectId: otherProject.id,
      title: "Shares deployed PR",
    });

    work.linkPullRequest({
      taskId: otherTask.id,
      prId: pr.id,
      source: "manual",
      threadId: null,
      linkedByUserId: "local-owner",
    });
    const source = { repo: pr.repo, environment: "production" };
    work.setDeploySource(project.id, source, "local-owner", at);
    work.setDeploySource(otherProject.id, source, "local-owner", at);
    work.upsertPrDeploy({
      prId: pr.id,
      environment: source.environment,
      state: "live",
      deploymentId: 12,
      deploySha: "abc",
      environmentUrl: null,
      liveAt: at,
      checkedAt: at,
      error: null,
    });

    work.setDeploySource(project.id, null, "local-owner", at);
    expect(work.listPrDeploys([pr.id])).toHaveLength(1);
    work.setDeploySource(otherProject.id, null, "local-owner", at);
    expect(work.listPrDeploys([pr.id])).toEqual([]);
  });
  it("clears deployment evidence when a source changes or is removed", () => {
    const { work, project, pr, link } = setup();
    link();
    expect(
      work.setDeploySource(
        project.id,
        { repo: pr.repo, environment: "staging" },
        "local-owner",
        at,
      )?.environment,
    ).toBe("staging");
    expect(work.isRepositoryApproved(pr.repo)).toBe(true);
    work.applyPullRequestSnapshot(pr.id, snapshot, at);
    expect(
      work.listMergedPullRequestsForSource(
        project.id,
        pr.repo,
        "2026-12-01T00:00:00.000Z",
      ),
    ).toHaveLength(1);

    const deploy = {
      prId: pr.id,
      environment: "staging",
      state: "live",
      deploymentId: 1,
      deploySha: "abc",
      environmentUrl: "https://example.com",
      liveAt: at,
      checkedAt: at,
      error: null,
    } satisfies Parameters<typeof work.upsertPrDeploy>[0];

    work.upsertPrDeploy(deploy);
    expect(work.listPrDeploys([pr.id])).toEqual([deploy]);
    work.setDeploySource(
      project.id,
      { repo: pr.repo, environment: "production" },
      "local-owner",
      at,
    );
    expect(work.listPrDeploys([pr.id])).toEqual([]);
    work.recordDeploySourceCheck(project.id, {
      checkedAt: at,
      error: "Deploy status unavailable",
    });
    expect(work.listDeploySources()[0]).toMatchObject({
      lastCheckedAt: at,
      lastError: "Deploy status unavailable",
    });
    work.upsertPrDeploy(deploy);
    expect(
      work.setDeploySource(project.id, null, "local-owner", at),
    ).toBeNull();
    expect(work.getDeploySource(project.id)).toBeNull();
    expect(work.listPrDeploys([pr.id])).toEqual([]);
  });
  it("holds manual Done and board moves across reopen until the original owner confirms settlement", () => {
    const { work, task, store, db } = setup();
    work.bindReview(task.id, "follow");
    work.bindReview(task.id, "follow");
    expect(work.reviewIds(task.id)).toEqual(["follow"]);
    expect(() => store.updateTask(task.id, { status: "done" })).toThrow(
      /outstanding/,
    );
    const held = createTasksStore(db, { reviewClosure: () => "unsettled" });
    expect(() =>
      held.updatePosition(task.id, {
        status: "canceled",
        beforeTaskId: null,
        afterTaskId: null,
      }),
    ).toThrow(/outstanding/);
    expect(held.getTask(task.id)?.status).toBe(task.status);

    const released = createTasksStore(db, {
      reviewClosure: (id, ref) =>
        id === task.id && ref === "follow" ? "settled" : "unavailable",
    });

    expect(released.updateTask(task.id, { status: "done" }).status).toBe(
      "done",
    );
    expect(work.reviewIds(task.id)).toEqual(["follow"]);
  });
  it("cascades task links without removing shared PR records", () => {
    const { store, work, task, pr, link } = setup();
    link();
    store.deleteTask(task.id);
    expect(work.listPullRequestsForTasks([task.id])).toEqual([]);
    expect(work.getPullRequest(pr.repo, pr.number)?.id).toBe(pr.id);
  });
  it("returns empty collections for empty selections", () => {
    const { work } = setup();
    expect(work.listPullRequestsForTasks([])).toEqual([]);
    expect(work.listReviewRequestsForPullRequests([])).toEqual([]);
    expect(work.listPrDeploys([])).toEqual([]);
    work.recordPullRequestError([], "PR status unavailable", at);
  });
  it("keeps delegated title, preset and terminal status when linking from chat", () => {
    const { store, task } = setup();

    const original = store.upsertTaskThread({
      taskId: task.id,
      threadId: "thr_delegated",
      presetName: "Coder",
      title: "Delegated task",
      liveStatus: "completed",
    });

    const result = store.linkThreadFromChat({
      taskId: task.id,
      threadId: "thr_delegated",
      ownerUserId: "local-owner",
      providerId: "codex",
      branchName: "feature/work",
      at,
    });

    expect(result.created).toBe(false);
    expect(result.thread).toMatchObject({
      id: original.id,
      presetName: "Coder",
      title: "Delegated task",
      liveStatus: "completed",
      branchName: "feature/work",
      statusReportedAt: at,
    });
  });
});

import {
  createCleanupStack,
  createFakePluginHost,
  makeEnvironmentResponse,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { systemActor } from "../access";
import { createStore, registerTasksApi } from "../api";
import type { TaskStatus, TaskStatusSource } from "../db";
import { tasksRpcContract } from "../shared/contract";
import { OWNER, PRIYA, TEAM, asUser } from "../test-fixtures";
import { taskEvidence, workPullRequestView } from "./evidence";
import type { GhFailure, GhResult, GhRunner } from "./github";
import { createWorkServer } from "./server";
import { workStage } from "./stage";

const cleanups = createCleanupStack();

const REPO = "example/work";

const INITIAL_TIME = "2026-12-05T12:00:00.000Z";

afterEach(() => cleanups.run());

function fakeGitHub(now: () => Date) {
  const calls: string[][] = [];
  const states = new Map<number, "OPEN" | "MERGED">();
  let failure: GhFailure | null = null;
  let pending: Promise<void> | null = null;

  const runner: GhRunner = {
    async run(args): Promise<GhResult> {
      calls.push([...args]);

      if (args[0] === "auth") return { ok: true, stdout: "" };

      if (pending !== null) {
        const gate = pending;
        pending = null;
        await gate;
      }

      if (failure !== null) return failure;
      const query = args.find((arg) => arg.startsWith("query="));

      if (query === undefined) throw new Error("Expected a GraphQL query");

      const aliases = [
        ...query.matchAll(/(pr\d+):\s*pullRequest\(number:\s*(\d+)\)/g),
      ];

      if (aliases.length === 0)
        throw new Error("Expected pull request aliases");

      const repository = Object.fromEntries(
        aliases.map((match) => {
          const number = Number(match[2]);
          const state = states.get(number) ?? "OPEN";

          return [
            match[1],
            {
              number,
              url: `https://github.com/${REPO}/pull/${number}`,
              title: `Pull request ${number}`,
              state,
              isDraft: false,
              mergedAt: state === "MERGED" ? now().toISOString() : null,
              updatedAt: now().toISOString(),
              headRefName: `work-${number}`,
              baseRefName: "main",
              reviewDecision: "APPROVED",
              mergeCommit:
                state === "MERGED" ? { oid: `merge-${number}` } : null,
              reviewRequests: { nodes: [] },
              timelineItems: { nodes: [] },
              commits: {
                nodes: [
                  {
                    commit: {
                      statusCheckRollup: {
                        state: "SUCCESS",
                        contexts: {
                          totalCount: 1,
                          checkRunCountsByState: [
                            { state: "SUCCESS", count: 1 },
                          ],
                          statusContextCountsByState: [],
                        },
                      },
                    },
                  },
                ],
              },
            },
          ];
        }),
      );

      return { ok: true, stdout: JSON.stringify({ data: { repository } }) };
    },
  };

  return {
    runner,
    calls,
    setState(number: number, state: "OPEN" | "MERGED") {
      states.set(number, state);
    },
    fail(value: GhFailure) {
      failure = value;
    },
    blockNext() {
      let release: (() => void) | undefined;
      pending = new Promise<void>((resolve) => {
        release = resolve;
      });

      return () => release?.();
    },
  };
}

function setup(
  options: {
    status?: TaskStatus;
    statusSource?: TaskStatusSource;
    sdk?: NonNullable<Parameters<typeof createFakePluginHost>[0]>["sdk"];
  } = {},
) {
  let time = Date.parse(INITIAL_TIME);
  const now = () => new Date(time);

  const { api, harness } = createFakePluginHost({
    pluginId: "tasks",
    sdk: options.sdk,
  });

  cleanups.add(() => harness.dispose());
  harness.experimental_setTeamMembers(TEAM);
  const store = createStore(api, { now });

  const project = store.tasks.createProject({
    name: "Work evidence",
    prefix: "EVID",
    color: "blue",
  });

  const task = store.tasks.createTask({
    projectId: project.id,
    title: "Evidence-backed work",
    status: options.status ?? "todo",
    statusSource: options.statusSource ?? "derived",
    creatorUserId: OWNER.userId,
  });

  Object.assign(api.server, {
    experimental_githubApp: {
      status: async () => ({
        connected: false,
        repositories: [],
        appSlug: null,
        personalFallbackAllowed: true,
      }),
      issue: async () => {
        throw new Error("No installation in local legacy fixture");
      },
    },
  });
  const gh = fakeGitHub(now);
  const work = createWorkServer(api, store, { gh: gh.runner, now });
  work.register();
  registerTasksApi(api, store, work);

  function link(number = 418, approved = true) {
    const pr = store.work.upsertPullRequest({
      repo: REPO,
      number,
      url: `https://github.com/${REPO}/pull/${number}`,
    });

    store.work.linkPullRequest({
      taskId: task.id,
      prId: pr.id,
      source: "manual",
      threadId: null,
      linkedByUserId: OWNER.userId,
    });

    if (approved)
      store.work.approveRepository(
        REPO,
        "owner_approved",
        OWNER.userId,
        now().toISOString(),
      );

    return pr;
  }

  return {
    api,
    harness,
    store,
    project,
    task,
    gh,
    work,
    now,
    link,
    advance(ms: number) {
      time += ms;
    },
  };
}

describe("Work evidence through the fake host and injected GitHub runner", () => {
  it("moves a derived item through open and merged evidence with timestamped activity", async () => {
    const seed = setup();
    seed.link();
    await seed.harness.runSchedule("work-evidence");

    expect(seed.store.tasks.getTask(seed.task.id)).toMatchObject({
      status: "in_review",
      statusSource: "derived",
      statusChangedAt: INITIAL_TIME,
    });
    expect(seed.store.tasks.listComments(seed.task.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "system",
          authorName: "Work",
          body: "Status changed to In review from evidence: PR #418 opened",
        }),
      ]),
    );

    seed.advance(5 * 60_000);
    seed.gh.setState(418, "MERGED");
    await seed.harness.runSchedule("work-evidence");
    const task = seed.store.tasks.getTask(seed.task.id);
    expect(task).toMatchObject({
      status: "done",
      statusSource: "derived",
      statusChangedAt: seed.now().toISOString(),
    });

    if (!task) throw new Error("Expected Work item");
    expect(workStage(task, taskEvidence(seed.store, task.id))).toBe("merged");
    expect(seed.store.tasks.listComments(task.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          authorName: "Work",
          body: "Status changed to Done from evidence: PR #418 merged",
        }),
        expect.objectContaining({
          authorName: "GitHub",
          body: "PR #418 merged into main",
        }),
      ]),
    );
  });

  it.each(["todo", "in_progress", "in_review"] as const)(
    "keeps a manual %s item fixed when its PR opens and merges",
    async (status) => {
      const seed = setup({ status, statusSource: "manual" });
      seed.link();
      await seed.harness.runSchedule("work-evidence");
      seed.advance(5 * 60_000);
      seed.gh.setState(418, "MERGED");
      await seed.harness.runSchedule("work-evidence");

      expect(seed.store.tasks.getTask(seed.task.id)).toMatchObject({
        status,
        statusSource: "manual",
      });
      expect(
        seed.store.tasks
          .listComments(seed.task.id)
          .filter((comment) => comment.body.startsWith("Status changed")),
      ).toEqual([]);
    },
  );

  it("keeps stored PR state and activity unchanged when a later refresh fails", async () => {
    const seed = setup();
    seed.link();
    await seed.harness.runSchedule("work-evidence");
    const comments = seed.store.tasks.listComments(seed.task.id);
    const previous = seed.store.work.getPullRequest(REPO, 418);
    seed.advance(5 * 60_000);

    const privateDetail =
      "private repository request failed: internal-only-detail";

    seed.gh.fail({ ok: false, kind: "http", message: privateDetail });
    seed.harness.realtimeSignals.length = 0;
    await seed.harness.runSchedule("work-evidence");

    expect(seed.store.tasks.getTask(seed.task.id)).toMatchObject({
      status: "in_review",
      statusSource: "derived",
    });
    expect(seed.store.tasks.listComments(seed.task.id)).toEqual(comments);
    const pr = seed.store.work.getPullRequest(REPO, 418);
    expect(pr).toMatchObject({
      state: "open",
      title: previous?.title,
      checksState: previous?.checksState,
      mergeCommitSha: previous?.mergeCommitSha,
      fetchError: "PR status unavailable",
    });

    if (!pr) throw new Error("Expected stored PR");
    const display = workPullRequestView(seed.store, pr);
    expect(display).toMatchObject({
      state: "open",
      fetchError: "PR status unavailable",
    });
    expect(JSON.stringify(display)).not.toContain(privateDetail);
    expect(seed.harness.realtimeSignals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          channel: "work:changed",
          payload: { taskIds: [seed.task.id] },
        }),
      ]),
    );

    const response = tasksRpcContract.listTaskPullRequests.output.parse(
      await asUser(seed.harness, PRIYA).call("listTaskPullRequests", {
        taskId: seed.task.id,
      }),
    );

    expect(response.stored).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          repo: REPO,
          number: 418,
          state: "open",
          fetchError: "PR status unavailable",
        }),
      ]),
    );
  });

  it("leaves a derived item with no evidence untouched", async () => {
    const seed = setup({ status: "in_review" });
    seed.work.reconcile(seed.task.id, "chat running", systemActor());
    await seed.harness.runSchedule("work-evidence");

    expect(seed.store.tasks.getTask(seed.task.id)).toMatchObject({
      status: "in_review",
      statusSource: "derived",
      statusChangedAt: INITIAL_TIME,
    });
    expect(seed.store.tasks.listComments(seed.task.id)).toEqual([]);
    expect(seed.gh.calls).toEqual([]);
  });

  it("rate limits manual refresh requests server-wide for thirty seconds", async () => {
    const seed = setup();
    seed.link();
    const member = asUser(seed.harness, PRIYA);

    const first = await member.call("refreshWorkEvidence", {
      taskId: seed.task.id,
    });

    const second = await member.call("refreshWorkEvidence", { taskId: null });

    expect(first).toMatchObject({ refreshed: true, reason: null });
    expect(second).toMatchObject({
      refreshed: false,
      reason: "rate_limited",
      nextAllowedAt: new Date(Date.parse(INITIAL_TIME) + 30_000).toISOString(),
    });
    expect(seed.gh.calls).toHaveLength(1);
    seed.advance(30_000);
    await expect(
      member.call("refreshWorkEvidence", { taskId: null }),
    ).resolves.toMatchObject({ refreshed: true, reason: null });
  });

  it("shares single-flight admission between the schedule and manual refresh", async () => {
    const seed = setup();
    seed.link();
    const release = seed.gh.blockNext();
    const scheduled = seed.harness.runSchedule("work-evidence");

    try {
      await vi.waitFor(() => expect(seed.gh.calls).toHaveLength(1), {
        timeout: 1_000,
      });
      await expect(
        asUser(seed.harness, PRIYA).call("refreshWorkEvidence", {
          taskId: seed.task.id,
        }),
      ).resolves.toMatchObject({ refreshed: false, reason: "rate_limited" });
      await seed.harness.runSchedule("work-evidence");
      expect(seed.gh.calls).toHaveLength(1);
    } finally {
      release();
      await scheduled;
    }

    expect(seed.store.work.getPullRequest(REPO, 418)?.state).toBe("open");
  });

  it.each(["pull request", "environment metadata"])(
    "keeps independent discovery evidence when %s fails",
    async (failedSource) => {
      const seed = setup({
        sdk: {
          threads: {
            get: async ({ threadId }) =>
              makeThreadResponse({ id: threadId, environmentId: "env_owner" }),
          },
          environments: {
            get: async () => {
              if (failedSource === "environment metadata")
                throw new Error("Environment metadata unavailable");

              return makeEnvironmentResponse({
                id: "env_owner",
                branchName: "work-branch",
                defaultBranch: "main",
              });
            },
            pullRequest: async () => {
              if (failedSource === "pull request")
                throw new Error("PR lookup unavailable");

              return {
                outcome: "available",
                pullRequest: {
                  number: 418,
                  title: "Available PR",
                  state: "open",
                  url: `https://github.com/${REPO}/pull/418`,
                  baseRefName: "main",
                  headRefName: "work-branch",
                  updatedAt: INITIAL_TIME,
                  autoMerge: false,
                  inMergeQueue: false,
                  checks: {
                    state: "passing",
                    totalCount: 1,
                    passedCount: 1,
                    failedCount: 0,
                    pendingCount: 0,
                  },
                  review: { state: "none", reviewRequestCount: 0 },
                  mergeability: {
                    state: "unknown",
                    mergeStateStatus: null,
                    mergeable: null,
                  },
                  attention: "none",
                },
              };
            },
          },
        },
      });

      for (const [threadId, ownerUserId] of [
        ["thr_owner", OWNER.userId],
        ["thr_member", PRIYA.userId],
      ]) {
        seed.store.tasks.upsertTaskThread({
          taskId: seed.task.id,
          threadId,
          ownerUserId,
          presetName: "Linked",
          title: "Tracked chat",
          liveStatus: "working",
        });
      }

      await seed.harness.runSchedule("work-evidence");
      expect(seed.harness.sdk.callsTo("threads.get")).toEqual([
        [expect.objectContaining({ threadId: "thr_owner" })],
      ]);

      if (failedSource === "environment metadata") {
        expect(seed.store.work.getPullRequest(REPO, 418)).toMatchObject({
          state: "open",
        });
        expect(
          seed.store.work.listPullRequestsForTasks([seed.task.id]),
        ).toEqual([
          expect.objectContaining({
            link: expect.objectContaining({
              source: "chat",
              threadId: "thr_owner",
            }),
          }),
        ]);
        expect(seed.store.work.listApprovedRepositories()).toEqual([
          expect.objectContaining({ repo: REPO, reason: "owner_link" }),
        ]);
      } else {
        expect(
          seed.store.tasks
            .listTaskThreads(seed.task.id)
            .find((thread) => thread.threadId === "thr_owner"),
        ).toMatchObject({
          branchName: "work-branch",
          branchSeenAt: INITIAL_TIME,
        });
        expect(seed.gh.calls).toEqual([]);
      }
    },
  );

  it("shares the refresh gate across links without losing a rate-limited PR", async () => {
    const seed = setup();
    const owner = asUser(seed.harness, OWNER);
    await owner.call("linkPullRequest", {
      taskId: seed.task.id,
      url: `https://github.com/${REPO}/pull/418`,
    });
    await vi.waitFor(
      () =>
        expect(seed.store.work.getPullRequest(REPO, 418)?.fetchedAt).toBe(
          INITIAL_TIME,
        ),
      { timeout: 1_000 },
    );
    await owner.call("linkPullRequest", {
      taskId: seed.task.id,
      url: `https://github.com/${REPO}/pull/419`,
    });

    expect(seed.gh.calls).toHaveLength(1);
    expect(seed.store.work.getPullRequest(REPO, 419)).toMatchObject({
      state: null,
      fetchedAt: null,
    });
    seed.advance(30_000);
    await owner.call("refreshWorkEvidence", { taskId: null });
    expect(seed.gh.calls).toHaveLength(2);
    expect(seed.store.work.getPullRequest(REPO, 419)).toMatchObject({
      state: "open",
      fetchedAt: seed.now().toISOString(),
    });
    expect(
      seed.store.work.listPullRequestsForTasks([seed.task.id]),
    ).toHaveLength(2);
  });

  it("stores member links without reading the repository until its owner approves", async () => {
    const seed = setup();

    const result = tasksRpcContract.linkPullRequest.output.parse(
      await asUser(seed.harness, PRIYA).call("linkPullRequest", {
        taskId: seed.task.id,
        url: `https://github.com/${REPO}/pull/418`,
      }),
    );

    expect(result.pullRequest).toMatchObject({
      repo: REPO,
      number: 418,
      access: "not_approved",
      state: "unknown",
      title: null,
      headRef: null,
      baseRef: null,
      mergedAt: null,
      reviewDecision: null,
      fetchedAt: null,
      fetchError: null,
      reviewRequests: [],
    });
    expect(seed.gh.calls).toEqual([]);
    await seed.harness.runSchedule("work-evidence");
    expect(seed.gh.calls).toEqual([]);
    expect(seed.store.tasks.getTask(seed.task.id)?.status).toBe("todo");
    seed.advance(5 * 60_000);
    await asUser(seed.harness, OWNER).call("approveWorkRepository", {
      repo: REPO,
    });
    await vi.waitFor(
      () =>
        expect(seed.store.work.getPullRequest(REPO, 418)?.state).toBe("open"),
      { timeout: 1_000 },
    );

    expect(seed.gh.calls).toHaveLength(1);
    expect(seed.store.work.listApprovedRepositories()).toEqual([
      expect.objectContaining({ repo: REPO, reason: "owner_approved" }),
    ]);
    const stored = seed.store.work.getPullRequest(REPO, 418);

    if (!stored) throw new Error("Expected linked PR");
    expect(workPullRequestView(seed.store, stored)).toMatchObject({
      access: "approved",
      state: "open",
      title: "Pull request 418",
    });
  });

  it("records owner approval and publishes affected task ids from the schedule", async () => {
    const seed = setup();
    await asUser(seed.harness, OWNER).call("linkPullRequest", {
      taskId: seed.task.id,
      url: `https://github.com/${REPO}/pull/418`,
    });
    await vi.waitFor(
      () =>
        expect(seed.store.work.getPullRequest(REPO, 418)?.fetchedAt).toBe(
          INITIAL_TIME,
        ),
      { timeout: 1_000 },
    );
    expect(seed.store.work.listApprovedRepositories()).toEqual([
      expect.objectContaining({
        repo: REPO,
        reason: "owner_link",
        approvedByUserId: OWNER.userId,
      }),
    ]);
    seed.harness.realtimeSignals.length = 0;
    seed.advance(5 * 60_000);
    seed.gh.setState(418, "MERGED");
    await seed.harness.runSchedule("work-evidence");

    expect(seed.harness.realtimeSignals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          channel: "work:changed",
          payload: { taskIds: [seed.task.id] },
          userIds: TEAM.map((member) => member.userId),
        }),
      ]),
    );
  });

  it("requires a matching source repository and environment for stored Live evidence", () => {
    const seed = setup();
    const pr = seed.link();
    seed.store.work.applyPullRequestSnapshot(
      pr.id,
      {
        title: "Merged work",
        state: "merged",
        headRef: "work-418",
        baseRef: "main",
        mergeCommitSha: "merge-418",
        mergedAt: INITIAL_TIME,
        checksState: "passing",
        checksFailed: 0,
        checksTotal: 1,
        reviewDecision: "APPROVED",
        ghUpdatedAt: INITIAL_TIME,
      },
      INITIAL_TIME,
    );

    const deployment = {
      prId: pr.id,
      environment: "production",
      state: "live" as const,
      deploymentId: 1,
      deploySha: "merge-418",
      environmentUrl: "https://example.test",
      liveAt: INITIAL_TIME,
      checkedAt: INITIAL_TIME,
      error: null,
    };

    for (const source of [
      { repo: "example/other", environment: "production", expected: false },
      { repo: REPO, environment: "staging", expected: false },
      { repo: REPO, environment: "production", expected: true },
    ]) {
      seed.store.work.setDeploySource(
        seed.project.id,
        source,
        OWNER.userId,
        INITIAL_TIME,
      );
      seed.store.work.upsertPrDeploy(deployment);
      expect(taskEvidence(seed.store, seed.task.id).pullRequests).toEqual([
        { state: "merged", live: source.expected },
      ]);
    }
  });
});

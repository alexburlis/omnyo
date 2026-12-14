import {
  createCleanupStack,
  createFakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStore } from "../api";
import { createWorkServer } from "./server";
import { buildWorkItemDetail } from "./ledger";
import { systemActor } from "../access";
import { taskEvidence } from "./evidence";
import {
  checkPrivateDeployment,
  privateDeployment,
  type VerifiedDeploymentWatch,
  checkDeploymentSource,
  checkDeploys,
  commitContains,
  fetchDeployments,
  fetchEnvironments,
} from "./deploys";
import type { GhFailure, GhResult, GhRunner } from "./github";

const cleanup = createCleanupStack();

afterEach(() => cleanup.run());

const NOW = "2026-12-05T12:00:00.000Z";

const MERGED = "2026-12-04T12:00:00.000Z";

const CREATED = "2026-12-04T13:00:00.000Z";

const LIVE = "2026-12-04T13:05:00.000Z";

const mergeSha = "a".repeat(40);

const deploySha = "d".repeat(40);

const repo = "owner/repo";

function deployment(overrides: Record<string, unknown> = {}) {
  return {
    databaseId: 1,
    environment: "production",
    commitOid: deploySha,
    createdAt: CREATED,
    statuses: {
      nodes: [
        {
          state: "SUCCESS",
          createdAt: LIVE,
          environmentUrl: "https://nest.app/release",
        },
      ],
    },
    ...overrides,
  };
}

function fixture() {
  const { api, harness } = createFakePluginHost({ pluginId: "tasks" });
  cleanup.add(() => harness.dispose());
  const store = createStore(api);

  const project = store.tasks.createProject({
    name: "Work",
    prefix: "WK",
    color: "blue",
  });

  const task = store.tasks.createTask({
    projectId: project.id,
    title: "Deploy Work",
  });

  const pr = store.work.upsertPullRequest({
    repo,
    number: 9,
    url: `https://github.com/${repo}/pull/9`,
  });

  store.work.linkPullRequest({
    taskId: task.id,
    prId: pr.id,
    source: "manual",
    threadId: null,
    linkedByUserId: "local-owner",
  });
  store.work.applyPullRequestSnapshot(
    pr.id,
    {
      title: "Deploy",
      state: "merged",
      headRef: "feature",
      baseRef: "main",
      mergeCommitSha: mergeSha,
      repositoryId: 34,
      prNodeId: "PR9",
      mergedAt: MERGED,
      checksState: "passing",
      checksFailed: 0,
      checksTotal: 1,
      reviewDecision: null,
      ghUpdatedAt: MERGED,
    },
    MERGED,
  );

  function source(environment = "production") {
    store.work.setDeploySource(
      project.id,
      { repo, environment, repositoryId: 34 },
      "local-owner",
      NOW,
    );
  }

  return { api, harness, store, project, task, pr, source };
}

function fakeGh(
  deployments: ReturnType<typeof deployment>[] = [deployment()],
  compare = "ahead",
) {
  const run = vi.fn(async (args: string[]): Promise<GhResult> => {
    if (args[1]?.startsWith("repos/")) return { ok: true, stdout: compare };

    return {
      ok: true,
      stdout: JSON.stringify({
        data: {
          repository: { databaseId: 34, deployments: { nodes: deployments } },
        },
      }),
    };
  });

  return { run };
}

const options = { now: () => new Date(NOW) };

describe("deployment GitHub reads", () => {
  it("uses the proved filtered deployment schema and forwards cancellation", async () => {
    const gh = fakeGh();
    const signal = new AbortController().signal;
    expect(await fetchDeployments(gh, repo, "production", signal)).toEqual([
      {
        databaseId: 1,
        environment: "production",
        repositoryId: 34,
        commitOid: deploySha,
        createdAt: CREATED,
        statuses: [
          {
            state: "SUCCESS",
            createdAt: LIVE,
            environmentUrl: "https://nest.app/release",
          },
        ],
      },
    ]);
    expect(gh.run.mock.calls[0]?.[0]).toContain("env=production");
    expect(
      gh.run.mock.calls[0]?.[0].find((arg) => arg.startsWith("query=")),
    ).toContain("deployments(environments: [$env], last: 30");
  });
  it("lists environment names", async () => {
    const gh: GhRunner = {
      run: async () => ({
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: {
              environments: {
                nodes: [{ name: "production" }, { name: "staging" }],
              },
            },
          },
        }),
      }),
    };

    expect(await fetchEnvironments(gh, repo)).toEqual([
      "production",
      "staging",
    ]);
  });
  it.each([
    ["ahead", true],
    ["identical", false],
    ["behind", false],
    ["diverged", false],
  ])(
    "treats comparison %s as contains=%s and caches it",
    async (status, expected) => {
      const gh = fakeGh([], status);
      expect(await commitContains(gh, repo, "abc", "def")).toBe(expected);
      expect(await commitContains(gh, repo.toUpperCase(), "abc", "def")).toBe(
        expected,
      );
      expect(gh.run).toHaveBeenCalledTimes(1);
      expect(gh.run.mock.calls[0]?.[0]).toEqual([
        "api",
        "repos/owner/repo/compare/abc...def",
        "--jq",
        ".status",
      ]);
    },
  );
  it("does not cache failed comparisons", async () => {
    const run = vi.fn(async (): Promise<GhResult> => ({
      ok: false,
      kind: "http",
      message: "fail",
    }));

    await commitContains({ run }, repo, "abc", "def");
    const gh = { run };
    await commitContains(gh, repo, "abc", "def");
    await commitContains(gh, repo, "abc", "def");
    expect(run).toHaveBeenCalledTimes(3);
  });
  it("checks an environment and its latest deployment in one query", async () => {
    const run = vi.fn(async (): Promise<GhResult> => ({
      ok: true,
      stdout: JSON.stringify({
        data: {
          repository: {
            databaseId: 34,
            environments: { nodes: [{ name: "production" }] },
            deployments: {
              nodes: [
                {
                  createdAt: CREATED,
                  statuses: { nodes: [{ state: "SUCCESS" }] },
                },
              ],
            },
          },
        },
      }),
    }));

    expect(await checkDeploymentSource({ run }, repo, "production")).toEqual({
      ok: true,
      repositoryId: 34,
      environments: ["production"],
      latest: { state: "SUCCESS", createdAt: CREATED },
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(await checkDeploymentSource({ run }, repo, "staging")).toEqual({
      ok: false,
      reason: "no_environment",
      message: "That GitHub environment was not found.",
    });
  });
  it("maps missing repositories and unavailable gh to source-check reasons", async () => {
    const missing: GhRunner = {
      run: async () => ({
        ok: false,
        kind: "http",
        message: "HTTP 404: Not Found",
      }),
    };

    expect(
      await checkDeploymentSource(missing, repo, "production"),
    ).toMatchObject({ ok: false, reason: "not_found" });

    const inaccessible: GhRunner = {
      run: async () => ({
        ok: true,
        stdout: JSON.stringify({
          data: { repository: null },
          errors: [
            { type: "NOT_FOUND", message: "Could not resolve to a Repository" },
          ],
        }),
      }),
    };

    expect(
      await checkDeploymentSource(inaccessible, repo, "production"),
    ).toMatchObject({ ok: false, reason: "not_found" });

    const unavailable: GhRunner = {
      run: async () => ({
        ok: false,
        kind: "missing",
        message: "GitHub CLI unavailable on the server",
      }),
    };

    expect(
      await checkDeploymentSource(unavailable, repo, "production"),
    ).toMatchObject({ ok: false, reason: "gh_unavailable" });
  });
});

describe("deployment evidence checks", () => {
  it("rejects a success dated before the verified merge", async () => {
    const { api, store, task, source } = fixture();
    source();
    await checkDeploys(
      api,
      store,
      fakeGh([
        deployment({
          statuses: {
            nodes: [
              {
                state: "SUCCESS",
                createdAt: "2026-12-03T10:00:00Z",
                environmentUrl: null,
              },
            ],
          },
        }),
      ]),
      options,
    );
    expect(taskEvidence(store, task.id).pullRequests[0]?.live).toBe(false);
  });
  it("marks a containing successful deployment live using its status timestamp once", async () => {
    const { api, harness, store, pr, task, project, source } = fixture();
    source();
    const gh = fakeGh();
    expect(await checkDeploys(api, store, gh, options)).toEqual({
      changedTaskIds: [task.id],
    });
    expect(store.work.listCurrentDeploys(project.id, [pr.id])).toEqual([
      {
        prId: pr.id,
        environment: "production",
        state: "live",
        deploymentId: 1,
        deploySha,
        environmentUrl: "https://nest.app/release",
        liveAt: LIVE,
        checkedAt: NOW,
        error: null,
      },
    ]);
    expect(store.work.getDeploySource(project.id)).toMatchObject({
      lastCheckedAt: NOW,
      lastError: null,
    });
    expect(store.tasks.listComments(task.id)).toEqual([
      expect.objectContaining({
        authorName: "GitHub",
        body: "Released to nest.app",
      }),
    ]);
    expect(harness.realtimeSignals).toContainEqual({
      channel: "work:changed",
      payload: { taskIds: [task.id] },
      userIds: ["local-owner"],
    });
    await checkDeploys(api, store, gh, options);
    expect(gh.run).toHaveBeenCalledTimes(2);
    expect(store.tasks.listComments(task.id)).toHaveLength(1);
  });
  it("ignores successful deployments created before the merge", async () => {
    const { api, store, pr, source, project } = fixture();
    source();
    const gh = fakeGh([deployment({ createdAt: "2026-12-03T00:00:00.000Z" })]);
    await checkDeploys(api, store, gh, options);
    expect(store.work.listCurrentDeploys(project.id, [pr.id])[0]?.state).toBe(
      "pending",
    );
    expect(gh.run).toHaveBeenCalledTimes(1);
  });
  it("keeps behind deployments pending", async () => {
    const { api, store, pr, source, project } = fixture();
    source();
    await checkDeploys(api, store, fakeGh([deployment()], "behind"), options);
    expect(store.work.listCurrentDeploys(project.id, [pr.id])[0]?.state).toBe(
      "pending",
    );
  });
  it("invalidates pending detail when only the last-checked time changes", async () => {
    const { api, harness, store, pr, task, source, project } = fixture();
    source();
    const gh = fakeGh([deployment()], "behind");
    await checkDeploys(api, store, gh, options);
    harness.realtimeSignals.length = 0;
    const next = "2026-12-05T12:10:00.000Z";
    expect(
      await checkDeploys(api, store, gh, { now: () => new Date(next) }),
    ).toEqual({ changedTaskIds: [task.id] });
    expect(store.work.listCurrentDeploys(project.id, [pr.id])[0]).toMatchObject(
      {
        state: "pending",
        checkedAt: next,
        error: null,
      },
    );
    expect(harness.realtimeSignals).toEqual([
      {
        channel: "work:changed",
        payload: { taskIds: [task.id] },
        userIds: ["local-owner"],
      },
    ]);
  });

  it("uses a prior SUCCESS status even when the latest status is INACTIVE", async () => {
    const { api, store, pr, source, project } = fixture();
    source();
    await checkDeploys(
      api,
      store,
      fakeGh([
        deployment({
          statuses: {
            nodes: [
              { state: "INACTIVE", createdAt: NOW, environmentUrl: null },
              { state: "SUCCESS", createdAt: LIVE, environmentUrl: null },
            ],
          },
        }),
      ]),
      options,
    );
    expect(store.work.listCurrentDeploys(project.id, [pr.id])[0]).toMatchObject(
      {
        state: "live",
        liveAt: LIVE,
      },
    );
    expect(
      store.tasks.listComments(store.work.linkedTaskIds(pr.id)[0]!)[0]?.body,
    ).toBe("Released to production");
  });
  it("makes no calls without sources or for merges older than seven days", async () => {
    const { api, store, source } = fixture();
    const gh = fakeGh();
    await checkDeploys(api, store, gh, options);
    source();
    await checkDeploys(api, store, gh, {
      now: () => new Date("2026-12-20T00:00:00.000Z"),
    });
    expect(gh.run).not.toHaveBeenCalled();
  });
  it.each([
    "http",
    "missing",
    "signed_out",
    "timeout",
  ] satisfies GhFailure["kind"][])(
    "persists only safe deployment errors for %s",
    async (kind) => {
      const { api, store, pr, project, source } = fixture();
      source();

      const run = vi.fn(async (): Promise<GhResult> => ({
        ok: false,
        kind,
        message: "private provider detail",
      }));

      await checkDeploys(api, store, { run }, options);

      const expected =
        kind === "http"
          ? "Deploy status unavailable"
          : kind === "missing"
            ? "GitHub CLI unavailable on the server"
            : kind === "signed_out"
              ? "GitHub CLI is signed out on the server"
              : "GitHub did not answer in time";

      expect(store.work.getDeploySource(project.id)?.lastError).toBe(expected);
      expect(store.work.listCurrentDeploys(project.id, [pr.id])[0]?.error).toBe(
        expected,
      );
      expect(
        JSON.stringify(store.work.listCurrentDeploys(project.id, [pr.id])),
      ).not.toContain("private provider detail");
    },
  );
  it("clears live evidence when removing or switching a source", async () => {
    const { api, store, task, pr, project, source } = fixture();
    source("staging");
    await checkDeploys(
      api,
      store,
      fakeGh([deployment({ environment: "staging" })]),
      options,
    );
    expect(taskEvidence(store, task.id).pullRequests[0]?.live).toBe(true);
    source("production");
    expect(store.work.listCurrentDeploys(project.id, [pr.id])).toEqual([]);
    expect(taskEvidence(store, task.id).pullRequests[0]?.live).toBe(false);
    await checkDeploys(api, store, fakeGh(), options);
    store.work.setDeploySource(project.id, null, "local-owner", NOW);
    expect(store.work.listCurrentDeploys(project.id, [pr.id])).toEqual([]);
    expect(taskEvidence(store, task.id).pullRequests[0]?.live).toBe(false);
  });
  it("continues beyond ten uncached comparisons on the next run", async () => {
    const { api, store, pr, source, project } = fixture();
    source();
    let compared = 0;

    const deployments = Array.from({ length: 11 }, (_, index) =>
      deployment({
        databaseId: index + 1,
        commitOid: (1000 + index).toString(16).padStart(40, "0"),
        statuses: {
          nodes: [{ state: "SUCCESS", createdAt: NOW, environmentUrl: null }],
        },
        createdAt: new Date(Date.parse(CREATED) + index * 60_000).toISOString(),
      }),
    );

    const run = vi.fn(async (args: string[]): Promise<GhResult> => {
      if (args[1]?.startsWith("repos/")) {
        compared++;

        return { ok: true, stdout: compared === 11 ? "ahead" : "behind" };
      }

      return {
        ok: true,
        stdout: JSON.stringify({
          data: {
            repository: { databaseId: 34, deployments: { nodes: deployments } },
          },
        }),
      };
    });

    const gh = { run };
    await checkDeploys(api, store, gh, options);
    expect(compared).toBe(10);
    expect(store.work.listCurrentDeploys(project.id, [pr.id])[0]?.state).toBe(
      "pending",
    );
    await checkDeploys(api, store, gh, options);
    expect(compared).toBe(11);
    expect(store.work.listCurrentDeploys(project.id, [pr.id])[0]).toMatchObject(
      {
        state: "live",
        deploymentId: 11,
      },
    );
  });
  it("discards a slow deployment response after the source is changed", async () => {
    const { api, store, pr, project, source } = fixture();
    source();
    let release: (() => void) | undefined;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const gh = fakeGh();

    const run: GhRunner["run"] = async (args) => {
      await gate;

      return gh.run(args);
    };

    const pending = checkDeploys(api, store, { run }, options);
    store.work.setDeploySource(
      project.id,
      { repo, environment: "staging" },
      "local-owner",
      "2026-12-05T13:00:00.000Z",
    );
    release?.();
    expect(await pending).toEqual({ changedTaskIds: [] });
    expect(store.work.listCurrentDeploys(project.id, [pr.id])).toEqual([]);
    expect(store.work.getDeploySource(project.id)?.lastCheckedAt).toBeNull();
  });
  it("discards a slow ancestry answer after the PR merge commit changes", async () => {
    const { api, store, pr, source, project } = fixture();
    source();
    let release: (() => void) | undefined;
    let comparing: (() => void) | undefined;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const started = new Promise<void>((resolve) => {
      comparing = resolve;
    });

    const gh = fakeGh();

    const run: GhRunner["run"] = async (args) => {
      if (args[1]?.startsWith("repos/")) {
        comparing?.();
        await gate;
      }

      return gh.run(args);
    };

    const pending = checkDeploys(api, store, { run }, options);
    await started;
    const current = store.work.getPullRequest(repo, 9);

    if (!current) throw new Error("Missing fixture PR");
    store.work.applyPullRequestSnapshot(
      pr.id,
      { ...current, mergeCommitSha: "aaa" },
      NOW,
    );
    release?.();
    expect(await pending).toEqual({ changedTaskIds: [] });
    expect(store.work.listCurrentDeploys(project.id, [pr.id])).toEqual([]);
    expect(
      store.tasks.listComments(store.work.linkedTaskIds(pr.id)[0]!),
    ).toEqual([]);
  });
});

describe("deployment provenance", () => {
  function privateFixture() {
    const { api, harness } = createFakePluginHost({ pluginId: "tasks" });
    cleanup.add(() => harness.dispose());
    const store = createStore(api);

    const project = store.tasks.createProject({
      name: "Private",
      prefix: "PV",
      color: "blue",
    });

    const source = store.work.setDeploySource(
      project.id,
      { repo, repositoryId: 34, environment: "production" },
      "local-owner",
      NOW,
    )!;

    const watch: VerifiedDeploymentWatch = {
      watchId: "watch",
      workspaceId: "workspace",
      principalId: "owner",
      assignmentId: "assignment",
      assignmentRevision: 1,
      epoch: 1,
      grantId: "reviews",
      generation: 1,
      audience: "private",
      issuerRevision: 1,
      projectId: project.id,
      sourceId: source.sourceId,
      revision: source.revision,
      environment: source.environment,
      repo,
      repositoryId: 34,
      number: 9,
      prNodeId: "PR9",
      mergeCommitSha: mergeSha,
      mergedAt: MERGED,
    };

    return { api, harness, store, watch };
  }

  it("withdraws the private reader when Tasks stops, even from a retained reference", async () => {
    const { api, harness, store, watch } = privateFixture();
    const gh = fakeGh();
    Object.assign(api.server, {
      experimental_githubApp: {
        status: async () => ({
          connected: false,
          personalFallbackAllowed: true,
        }),
      },
    });
    store.tasks.updateProject(watch.projectId, {
      linkedAppProjectId: "proj_web",
    });
    const server = createWorkServer(api, store, { ...options, gh });
    server.register();

    const read = () =>
      server.reviewDeployment(
        {
          watchId: watch.watchId,
          issuerRevision: watch.issuerRevision,
          grantId: watch.grantId,
          head: mergeSha,
          epoch: watch.epoch,
          prNodeId: watch.prNodeId,
          mergedAt: watch.mergedAt,
          mergeCommitSha: watch.mergeCommitSha,
          current: () => true,
        },
        {
          scope: {
            profileId: "profile",
            assignmentRevision: watch.assignmentRevision,
            principalId: "local-owner",
            workspaceId: watch.workspaceId,
            projectId: "proj_web",
            assignmentId: watch.assignmentId,
            generation: watch.generation,
            audience: "private",
            hostId: "host",
            operation: "github.checks.read",
            resourceId: repo,
            accountId: "account",
            organizationId: "owner",
            purpose: "check",
            unattended: false,
            rule: null,
          },
          grantId: "checks",
          grantRevision: 1,
          connectionRevision: "c",
          target: { repositoryId: 34, repo, number: watch.number },
          head: mergeSha,
          epoch: watch.epoch,
          ready: false,
          checks: [],
        },
        new AbortController().signal,
      );

    const reader = read()!;
    expect(reader.deployment).toBeNull();
    await reader.refreshDeployment();
    expect(read()?.deployment?.ancestry).toBe("descendant");
    await harness.dispose();
    expect(read()).toBeNull();
    await expect(reader.refreshDeployment()).rejects.toThrow();
    expect(gh.run).toHaveBeenCalledTimes(2);
  });
  it.each(["exact", "descendant"])(
    "proves a private %s deployment across reopen without a task",
    async (ancestry) => {
      const { api, store, watch, harness } = privateFixture();

      const gh = fakeGh([
        deployment({ commitOid: ancestry === "exact" ? mergeSha : deploySha }),
      ]);

      const read = () => watch;
      expect(
        await checkPrivateDeployment(store, gh, read, "watch", options),
      ).toMatchObject({
        kind: "verified",
        proof: { deployedAt: LIVE, ancestry },
      });
      expect(gh.run).toHaveBeenCalledTimes(ancestry === "exact" ? 1 : 2);
      const reopened = createStore(api);
      expect(privateDeployment(reopened, read, "watch").kind).toBe("verified");
      expect(privateDeployment(reopened, () => null, "watch").kind).toBe(
        "unavailable",
      );

      for (const delta of [
        { generation: 2 },
        { assignmentId: "other" },
        { assignmentRevision: 2 },
        { epoch: 2 },
        { grantId: "other" },
        { principalId: "other" },
        { issuerRevision: 2 },
        { repositoryId: 99 },
        { prNodeId: "PR10" },
        { number: 10 },
        { mergeCommitSha: deploySha },
        { mergedAt: LIVE },
        { sourceId: "other" },
        { revision: 2 },
        { environment: "stage" },
      ]) {
        expect(
          privateDeployment(reopened, () => ({ ...watch, ...delta }), "watch")
            .kind,
        ).not.toBe("verified");
      }

      reopened.work.setDeploySource(
        watch.projectId,
        { repo, environment: "production", repositoryId: 34 },
        "local-owner",
        NOW,
      );
      expect(privateDeployment(reopened, read, "watch").kind).toBe(
        "unavailable",
      );
      expect(
        privateDeployment(reopened, () => ({ ...watch, revision: 2 }), "watch")
          .kind,
      ).toBe("unknown");

      for (const table of [
        "tasks",
        "task_pull_requests",
        "work_pull_requests",
        "work_current_deploys",
      ]) {
        expect(
          store.database.prepare(`SELECT count(*) AS n FROM ${table}`).get(),
        ).toEqual({ n: 0 });
      }

      expect(harness.realtimeSignals).toEqual([]);
    },
  );
  it("rechecks a revoked grant before recording proof", async () => {
    const { store, watch } = privateFixture();
    let active = true;
    const gh = fakeGh();

    const runner: GhRunner = {
      run: async (args) => {
        if (args[1]?.includes("compare")) active = false;

        return gh.run(args);
      },
    };

    expect(
      await checkPrivateDeployment(
        store,
        runner,
        () => (active ? watch : null),
        "watch",
        options,
      ),
    ).toEqual({ kind: "unavailable" });
    expect(
      store.database
        .prepare("SELECT count(*) AS n FROM work_bot_deploy_proofs")
        .get(),
    ).toEqual({ n: 0 });
  });
  it.each(["diverged", "behind", "unknown"])(
    "does not attribute %s ancestry",
    async (status) => {
      const { store, watch } = privateFixture();
      expect(
        (
          await checkPrivateDeployment(
            store,
            fakeGh([deployment()], status),
            () => watch,
            "watch",
            options,
          )
        ).kind,
      ).toBe("unknown");
    },
  );
  it("rechecks legacy evidence, includes an older watched merge and keeps only dated history after a source edit", async () => {
    const { api, store, pr, project, task, source } = fixture();
    source();
    store.work.upsertPrDeploy({
      prId: pr.id,
      environment: "production",
      state: "live",
      deploymentId: 99,
      deploySha,
      environmentUrl: null,
      liveAt: LIVE,
      checkedAt: NOW,
      error: null,
    });
    expect(taskEvidence(store, task.id).pullRequests[0]?.live).toBe(false);

    const detail = () =>
      buildWorkItemDetail(
        store.database,
        systemActor(),
        [],
        task.key,
        new Date(NOW),
      )!;

    await checkDeploys(
      api,
      store,
      fakeGh([deployment({ commitOid: mergeSha })]),
      { now: () => new Date("2026-12-22T00:00:00Z"), watchedPrIds: [pr.id] },
    );
    expect(detail().deploymentHistory).toEqual([
      expect.objectContaining({
        status: "verified",
        ancestry: "exact",
        deployedAt: LIVE,
      }),
    ]);
    expect(taskEvidence(store, task.id).pullRequests[0]?.live).toBe(true);

    for (const [table, column, value] of [
      ["work_pull_requests", "repository_id", 100],
      ["work_pull_requests", "pr_node_id", "other"],
      ["work_pull_requests", "number", 10],
      ["work_pull_requests", "merge_commit_sha", deploySha],
      ["work_pull_requests", "merged_at", LIVE],
      ["work_deploy_sources", "environment", "stage"],
      ["work_deploy_sources", "revision", 5],
      ["work_deploy_sources", "source_id", "different"],
      ["work_deploy_sources", "repository_id", 35],
    ] as const) {
      const sql = store.database;

      const before = sql
        .prepare<[], { v: string | number }>(
          `SELECT ${column} AS v FROM ${table}`,
        )
        .get()!;

      sql.prepare(`UPDATE ${table} SET ${column}=?`).run(value);
      expect(taskEvidence(store, task.id).pullRequests[0]?.live).toBe(false);
      sql.prepare(`UPDATE ${table} SET ${column}=?`).run(before.v);
    }

    store.work.setDeploySource(project.id, null, "local-owner", NOW);
    expect(detail().deploymentHistory).toEqual([
      expect.objectContaining({ status: "historical", deployedAt: LIVE }),
    ]);
    expect(detail().pullRequests[0]?.mergeCommitSha).toBe(mergeSha);
    expect(detail().deploy.state).toBe("no_source");
  });
});

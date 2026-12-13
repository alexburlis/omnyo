import type { ExperimentalPluginRpcHandlerContext as Context } from "@omnyo/plugin-sdk";
import {
  createCleanupStack,
  createFakePluginHost,
  makeProjectResponse,
} from "@omnyo/plugin-sdk/testing";
import { afterEach, expect, it, vi } from "vitest";
import { createStore } from "../api";
import { OWNER, TEAM } from "../test-fixtures";
import {
  dismissWorkReviewAttention,
  listWorkReviewAttention,
  restoreWorkReviewAttention,
} from "../work/attention";
import { checkDeploys } from "../work/deploys";
import { refreshPullRequests } from "../work/evidence";
import { createWorkEvidence } from "./bot-evidence";
import { botEvidenceContract } from "../shared/bot-evidence";

const cleanups = createCleanupStack();

afterEach(async () => {
  vi.useRealTimers();
  await cleanups.run();
});

const target = {
  projectId: "proj_one",
  profileId: "review",
  assignmentId: "a",
  generation: 1,
};

const scope = {
  ...target,
  ownerId: OWNER.userId,
  workspaceId: "workspace",
  assignmentRevision: 1,
  roleRevision: 1,
  audienceId: "private",
  audienceEpoch: 1,
};

const start = Date.parse("2026-12-10T12:00Z");

const at = new Date(start).toISOString();

const repo = "example/repo";

const head = "a".repeat(40);

function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  const { api, harness } = createFakePluginHost({ pluginId: "tasks" });
  cleanups.add(() => harness.dispose());
  harness.experimental_setTeamMembers(TEAM);
  const project = makeProjectResponse({ id: target.projectId });
  harness.sdk.stub("projects.list", async () => [
    { ...project, gitRemoteUrl: null, sources: [] },
  ]);

  const ctx: Context = {
    experimental_caller: { kind: "client" },
    experimental_callerUser: OWNER,
    experimental_signal: new AbortController().signal,
    callerSurface: "app",
    experimental_humanActionContext: {
      ...{ ownerKey: scope.workspaceId },
      sessionId: "session",
      ownerInteractive: true,
      ownerAdminInteractive: true,
      expiresAt: start + 3600000,
    },
  };

  const store = createStore(api);

  const pr = store.work.upsertPullRequest({
    repo,
    number: 1,
    url: "https://github.com/" + repo + "/pull/1",
  });

  store.work.approveRepository(repo, "owner_approved", OWNER.userId, at);

  function add(prefix: string, title: string, linkedAppProjectId: string) {
    const p = store.tasks.createProject({
      name: prefix,
      prefix,
      color: "blue",
      linkedAppProjectId,
    });

    const task = store.tasks.createTask({ projectId: p.id, title });
    store.work.linkPullRequest({
      taskId: task.id,
      prId: pr.id,
      source: "manual",
      threadId: null,
      linkedByUserId: OWNER.userId,
    });

    return task;
  }

  add("AAA", "Forbidden", "proj_two");
  const task = add("ZZZ", "Allowed", target.projectId);

  const access = {
    scope,
    issuerRevision: "v1",
    expiresAt: start + 3600000,
    projects: [
      {
        id: task.projectId,
        repositories: [repo],
        pulls: [{ repo, number: 1 }],
      },
    ],
  };

  const issuer = createWorkEvidence(api, store, {
    resolve: () => access,
  });

  const read = async () =>
    botEvidenceContract.botEvidenceSlice.output.parse(
      await issuer.read(target, ctx),
    );

  async function refresh(
    options: {
      partial?: boolean;
      reviewed?: boolean;
      head?: string;
      merged?: boolean;
      wrong?: boolean;
      reviewsPartial?: boolean;
    } = {},
  ) {
    const node = {
      id: "PR_1",
      repository: { databaseId: 37 },
      number: options.wrong ? 2 : 1,
      url: pr.url,
      headRefOid: options.head ?? head,
      state: options.merged ? "MERGED" : "OPEN",
      title: "public",
      updatedAt: at,
      headRefName: "topic",
      baseRefName: "main",
      isDraft: false,
      mergedAt: options.merged ? at : null,
      mergeCommit: options.merged ? { oid: head } : null,
      reviewDecision: null,
      commits: { nodes: [] },
      timelineItems: { nodes: [] },
      reviews: {
        pageInfo: { hasPreviousPage: !!options.reviewsPartial },
        nodes: options.reviewed
          ? [{ state: "APPROVED", submittedAt: at, commit: { oid: head } }]
          : [],
      },
      reviewRequests: {
        pageInfo: { hasNextPage: !!options.partial },
        nodes: options.partial
          ? []
          : [
              {
                requestedReviewer: { __typename: "User", login: "alexburlis" },
              },
            ],
      },
    };

    await refreshPullRequests(
      store,
      {
        run: async () => ({
          ok: true,
          stdout: JSON.stringify({ data: { repository: { pr1: node } } }),
        }),
      },
      { now: () => new Date() },
    );
  }

  return { api, ctx, issuer, read, store, harness, access, task, pr, refresh };
}

it("only returns recipe merge evidence for the exact authorized pull", async () => {
  const { store, issuer, ctx, task, pr } = setup();

  const other = store.work.upsertPullRequest({
    repo,
    number: 2,
    url: "https://github.com/" + repo + "/pull/2",
  });

  store.work.linkPullRequest({
    taskId: task.id,
    prId: other.id,
    source: "manual",
    threadId: null,
    linkedByUserId: OWNER.userId,
  });

  for (const row of [pr, other]) {
    store.database
      .prepare(
        "UPDATE work_pull_requests SET repository_id=37,pr_node_id=?,state='merged',merge_commit_sha=?,merged_at=?,fetched_at=? WHERE id=?",
      )
      .run("node-" + row.id, head, at, at, row.id);
  }

  const proof = await issuer.read(target, ctx);
  expect(issuer.verify(scope, proof, ctx)).not.toHaveProperty("items");
  expect(issuer.verify(scope, proof, ctx, "briefing")?.items).toEqual([
    expect.objectContaining({
      taskId: task.id,
      merge: expect.objectContaining({ repo, number: 1, sha: head }),
    }),
  ]);
});

it("authorizes links before selecting a title and preserves the independent human archive and Undo", async () => {
  const { store, read, refresh } = setup();
  await refresh();
  const actor = { userId: OWNER.userId, githubLogin: "alexburlis" };
  const [member] = listWorkReviewAttention(store.database, actor);
  expect(member.title).toBe("Forbidden");
  const first = await read();
  expect(first.facts.map((f) => f.title)).toEqual([
    "Allowed",
    "example/repo#1",
  ]);
  expect(JSON.stringify(first)).not.toMatch(/Forbidden|AAA|proj_two/);

  const token = dismissWorkReviewAttention(
    store.database,
    actor,
    member.key,
    member.requestedAt,
    at,
  );

  expect((await read()).facts.map((f) => f.kind)).toEqual(["unreviewed"]);
  expect(
    restoreWorkReviewAttention(
      store.database,
      OWNER.userId,
      member.key,
      token!,
    ),
  ).toBe(true);
  expect(await read()).toEqual(first);
  vi.setSystemTime(start + 240001);
  await refresh({ partial: true });
  expect(listWorkReviewAttention(store.database, actor)).toHaveLength(1);
  expect(await read()).toMatchObject({ facts: [], problems: ["reviews"] });
});

it("requires complete submitted reviews on the exact current head", async () => {
  const { read, refresh } = setup();
  await refresh({ reviewed: true });
  expect((await read()).facts.map((f) => f.kind)).toEqual(["request"]);
  vi.setSystemTime(start + 240001);
  await refresh({ reviewed: true, head: "b".repeat(40) });
  expect((await read()).facts.map((f) => f.kind)).toEqual([
    "request",
    "unreviewed",
  ]);
  vi.setSystemTime(start + 480002);
  await refresh({ reviewsPartial: true });
  expect(await read()).toMatchObject({ facts: [], problems: ["reviews"] });
  vi.setSystemTime(start + 720003);
  await refresh({ wrong: true });
  expect(await read()).toMatchObject({ facts: [], problems: ["reviews"] });
});

it.each(["link", "reviewer"] as const)(
  "rejects an in-flight %s change",
  async (change) => {
    const { store, task, read, harness, refresh } = setup();
    await refresh();
    const reading = read();

    if (change === "link")
      store.tasks.updateProject(task.projectId, {
        linkedAppProjectId: "proj_two",
      });
    else
      harness.experimental_setTeamMembers(
        TEAM.map((m) => ({ ...m, githubLogin: null })),
      );
    await expect(reading).rejects.toThrow();
    expect(JSON.stringify(await read())).not.toContain("Allowed");
  },
);

it("binds every reference to the current source, grant, audience, session and expiry", async () => {
  const { ctx, issuer, read, refresh, access, store, task } = setup();
  await refresh();
  const proof = await read();
  expect(issuer.verify(scope, proof, ctx)).toEqual(proof);

  for (const other of [
    { ...scope, projectId: "proj_two" },
    { ...scope, generation: 2 },
    { ...scope, audienceEpoch: 2 },
  ]) {
    expect(() => issuer.verify(other, proof, ctx)).toThrow();
  }

  await expect(
    issuer.read(target, {
      ...ctx,
      experimental_caller: { kind: "plugin", pluginId: "automations" },
    }),
  ).rejects.toThrow();
  await expect(
    issuer.read(target, { ...ctx, callerSurface: "cli" }),
  ).rejects.toThrow();
  access.issuerRevision = "changed";
  expect(() => issuer.verify(scope, proof, ctx)).toThrow();
  access.issuerRevision = "v1";
  store.tasks.updateTask(task.id, { title: "Changed" });
  expect(() => issuer.verify(scope, proof, ctx)).toThrow();
  const latest = await read();
  vi.setSystemTime(latest.expiresAt);
  expect(() => issuer.verify(scope, latest, ctx)).toThrow();
});

it("reports unknown deployment coverage until the configured source confirms a pending merge", async () => {
  const { api, store, task, pr, refresh, read } = setup();
  await refresh({ merged: true });
  store.work.setDeploySource(
    task.projectId,
    { repo, environment: "production", repositoryId: 37 },
    OWNER.userId,
    at,
  );
  expect(await read()).toMatchObject({ facts: [], problems: ["deployments"] });
  store.work.recordDeploySourceCheck(task.projectId, {
    checkedAt: at,
    error: null,
  });

  const deploy = {
    prId: pr.id,
    environment: "production",
    checkedAt: at,
    error: null,
    deploymentId: null,
    deploySha: null,
    environmentUrl: null,
    liveAt: null,
  };

  store.work.upsertPrDeploy({ ...deploy, state: "pending" });
  expect(await read()).toMatchObject({ facts: [], problems: ["deployments"] });

  const check = async (nodes: object[]) =>
    checkDeploys(
      api,
      store,
      {
        run: async () => ({
          ok: true,
          stdout: JSON.stringify({
            data: { repository: { databaseId: 37, deployments: { nodes } } },
          }),
        }),
      },
      { now: () => new Date() },
    );

  await check([]);
  store.work.upsertPrDeploy({ ...deploy, state: "live" });
  expect((await read()).facts.map((f) => f.kind)).toEqual(["deployment"]);
  vi.setSystemTime(start + 1000);
  await check([
    {
      databaseId: 5,
      environment: "production",
      commitOid: head,
      createdAt: at,
      statuses: {
        nodes: [
          {
            state: "SUCCESS",
            createdAt: new Date().toISOString(),
            environmentUrl: null,
          },
        ],
      },
    },
  ]);
  expect((await read()).facts).toEqual([]);
  store.database
    .prepare("UPDATE tasks SET updated_at=? WHERE id=?")
    .run(new Date(start - 7 * 86400000).toISOString(), task.id);
  expect((await read()).facts.map((f) => f.kind)).toEqual(["stale"]);
});

it("rejects a replaced owner workspace before reading Work evidence", async () => {
  const f = setup();

  const foreign = {
    ...f.ctx.experimental_humanActionContext!,
    ownerKey: "another",
  };

  await expect(
    f.issuer.read(target, {
      ...f.ctx,
      experimental_humanActionContext: foreign,
    }),
  ).rejects.toThrow();
});

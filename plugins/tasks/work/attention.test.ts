import {
  createCleanupStack,
  createFakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStore, registerTasksApi } from "../api";
import { tasksRpcContract } from "../shared/contract";
import { OWNER, PRIYA, SAM, TEAM, asUser } from "../test-fixtures";
import { listWorkReviewAttention } from "./attention";
import { refreshPullRequests } from "./evidence";
import type { GhRunner } from "./github";
import { createWorkServer } from "./server";

const cleanups = createCleanupStack();

afterEach(() => cleanups.run());

const at = "2026-12-05T12:00:00.000Z";

const actor = { userId: PRIYA.userId, githubLogin: "priya-s" };

function setup() {
  const { api, harness } = createFakePluginHost({ pluginId: "tasks" });
  cleanups.add(() => harness.dispose());
  harness.experimental_setTeamMembers(TEAM);
  const store = createStore(api);

  const project = store.tasks.createProject({
    name: "Work",
    prefix: "WK",
    color: "blue",
    linkedAppProjectId: "proj_one",
  });

  const task = store.tasks.createTask({
    projectId: project.id,
    title: "Ship Work",
  });

  const work = createWorkServer(api, store, {
    now: () => new Date(at),
    gh: {
      run: async () => {
        throw new Error("Unexpected GitHub call");
      },
    },
  });

  registerTasksApi(api, store, work);
  const rpc = asUser(harness, PRIYA);

  function add(number: number, repo = "example/work", taskId = task.id) {
    const pr = store.work.upsertPullRequest({
      repo,
      number,
      url: `https://github.com/${repo}/pull/${number}`,
    });

    store.work.approveRepository(repo, "owner_approved", OWNER.userId, at);
    store.work.linkPullRequest({
      prId: pr.id,
      taskId,
      source: "manual",
      threadId: null,
      linkedByUserId: OWNER.userId,
    });
    store.work.applyPullRequestSnapshot(
      pr.id,
      {
        title: "PR",
        state: "open",
        headRef: "work",
        baseRef: "main",
        mergeCommitSha: null,
        mergedAt: null,
        checksState: "none",
        checksFailed: 0,
        checksTotal: 0,
        reviewDecision: null,
        ghUpdatedAt: at,
      },
      at,
    );
    store.work.replaceReviewRequests(
      pr.id,
      [{ kind: "user", login: "PrIyA-S", requestedAt: null }],
      at,
    );

    return pr;
  }

  return { api, harness, store, project, task, rpc, add };
}

async function first(seed: ReturnType<typeof setup>) {
  const { items } = await seed.rpc.callParsed(
    "listWorkReviewAttention",
    {},
    { schema: tasksRpcContract.listWorkReviewAttention.output },
  );

  const item = items[0];

  if (!item) throw new Error("Expected attention item");

  return item;
}

function emptyReviewSnapshot(
  hasNextPage: boolean | undefined,
  state = "OPEN",
): GhRunner {
  return {
    run: async () => ({
      ok: true,
      stdout: JSON.stringify({
        data: {
          repository: {
            pr1: {
              number: 1,
              title: "PR",
              state,
              isDraft: false,
              mergedAt: state === "MERGED" ? at : null,
              updatedAt: at,
              headRefName: "work",
              baseRefName: "main",
              reviewDecision: null,
              mergeCommit: state === "MERGED" ? { oid: "merged" } : null,
              reviewRequests: {
                ...(hasNextPage === undefined
                  ? {}
                  : { pageInfo: { hasNextPage } }),
                nodes: [],
              },
              timelineItems: { nodes: [] },
              commits: { nodes: [] },
            },
          },
        },
      }),
    }),
  };
}

describe("Work review attention", () => {
  it("reads every review in one query and deduplicates PRs across linked projects", async () => {
    const seed = setup();

    const other = seed.store.tasks.createProject({
      name: "Other",
      prefix: "ZZ",
      color: "blue",
      linkedAppProjectId: "proj_two",
    });

    const otherTask = seed.store.tasks.createTask({
      projectId: other.id,
      title: "Other task",
    });

    const pr = seed.add(1);
    seed.add(2);
    seed.store.work.linkPullRequest({
      prId: pr.id,
      taskId: otherTask.id,
      source: "manual",
      threadId: null,
      linkedByUserId: OWNER.userId,
    });
    const prepare = vi.spyOn(seed.store.database, "prepare");
    const items = listWorkReviewAttention(seed.store.database, actor);
    expect(prepare).toHaveBeenCalledTimes(1);
    prepare.mockRestore();
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      key: "review:github:example/work#1:usr_priya",
      taskKey: seed.task.key,
      title: "Ship Work",
      appProjectId: "proj_one",
      appProjectIds: ["proj_one", "proj_two"],
      requestedAt: at,
      dismissed: false,
    });
  });

  it("filters authorized Work links before choosing a title or a destination", () => {
    const seed = setup();
    const pr = seed.add(1);

    const other = seed.store.tasks.createProject({
      name: "Allowed",
      prefix: "ZZ",
      color: "blue",
      linkedAppProjectId: "proj_two",
    });

    const task = seed.store.tasks.createTask({
      projectId: other.id,
      title: "Visible title",
    });

    seed.store.work.linkPullRequest({
      prId: pr.id,
      taskId: task.id,
      source: "manual",
      threadId: null,
      linkedByUserId: OWNER.userId,
    });

    const rows = listWorkReviewAttention(
      seed.store.database,
      actor,
      new Set([other.id]),
    );

    expect(rows).toEqual([
      expect.objectContaining({
        title: "Visible title",
        taskKey: task.key,
        appProjectIds: ["proj_two"],
        observedOnly: true,
      }),
    ]);
    expect(JSON.stringify(rows)).not.toContain(seed.task.title);
    expect(
      listWorkReviewAttention(seed.store.database, actor, new Set()),
    ).toEqual([]);
  });

  it("does not apply the ledger's 500-task cap or omit another PR on one task", () => {
    const seed = setup();
    seed.store.transaction(() => {
      for (let index = 0; index < 502; index++) {
        const task = seed.store.tasks.createTask({
          projectId: seed.project.id,
          title: `Task ${index}`,
        });

        seed.add(index + 1, "example/work", task.id);
      }
    });
    expect(listWorkReviewAttention(seed.store.database, actor)).toHaveLength(
      502,
    );
  });

  it("excludes unapproved, canceled, terminal and other-user/team requests", async () => {
    const seed = setup();
    const pr = seed.add(1);

    const canceled = seed.store.tasks.createTask({
      projectId: seed.project.id,
      title: "Canceled",
      status: "canceled",
    });

    seed.add(2, "example/work", canceled.id);
    const closed = seed.add(3);
    seed.store.database
      .prepare("UPDATE work_pull_requests SET state = 'closed' WHERE id = ?")
      .run(closed.id);
    const unapproved = seed.add(4, "unknown/repo");
    seed.store.database
      .prepare("DELETE FROM work_repositories WHERE repo = ?")
      .run(unapproved.repo);
    const team = seed.add(5);
    seed.store.work.replaceReviewRequests(
      team.id,
      [
        { kind: "team", login: actor.githubLogin, requestedAt: at },
        { kind: "user", login: "someone-else", requestedAt: at },
      ],
      at,
    );
    expect(
      (
        await seed.rpc.callParsed(
          "listWorkReviewAttention",
          {},
          { schema: tasksRpcContract.listWorkReviewAttention.output },
        )
      ).items.map((item) => item.number),
    ).toEqual([pr.number]);
    expect(
      await asUser(seed.harness, SAM).callParsed(
        "listWorkReviewAttention",
        {},
        { schema: tasksRpcContract.listWorkReviewAttention.output },
      ),
    ).toEqual({ items: [] });
  });

  it("persists caller-only dismissal and token-scoped undo across devices", async () => {
    const seed = setup();
    const pr = seed.add(1);
    seed.harness.experimental_setTeamMembers(
      TEAM.map((member) =>
        member.userId === SAM.userId
          ? { ...member, githubLogin: "priya-s" }
          : member,
      ),
    );
    const { key, requestedAt } = await first(seed);

    const { token } = await seed.rpc.callParsed(
      "dismissNeedsYou",
      { key, requestedAt },
      { schema: tasksRpcContract.dismissNeedsYou.output },
    );

    expect(token).toEqual(expect.any(String));

    if (token === null) throw new Error("Expected undo token");
    expect(
      await seed.rpc.callParsed(
        "dismissNeedsYou",
        { key, requestedAt },
        { schema: tasksRpcContract.dismissNeedsYou.output },
      ),
    ).toEqual({
      token: null,
    });
    const reopenedStore = createStore(seed.api);
    expect(
      listWorkReviewAttention(reopenedStore.database, actor)[0]?.dismissed,
    ).toBe(true);
    const samRpc = asUser(seed.harness, SAM);
    expect(
      (
        await samRpc.callParsed(
          "listWorkReviewAttention",
          {},
          { schema: tasksRpcContract.listWorkReviewAttention.output },
        )
      ).items[0]?.dismissed,
    ).toBe(false);
    await samRpc.callParsed(
      "restoreNeedsYou",
      { key, token },
      { schema: tasksRpcContract.restoreNeedsYou.output },
    );
    expect((await first(seed)).dismissed).toBe(true);
    await expect(
      samRpc.callParsed(
        "dismissNeedsYou",
        { key, requestedAt },
        { schema: tasksRpcContract.dismissNeedsYou.output },
      ),
    ).rejects.toThrow("no longer available");
    await seed.rpc.callParsed(
      "restoreNeedsYou",
      { key, token },
      { schema: tasksRpcContract.restoreNeedsYou.output },
    );

    const newer = await seed.rpc.callParsed(
      "dismissNeedsYou",
      { key, requestedAt },
      { schema: tasksRpcContract.dismissNeedsYou.output },
    );

    expect(newer.token).not.toBe(token);
    await seed.rpc.callParsed(
      "restoreNeedsYou",
      { key, token },
      { schema: tasksRpcContract.restoreNeedsYou.output },
    );
    expect((await first(seed)).dismissed).toBe(true);
    expect(seed.harness.realtimeSignals).toHaveLength(3);

    for (const signal of seed.harness.realtimeSignals)
      expect(signal).toMatchObject({
        channel: "work:changed",
        userIds: [PRIYA.userId],
      });
    seed.store.work.unlinkPullRequest(seed.task.id, pr.id);
    expect(
      seed.store.database
        .prepare("SELECT COUNT(*) AS count FROM work_needs_you_dismissals")
        .get(),
    ).toEqual({ count: 1 });
  });

  it.each([true, undefined])(
    "keeps omitted archived requests on partial evidence (%s), renews after a complete snapshot",
    async (hasNextPage) => {
      const seed = setup();
      seed.add(1);
      const { key, requestedAt } = await first(seed);
      await seed.rpc.callParsed(
        "dismissNeedsYou",
        { key, requestedAt },
        { schema: tasksRpcContract.dismissNeedsYou.output },
      );
      await refreshPullRequests(seed.store, emptyReviewSnapshot(hasNextPage), {
        now: () => new Date("2026-12-05T13:00:00.000Z"),
      });
      expect((await first(seed)).dismissed).toBe(true);
      await refreshPullRequests(seed.store, emptyReviewSnapshot(false), {
        now: () => new Date("2026-12-05T14:00:00.000Z"),
      });
      expect(
        (
          await seed.rpc.callParsed(
            "listWorkReviewAttention",
            {},
            { schema: tasksRpcContract.listWorkReviewAttention.output },
          )
        ).items,
      ).toEqual([]);
      expect(
        seed.store.database
          .prepare("SELECT COUNT(*) AS count FROM work_needs_you_dismissals")
          .get(),
      ).toEqual({ count: 0 });
    },
  );

  it.each(["CLOSED", "MERGED"])(
    "ends review attention on a successful terminal %s snapshot even with partial requests",
    async (state) => {
      const seed = setup();
      seed.add(1);
      const { key, requestedAt } = await first(seed);
      await seed.rpc.callParsed(
        "dismissNeedsYou",
        { key, requestedAt },
        { schema: tasksRpcContract.dismissNeedsYou.output },
      );
      await refreshPullRequests(seed.store, emptyReviewSnapshot(true, state), {
        now: () => new Date("2026-12-05T13:00:00.000Z"),
      });
      expect(
        seed.store.database
          .prepare("SELECT COUNT(*) AS count FROM work_needs_you_dismissals")
          .get(),
      ).toEqual({ count: 0 });
      expect(
        seed.store.database
          .prepare("SELECT COUNT(*) AS count FROM work_pr_review_requests")
          .get(),
      ).toEqual({ count: 0 });
    },
  );

  it("renews a request with a valid request timestamp after dismissal", async () => {
    const seed = setup();
    const pr = seed.add(1);
    const { key, requestedAt } = await first(seed);
    await seed.rpc.callParsed(
      "dismissNeedsYou",
      { key, requestedAt },
      { schema: tasksRpcContract.dismissNeedsYou.output },
    );
    seed.store.work.replaceReviewRequests(
      pr.id,
      [{ kind: "user", login: "priya-s", requestedAt: "invalid" }],
      at,
    );
    expect((await first(seed)).dismissed).toBe(true);
    seed.store.work.replaceReviewRequests(
      pr.id,
      [
        {
          kind: "user",
          login: "priya-s",
          requestedAt: "2026-12-05T12:01:00.000Z",
        },
      ],
      "2026-12-05T12:02:00.000Z",
    );
    expect((await first(seed)).dismissed).toBe(false);
  });

  it.each(["auth", "query", "missing"] as const)(
    "preserves dismissed review on GitHub %s failure, renews only after successful absence",
    async (failure) => {
      const seed = setup();
      const pr = seed.add(1);
      const { key, requestedAt } = await first(seed);

      const { token } = await seed.rpc.callParsed(
        "dismissNeedsYou",
        { key, requestedAt },
        { schema: tasksRpcContract.dismissNeedsYou.output },
      );

      const runner: GhRunner = {
        run: async () =>
          failure === "missing"
            ? { ok: true, stdout: JSON.stringify({ data: { repository: {} } }) }
            : {
                ok: false,
                kind: failure === "auth" ? "signed_out" : "http",
                message: "Unavailable",
              },
      };

      await refreshPullRequests(seed.store, runner, {
        now: () => new Date("2026-12-05T13:00:00.000Z"),
      });
      expect((await first(seed)).dismissed).toBe(true);

      const success = emptyReviewSnapshot(false);
      await refreshPullRequests(seed.store, success, {
        now: () => new Date("2026-12-05T14:00:00.000Z"),
      });
      expect(
        (
          await seed.rpc.callParsed(
            "listWorkReviewAttention",
            {},
            { schema: tasksRpcContract.listWorkReviewAttention.output },
          )
        ).items,
      ).toEqual([]);
      expect(
        seed.store.database
          .prepare("SELECT COUNT(*) AS count FROM work_needs_you_dismissals")
          .get(),
      ).toEqual({ count: 0 });
      seed.store.work.replaceReviewRequests(
        pr.id,
        [{ kind: "user", login: "priya-s", requestedAt: null }],
        "2026-12-05T15:00:00.000Z",
      );
      expect(await first(seed)).toMatchObject({
        key,
        dismissed: false,
        requestedAt: "2026-12-05T15:00:00.000Z",
      });

      await expect(
        seed.rpc.callParsed(
          "dismissNeedsYou",
          { key, requestedAt },
          { schema: tasksRpcContract.dismissNeedsYou.output },
        ),
      ).rejects.toThrow("no longer available");
      expect((await first(seed)).dismissed).toBe(false);

      const newer = await seed.rpc.callParsed(
        "dismissNeedsYou",
        { key, requestedAt: (await first(seed)).requestedAt },
        { schema: tasksRpcContract.dismissNeedsYou.output },
      );

      if (token !== null)
        await seed.rpc.callParsed(
          "restoreNeedsYou",
          { key, token },
          { schema: tasksRpcContract.restoreNeedsYou.output },
        );
      expect((await first(seed)).dismissed).toBe(true);
      expect(newer.token).not.toBe(token);
    },
  );
});

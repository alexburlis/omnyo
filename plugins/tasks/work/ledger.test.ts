import {
  createCleanupStack,
  createFakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkActor } from "../access";
import { createStore } from "../api";
import type {
  CreateTaskInput,
  Task,
  UpsertTaskThreadInput,
  WorkPullRequestRecord,
  WorkReviewRequestRecord,
} from "../db";
import type { PullRequestSnapshot } from "../db/work-store";
import type { WorkLedgerFilters } from "../shared/work-contract";
import { OWNER, PRIYA, SAM, TEAM } from "../test-fixtures";
import {
  buildWorkItemDetail,
  buildWorkLedger,
  buildWorkSummary,
} from "./ledger";

const cleanups = createCleanupStack();

const NOW = new Date("2026-12-05T12:00:00.000Z");

const LOADED_AT = "2026-12-05T11:59:00.000Z";

const REPO = "example/work";

const DAY_MS = 24 * 60 * 60_000;

const ACTOR: WorkActor = {
  ...PRIYA,
  displayName: "Priya Shah",
  githubLogin: "priya-s",
  via: "app",
  threadId: null,
};

const FILTERS: WorkLedgerFilters = {
  who: "everyone",
  view: "all",
  projectId: null,
  appProjectId: null,
  earlierStages: false,
};

afterEach(() => cleanups.run());

function setup() {
  const { api, harness } = createFakePluginHost({ pluginId: "tasks" });
  cleanups.add(() => harness.dispose());
  const db = api.storage.database();
  const store = createStore(api, { now: () => NOW });

  const project = store.tasks.createProject({
    name: "App one",
    prefix: "ONE",
    color: "blue",
    linkedAppProjectId: "proj_one",
  });

  const otherProject = store.tasks.createProject({
    name: "App two",
    prefix: "TWO",
    color: "green",
    linkedAppProjectId: "proj_two",
  });

  return { api, harness, db, store, project, otherProject, nextPr: 1 };
}

type Seed = ReturnType<typeof setup>;

function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * DAY_MS).toISOString();
}

function addTask(seed: Seed, overrides: Partial<CreateTaskInput> = {}): Task {
  return seed.store.tasks.createTask({
    projectId: seed.project.id,
    title: "Ledger item",
    status: "in_progress",
    statusSource: "manual",
    ownerUserId: PRIYA.userId,
    creatorUserId: SAM.userId,
    ...overrides,
  });
}

function addPullRequest(
  seed: Seed,
  task: Task,
  options: {
    repo?: string;
    approved?: boolean;
    snapshot?: Partial<PullRequestSnapshot>;
    at?: string;
    reviews?: Array<
      Pick<WorkReviewRequestRecord, "kind" | "login" | "requestedAt">
    >;
  } = {},
): WorkPullRequestRecord {
  const repo = options.repo ?? REPO;
  const number = seed.nextPr++;
  const at = options.at ?? NOW.toISOString();

  const pr = seed.store.work.upsertPullRequest({
    repo,
    number,
    url: `https://github.com/${repo}/pull/${number}`,
  });

  seed.store.work.linkPullRequest({
    taskId: task.id,
    prId: pr.id,
    source: "manual",
    threadId: null,
    linkedByUserId: OWNER.userId,
  });

  if (options.approved !== false)
    seed.store.work.approveRepository(repo, "owner_approved", OWNER.userId, at);
  seed.store.work.applyPullRequestSnapshot(
    pr.id,
    {
      title: `Pull request ${number}`,
      repositoryId: 34,
      prNodeId: `PR${number}`,
      state: "open",
      headRef: `work-${number}`,
      baseRef: "main",
      mergeCommitSha: null,
      mergedAt: null,
      checksState: "passing",
      checksFailed: 0,
      checksTotal: 1,
      reviewDecision: null,
      ghUpdatedAt: at,
      ...options.snapshot,
    },
    at,
  );
  seed.store.work.replaceReviewRequests(pr.id, options.reviews ?? [], at);

  return pr;
}

function addDeployment(
  seed: Seed,
  pr: WorkPullRequestRecord,
  liveAt = NOW.toISOString(),
  environment = "production",
): void {
  const current = seed.store.work.getPullRequest(pr.repo, pr.number)!;
  const source = seed.store.work.getDeploySource(seed.project.id)!;
  seed.db
    .prepare(`INSERT INTO work_bot_deploy_proofs(project_id,source_id,revision,repo,repository_id,number,pr_node_id,pr_id,
     merge_sha,merged_at,environment,deployment_id,deploy_sha,environment_url,live_at,ancestry,checked_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'exact',?)`)
    .run(
      seed.project.id,
      source.sourceId,
      source.revision,
      pr.repo,
      current.repositoryId,
      pr.number,
      current.prNodeId,
      pr.id,
      current.mergeCommitSha,
      current.mergedAt,
      environment,
      pr.number,
      current.mergeCommitSha,
      "https://example.test",
      liveAt,
      NOW.toISOString(),
    );
}

function addThread(
  seed: Seed,
  task: Task,
  options: Partial<UpsertTaskThreadInput> & { reportedAt?: string | null } = {},
) {
  const thread = seed.store.tasks.upsertTaskThread({
    taskId: task.id,
    threadId: `thr_${task.id}`,
    presetName: "Worker",
    title: "Linked chat",
    liveStatus: "working",
    ownerUserId: PRIYA.userId,
    providerId: "codex",
    ...options,
  });

  seed.store.tasks.updateTaskThreadEvidence(thread.id, {
    statusReportedAt:
      options.reportedAt === undefined ? NOW.toISOString() : options.reportedAt,
  });

  return thread;
}

function ledger(
  seed: Seed,
  filters: Partial<WorkLedgerFilters> = {},
  actor = ACTOR,
) {
  return buildWorkLedger(
    seed.db,
    actor,
    TEAM,
    { ...FILTERS, ...filters },
    NOW,
    { loadedAt: LOADED_AT },
  );
}

function summary(
  seed: Seed,
  who: WorkLedgerFilters["who"] = "everyone",
  appProjectId: string | null = null,
  actor = ACTOR,
) {
  return buildWorkSummary(seed.db, actor, TEAM, { who, appProjectId }, NOW, {
    loadedAt: LOADED_AT,
  });
}

function detail(seed: Seed, taskKey: string, actor = ACTOR) {
  return buildWorkItemDetail(seed.db, actor, TEAM, taskKey, NOW, {
    loadedAt: LOADED_AT,
  });
}

function measured<T>(seed: Seed, read: () => T) {
  const prepare = vi.spyOn(seed.db, "prepare");

  try {
    const result = read();

    return { result, statements: prepare.mock.calls.length };
  } finally {
    prepare.mockRestore();
  }
}

function populate(seed: Seed, count: number): void {
  for (let index = 0; index < count; index++) {
    const task = addTask(seed, { statusSource: "derived" });
    addThread(seed, task);
    addPullRequest(seed, task, {
      reviews: [
        { kind: "user", login: "PRIYA-S", requestedAt: NOW.toISOString() },
      ],
    });

    const merged = addPullRequest(seed, task, {
      at: daysAgo(2),
      snapshot: {
        state: "merged",
        mergedAt: daysAgo(2),
        mergeCommitSha: `merge-${seed.nextPr}`,
      },
    });

    addDeployment(seed, merged, daysAgo(1));
  }
}

describe("batched Work ledger reads from SQLite", () => {
  it("keeps ledger, summary and detail reads bounded as populated items grow from 3 to 120", () => {
    const seed = setup();
    seed.store.work.setDeploySource(
      seed.project.id,
      { repo: REPO, environment: "production", repositoryId: 34 },
      OWNER.userId,
      NOW.toISOString(),
    );
    populate(seed, 3);
    const first = measured(seed, () => ledger(seed));
    const firstSummary = measured(seed, () => summary(seed));
    expect(first.result.items).toHaveLength(3);
    expect(first.result.items[0]).toMatchObject({
      chats: { count: 1 },
      pullRequestCount: 2,
      needsReview: { repo: REPO },
    });
    const key = first.result.items[0]?.key;

    if (!key) throw new Error("Expected seeded item");
    const firstDetail = measured(seed, () => detail(seed, key));
    expect(firstDetail.result?.pullRequests).toHaveLength(2);
    expect(firstDetail.result?.deploys).toHaveLength(1);
    populate(seed, 117);
    const many = measured(seed, () => ledger(seed));
    const manySummary = measured(seed, () => summary(seed));
    const manyDetail = measured(seed, () => detail(seed, key));
    expect(many.result.items).toHaveLength(120);
    expect(manySummary.result.counts.needsReview).toBe(120);

    for (const [small, large] of [
      [first, many],
      [firstSummary, manySummary],
      [firstDetail, manyDetail],
    ]) {
      expect(small.statements).toBeGreaterThan(0);
      expect(large.statements).toBe(small.statements);
      expect(large.statements).toBeLessThanOrEqual(6);
    }

    expect(seed.harness.sdk.callsTo("threads.get")).toEqual([]);
    expect(seed.harness.sdk.callsTo("environments.pullRequest")).toEqual([]);
  });

  it("filters Me by assigned owner rather than creator and keeps review counts independent", () => {
    const seed = setup();

    const own = addTask(seed, {
      ownerUserId: PRIYA.userId,
      creatorUserId: SAM.userId,
    });

    const review = addTask(seed, {
      ownerUserId: SAM.userId,
      creatorUserId: PRIYA.userId,
    });

    addTask(seed, { ownerUserId: null, creatorUserId: PRIYA.userId });
    addPullRequest(seed, review, {
      reviews: [
        { kind: "user", login: "PRIYA-S", requestedAt: NOW.toISOString() },
      ],
    });

    expect(ledger(seed, { who: "me" }).items.map((item) => item.id)).toEqual([
      own.id,
    ]);
    expect(ledger(seed).items).toHaveLength(3);
    expect(summary(seed, "me").counts.needsReview).toBe(1);
    expect(summary(seed, "everyone").counts.needsReview).toBe(1);
    expect(
      ledger(seed, { who: "me", view: "needs_review" }).items.map(
        (item) => item.id,
      ),
    ).toEqual([review.id]);
  });

  it.each(["open", "draft"] as const)(
    "matches user review requests case-insensitively on %s PRs",
    (state) => {
      const seed = setup();
      const matching = addTask(seed);
      const teamOnly = addTask(seed);
      const otherUser = addTask(seed);
      addPullRequest(seed, matching, {
        snapshot: { state },
        reviews: [{ kind: "user", login: "PrIyA-S", requestedAt: null }],
      });
      addPullRequest(seed, teamOnly, {
        reviews: [{ kind: "team", login: "priya-s", requestedAt: null }],
      });
      addPullRequest(seed, otherUser, {
        reviews: [{ kind: "user", login: "other-user", requestedAt: null }],
      });

      expect(ledger(seed, { view: "needs_review" }).items).toEqual([
        expect.objectContaining({
          id: matching.id,
          needsReview: {
            repo: REPO,
            number: 1,
            url: `https://github.com/${REPO}/pull/1`,
            requestedAt: null,
          },
        }),
      ]);
      expect(
        summary(seed, "everyone", null, { ...ACTOR, githubLogin: null }).counts
          .needsReview,
      ).toBe(0);
      expect(
        ledger(seed, { view: "needs_review" }, { ...ACTOR, githubLogin: null })
          .items,
      ).toEqual([]);
    },
  );

  it("applies merged and Live windows to stage time rather than recent task updates", () => {
    const seed = setup();
    seed.store.work.setDeploySource(
      seed.project.id,
      { repo: REPO, environment: "production", repositoryId: 34 },
      OWNER.userId,
      NOW.toISOString(),
    );
    const kept: string[] = [];
    const excluded: Task[] = [];

    for (const live of [false, true]) {
      for (const age of [6, 8]) {
        const task = addTask(seed, { status: "done", statusSource: "derived" });

        const pr = addPullRequest(seed, task, {
          snapshot: {
            state: "merged",
            mergeCommitSha: "merged-sha",
            mergedAt: daysAgo(live ? age + 1 : age),
          },
        });

        if (live) addDeployment(seed, pr, daysAgo(age));

        if (age === 6) kept.push(task.id);
        else excluded.push(task);
      }
    }

    const result = ledger(seed);
    expect(result.items.map((item) => item.id).sort()).toEqual(kept.sort());
    expect(result.items.map((item) => item.stage).sort()).toEqual([
      "live",
      "merged",
    ]);

    for (const task of excluded)
      expect(detail(seed, task.key)).toMatchObject({ id: task.id });
  });

  it("filters linked Omnyo projects while preserving empty project metadata", () => {
    const seed = setup();
    const one = addTask(seed);
    const two = addTask(seed, { projectId: seed.otherProject.id });

    expect(ledger(seed, { appProjectId: "proj_one" }).items).toEqual([
      expect.objectContaining({ id: one.id, appProjectId: "proj_one" }),
    ]);
    expect(ledger(seed, { projectId: seed.otherProject.id }).items).toEqual([
      expect.objectContaining({ id: two.id, appProjectId: "proj_two" }),
    ]);
    expect(
      ledger(seed, {
        appProjectId: "proj_one",
        projectId: seed.otherProject.id,
      }).items,
    ).toEqual([]);
    expect(summary(seed, "everyone", "proj_one").projects).toEqual([
      expect.objectContaining({ projectId: seed.project.id, count: 1 }),
    ]);

    const empty = seed.store.tasks.createProject({
      name: "Empty",
      prefix: "EMPTY",
      color: "gray",
      linkedAppProjectId: "proj_empty",
    });

    seed.store.work.setDeploySource(
      empty.id,
      { repo: "example/empty", environment: "production" },
      OWNER.userId,
      NOW.toISOString(),
    );
    expect(summary(seed).projects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ projectId: empty.id, count: 0 }),
      ]),
    );
    expect(ledger(seed, { appProjectId: "proj_empty" })).toMatchObject({
      items: [],
      deploySources: [
        {
          projectId: empty.id,
          repo: "example/empty",
          environment: "production",
        },
      ],
    });
  });

  it("hides canceled and earlier stages unless the requested view includes earlier work", () => {
    const seed = setup();
    const active = addTask(seed);
    const backlog = addTask(seed, { status: "backlog" });
    const todo = addTask(seed, { status: "todo" });
    const canceled = addTask(seed, { status: "canceled" });
    addPullRequest(seed, canceled, {
      reviews: [{ kind: "user", login: "priya-s", requestedAt: null }],
    });

    expect(ledger(seed).items.map((item) => item.id)).toEqual([active.id]);
    expect(
      ledger(seed, { earlierStages: true })
        .items.map((item) => item.id)
        .sort(),
    ).toEqual([active.id, backlog.id, todo.id].sort());
    expect(
      ledger(seed, { view: "backlog" })
        .items.map((item) => item.id)
        .sort(),
    ).toEqual([backlog.id, todo.id].sort());
    expect(detail(seed, canceled.key)).toBeNull();
    expect(detail(seed, "MISSING-999")).toBeNull();
  });

  it("shows stale member chat status as unknown instead of running", () => {
    const seed = setup();
    const stale = addTask(seed, { status: "todo", statusSource: "derived" });
    const fresh = addTask(seed, { status: "todo", statusSource: "derived" });
    const owner = addTask(seed, { status: "todo", statusSource: "derived" });
    addThread(seed, stale, { reportedAt: daysAgo(1) });
    addThread(seed, fresh, { reportedAt: NOW.toISOString() });
    addThread(seed, owner, {
      ownerUserId: OWNER.userId,
      reportedAt: daysAgo(1),
    });
    const items = ledger(seed, { earlierStages: true }).items;

    expect(items.find((item) => item.id === stale.id)).toMatchObject({
      stage: "todo",
      chats: { count: 1, running: false, unknown: true },
      delegate: { running: false, statusKnown: false },
    });
    expect(items.find((item) => item.id === fresh.id)).toMatchObject({
      stage: "in_progress",
      chats: { running: true, unknown: false },
    });
    expect(items.find((item) => item.id === owner.id)).toMatchObject({
      stage: "in_progress",
      chats: { running: true },
    });
  });

  it("sorts review requests before priority and then recent stage or task activity", () => {
    const seed = setup();
    const urgent = addTask(seed, { priority: "urgent" });
    const older = addTask(seed, { priority: "medium" });
    const newer = addTask(seed, { priority: "medium" });
    const review = addTask(seed, { priority: "low" });
    addPullRequest(seed, review, {
      reviews: [
        { kind: "user", login: "priya-s", requestedAt: NOW.toISOString() },
      ],
    });
    seed.db
      .prepare("UPDATE tasks SET updated_at = ? WHERE id = ?")
      .run(daysAgo(2), older.id);
    seed.db
      .prepare("UPDATE tasks SET updated_at = ? WHERE id = ?")
      .run(daysAgo(1), newer.id);

    expect(ledger(seed).items.map((item) => item.id)).toEqual([
      review.id,
      urgent.id,
      newer.id,
      older.id,
    ]);
  });

  it("sorts what waits on a person before priority: reviews, failing checks, then unconnected repositories", () => {
    const seed = setup();
    const urgent = addTask(seed, { priority: "urgent" });
    const repository = addTask(seed, { priority: "low" });
    addPullRequest(seed, repository, {
      repo: "example/unconnected",
      approved: false,
    });
    const failing = addTask(seed, { priority: "low" });
    addPullRequest(seed, failing, {
      snapshot: { checksState: "failing", checksFailed: 1, checksTotal: 9 },
    });
    const review = addTask(seed, { priority: "low" });
    addPullRequest(seed, review, {
      reviews: [
        { kind: "user", login: "priya-s", requestedAt: NOW.toISOString() },
      ],
    });

    expect(ledger(seed).items.map((item) => item.id)).toEqual([
      review.id,
      failing.id,
      repository.id,
      urgent.id,
    ]);
  });

  it("marks truncation only when the candidate limit has a 501st row", () => {
    const seed = setup();

    for (let index = 0; index < 500; index++) addTask(seed);
    expect(ledger(seed)).toMatchObject({ truncated: false, total: 500 });
    addTask(seed);
    const result = ledger(seed);
    expect(result.truncated).toBe(true);
    expect(result.items).toHaveLength(500);
    expect(new Set(result.items.map((item) => item.id)).size).toBe(500);
  });

  it("opens only the caller's linked chats and derives delete permission from the creator", () => {
    const seed = setup();
    const task = addTask(seed, { creatorUserId: SAM.userId });
    addThread(seed, task, { threadId: "thr_priya", ownerUserId: PRIYA.userId });
    addThread(seed, task, { threadId: "thr_sam", ownerUserId: SAM.userId });
    addThread(seed, task, { threadId: "thr_owner", ownerUserId: OWNER.userId });
    const result = detail(seed, task.key);

    expect(result).toMatchObject({
      id: task.id,
      canDelete: false,
      lifecycleIndex: 1,
    });
    expect(
      result?.chats.filter((chat) => chat.canOpen).map((chat) => chat.threadId),
    ).toEqual(["thr_priya"]);
    expect(
      detail(seed, task.key, { ...ACTOR, ...OWNER })
        ?.chats.filter((chat) => chat.canOpen)
        .map((chat) => chat.threadId),
    ).toEqual(["thr_owner"]);
    expect(detail(seed, task.key, { ...ACTOR, ...SAM })).toMatchObject({
      canDelete: true,
    });
  });

  it("keeps unapproved repository snapshots out of derived state and read metadata", () => {
    const seed = setup();
    const task = addTask(seed, { status: "todo", statusSource: "derived" });
    addPullRequest(seed, task, {
      approved: false,
      snapshot: {
        state: "merged",
        mergedAt: NOW.toISOString(),
        title: "Private fetched title",
      },
      reviews: [
        { kind: "user", login: "priya-s", requestedAt: NOW.toISOString() },
      ],
    });

    expect(ledger(seed, { earlierStages: true }).items).toEqual([
      expect.objectContaining({
        id: task.id,
        stage: "todo",
        needsReview: null,
        pullRequest: expect.objectContaining({
          access: "not_approved",
          state: "unknown",
          checks: { state: "unknown", failed: null, total: null },
          fetchError: null,
        }),
      }),
    ]);
    const result = detail(seed, task.key);
    expect(result?.pullRequests).toEqual([
      expect.objectContaining({
        access: "not_approved",
        title: null,
        mergedAt: null,
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain("Private fetched title");
  });
});

describe("Work ledger stages and window", () => {
  function mergedTask(seed: Seed, days: number, live = false) {
    const task = addTask(seed, { status: "done", statusSource: "derived" });

    const pr = addPullRequest(seed, task, {
      at: daysAgo(days + 1),
      snapshot: {
        state: "merged",
        mergeCommitSha: `merged-${seed.nextPr}`,
        mergedAt: daysAgo(live ? days + 1 : days),
      },
    });

    if (live) addDeployment(seed, pr, daysAgo(days));

    return task;
  }

  function withDeploySource(seed: Seed) {
    seed.store.work.setDeploySource(
      seed.project.id,
      { repo: REPO, environment: "production", repositoryId: 34 },
      OWNER.userId,
      NOW.toISOString(),
    );
  }

  const ids = (items: Array<{ id: string }>) =>
    items.map((item) => item.id).sort();

  it("returns only the requested stages and ignores earlierStages when they are given", () => {
    const seed = setup();
    const backlog = addTask(seed, { status: "backlog" });
    addTask(seed, { status: "todo" });
    const progress = addTask(seed);
    const review = addTask(seed, { status: "in_review" });

    expect(
      ids(ledger(seed, { stages: ["backlog", "in_review"] }).items),
    ).toEqual(ids([backlog, review]));
    expect(
      ids(ledger(seed, { stages: ["in_progress"], earlierStages: true }).items),
    ).toEqual([progress.id]);
    expect(
      ids(ledger(seed, { view: "backlog", stages: ["in_progress"] }).items),
    ).toEqual([progress.id]);
    expect(ledger(seed, { stages: [] }).items).toEqual([]);
  });

  it("keeps the Needs my review rule inside the requested stages", () => {
    const seed = setup();
    const waiting = addTask(seed);
    const parked = addTask(seed, { status: "backlog" });
    addTask(seed);

    for (const task of [waiting, parked])
      addPullRequest(seed, task, {
        reviews: [{ kind: "user", login: "priya-s", requestedAt: null }],
      });

    expect(ids(ledger(seed, { view: "needs_review" }).items)).toEqual(
      ids([waiting, parked]),
    );
    expect(
      ids(
        ledger(seed, { view: "needs_review", stages: ["backlog", "todo"] })
          .items,
      ),
    ).toEqual([parked.id]);
  });

  it("widens the Merged and Live window to 30 days or drops it, for manual and derived stages", () => {
    const seed = setup();
    withDeploySource(seed);
    const recentMerge = mergedTask(seed, 3);
    const monthMerge = mergedTask(seed, 20);
    const monthLive = mergedTask(seed, 25, true);
    const oldLive = mergedTask(seed, 90, true);
    const oldDone = addTask(seed, { status: "done" });
    seed.db
      .prepare("UPDATE tasks SET status_changed_at = ? WHERE id = ?")
      .run(daysAgo(60), oldDone.id);
    const active = addTask(seed);

    expect(ids(ledger(seed).items)).toEqual(ids([recentMerge, active]));
    expect(ids(ledger(seed, { windowDays: 7 }).items)).toEqual(
      ids([recentMerge, active]),
    );
    expect(ids(ledger(seed, { windowDays: 30 }).items)).toEqual(
      ids([recentMerge, monthMerge, monthLive, active]),
    );
    expect(ids(ledger(seed, { windowDays: null }).items)).toEqual(
      ids([recentMerge, monthMerge, monthLive, oldLive, oldDone, active]),
    );
    expect(
      ledger(seed, { windowDays: null, stages: ["live"] }).items.map(
        (item) => item.stage,
      ),
    ).toEqual(["live", "live"]);
  });

  it("keeps the 500-item cap and truncation notice without a window", () => {
    const seed = setup();

    for (let index = 0; index < 501; index++) addTask(seed, { status: "done" });

    const result = ledger(seed, { windowDays: null, view: "everything" });
    expect(result.truncated).toBe(true);
    expect(result.items).toHaveLength(500);
  });

  it("shows every stage on All items and counts it without the window", () => {
    const seed = setup();
    withDeploySource(seed);
    const backlog = addTask(seed, { status: "backlog" });
    const todo = addTask(seed, { status: "todo", ownerUserId: SAM.userId });
    const progress = addTask(seed);
    const recentMerge = mergedTask(seed, 3);
    const oldLive = mergedTask(seed, 90, true);

    expect(ids(ledger(seed, { view: "everything" }).items)).toEqual(
      ids([backlog, todo, progress, recentMerge]),
    );
    expect(
      ids(ledger(seed, { view: "everything", windowDays: null }).items),
    ).toEqual(ids([backlog, todo, progress, recentMerge, oldLive]));
    expect(
      ids(
        ledger(seed, { view: "everything", who: "me", windowDays: null }).items,
      ),
    ).toEqual(ids([backlog, progress, recentMerge, oldLive]));
    expect(summary(seed).counts.everything).toBe(5);
    expect(summary(seed, "me").counts.everything).toBe(4);
    expect(summary(seed, "everyone", "proj_two").counts.everything).toBe(0);
  });

  it("keeps milestone progress counting every item whatever the list window", () => {
    const seed = setup();

    const beta = seed.store.tasks.createMilestone({
      projectId: seed.project.id,
      name: "Beta",
    });

    const old = mergedTask(seed, 90);
    seed.store.tasks.updateTask(old.id, { milestoneId: beta.id });
    addTask(seed, { milestoneId: beta.id });

    expect(
      ledger(seed, { milestoneId: beta.id, windowDays: 7 }).items,
    ).toHaveLength(1);
    expect(
      summary(seed).projects.find(
        (project) => project.projectId === seed.project.id,
      )?.milestones,
    ).toEqual([expect.objectContaining({ id: beta.id, total: 2, done: 1 })]);
  });
});

describe("Work ledger milestones", () => {
  function addMilestone(
    seed: Seed,
    name: string,
    options: { projectId?: string; targetDate?: string | null } = {},
  ) {
    return seed.store.tasks.createMilestone({
      projectId: options.projectId ?? seed.project.id,
      name,
      targetDate: options.targetDate ?? null,
    });
  }

  it("carries the milestone on every Work item, in the ledger and in detail", () => {
    const seed = setup();
    const beta = addMilestone(seed, "Beta");
    const inBeta = addTask(seed, { milestoneId: beta.id });
    const plain = addTask(seed);
    const byId = new Map(ledger(seed).items.map((item) => [item.id, item]));

    expect(byId.get(inBeta.id)?.milestone).toEqual({
      id: beta.id,
      name: "Beta",
    });
    expect(byId.get(plain.id)?.milestone).toBeNull();
    expect(detail(seed, inBeta.key)?.milestone).toEqual({
      id: beta.id,
      name: "Beta",
    });
    expect(detail(seed, plain.key)?.milestone).toBeNull();
  });

  it("scopes the item list to one milestone and keeps the 500-item cap inside that scope", () => {
    const seed = setup();
    const beta = addMilestone(seed, "Beta");
    const launch = addMilestone(seed, "Launch");
    const inBeta = addTask(seed, { milestoneId: beta.id });
    addTask(seed, { milestoneId: launch.id });
    addTask(seed);

    expect(
      ledger(seed, { milestoneId: beta.id }).items.map((item) => item.id),
    ).toEqual([inBeta.id]);
    expect(ledger(seed, { milestoneId: null }).items).toHaveLength(3);
    expect(ledger(seed).items).toHaveLength(3);
    expect(ledger(seed, { milestoneId: "missing" }).items).toEqual([]);

    for (let index = 0; index < 500; index++)
      addTask(seed, { milestoneId: launch.id });

    const scoped = ledger(seed, { milestoneId: launch.id });
    expect(scoped.truncated).toBe(true);
    expect(scoped.items).toHaveLength(500);
    expect(ledger(seed, { milestoneId: beta.id })).toMatchObject({
      truncated: false,
      total: 1,
    });
  });

  it("counts a milestone's Merged and Live items as done with the stage rules, outside the list window", () => {
    const seed = setup();
    seed.store.work.setDeploySource(
      seed.project.id,
      { repo: REPO, environment: "production", repositoryId: 34 },
      OWNER.userId,
      NOW.toISOString(),
    );

    const later = addMilestone(seed, "Later", { targetDate: "2027-03-01" });
    const beta = addMilestone(seed, "Beta", { targetDate: "2026-12-31" });
    const empty = addMilestone(seed, "Empty");

    const age = (task: Task, days: number) =>
      seed.db
        .prepare("UPDATE tasks SET status_changed_at = ? WHERE id = ?")
        .run(daysAgo(days), task.id);

    const inMilestone = (overrides: Partial<CreateTaskInput> = {}) =>
      addTask(seed, { milestoneId: beta.id, ...overrides });

    inMilestone({ status: "backlog" });
    inMilestone({ status: "in_progress" });
    inMilestone({ status: "in_review" });
    inMilestone({ status: "canceled" });
    age(inMilestone({ status: "done", statusSource: "manual" }), 10);

    const mergedByEvidence = inMilestone({
      status: "todo",
      statusSource: "derived",
    });

    addPullRequest(seed, mergedByEvidence, {
      snapshot: {
        state: "merged",
        mergeCommitSha: "sha",
        mergedAt: daysAgo(30),
      },
    });

    const liveLongAgo = inMilestone({
      status: "done",
      statusSource: "derived",
    });

    const livePr = addPullRequest(seed, liveLongAgo, {
      at: daysAgo(40),
      snapshot: {
        state: "merged",
        mergeCommitSha: "live-sha",
        mergedAt: daysAgo(40),
      },
    });

    addDeployment(seed, livePr, daysAgo(35));
    age(liveLongAgo, 35);

    const unapproved = inMilestone({ status: "todo", statusSource: "derived" });
    addPullRequest(seed, unapproved, {
      repo: "example/private",
      approved: false,
      snapshot: { state: "merged", mergedAt: daysAgo(1) },
    });

    inMilestone({ status: "done", statusSource: "manual" });
    addTask(seed, { milestoneId: later.id, status: "in_progress" });

    expect(
      ledger(seed, { milestoneId: beta.id })
        .items.map((item) => item.stage)
        .sort(),
    ).toEqual(["done", "in_progress", "in_review"]);

    const milestones = (appProjectId: string | null = null) =>
      summary(seed, "everyone", appProjectId).projects.find(
        (project) => project.projectId === seed.project.id,
      )?.milestones;

    expect(milestones()).toEqual([
      {
        id: later.id,
        name: "Later",
        targetDate: "2027-03-01",
        total: 1,
        done: 0,
      },
      {
        id: beta.id,
        name: "Beta",
        targetDate: "2026-12-31",
        total: 8,
        done: 4,
      },
      { id: empty.id, name: "Empty", targetDate: null, total: 0, done: 0 },
    ]);
    expect(milestones("proj_one")).toHaveLength(3);
    expect(milestones("proj_two")).toBeUndefined();
    expect(
      summary(seed, "me").projects.find(
        (project) => project.projectId === seed.project.id,
      )?.milestones,
    ).toEqual(milestones());
    expect(
      summary(seed).projects.find(
        (project) => project.projectId === seed.otherProject.id,
      )?.milestones,
    ).toEqual([]);
  });

  it("reads milestone progress in the same bounded number of statements as the rest of the summary", () => {
    const seed = setup();
    const beta = addMilestone(seed, "Beta");

    const populateMilestone = (count: number) => {
      for (let index = 0; index < count; index++) {
        const task = addTask(seed, {
          milestoneId: beta.id,
          statusSource: "derived",
        });

        addThread(seed, task);
        addPullRequest(seed, task, {
          at: daysAgo(30),
          snapshot: {
            state: "merged",
            mergeCommitSha: `m-${index}`,
            mergedAt: daysAgo(30),
          },
        });
      }
    };

    populateMilestone(3);
    const small = measured(seed, () => summary(seed));
    populateMilestone(117);
    const large = measured(seed, () => summary(seed));

    expect(
      large.result.projects.find(
        (project) => project.projectId === seed.project.id,
      )?.milestones,
    ).toEqual([
      expect.objectContaining({ id: beta.id, total: 120, done: 120 }),
    ]);
    expect(large.statements).toBe(small.statements);
    expect(large.statements).toBeLessThanOrEqual(6);
  });
});

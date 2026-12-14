import type { ExperimentalPluginRpcHandlerContext as Context } from "@omnyo/plugin-sdk";
import { randomBytes } from "node:crypto";
import { GitHubAppAccess } from "../github-app.js";
import { readPrivateReview } from "../review-source.js";
import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import {
  createReviewFollowUp,
  followMigration,
  type FollowCommand,
  type FollowObservation,
  type FollowOwner,
} from "../review-follow-up.js";

const start = Date.UTC(2026, 11, 1);

const pull = { repo: "example/web", number: 84 };

const head = "a".repeat(40);

const session = {
  ownerKey: "workspace",
  sessionId: "session",
  ownerInteractive: true,
  ownerAdminInteractive: false,
  expiresAt: start + 10 * 86400000,
} as const;

const context: Context = {
  experimental_caller: { kind: "client" },
  callerSurface: "app",
  experimental_signal: new AbortController().signal,
  experimental_callerUser: { userId: "owner", role: "owner" },
  experimental_humanActionContext: session,
};

function comment(id: string, author = "author") {
  return {
    id,
    author,
    at: start,
    revision: "v1",
    superseded: false,
    summary: "Explain the check",
    url: "https://github.com/example/web/pull/84#discussion_r42",
  };
}

let db: Database.Database;

afterEach(() => db.close());

function setup() {
  let now = start;
  db = new Database(":memory:");
  db.exec(followMigration);

  const snapshot: FollowObservation = {
    ...pull,
    head,
    repositoryId: 1,
    watchEpoch: 1,
    prNodeId: "pr84",
    watchId: "watch",
    principalId: "owner",
    workspaceId: "workspace",
    project: "Web",
    assignmentId: "assignment",
    generation: 1,
    issuerRevision: 1,
    observedAt: start,
    freshUntil: start + 5 * 86400000,
    complete: true,
    state: "open",
    review: "Changes requested",
    merge: null,
    work: null,
    deployment: null,
    history: [],
    workers: [
      { id: "one", label: "One" },
      { id: "two", label: "Two" },
    ],
    obligations: [],
    canTakeOver: false,
    canClose: false,
    limits: { comment: 20, cycles: 7, hold: null },
    selfLogins: ["REVIEWER"],
    failures: [],
    threads: [
      {
        id: "r1",
        resolved: false,
        comments: [
          comment("c1"),
          comment("c1"),
          comment("c2"),
          comment("c3", "reviewer"),
          { ...comment("c4"), superseded: true },
        ],
      },
    ],
  };

  const submit = vi.fn<FollowOwner["submit"]>(async (intent) => ({
    state: "admitted",
    id: intent.operationId,
  }));

  const receipt = vi.fn<FollowOwner["receipt"]>(async (id) => ({ state: "admitted", id }));
  const current = vi.fn(() => [snapshot]);
  const refreshChecks = vi.fn<FollowOwner["refreshChecks"]>(async () => {});

  const open = () =>
    createReviewFollowUp(db, { current, submit, receipt, refreshChecks }, () => now);

  let service = open();

  const run = async (command: FollowCommand = { kind: "status" }, ctx = context) =>
    (await service({ ...pull, command }, ctx)).rows[0]!;

  return {
    run,
    snapshot,
    submit,
    refreshChecks,
    receipt,
    current,
    advance: (ms: number) => {
      now += ms;
    },
    restart() {
      const bytes = db.serialize();
      db.close();
      db = new Database(bytes);
      service = open();
    },
  };
}

function explain(
  row: { watchId: string; version: string },
  batch: "ci" | "comment" | "conflict" = "comment",
): Extract<FollowCommand, { kind: "continue" }> {
  return { kind: "continue", workerId: "one", watchId: row.watchId, version: row.version, batch };
}

it("groups only outstanding revisions into one private explanation and never repeats an accepted delivery", async () => {
  const { run, submit, snapshot, restart } = setup();
  const first = await run();
  expect(first.events).toHaveLength(2);
  expect(first.remaining).toEqual({ comment: 10, cycles: 3 });
  await expect(run({ ...explain(first), workerId: "missing" })).rejects.toThrow();
  expect(submit).not.toHaveBeenCalled();
  const requests = await Promise.allSettled([run(explain(first)), run(explain(first))]);
  expect(requests.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit.mock.calls[0]?.[0]).toMatchObject({
    kind: "continue",
    workerId: "one",
    mode: "diagnose",
    head,
  });
  restart();
  expect(await run()).toMatchObject({ events: [], remaining: { comment: 9 } });
  snapshot.threads = [
    {
      id: "r1",
      resolved: false,
      comments: [{ ...comment("c1"), revision: "v2", at: start + 1 }, comment("c1")],
    },
  ];
  expect((await run()).events).toEqual([expect.objectContaining({ revision: "v2" })]);
  snapshot.threads[0]!.resolved = true;
  expect((await run()).events).toEqual([]);
  expect(submit).toHaveBeenCalledTimes(1);
});

it("recovers a lost reply by operation ID, preserving the original head and a single charge", async () => {
  const { run, submit, receipt, restart, snapshot } = setup();
  submit.mockRejectedValueOnce(new Error("lost"));
  const first = await run();
  await expect(run(explain(first))).rejects.toThrow("lost");
  restart();
  const held = await run();
  expect(held.held).toBe(submit.mock.calls[0]?.[0].operationId);
  expect(held.remaining.comment).toBe(10);
  expect(JSON.stringify(db.prepare("SELECT * FROM github_review_operations").all())).not.toContain(
    "Explain the check",
  );
  await expect(run(explain(held))).rejects.toThrow();

  const row = await run({
    kind: "reconcile",
    operationId: held.held!,
    watchId: held.watchId,
    version: held.version,
  });

  expect(receipt).toHaveBeenCalledTimes(1);
  expect(row.remaining.comment).toBe(9);
  snapshot.head = "b".repeat(40);
  await expect(run(explain(first))).rejects.toThrow();
  const next = await run();
  expect(next.canResume).toBe(true);
  await expect(run(explain(next))).rejects.toThrow();
  snapshot.complete = false;
  await expect(
    run({ kind: "resume", watchId: next.watchId, version: next.version }),
  ).rejects.toThrow();
  snapshot.complete = true;
  const resumed = await run({ kind: "resume", watchId: next.watchId, version: next.version });
  expect(resumed.remaining.comment).toBe(10);
  expect(resumed.hold).toBeNull();
  expect(submit).toHaveBeenCalledTimes(1);
});

it("does not charge a verified non-start, or extend activity on unchanged reads", async () => {
  const { run, submit, restart, advance, snapshot } = setup();
  submit.mockResolvedValueOnce({ state: "verified-nonstart", id: "never-started" });
  const before = await run();
  const retry = await run(explain(before));
  expect(retry.remaining.comment).toBe(10);
  expect(retry.delivery).toBe("verified-nonstart");
  await expect(run(explain(before))).rejects.toThrow();
  expect((await run(explain(retry))).remaining.comment).toBe(9);
  advance(2 * 86400000);
  snapshot.observedAt += 2 * 86400000;
  expect((await run()).hold).toBeNull();
  advance(86400000);
  restart();
  expect((await run()).hold).toMatch(/inactive/);
  snapshot.threads = [{ id: "new", resolved: false, comments: [comment("new")] }];
  expect((await run()).canResume).toBe(true);
});

it.each(["comment", "cycles"] as const)(
  "persists the %s limit and honors stricter upstream holds",
  async (meter) => {
    const { run, submit, snapshot, restart } = setup();
    snapshot.limits.hold = "Account limit";
    await expect(run(explain(await run()))).rejects.toThrow(/Account/);
    snapshot.limits.hold = null;
    const limit = meter === "comment" ? 10 : 3;

    for (let i = 0; i < limit + 1; i++) {
      const kind = meter === "comment" ? "comment" : i % 2 === 0 ? "ci" : "conflict";
      snapshot.threads = [{ id: "thread", resolved: false, comments: [comment(String(i))] }];

      if (kind !== "comment") snapshot.failures = [{ ...comment(String(i)), kind }];
      const action = explain(await run(), kind);

      if (i === limit) await expect(run(action)).rejects.toThrow(/limit/);
      else await run(action);
      restart();
    }

    expect(submit).toHaveBeenCalledTimes(limit);
    expect((await run()).remaining[meter]).toBe(0);
  },
);

it("preserves drafts after a merge, refuses unapproved closure and never treats disposition as worker admission", async () => {
  const { run, snapshot, submit } = setup();
  snapshot.state = "merged";
  snapshot.merge = { sha: head, at: new Date(start).toISOString() };
  snapshot.obligations = [
    { kind: "draft", id: "1", revision: "a", label: "Reply", threadId: null },
  ];
  const row = await run();
  expect(row.deployment).toBeNull();

  const command = {
    kind: "disposition",
    watchId: row.watchId,
    version: row.version,
    choice: "take-over",
  } as const;

  await expect(run(command)).rejects.toThrow();
  await expect(run({ ...command, choice: "close-after-settlement" })).rejects.toThrow();
  snapshot.canClose = true;
  const authorized = await run();

  const saved = await run({
    ...command,
    version: authorized.version,
    choice: "close-after-settlement",
  });

  expect(saved.obligations).toEqual(snapshot.obligations);
  expect(saved.decision).toBe("close-after-settlement");
  expect(saved.merge).toEqual(snapshot.merge);
  expect(saved.remaining).toEqual(row.remaining);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit.mock.calls[0]?.[0]).toMatchObject({
    kind: "disposition",
    obligations: snapshot.obligations,
  });
});

it("does not reveal a review or accept a decision from the same user in another workspace", async () => {
  const { run, submit, refreshChecks } = setup();
  const row = await run();

  const elsewhere = {
    ...context,
    experimental_humanActionContext: { ...session, ownerKey: "other" },
  };

  const missing = { ...session, ownerKey: "" };
  await expect(
    run({ kind: "status" }, { ...context, experimental_humanActionContext: missing }),
  ).rejects.toThrow();
  await expect(run({ kind: "status" }, elsewhere)).rejects.toThrow();
  await expect(run(explain(row), elsewhere)).rejects.toThrow();
  expect(refreshChecks).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

it("holds an approved review if the workspace changes during the refresh", async () => {
  const { run, snapshot, submit, refreshChecks } = setup();
  const row = await run();
  refreshChecks.mockImplementationOnce(async () => {
    snapshot.workspaceId = "other";
  });
  await expect(run(explain(row))).rejects.toThrow();
  expect(refreshChecks).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
});

it("checks session, assignment and source freshness at the decision boundary", async () => {
  const { run, snapshot, submit, current } = setup();
  await expect(
    run({ kind: "status" }, { ...context, experimental_humanActionContext: null }),
  ).rejects.toThrow();
  expect(current).not.toHaveBeenCalled();
  const row = await run();
  snapshot.generation++;
  await expect(run(explain(row))).rejects.toThrow();
  snapshot.complete = false;
  await expect(run(explain(await run()))).rejects.toThrow();
  snapshot.principalId = "other";
  await expect(run()).rejects.toThrow();
  expect(submit).not.toHaveBeenCalled();
});

it("binds read-only review evidence to the exact watch and holds incomplete thread pages", async () => {
  const { run, snapshot, submit } = setup();
  const updatedAt = new Date(start).toISOString();

  const remote = {
    id: "r1",
    isOutdated: false,
    isResolved: false,
    comments: {
      pageInfo: { hasNextPage: true },
      nodes: [
        {
          id: "c",
          author: { login: "other" },
          state: "SUBMITTED",
          updatedAt,
          url: comment("c").url,
          bodyText: "Question",
        },
      ],
    },
  };

  const pr = {
    id: snapshot.prNodeId,
    headRefOid: head,
    state: "OPEN",
    number: pull.number,
    isDraft: false,
    baseRefOid: "c".repeat(40),
    mergeable: "MERGEABLE",
    updatedAt,
    reviewDecision: null,
    mergeCommit: null,
    mergedAt: null,
    reviewThreads: {
      pageInfo: { hasNextPage: false },
      nodes: [remote, { ...remote, id: "r2", isOutdated: true }],
    },
  };

  const read = vi.fn(async (_args: string[]) =>
    JSON.stringify({
      data: { repository: { databaseId: 1, nameWithOwner: pull.repo, pullRequest: pr } },
    }),
  );

  const signal = context.experimental_signal;
  Object.assign(snapshot, await readPrivateReview(snapshot, read, signal));
  const row = await run();
  expect(row.events.map((e) => e.summary)).toEqual(["Question"]);
  expect(row.hold).toMatch(/Refresh/);
  expect(read.mock.calls[0]?.[0]).toEqual([
    "api",
    "graphql",
    "-f",
    expect.stringContaining("query PrivateReview"),
    "-f",
    "owner=example",
    "-f",
    "name=web",
  ]);
  await expect(run(explain(row))).rejects.toThrow();

  const issue = vi.fn(async () => ({
    appId: "42",
    appSlug: "checks",
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    token: randomBytes(24).toString("hex"),
  }));

  const app = new GitHubAppAccess(
    {
      status: async () => ({
        connected: true,
        repositories: [pull.repo],
        appSlug: "checks",
        personalFallbackAllowed: false,
      }),
      issue,
    },
    async (program, args) => {
      expect(program).toBe("gh");

      return { exitCode: 0, output: await read([...args]) };
    },
  );

  const forApp = (account: string) =>
    readPrivateReview(
      snapshot,
      (args, abort) => app.readGh(args, "private-review", abort, account),
      signal,
    );

  expect((await forApp("app:42")).threads).toEqual(snapshot.threads);
  expect(issue).toHaveBeenCalledWith({
    repository: pull.repo,
    operation: "pr-read",
    runId: "private-review",
  });
  await expect(forApp("app:43")).rejects.toThrow(/selected GitHub App/);
  expect(read).toHaveBeenCalledTimes(2);
  remote.isResolved = true;
  Object.assign(snapshot, await readPrivateReview(snapshot, read, signal));
  expect((await run()).events).toEqual([]);
  pr.mergeable = "CONFLICTING";
  const conflict = await readPrivateReview(snapshot, read, signal);
  expect(conflict.failures).toMatchObject([
    { kind: "conflict", revision: head + ":" + pr.baseRefOid },
  ]);
  pr.updatedAt = new Date(start + 1000).toISOString();
  expect((await readPrivateReview(snapshot, read, signal)).failures[0]?.revision).toBe(
    conflict.failures[0]?.revision,
  );
  pr.headRefOid = "b".repeat(40);
  await expect(readPrivateReview(snapshot, read, signal)).rejects.toThrow(/changed/);
  expect(submit).not.toHaveBeenCalled();
});

it("keeps the dated merge and draft visible across a deployment source withdrawal", async () => {
  const { run, snapshot, restart } = setup();
  const mergedAt = new Date(start - 2000).toISOString();
  snapshot.state = "merged";
  snapshot.merge = { sha: head, at: mergedAt };
  snapshot.obligations = [
    { kind: "draft", id: "draft", revision: "1", label: "Reply", threadId: null },
  ];

  const proof = {
    environment: "production",
    deploymentId: 12,
    mergeSha: head,
    deploySha: head,
    mergedAt,
    deployedAt: new Date(start - 1000).toISOString(),
    ancestry: "exact",
  } as const;

  snapshot.deployment = { ...proof, mergeSha: "b".repeat(40), ancestry: "descendant" };
  expect((await run()).deployment).toBeNull();
  snapshot.deployment = proof;
  expect((await run()).deployment).toEqual(proof);
  snapshot.deployment = null;
  snapshot.history = [proof];
  restart();
  expect(await run()).toMatchObject({
    deployment: null,
    history: [proof],
    merge: snapshot.merge,
    obligations: snapshot.obligations,
  });
  expect(db.prepare("SELECT merge_sha,merged_at FROM github_review_heads").get()).toEqual({
    merge_sha: head,
    merged_at: mergedAt,
  });
});

it("requires a fresh decision when the watch saw an intervening push to another head", async () => {
  const { run, snapshot, restart, submit } = setup();
  const first = await run();
  restart();
  snapshot.watchEpoch += 2;
  await expect(run(explain(first))).rejects.toThrow();
  const changed = await run();
  expect(changed.hold).toMatch(/head changed/);
  expect(changed.canResume).toBe(true);
  expect(submit).not.toHaveBeenCalled();
});

it("rejects a decision approved before a grant was replaced with the same revision", async () => {
  const { run, snapshot, submit } = setup();
  snapshot.grantId = "review-a";
  const { version, watchId } = await run();
  snapshot.grantId = "review-b";
  await expect(run({ kind: "disposition", watchId, version, choice: "keep" })).rejects.toThrow(
    /current evidence/,
  );
  expect(submit).not.toHaveBeenCalled();
});

it("rechecks the version after a scoped refresh before recording any operation", async () => {
  const { run, submit, refreshChecks, snapshot, advance } = setup();
  const ci = { ...comment("check"), kind: "ci" as const };
  snapshot.failures = [ci];
  const first = await run();
  await expect(run({ ...explain(first, "ci"), version: "wrong" })).rejects.toThrow();
  expect(refreshChecks).not.toHaveBeenCalled();
  refreshChecks.mockImplementationOnce(async () => {
    snapshot.failures = [{ ...ci, revision: "rerun" }];
  });
  await expect(run(explain(first, "ci"))).rejects.toThrow(/current evidence/);
  expect(submit).not.toHaveBeenCalled();
  expect(db.prepare("SELECT count(*) FROM github_review_operations").pluck().get()).toBe(0);
  const next = await run();
  refreshChecks.mockImplementationOnce(async () => {
    advance(1000);
    snapshot.failures = [{ ...ci, revision: "rerun", at: start + 1000 }];
  });
  const result = await run(explain(next, "ci"));
  expect(result.remaining.cycles).toBe(2);
  expect(submit).toHaveBeenCalledTimes(1);
});

it("applies an account hold acquired while rechecking without spending a cycle", async () => {
  const { run, submit, refreshChecks, snapshot } = setup();
  const first = await run();
  refreshChecks.mockImplementationOnce(async () => {
    snapshot.limits.hold = "Account limit";
  });
  await expect(run(explain(first))).rejects.toThrow(/current evidence/);
  expect(submit).not.toHaveBeenCalled();
  expect((await run()).remaining.comment).toBe(10);
});

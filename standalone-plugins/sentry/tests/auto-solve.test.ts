import { createOwnerHost } from "./owner-host";
import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import { z } from "zod";
import { rpcContract } from "../contract";
import { createSentryPlugin } from "../server";
import { hasRunMarker } from "../src/publication-identity";
import { formatSentryIssueTitle, SentryAutoSolve } from "../src/auto-solve";
import { SentryRunner } from "../src/runner";
import { incident, projects, route, sentryIssue } from "./fixtures";

const hosts: FakePluginHost[] = [];

afterEach(async () => {
  vi.useRealTimers();

  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

const baseRoute = {
  ...route(),
  enabled: true,
  delivery: "pr" as const,
  githubRepository: "acme/app",
};

function makeInvocation(
  operation: "check-issues" | "create-pr" | "merge-pr" | "triage-sentry" | "cleanup",
  context: Record<string, string | number | boolean> = {},
  attemptId = `try_${operation}`,
) {
  return {
    instanceId: "ins_1",
    entryId: "ent_1",
    invocationId: `inv_${operation}`,
    attemptId,
    generation: 1,
    specHash: "a".repeat(64),
    projectId: baseRoute.projectId,
    environmentId: "env_1",
    stateId: operation,
    operation,
    context: {
      deliveryMode: "draft-pr",
      targetBranch: "",
      mergeMethod: "squash",
      requireReproduction: true,
      requireReview: true,
      sentryTriage: "resolve-next-release",
      severityFilter: "error",
      onFailure: "skip-and-continue",
      dailyLimit: 5,
      routeId: "",
      ...context,
    },
    deadlineAt: Date.now() + 60_000,
  };
}

async function dedupFixture(worktreeFailure = false) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  let current = incident();
  let observed = [current];
  const hostCalls: string[] = [];

  let cleanupFailures = 0;
  const subscriptions = new Set<Parameters<FakePluginHost["api"]["sdk"]["subscribe"]>[0]>();
  const onCleanup = vi.fn<() => void>();

  const host = createOwnerHost({
    pluginId: "sentry",
    sdk: {
      providers: { models: () => ({ models: [] }) },
      projects,
      subscribe: (subscription) => {
        subscriptions.add(subscription);

        return () => subscriptions.delete(subscription);
      },
      environments: { list: () => [{ id: "env_other", path: "/tmp/other" }] },
      threads: { list: () => [] },
    },
    experimental_callHostRpc: (request) => {
      hostCalls.push(request.method);

      if (request.method === "inspectRepository")
        return {
          repositoryPath: baseRoute.repositoryPath,
          commonDirectory: "/projects/umbrella/.git",
          baseSha: "a".repeat(40),
          branch: "main",
          remoteUrl: "acme/app",
          dirtyPaths: [],
        };

      if (request.method === "worktreePath") return { path: "/tmp/fixture-auto-solve" };

      if (request.method === "createWorktree") {
        if (worktreeFailure) throw new Error("Worktree creation result is uncertain");
        const input = z.object({ branch: z.string() }).parse(request.input);

        return { path: "/tmp/fixture-auto-solve", branch: input.branch, baseSha: "a".repeat(40) };
      }

      if (request.method === "autoSolvePublish") {
        const input = z.object({ branch: z.string() }).parse(request.input);

        return {
          url: "https://github.com/acme/app/pull/12",
          number: 12,
          head: "b".repeat(40),
          branch: input.branch,
          baseBranch: "main",
          draft: true,
        };
      }

      if (request.method === "autoSolveCleanupWorktree") {
        onCleanup();
        request.signal?.throwIfAborted();

        if (cleanupFailures-- > 0) throw new Error("Host timed out after starting cleanup");

        return { removed: true, preservedSha: "b".repeat(40) };
      }

      throw new Error(`Unexpected host call: ${request.method}`);
    },
  });

  hosts.push(host);

  const transport: typeof fetch = async (input) =>
    Response.json(
      new URL(String(input)).pathname.endsWith("/issues/")
        ? observed.map((item) => ({
            ...sentryIssue(item.id),
            lastSeen: item.lastSeen,
            substatus: item.substatus,
            status: item.status,
          }))
        : {},
    );

  const connection = async () => ({
    apiOrigin: "https://sentry.example.test",
    apiToken: "fixture",
  });

  const runner = new SentryRunner(host.api, connection, transport);
  const saved = runner.store.saveRoute(baseRoute);
  const auto = new SentryAutoSolve(host.api, runner, connection, transport);
  let sequence = 0;

  const check = (instanceId = "ins_1") =>
    auto.start({
      ...makeInvocation("check-issues", { discoveryIntervalMs: 900_000 }, `check_${++sequence}`),
      instanceId,
    });

  const observe = (patch: Partial<typeof current>) => {
    current = { ...current, ...patch };
    observed = [current];
    runner.store.acceptPage(saved, [current], null, new Date().toISOString());
  };

  const observeAll = (items: typeof observed) => {
    observed = items;
    runner.store.acceptPage(saved, items, null, new Date().toISOString());
  };

  return {
    auto,
    check,
    observe,
    observeAll,
    runner,
    hostCalls,
    subscriptions,
    onCleanup,
    failNextCleanup: () => {
      cleanupFailures = 1;
    },
    restart: () => new SentryAutoSolve(host.api, runner, connection, transport),
  };
}

describe("automatic issue lifecycle ownership", () => {
  it.each([
    ["routine activity", "cleaned"],
    ["known workspace", "cleaned"],
    ["new workspace", "failed"],
    ["branch acquired", "failed"],
    ["unknown binding", "failed"],
    ["environment moved", "failed"],
  ] as const)("checks workspace leases during cleanup on %s", async (change, outcome) => {
    const f = await dedupFixture();
    const first = await f.check();

    const { runId, branch } = z
      .object({ runId: z.string(), branch: z.string() })
      .parse(first.result?.payload);

    f.onCleanup.mockImplementation(() => {
      for (const subscription of f.subscriptions) {
        if (subscription.event === "environment:changed") {
          subscription.callback({
            type: "changed",
            entity: "environment",
            id: "env_other",
            changes:
              change === "environment moved"
                ? ["metadata-changed"]
                : ["work-status-changed", "thread-storage-changed"],
          });
        }

        if (subscription.event === "thread:changed") {
          type Entry = NonNullable<
            NonNullable<Parameters<typeof subscription.callback>[0]["metadata"]>["listEntry"]
          >;

          // SAFETY: this test emits only the workspace fields the lease guard reads.
          const listEntry = {
            id: "other",
            environmentHostId: baseRoute.hostId,
            environmentPath:
              change === "new workspace" ? "/tmp/fixture-auto-solve/subdir" : "/tmp/other",
            environmentBranchName: change === "branch acquired" ? branch : "main",
          } as Entry;

          subscription.callback({
            type: "changed",
            entity: "thread",
            id: "other",
            changes:
              change === "routine activity"
                ? ["events-appended", "work-changed", "title-changed"]
                : ["environment-changed"],
            metadata:
              change === "unknown binding" || change === "routine activity"
                ? undefined
                : { listEntry },
          });
        }
      }
    });
    const result = await f.auto.start(makeInvocation("cleanup", { runId, lastOutcome: "fixed" }));
    expect(f.onCleanup).toHaveBeenCalledOnce();
    expect(f.subscriptions.size).toBe(0);

    if (outcome === "failed")
      expect(result.result).toMatchObject({
        type: "failed",
        payload: { reason: expect.stringContaining("Workspace leases changed") },
      });
    else expect(result.result).toMatchObject({ outcome: "cleaned" });
  });

  it("persists an uncertain cleanup independently of the solve result and retries after reload", async () => {
    const f = await dedupFixture();
    const first = await f.check();
    const { runId } = z.object({ runId: z.string() }).parse(first.result?.payload);
    const cleanup = makeInvocation("cleanup", { runId, lastOutcome: "fixed" });

    const row = () =>
      z
        .object({ state: z.string(), payload: z.string() })
        .parse(
          f.runner.store.database
            .prepare("SELECT state,payload FROM auto_solve_attempts WHERE id=?")
            .get(runId),
        );

    f.failNextCleanup();
    expect((await f.auto.start(cleanup)).result).toMatchObject({
      type: "failed",
      payload: { reason: expect.stringContaining("Host timed out after starting cleanup") },
    });
    expect(row().state).toBe("completed");
    expect(JSON.parse(row().payload)).toMatchObject({ teardown: { status: "pending" } });

    const restarted = f.restart();
    await restarted.reconcileCleanup();
    await restarted.reconcileCleanup();

    expect(JSON.parse(row().payload)).toMatchObject({
      teardown: {
        status: "removed",
        preservedSha: "b".repeat(40),
      },
    });
    expect(f.hostCalls.filter((method) => method === "autoSolveCleanupWorktree")).toHaveLength(2);
  });

  it.each(["fixed", "pr-created", "not-actionable"])(
    "deduplicates unchanged %s work across instances and reopens regressions once",
    async (lastOutcome) => {
      const f = await dedupFixture();
      const first = await f.check();
      const { runId } = z.object({ runId: z.string() }).parse(first.result?.payload);
      await f.auto.start(makeInvocation("cleanup", { runId, lastOutcome }));
      expect((await f.check("ins_other")).result).toMatchObject({ outcome: "no-issues" });
      f.observe({ substatus: "regressed" });
      expect((await f.check()).result).toMatchObject({ outcome: "issue-found" });
      expect((await f.check()).result).toMatchObject({ outcome: "no-issues" });
    },
  );

  it.each(["not-actionable", "cannot-fix", "not-reproducible"])(
    "ignores later occurrences after %s until a new regression",
    async (lastOutcome) => {
      const f = await dedupFixture();
      const first = await f.check();
      const { runId } = z.object({ runId: z.string() }).parse(first.result?.payload);
      await f.auto.start(makeInvocation("cleanup", { runId, lastOutcome }));

      vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
      f.observe({ lastSeen: "2026-12-02T11:59:59Z" });
      expect((await f.check("ins_other")).result).toMatchObject({ outcome: "no-issues" });
      expect(f.hostCalls.filter((method) => method === "createWorktree")).toHaveLength(1);

      f.observe({ substatus: "regressed" });
      const regression = await f.check();
      expect(regression.result).toMatchObject({ outcome: "issue-found" });
      const retry = z.object({ runId: z.string() }).parse(regression.result?.payload);
      await f.auto.start(makeInvocation("cleanup", { runId: retry.runId, lastOutcome }));
      vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
      f.observe({ lastSeen: "2026-12-03T11:59:59Z" });
      expect((await f.check()).result).toMatchObject({ outcome: "no-issues" });
    },
  );

  it("requires a fresh regression after a legacy skip with no saved revision", async () => {
    const f = await dedupFixture();
    const first = await f.check();
    const { runId } = z.object({ runId: z.string() }).parse(first.result?.payload);
    await f.auto.start(makeInvocation("cleanup", { runId, lastOutcome: "not-actionable" }));
    f.runner.store.database
      .prepare(
        "UPDATE auto_solve_attempts SET payload=json_remove(payload, '$.issueRevision') WHERE id=?",
      )
      .run(runId);
    f.observe({ substatus: "regressed" });
    expect((await f.check()).result).toMatchObject({ outcome: "no-issues" });
    vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
    f.observe({ lastSeen: "2026-12-02T11:59:59Z" });
    expect((await f.check()).result).toMatchObject({ outcome: "issue-found" });
  });

  it("reopens a later occurrence after the prior fix even when regressed substatus is unchanged", async () => {
    const f = await dedupFixture();
    f.observe({ substatus: "regressed" });
    const first = await f.check();
    const { runId } = z.object({ runId: z.string() }).parse(first.result?.payload);
    await f.auto.start(makeInvocation("cleanup", { runId, lastOutcome: "fixed" }));
    f.observe({ lastSeen: "2026-12-01T11:59:59Z" });
    expect((await f.check()).result).toMatchObject({ outcome: "no-issues" });
    vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
    f.observe({ lastSeen: "2026-12-02T11:59:59Z" });
    expect((await f.check()).result).toMatchObject({ outcome: "issue-found" });
  });

  it("reserves one owner before asynchronous worktree preparation across concurrent instances", async () => {
    const f = await dedupFixture();
    const results = await Promise.all([f.check(), f.check("ins_other")]);
    expect(results.map((result) => result.result?.outcome).sort()).toEqual([
      "issue-found",
      "no-issues",
    ]);
    expect(f.hostCalls.filter((method) => method === "createWorktree")).toHaveLength(1);
  });

  it("coalesces native queued work and Auto-Solve without another worktree", async () => {
    const f = await dedupFixture();
    const run = f.runner.store.enqueue(incident(), baseRoute);
    expect((await f.check()).result).toMatchObject({ outcome: "no-issues" });
    expect(f.runner.store.listRuns().map((item) => item.id)).toEqual([run.id]);
  });

  it.each(["local-ready", "pr-open"] as const)(
    "reopens native %s work only after a new regression or a post-fix occurrence",
    async (state) => {
      const f = await dedupFixture();
      const run = f.runner.store.enqueue(incident(), baseRoute);
      f.runner.store.updateRun(run.id, { state });
      expect((await f.check()).result).toMatchObject({ outcome: "no-issues" });
      f.observe({ lastSeen: "2026-12-01T11:59:59Z" });
      expect((await f.check()).result).toMatchObject({ outcome: "no-issues" });
      vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
      f.observe({ lastSeen: "2026-12-02T11:59:59Z" });
      expect((await f.check()).result).toMatchObject({ outcome: "issue-found" });
    },
  );

  it("preserves the durable owner when worktree creation has an uncertain result", async () => {
    const f = await dedupFixture(true);
    expect((await f.check()).result).toMatchObject({ type: "failed" });
    expect((await f.check("ins_other")).result).toMatchObject({ outcome: "no-issues" });
    expect(f.hostCalls.filter((method) => method === "createWorktree")).toHaveLength(1);

    const row = z
      .object({ state: z.string(), payload: z.string() })
      .parse(
        f.runner.store.database.prepare("SELECT state,payload FROM auto_solve_attempts").get(),
      );

    expect(row.state).toBe("active");
    expect(JSON.parse(row.payload)).toMatchObject({ worktreePath: "/tmp/fixture-auto-solve" });
  });

  it("ignores an older regression delivery and resolved snapshots", async () => {
    const f = await dedupFixture();
    const first = await f.check();
    const { runId } = z.object({ runId: z.string() }).parse(first.result?.payload);
    await f.auto.start(makeInvocation("cleanup", { runId, lastOutcome: "fixed" }));
    f.observe({ substatus: "regressed", lastSeen: "2026-10-18T10:00:59Z" });
    expect((await f.check()).result).toMatchObject({ outcome: "no-issues" });
    f.observe({ substatus: "regressed", status: "resolved" });
    expect((await f.check()).result).toMatchObject({ outcome: "no-issues" });
  });

  it("lets native discovery own a regression after Auto-Solve completed", async () => {
    const f = await dedupFixture();
    const first = await f.check();
    const { runId } = z.object({ runId: z.string() }).parse(first.result?.payload);
    await f.auto.start(makeInvocation("cleanup", { runId, lastOutcome: "fixed" }));
    f.runner.store.savePolicy({ projectId: baseRoute.projectId, autoSolve: true, dailyLimit: 5 });
    f.observe({ substatus: "regressed" });
    expect(f.runner.store.listRuns()).toHaveLength(1);
    expect((await f.check()).result).toMatchObject({ outcome: "no-issues" });
  });

  it("keeps native polling from creating work while Auto-Solve owns a regression", async () => {
    const f = await dedupFixture();
    expect((await f.check()).result).toMatchObject({ outcome: "issue-found" });
    f.runner.store.savePolicy({ projectId: baseRoute.projectId, autoSolve: true, dailyLimit: 5 });
    f.observe({ substatus: "regressed" });
    expect(f.runner.store.listRuns()).toHaveLength(0);
  });

  it("uses the known PR boundary when a new occurrence precedes cleanup", async () => {
    const f = await dedupFixture();
    const first = await f.check();
    const { runId } = z.object({ runId: z.string() }).parse(first.result?.payload);
    f.runner.store.database
      .prepare(
        "UPDATE auto_solve_attempts SET payload=json_set(payload, '$.fixAvailableAt', ?) WHERE id=?",
      )
      .run(new Date().toISOString(), runId);
    vi.setSystemTime(new Date("2026-12-01T12:10:00Z"));
    await f.auto.start(makeInvocation("cleanup", { runId, lastOutcome: "pr-created" }));
    f.observe({ lastSeen: "2026-12-01T12:05:00Z" });
    expect((await f.check()).result).toMatchObject({ outcome: "issue-found" });
  });

  it.each(["instanceId", "projectId"] as const)(
    "rejects cleanup by a different %s",
    async (field) => {
      const f = await dedupFixture();
      const first = await f.check();
      const { runId } = z.object({ runId: z.string() }).parse(first.result?.payload);

      const cleanup = {
        ...makeInvocation("cleanup", { runId, lastOutcome: "fixed" }),
        [field]: "other",
      };

      expect((await f.auto.start(cleanup)).result).toMatchObject({ type: "failed" });
      expect((await f.check("ins_other")).result).toMatchObject({ outcome: "no-issues" });
      expect(
        f.runner.store.database
          .prepare("SELECT state FROM auto_solve_attempts WHERE id=?")
          .get(runId),
      ).toMatchObject({ state: "active" });
    },
  );

  it("finds eligible work after a full page of already completed incidents", async () => {
    const f = await dedupFixture();
    const now = new Date().toISOString();

    const duplicates = Array.from({ length: 200 }, (_, index) => ({
      ...incident(String(1000 + index)),
      lastSeen: "2026-12-01T11:59:00Z",
    }));

    const target = incident("9999");
    f.observeAll([...duplicates, target]);

    const insert = f.runner.store.database.prepare(
      "INSERT INTO auto_solve_attempts VALUES (?,?,?,?,?,?,?,?,?,?)",
    );

    for (const item of duplicates)
      insert.run(
        `old_${item.id}`,
        "previous-instance",
        baseRoute.projectId,
        baseRoute.id,
        item.key,
        now.slice(0, 10),
        "completed",
        JSON.stringify({ issueRevision: { substatus: item.substatus, lastSeen: item.lastSeen } }),
        now,
        now,
      );
    expect((await f.check()).result).toMatchObject({
      outcome: "issue-found",
      payload: { issueId: target.id },
    });
  });

  it("coalesces concurrent retries of the same publication step", async () => {
    const f = await dedupFixture();
    const first = await f.check();

    const found = z
      .object({
        runId: z.string(),
        activeRouteId: z.string(),
        worktreePath: z.string(),
        branch: z.string(),
        baseBranch: z.string(),
        baseSha: z.string(),
        shortId: z.string(),
        issueUrl: z.string(),
      })
      .parse(first.result?.payload);

    const invocation = makeInvocation("create-pr", {
      ...found,
      githubRepository: baseRoute.githubRepository,
      commitSha: "b".repeat(40),
      issueTitle: "Fixture failure",
      fixSummary: "Fix fixture failure",
    });

    const foreign = { ...invocation, instanceId: "ins_other" };

    const [left, right] = await Promise.all([
      f.auto.start(invocation),
      f.auto.start(invocation),
      expect(f.auto.start(foreign)).rejects.toThrow("different workflow step"),
    ]);

    expect(() => f.auto.inspect(foreign)).toThrow("different workflow step");
    expect(left.result).toMatchObject({ outcome: "pr-created" });
    expect(right).toEqual(left);
    expect(f.hostCalls.filter((method) => method === "autoSolvePublish")).toHaveLength(1);
  });
});

describe("Sentry Auto-Solve & Fresh Chat RPCs", () => {
  it("always spawns distinct fresh chats for chat.solveIssue and chat.solveProject without blocking on repo_claims", async () => {
    let threadSeq = 0;

    const host = createOwnerHost({
      pluginId: "sentry",
      settings: { apiOrigin: "https://de.sentry.io", apiToken: "tok_synthetic" },
      sdk: {
        environments: {
          list: () => [],
        },
        providers: {
          models: () => {
            throw new Error("No explicit solver model configured");
          },
        },
        threads: {
          spawn: () => ({ id: `thr_fresh_${++threadSeq}`, environmentId: null }),
        },
      },
    });

    hosts.push(host);
    host.harness.experimental_setThreadOwner("thr_home_9", "usr_owner_1");

    await createSentryPlugin(async (input) => {
      const url = new URL(String(input));

      if (url.pathname.endsWith("/events/latest/")) {
        return Response.json({
          title: "TypeError: Cannot read id",
          culprit: "src/app.ts in run",
          message: "Bearer secret_token_1234567890 failed",
          entries: [
            {
              type: "exception",
              data: {
                values: [
                  {
                    type: "TypeError",
                    value: "Cannot read id",
                    stacktrace: {
                      frames: [
                        { filename: "src/app.ts", function: "run", lineNo: 42, inApp: true },
                      ],
                    },
                  },
                ],
              },
            },
          ],
        });
      }

      if (url.pathname.endsWith("/issues/")) {
        return Response.json([
          { ...sentryIssue("101"), culprit: "src/a.ts", count: "25", userCount: 8 },
          { ...sentryIssue("102"), culprit: "src/b.ts", count: "99", userCount: 30 },
        ]);
      }

      return Response.json({
        ...sentryIssue("101"),
        culprit: "src/a.ts",
        count: "25",
        userCount: 8,
      });
    })(host.api);

    await host.harness.behavior.callRpc("routes.save", baseRoute);
    await host.harness.behavior.callRpc("routes.enable", { id: baseRoute.id, enabled: true });
    await host.harness.behavior.callRpc("sync", { dryRun: false });

    const first = await host.harness.behavior.callRpc("chat.solveIssue", {
      routeId: baseRoute.id,
      issueUrl: "https://acme.sentry.io/issues/101/",
      model: null,
    });

    const second = await host.harness.behavior.callRpc("chat.solveIssue", {
      routeId: baseRoute.id,
      issueUrl: "https://acme.sentry.io/issues/101/",
      model: null,
    });

    const projectChat = await host.harness.behavior.callRpc("chat.solveProject", {
      projectId: baseRoute.projectId,
      routeId: null,
      search: "",
      severity: "",
      model: null,
    });

    expect(first).toMatchObject({ threadId: "thr_fresh_1", kind: "issue", shortId: "CLIENT-101" });
    expect(second).toMatchObject({ threadId: "thr_fresh_2", kind: "issue", shortId: "CLIENT-101" });
    expect(projectChat).toMatchObject({
      threadId: "thr_fresh_3",
      kind: "project",
      issueCount: 2,
    });

    const spawns = host.harness.inspection.sdk.callsTo("threads.spawn");
    expect(spawns).toHaveLength(3);

    const firstPrompt = JSON.stringify(spawns[0]);
    expect(firstPrompt).not.toContain("secret_token_1234567890");
    expect(firstPrompt).toContain("src/app.ts:42");
    expect(firstPrompt).not.toContain("/home/example");
    expect(firstPrompt).not.toContain("rawFrameValue");

    const inboxByEvents = rpcContract["inbox.list"].output.parse(
      await host.harness.behavior.callRpc("inbox.list", {
        projectId: baseRoute.projectId,
        routeId: null,
        search: "src/b.ts",
        severity: "",
        sort: "events",
        offset: 0,
      }),
    );

    expect(inboxByEvents.incidents.map((item) => item.id)).toEqual(["102"]);
    expect(inboxByEvents.incidents[0]?.count).toBe(99);
    expect(inboxByEvents.incidents[0]?.userCount).toBe(30);
  });

  it("executes autoSolve check-issues -> create-pr -> merge-pr -> triage-sentry -> cleanup and enforces dailyLimit", async () => {
    const sentryRequests: Array<{ method: string; path: string; body: string | null }> = [];
    const hostCalls: Array<{ method: string; input: unknown }> = [];

    const host = createOwnerHost({
      pluginId: "sentry",
      settings: { apiOrigin: "https://de.sentry.io", apiToken: "tok_synthetic" },
      sdk: {
        subscribe: () => () => {},
        environments: { list: () => [] },
        threads: { list: () => [] },
      },
      experimental_callHostRpc: (request) => {
        hostCalls.push({ method: request.method, input: request.input });

        switch (request.method) {
          case "inspectRepository":
            return {
              repositoryPath: baseRoute.repositoryPath,
              commonDirectory: "/projects/umbrella/.git",
              baseSha: "a".repeat(40),
              branch: "main",
              remoteUrl: "acme/app",
              dirtyPaths: [],
            };
          case "worktreePath":
            return { path: "/tmp/wt-as-1" };
          case "createWorktree":
            return {
              path: "/tmp/wt-as-1",
              baseSha: "a".repeat(40),
              branch: "sentry/auto-client-102",
            };
          case "autoSolvePublish":
            return {
              url: "https://github.com/acme/app/pull/55",
              number: 55,
              head: "b".repeat(40),
              branch: "sentry/auto-client-102",
              baseBranch: "main",
              draft: false,
            };
          case "autoSolveMerge":
            return {
              status: "merged",
              head: "b".repeat(40),
              mergeCommit: "c".repeat(40),
              prUrl: "https://github.com/acme/app/pull/55",
              reason: null,
            };
          case "autoSolveCleanupWorktree":
            return { removed: true, preservedSha: "c".repeat(40) };
          default:
            throw new Error(`Unexpected host call: ${request.method}`);
        }
      },
    });

    hosts.push(host);

    let issueResolved = false;
    const postedComments: Array<{ type: string; data: { text: string } }> = [];

    await createSentryPlugin(async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      sentryRequests.push({
        method,
        path: url.pathname,
        body: init?.body ? String(init.body) : null,
      });

      if (url.pathname.endsWith("/issues/")) {
        return Response.json([
          { ...sentryIssue("101"), level: "error", lastSeen: "2026-10-18T11:00:00Z" },
          {
            ...sentryIssue("102"),
            level: "fatal",
            culprit: "src/crash.ts",
            lastSeen: "2026-10-18T10:00:00Z",
          },
        ]);
      }

      if (url.pathname.endsWith("/events/latest/")) {
        return Response.json({ title: "Fatal panic", culprit: "src/crash.ts" });
      }

      if (url.pathname.endsWith("/issues/102/")) {
        if (method === "PUT") issueResolved = true;

        return Response.json({
          ...sentryIssue("102"),
          level: "fatal",
          status: issueResolved ? "resolved" : "unresolved",
        });
      }

      if (url.pathname.endsWith("/activities/")) return Response.json({ activity: [] });

      if (url.pathname.endsWith("/comments/")) {
        if (method === "POST") {
          const parsedBody = z.object({ text: z.string() }).parse(JSON.parse(String(init?.body)));
          postedComments.push({ type: "note", data: { text: parsedBody.text } });

          return Response.json({ id: `note_${postedComments.length}` });
        }

        return Response.json(postedComments);
      }

      return Response.json([]);
    })(host.api);

    await host.harness.behavior.callRpc("routes.save", baseRoute);
    await host.harness.behavior.callRpc("routes.enable", { id: baseRoute.id, enabled: true });

    const checkRes = rpcContract["autoSolve.start"].output.parse(
      await host.harness.behavior.callRpc(
        "autoSolve.start",
        makeInvocation("check-issues", {
          deliveryMode: "pr-auto-merge",
          severityFilter: "fatal",
          dailyLimit: 1,
        }),
      ),
    );

    expect(checkRes.result).toMatchObject({
      type: "result",
      outcome: "issue-found",
      payload: {
        issueId: "102",
        shortId: "CLIENT-102",
        issueTitle: "src/crash.ts",
        worktreePath: "/tmp/wt-as-1",
      },
    });

    const foundPayload = z
      .object({ runId: z.string(), branch: z.string() })
      .parse(checkRes.result?.payload);

    const runId = foundPayload.runId;
    const branch = foundPayload.branch;

    expect(
      await host.harness.behavior.callRpc(
        "autoSolve.authorize",
        makeInvocation("create-pr", {
          deliveryMode: "pr-auto-merge",
          activeRouteId: baseRoute.id,
          githubRepository: "acme/app",
        }),
      ),
    ).toMatchObject({ allowed: true, scope: "create-pr:acme/app" });

    const prRes = rpcContract["autoSolve.start"].output.parse(
      await host.harness.behavior.callRpc(
        "autoSolve.start",
        makeInvocation("create-pr", {
          runId,
          activeRouteId: baseRoute.id,
          shortId: "CLIENT-102",
          issueTitle: "Fatal panic",
          issueUrl: "https://acme.sentry.io/issues/102/",
          worktreePath: "/tmp/wt-as-1",
          branch,
          baseBranch: "main",
          baseSha: "a".repeat(40),
          commitSha: "b".repeat(40),
          fixSummary: "Fixed panic",
          reproCommand: "pnpm test",
          rootCause: "Null deref",
          reviewSummary: "Approved",
          deliveryMode: "pr-auto-merge",
          githubRepository: "acme/app",
        }),
      ),
    );

    expect(prRes.result).toMatchObject({
      outcome: "pr-created",
      payload: { prNumber: 55, prUrl: "https://github.com/acme/app/pull/55" },
    });

    const mergeRes = rpcContract["autoSolve.start"].output.parse(
      await host.harness.behavior.callRpc(
        "autoSolve.start",
        makeInvocation("merge-pr", {
          deliveryMode: "pr-auto-merge",
          runId,
          activeRouteId: baseRoute.id,
          worktreePath: "/tmp/wt-as-1",
          branch,
          baseBranch: "main",
          githubRepository: "acme/app",
          prNumber: 55,
          headSha: "b".repeat(40),
          mergeMethod: "squash",
        }),
      ),
    );

    expect(mergeRes.result).toMatchObject({
      outcome: "merged",
      payload: { mergeCommit: "c".repeat(40) },
    });

    const triageRes = rpcContract["autoSolve.start"].output.parse(
      await host.harness.behavior.callRpc(
        "autoSolve.start",
        makeInvocation("triage-sentry", {
          runId,
          activeRouteId: baseRoute.id,
          issueId: "102",
          prUrl: "https://github.com/acme/app/pull/55",
          mergeCommit: "c".repeat(40),
          fixSummary: "Fixed panic",
          sentryTriage: "resolve-next-release",
        }),
      ),
    );

    expect(triageRes.result).toMatchObject({ outcome: "triaged" });
    expect(
      sentryRequests.some((req) => req.method === "PUT" && req.body?.includes("inNextRelease")),
    ).toBe(true);

    const cleanupRes = rpcContract["autoSolve.start"].output.parse(
      await host.harness.behavior.callRpc(
        "autoSolve.start",
        makeInvocation("cleanup", {
          runId,
          activeRouteId: baseRoute.id,
          worktreePath: "/tmp/wt-as-1",
          branch,
          lastOutcome: "merged",
          prUrl: "https://github.com/acme/app/pull/55",
        }),
      ),
    );

    expect(cleanupRes.result).toMatchObject({ outcome: "cleaned" });
    expect(hostCalls.map((item) => item.method)).toContain("autoSolveCleanupWorktree");

    // Second check-issues hits dailyLimit: 1
    const blockedByLimit = rpcContract["autoSolve.start"].output.parse(
      await host.harness.behavior.callRpc(
        "autoSolve.start",
        makeInvocation(
          "check-issues",
          { deliveryMode: "pr-auto-merge", severityFilter: "all", dailyLimit: 1 },
          "try_check_2",
        ),
      ),
    );

    expect(blockedByLimit.result).toMatchObject({ outcome: "no-issues" });
  });

  it("wakes running State Machine instances via sm_instance_signal when a signed Sentry webhook arrives", async () => {
    const signals: unknown[] = [];

    const host = createOwnerHost({
      pluginId: "sentry",
      settings: {
        apiOrigin: "https://de.sentry.io",
        apiToken: "tok_synthetic",
        webhookSecret: "whsec_test_secret",
      },
      sdk: {
        plugins: {
          callRpc: (request) => {
            if (request.pluginId !== "state-machines") throw new Error("Unexpected plugin");

            if (request.method === "sm_instance_list") {
              return {
                ok: true,
                value: [
                  {
                    instanceId: "ins_watch_1",
                    lifecycle: "running",
                    stateId: "watch",
                    updatedAt: Date.now(),
                  },
                ],
              };
            }

            if (request.method === "sm_events_catalog") {
              return {
                ok: true,
                value: [
                  {
                    eventType: "sentry.issue-received",
                    subscriptionId: "sub_wh_1",
                    epoch: 3,
                  },
                ],
              };
            }

            if (request.method === "sm_instance_inspect") {
              return {
                ok: true,
                value: {
                  instanceId: "ins_watch_1",
                  entryId: "ent_watch_1",
                  stateId: "watch",
                },
              };
            }

            if (request.method === "sm_instance_signal") {
              signals.push(request.input);

              return { ok: true, value: { eventId: "evt_wh_1" } };
            }

            throw new Error(`Unexpected sm method: ${request.method}`);
          },
        },
      },
    });

    hosts.push(host);

    await createSentryPlugin()(host.api);
    await host.harness.behavior.callRpc("routes.save", baseRoute);
    await host.harness.behavior.callRpc("routes.enable", { id: baseRoute.id, enabled: true });

    const payload = JSON.stringify({
      action: "created",
      data: { issue: { id: "900", project: { id: baseRoute.sentryProjectId } } },
    });

    const sig = createHmac("sha256", "whsec_test_secret").update(payload).digest("hex");

    const response = await host.harness.behavior.fetchHttp("POST", "/webhook", {
      headers: {
        "content-type": "application/json",
        "sentry-hook-signature": sig,
        "request-id": "req_wh_1",
      },
      body: payload,
    });

    expect(response.status).toBe(202);
    await expect.poll(() => signals.length).toBe(1);
    expect(signals[0]).toMatchObject({
      instanceId: "ins_watch_1",
      entryId: "ent_watch_1",
      subscriptionId: "sub_wh_1",
      epoch: 3,
      eventType: "sentry.issue-received",
    });

    const statusRes = rpcContract.status.output.parse(
      await host.harness.behavior.callRpc("status", null),
    );

    expect(statusRes.webhookConfigured).toBe(true);
    expect(statusRes.webhookPath).toBe("/plugins/sentry/webhook");
  });

  it("selects the active environment matching the target route repository path in autoSolve.setup", async () => {
    const createdPayloads: unknown[] = [];

    const host = createOwnerHost({
      pluginId: "sentry",
      settings: { apiOrigin: "https://de.sentry.io", apiToken: "tok_synthetic" },
      sdk: {
        environments: {
          list: () => [
            {
              id: "env_scratch",
              name: "Scratch",
              projectId: baseRoute.projectId,
              hostId: baseRoute.hostId,
              path: "/tmp/scratch",
              status: "ready",
              managed: false,
              lifecycle: { phase: "active", retireAt: null },
            },
            {
              id: "env_repo",
              name: "Repo",
              projectId: baseRoute.projectId,
              hostId: baseRoute.hostId,
              path: baseRoute.repositoryPath,
              status: "ready",
              managed: false,
              lifecycle: { phase: "active", retireAt: null },
            },
          ],
        },
        providers: {
          list: () => [{ id: "codex", available: true }],
          models: () => ({
            models: [
              {
                id: "gpt-5.4",
                isDefault: true,
                defaultReasoningEffort: "high",
                supportedReasoningEfforts: [{ reasoningEffort: "high" }],
              },
            ],
          }),
        },
        plugins: {
          callRpc: (request) => {
            if (request.pluginId !== "state-machines") throw new Error("Unexpected plugin");

            if (request.method === "sm_machine_create") {
              createdPayloads.push(request.input);

              return { ok: true, value: { machineId: "mch_setup_1" } };
            }

            throw new Error(`Unexpected sm method: ${request.method}`);
          },
        },
      },
    });

    hosts.push(host);

    await createSentryPlugin()(host.api);
    await host.harness.behavior.callRpc("routes.save", baseRoute);
    await host.harness.behavior.callRpc("routes.enable", { id: baseRoute.id, enabled: true });

    const setupRes = rpcContract["autoSolve.setup"].output.parse(
      await host.harness.behavior.callRpc("autoSolve.setup", {
        projectId: baseRoute.projectId,
        deliveryMode: "draft-pr",
        routeId: baseRoute.id,
        startNow: false,
      }),
    );

    expect(setupRes.machineId).toBe("mch_setup_1");
    expect(createdPayloads).toHaveLength(1);
    expect(createdPayloads[0]).toMatchObject({
      projectId: baseRoute.projectId,
      environmentId: "env_repo",
      template: "sentry-auto-solve",
      initialContext: expect.objectContaining({
        deliveryMode: "draft-pr",
        routeId: baseRoute.id,
      }),
    });
  });

  it("autoSolve.setup skips interactive-only providers when falling back from preferredSolver", async () => {
    const createdPayloads: unknown[] = [];

    const host = createOwnerHost({
      pluginId: "sentry",
      settings: { apiOrigin: "https://de.sentry.io", apiToken: "tok_synthetic" },
      sdk: {
        environments: {
          list: () => [
            {
              id: "env_repo",
              name: "Repo",
              projectId: baseRoute.projectId,
              hostId: baseRoute.hostId,
              path: baseRoute.repositoryPath,
              status: "ready",
              managed: false,
              lifecycle: { phase: "active", retireAt: null },
            },
          ],
        },
        providers: {
          list: () => [
            {
              id: "acp-antigravity",
              available: true,
              capabilities: { interactiveOnly: true },
            },
            {
              id: "codex",
              available: true,
              capabilities: { interactiveOnly: false },
            },
          ],
          models: (input) =>
            input?.providerId === "codex"
              ? {
                  models: [
                    {
                      id: "first-codex",
                      isDefault: false,
                      supportedReasoningEfforts: [{ reasoningEffort: "low" }],
                    },
                    {
                      id: "fallback-codex",
                      isDefault: true,
                      defaultReasoningEffort: "high",
                      supportedReasoningEfforts: [
                        { reasoningEffort: "low" },
                        { reasoningEffort: "high" },
                      ],
                    },
                  ],
                }
              : {
                  models: [
                    {
                      id: "gemini-3.1-pro",
                      supportedReasoningEfforts: [{ reasoningEffort: "high" }],
                    },
                  ],
                },
        },
        plugins: {
          callRpc: (request) => {
            if (request.pluginId !== "state-machines") throw new Error("Unexpected plugin");

            if (request.method === "sm_machine_create") {
              createdPayloads.push(request.input);

              return { ok: true, value: { machineId: "mch_setup_fallback" } };
            }

            throw new Error(`Unexpected sm method: ${request.method}`);
          },
        },
      },
    });

    hosts.push(host);

    await createSentryPlugin()(host.api);
    await host.harness.behavior.callRpc("routes.save", baseRoute);
    await host.harness.behavior.callRpc("routes.enable", { id: baseRoute.id, enabled: true });

    const setupRes = rpcContract["autoSolve.setup"].output.parse(
      await host.harness.behavior.callRpc("autoSolve.setup", {
        projectId: baseRoute.projectId,
        deliveryMode: "draft-pr",
        routeId: baseRoute.id,
        startNow: false,
      }),
    );

    expect(setupRes.machineId).toBe("mch_setup_fallback");
    expect(createdPayloads).toHaveLength(1);
    expect(createdPayloads[0]).toMatchObject({
      environmentId: "env_repo",
      defaultExecution: {
        providerId: "codex",
        model: "fallback-codex",
        reasoningLevel: "high",
      },
    });
  });

  it("normalizes bare targetBranch onto origin/ for remote routes and sends push notification with Devin PR report", async () => {
    const inspectRefs: string[] = [];
    const publishInputs: unknown[] = [];
    const notifications: unknown[] = [];

    const remoteRoute = { ...baseRoute, id: "client_remote", baseRef: "origin/main" };

    const host = createOwnerHost({
      pluginId: "sentry",
      settings: { apiOrigin: "https://de.sentry.io", apiToken: "tok_synthetic" },
      sdk: {
        plugins: {
          callRpc: (request) => {
            if (request.pluginId === "state-machines" && request.method === "sm_instance_inspect") {
              return {
                ok: true,
                value: {
                  instanceId: "ins_1",
                  entryId: "ent_1",
                  stateId: "create-pr",
                  homeThreadId: "thr_home_9",
                },
              };
            }

            if (
              request.pluginId === "push-notifications" &&
              request.method === "notifications.send"
            ) {
              notifications.push(request.input);

              return {
                id: "ntf_pr_1",
                status: "dispatched",
                duplicate: false,
                durable: true,
                acceptedTargetCount: 1,
              };
            }

            throw new Error(`Unexpected plugin RPC: ${request.pluginId}.${request.method}`);
          },
        },
      },
      experimental_callHostRpc: (request) => {
        if (request.method === "inspectRepository") {
          const parsed = z.object({ baseRef: z.string() }).parse(request.input);
          inspectRefs.push(parsed.baseRef);

          return {
            repositoryPath: remoteRoute.repositoryPath,
            commonDirectory: "/projects/umbrella/.git",
            baseSha: "a".repeat(40),
            branch: parsed.baseRef,
            remoteUrl: "acme/app",
            dirtyPaths: [],
          };
        }

        if (request.method === "worktreePath") return { path: "/tmp/wt-as-remote" };

        if (request.method === "createWorktree") {
          const parsed = z.object({ branch: z.string(), baseSha: z.string() }).parse(request.input);

          return {
            path: "/tmp/wt-as-remote",
            baseSha: parsed.baseSha,
            branch: parsed.branch,
          };
        }

        if (request.method === "autoSolvePublish") {
          publishInputs.push(request.input);

          return {
            url: "https://github.com/acme/app/pull/88",
            number: 88,
            head: "b".repeat(40),
            branch: "sentry/auto-client-103",
            baseBranch: "sentry-e2e/controlled-test",
            draft: true,
          };
        }

        throw new Error(`Unexpected host call: ${request.method}`);
      },
    });

    hosts.push(host);
    host.harness.experimental_setThreadOwner("thr_home_9", "usr_owner_1");

    await createSentryPlugin(async (input) => {
      const url = new URL(String(input));

      if (url.pathname.endsWith("/issues/")) {
        return Response.json([{ ...sentryIssue("103"), level: "error" }]);
      }

      if (url.pathname.endsWith("/events/latest/")) {
        return Response.json({ title: "Unhandled status", culprit: "AuthCallbackView.tsx" });
      }

      return Response.json([]);
    })(host.api);

    await host.harness.behavior.callRpc("routes.save", remoteRoute);
    await host.harness.behavior.callRpc("routes.enable", { id: remoteRoute.id, enabled: true });

    const checkRes = rpcContract["autoSolve.start"].output.parse(
      await host.harness.behavior.callRpc(
        "autoSolve.start",
        makeInvocation("check-issues", {
          routeId: remoteRoute.id,
          targetBranch: "sentry-e2e/controlled-test",
        }),
      ),
    );

    expect(inspectRefs).toEqual(["origin/sentry-e2e/controlled-test"]);
    expect(checkRes.result).toMatchObject({
      outcome: "issue-found",
      payload: {
        baseBranch: "sentry-e2e/controlled-test",
      },
    });

    const found = z
      .object({ runId: z.string(), branch: z.string() })
      .parse(checkRes.result?.payload);

    await host.harness.behavior.callRpc(
      "autoSolve.start",
      makeInvocation("create-pr", {
        runId: found.runId,
        activeRouteId: remoteRoute.id,
        shortId: "CLIENT-103",
        issueTitle: "Unhandled status for user@example.com",
        issueUrl: "https://acme.sentry.io/issues/103/",
        worktreePath: "/tmp/wt-as-remote",
        branch: found.branch,
        baseBranch: "sentry-e2e/controlled-test",
        baseSha: "a".repeat(40),
        commitSha: "b".repeat(40),
        reproEnvironment: "Headless Chromium on Vite localhost:4173",
        reproCommand: "playwright open /auth/callback?status=cancelled",
        rootCause: "STATUS_CONTENT lookup returned undefined",
        fixSummary: "Fallback unknown status values cleanly",
        verificationReport: "Before: TypeError crash; After: renders unknown status cleanly",
        reviewSummary: "Approved. API_KEY=tok_example_123",
        deliveryMode: "draft-pr",
        githubRepository: "acme/app",
      }),
    );

    expect(publishInputs).toHaveLength(1);
    expect(JSON.stringify(publishInputs)).not.toContain("user@example.com");
    expect(JSON.stringify(publishInputs)).not.toContain("tok_example_123");
    const publishedBody = z.object({ body: z.string() }).parse(publishInputs[0]).body;
    expect(hasRunMarker(publishedBody, found.runId)).toBe(true);
    expect(publishedBody.split("\n")).toContain(`sentry-run:${found.runId}`);
    expect(publishInputs[0]).toMatchObject({
      draft: true,
      baseBranch: "sentry-e2e/controlled-test",
      body: expect.stringContaining(
        "### Reproduction environment\nHeadless Chromium on Vite localhost:4173",
      ),
    });
    expect(publishInputs[0]).toMatchObject({
      body: expect.stringContaining(
        "### Before / after verification\nBefore: TypeError crash; After: renders unknown status cleanly",
      ),
    });

    expect(notifications).toEqual([
      {
        id: `sentry-autosolve-pr-${found.runId}`,
        title: "Draft PR #88 ready: CLIENT-103",
        body: expect.stringContaining("Verified in Headless Chromium on Vite localhost:4173"),
        recipientUserIds: ["usr_owner_1"],
        routePath: "/threads/thr_home_9",
      },
    ]);

    const logRes = rpcContract["autoSolve.log"].output.parse(
      await host.harness.behavior.callRpc("autoSolve.log", {
        ...makeInvocation("create-pr"),
        cursor: 0,
        limit: 8192,
      }),
    );

    expect(logRes.text).not.toContain("ntf_pr_1");
    expect(logRes.text).toContain("Sent Omnyo push notification (dispatched, target count 1)");
  });

  it("omits recipientUserIds when home thread owner cannot be resolved for create-pr notification", async () => {
    const notifications: unknown[] = [];

    const host = createOwnerHost({
      pluginId: "sentry",
      settings: { apiOrigin: "https://de.sentry.io", apiToken: "tok_synthetic" },
      sdk: {
        plugins: {
          callRpc: (request) => {
            if (request.pluginId === "state-machines" && request.method === "sm_instance_inspect") {
              return {
                ok: true,
                value: {
                  instanceId: "ins_1",
                  entryId: "ent_1",
                  stateId: "create-pr",
                  homeThreadId: "thr_local_only",
                },
              };
            }

            if (
              request.pluginId === "push-notifications" &&
              request.method === "notifications.send"
            ) {
              notifications.push(request.input);

              return {
                id: "ntf_pr_local",
                status: "queued",
                duplicate: false,
                durable: true,
                acceptedTargetCount: 0,
              };
            }

            throw new Error(`Unexpected plugin RPC: ${request.pluginId}.${request.method}`);
          },
        },
      },
      experimental_callHostRpc: (request) => {
        if (request.method === "autoSolvePublish") {
          return {
            url: "https://github.com/acme/app/pull/89",
            number: 89,
            head: "b".repeat(40),
            branch: "sentry/auto-client-104",
            baseBranch: "main",
            draft: true,
          };
        }

        throw new Error(`Unexpected host call: ${request.method}`);
      },
    });

    hosts.push(host);
    host.harness.experimental_setThreadOwner("thr_local_only", null);

    await createSentryPlugin(async () => Response.json([]))(host.api);
    await host.harness.behavior.callRpc("routes.save", baseRoute);
    await host.harness.behavior.callRpc("routes.enable", { id: baseRoute.id, enabled: true });

    const target = {
      shortId: "CLIENT-104",
      issueUrl: "https://acme.sentry.io/issues/104/",
      worktreePath: "/tmp/wt-as-local",
      branch: "sentry/auto-client-104",
      baseBranch: "main",
      baseSha: "a".repeat(40),
    };

    host.api.storage
      .database()
      .prepare("INSERT INTO auto_solve_attempts VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(
        "run_local_owner",
        "ins_1",
        baseRoute.projectId,
        baseRoute.id,
        "acme:104",
        "2026-01-01",
        "active",
        JSON.stringify(target),
        "2026-01-01",
        "2026-01-01",
      );

    await host.harness.behavior.callRpc(
      "autoSolve.start",
      makeInvocation("create-pr", {
        runId: "run_local_owner",
        activeRouteId: baseRoute.id,
        shortId: "CLIENT-104",
        issueTitle: "Local fallback bug",
        issueUrl: "https://acme.sentry.io/issues/104/",
        worktreePath: "/tmp/wt-as-local",
        branch: "sentry/auto-client-104",
        baseBranch: "main",
        baseSha: "a".repeat(40),
        commitSha: "b".repeat(40),
        reproCommand: "pnpm test",
        rootCause: "Missing guard",
        fixSummary: "Added guard",
        reviewSummary: "Approved",
        deliveryMode: "draft-pr",
        githubRepository: "acme/app",
      }),
    );

    expect(notifications).toEqual([
      {
        id: "sentry-autosolve-pr-run_local_owner",
        title: "Draft PR #89 ready: CLIENT-104",
        body: expect.stringContaining("https://github.com/acme/app/pull/89"),
        routePath: "/threads/thr_local_only",
      },
    ]);
  });

  it("reconciles stale active attempts, applies 24h cooldown to cancelled rows, and marks cancel() rows cancelled", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));

    const staleIssue = sentryIssue("201");
    const liveIssue = sentryIssue("202");

    const host = createOwnerHost({
      pluginId: "sentry",
      settings: { apiOrigin: "https://de.sentry.io", apiToken: "tok_synthetic" },
      sdk: {
        plugins: {
          callRpc: (request) => {
            if (request.pluginId !== "state-machines" || request.method !== "sm_instance_inspect") {
              throw new Error(`Unexpected RPC: ${request.pluginId}.${request.method}`);
            }

            const { instanceId } = z.object({ instanceId: z.string() }).parse(request.input);

            if (instanceId === "ins_stopped") {
              return { ok: true, value: { instanceId: "ins_stopped", lifecycle: "stopped" } };
            }

            if (instanceId === "ins_running") {
              return { ok: true, value: { instanceId: "ins_running", lifecycle: "running" } };
            }

            throw new Error(`Unexpected instance: ${instanceId}`);
          },
        },
      },
      experimental_callHostRpc: (request) => {
        switch (request.method) {
          case "inspectRepository":
            return {
              repositoryPath: baseRoute.repositoryPath,
              commonDirectory: "/projects/umbrella/.git",
              baseSha: "a".repeat(40),
              branch: "main",
              remoteUrl: "acme/app",
              dirtyPaths: [],
            };
          case "worktreePath":
            return { path: "/tmp/wt-as-reconcile" };
          case "createWorktree": {
            const parsed = z.object({ branch: z.string() }).parse(request.input);

            return {
              path: "/tmp/wt-as-reconcile",
              branch: parsed.branch,
              baseSha: "a".repeat(40),
            };
          }

          default:
            throw new Error(`Unexpected host call: ${request.method}`);
        }
      },
    });

    hosts.push(host);

    const transport: typeof fetch = async (input) =>
      Response.json(
        new URL(String(input)).pathname.endsWith("/issues/")
          ? [
              { ...liveIssue, level: "error", lastSeen: "2026-12-01T11:00:00Z" },
              { ...staleIssue, level: "error", lastSeen: "2026-12-01T10:00:00Z" },
            ]
          : {},
      );

    const connection = async () => ({
      apiOrigin: "https://sentry.example.test",
      apiToken: "fixture",
    });

    const runner = new SentryRunner(host.api, connection, transport);
    const saved = runner.store.saveRoute(baseRoute);
    const auto = new SentryAutoSolve(host.api, runner, connection, transport);
    const now = new Date().toISOString();
    const today = now.slice(0, 10);

    const staleIncident = incident("201");
    const liveIncident = incident("202");

    const insert = runner.store.database.prepare(
      "INSERT INTO auto_solve_attempts VALUES (?,?,?,?,?,?,?,?,?,?)",
    );

    insert.run(
      "run_stale_stopped",
      "ins_stopped",
      baseRoute.projectId,
      saved.id,
      staleIncident.key,
      today,
      "active",
      JSON.stringify({ lastOutcome: "" }),
      now,
      now,
    );
    insert.run(
      "run_live_active",
      "ins_running",
      baseRoute.projectId,
      saved.id,
      liveIncident.key,
      today,
      "active",
      JSON.stringify({ lastOutcome: "" }),
      now,
      now,
    );

    // Within 24h after reconciliation, the cancelled attempt is in cooldown so check-issues returns no-issues.
    const checkWithinCooldown = await auto.start({
      ...makeInvocation("check-issues", { discoveryIntervalMs: 900_000 }, "check_reconcile_1"),
      instanceId: "ins_watcher",
    });

    expect(checkWithinCooldown.result).toMatchObject({ outcome: "no-issues" });

    const staleAfter = z
      .object({ state: z.string(), payload: z.string() })
      .parse(
        runner.store.database
          .prepare("SELECT state, payload FROM auto_solve_attempts WHERE id=?")
          .get("run_stale_stopped"),
      );

    expect(staleAfter.state).toBe("cancelled");
    expect(JSON.parse(staleAfter.payload)).toMatchObject({ lastOutcome: "instance-stopped" });

    const liveAfter = z
      .object({ state: z.string() })
      .parse(
        runner.store.database
          .prepare("SELECT state FROM auto_solve_attempts WHERE id=?")
          .get("run_live_active"),
      );

    expect(liveAfter.state).toBe("active");
    expect(runner.store.automaticIssueAvailable(staleIncident)).toBe(false);

    // After 24h cooldown expires, a cancelled attempt becomes eligible again, unlike completed.
    vi.setSystemTime(new Date("2026-12-02T12:00:01Z"));
    expect(runner.store.automaticIssueAvailable(staleIncident)).toBe(true);
    expect(runner.store.automaticIssueAvailable(liveIncident)).toBe(false);

    const checkAfterCooldown = await auto.start({
      ...makeInvocation("check-issues", { discoveryIntervalMs: 900_000 }, "check_reconcile_2"),
      instanceId: "ins_watcher",
    });

    expect(checkAfterCooldown.result).toMatchObject({
      outcome: "issue-found",
      payload: { issueId: "201" },
    });

    const newRunId = z
      .object({ runId: z.string() })
      .parse(checkAfterCooldown.result?.payload).runId;

    const cancelObs = auto.cancel({
      ...makeInvocation("cleanup", { runId: newRunId }, "cancel_new_run"),
      instanceId: "ins_watcher",
    });

    expect(cancelObs.result).toMatchObject({ type: "cancelled" });

    const cancelledRow = z
      .object({ state: z.string(), payload: z.string() })
      .parse(
        runner.store.database
          .prepare("SELECT state, payload FROM auto_solve_attempts WHERE id=?")
          .get(newRunId),
      );

    expect(cancelledRow.state).toBe("cancelled");
    expect(JSON.parse(cancelledRow.payload)).toMatchObject({ lastOutcome: "cancelled" });
  });

  it("formats readable non-PII Sentry issue titles and avoids ?, bundler hashes, and empty culprit strings", () => {
    expect(
      formatSentryIssueTitle({
        title: null,
        culprit: "?(assets/startup-shell-plugins-CFJ-XVl2)",
        exceptionType: "TypeError",
      }),
    ).toBe("startup-shell-plugins");

    expect(
      formatSentryIssueTitle({
        title: null,
        culprit: "?(assets/startup-shell-D3c8u331)",
        exceptionType: "Error",
      }),
    ).toBe("startup-shell");

    expect(
      formatSentryIssueTitle({
        title: null,
        culprit: "?(assets/startup-shell-settings)",
        exceptionType: "Error",
      }),
    ).toBe("startup-shell-settings");

    expect(
      formatSentryIssueTitle({
        title: null,
        culprit: "?(api/v1/plugin-app-assets/0123abcd/app)",
        exceptionType: "Error",
      }),
    ).toBe("plugin app bundle");

    expect(
      formatSentryIssueTitle({
        title: null,
        culprit: "",
        exceptionType: "TypeError",
      }),
    ).toBe("TypeError");

    expect(
      formatSentryIssueTitle({
        title: null,
        culprit: "",
        exceptionType: "",
      }),
    ).toBe("Error");

    expect(
      formatSentryIssueTitle({
        title: null,
        culprit: "src/crash.ts",
        exceptionType: "Error",
      }),
    ).toBe("src/crash.ts");
  });

  it("excludes failed attempts from dailyLimit until reaching the failed safety cap", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));

    const host = createOwnerHost({
      pluginId: "sentry",
      settings: { apiOrigin: "https://sentry.example.test", apiToken: "fixture" },
      experimental_callHostRpc: (request) => {
        switch (request.method) {
          case "inspectRepository":
            return {
              repositoryPath: baseRoute.repositoryPath,
              commonDirectory: "/projects/umbrella/.git",
              baseSha: "a".repeat(40),
              branch: "main",
              remoteUrl: "acme/app",
              dirtyPaths: [],
            };
          case "worktreePath":
            return { path: "/tmp/wt-as-budget" };
          case "createWorktree": {
            const parsed = z.object({ branch: z.string() }).parse(request.input);

            return {
              path: "/tmp/wt-as-budget",
              branch: parsed.branch,
              baseSha: "a".repeat(40),
            };
          }

          default:
            throw new Error(`Unexpected host call: ${request.method}`);
        }
      },
    });

    hosts.push(host);

    const transport: typeof fetch = async (input) =>
      Response.json(
        new URL(String(input)).pathname.endsWith("/issues/")
          ? [
              {
                ...sentryIssue("301"),
                level: "error",
                culprit: "?(assets/startup-shell-D3c8u331)",
                lastSeen: "2026-12-01T11:00:00Z",
              },
              {
                ...sentryIssue("302"),
                level: "error",
                culprit: "src/other.ts",
                lastSeen: "2026-12-01T10:00:00Z",
              },
            ]
          : {},
      );

    const connection = async () => ({
      apiOrigin: "https://sentry.example.test",
      apiToken: "fixture",
    });

    const runner = new SentryRunner(host.api, connection, transport);
    const saved = runner.store.saveRoute(baseRoute);
    const auto = new SentryAutoSolve(host.api, runner, connection, transport);
    const now = new Date().toISOString();
    const today = now.slice(0, 10);

    const insert = runner.store.database.prepare(
      "INSERT INTO auto_solve_attempts VALUES (?,?,?,?,?,?,?,?,?,?)",
    );

    for (let i = 0; i < 5; i++) {
      insert.run(
        `run_fail_${i}`,
        "ins_budget",
        baseRoute.projectId,
        saved.id,
        `acme/app:9${i}`,
        today,
        "failed",
        JSON.stringify({ lastOutcome: "provider-error" }),
        now,
        now,
      );
    }

    const allowedWithFailures = await auto.start({
      ...makeInvocation("check-issues", { dailyLimit: 1 }, "try_budget_1"),
      instanceId: "ins_budget",
    });

    expect(allowedWithFailures.result).toMatchObject({
      outcome: "issue-found",
      payload: { issueId: "301", issueTitle: "startup-shell" },
    });

    const reservedRunId = z
      .object({ runId: z.string() })
      .parse(allowedWithFailures.result?.payload).runId;

    runner.store.database
      .prepare("UPDATE auto_solve_attempts SET state='failed' WHERE id=?")
      .run(reservedRunId);

    for (let i = 5; i < 9; i++) {
      insert.run(
        `run_fail_${i}`,
        "ins_budget",
        baseRoute.projectId,
        saved.id,
        `acme/app:9${i}`,
        today,
        "failed",
        JSON.stringify({ lastOutcome: "provider-error" }),
        now,
        now,
      );
    }

    // 10 total failed attempts hit the safety cap (Math.max(1 * 2, 10) === 10).
    const capped = await auto.start({
      ...makeInvocation("check-issues", { dailyLimit: 1 }, "try_budget_2"),
      instanceId: "ins_budget",
    });

    expect(capped.result).toMatchObject({ outcome: "no-issues" });

    const stepLog = z
      .object({ log: z.string() })
      .parse(
        runner.store.database
          .prepare("SELECT log FROM auto_solve_steps WHERE attempt_id=?")
          .get("try_budget_2"),
      ).log;

    expect(stepLog).toContain("Daily failure safety cap reached (10/10).");
  });

  it("passes through version, attention, and phase metadata in autoSolve.machines", async () => {
    const draftDocument = {
      initialContext: {
        deliveryMode: "draft-pr",
        targetBranch: "main",
        mergeMethod: "squash",
        requireReproduction: true,
        requireReview: true,
        sentryTriage: "comment",
        severityFilter: "error",
        onFailure: "skip-and-continue",
        dailyLimit: 5,
        routeId: "",
      },
      states: [
        {
          kind: "command",
          action: {
            argv: [{ literal: "omnyo" }, { literal: "sentry" }, { literal: "auto-solve" }],
          },
        },
      ],
    };

    const host = createOwnerHost({
      pluginId: "sentry",
      settings: { apiOrigin: "https://de.sentry.io", apiToken: "tok_synthetic" },
      sdk: {
        plugins: {
          callRpc: (request) => {
            if (request.pluginId !== "state-machines") throw new Error("Unexpected plugin");

            if (request.method === "sm_machine_list") {
              return {
                ok: true,
                value: [
                  {
                    machineId: "mch_meta",
                    projectId: baseRoute.projectId,
                    name: "Sentry Auto-Solve",
                    latestVersionId: "ver_3",
                    latestVersionNumber: 3,
                    openAttentionCount: 2,
                    instances: [
                      {
                        instanceId: "ins_meta",
                        lifecycle: "running",
                        phase: "uncertain",
                        versionNumber: 2,
                        stateId: "reproduce",
                        stateTitle: "Replicate bug",
                        updatedAt: 1_800_000_000_000,
                      },
                    ],
                  },
                ],
              };
            }

            if (request.method === "sm_machine_draft_get") {
              return {
                ok: true,
                value: {
                  machineId: "mch_meta",
                  draftRevision: 1,
                  document: draftDocument,
                },
              };
            }

            throw new Error(`Unexpected sm method: ${request.method}`);
          },
        },
      },
    });

    hosts.push(host);

    const runner = new SentryRunner(
      host.api,
      async () => ({ apiOrigin: "https://sentry.example.test", apiToken: "fixture" }),
      async () => Response.json({}),
    );

    const auto = new SentryAutoSolve(
      host.api,
      runner,
      async () => ({ apiOrigin: "https://sentry.example.test", apiToken: "fixture" }),
      async () => Response.json({}),
    );

    const res = await auto.machines(baseRoute.projectId);
    expect(res.available).toBe(true);
    expect(res.machines).toHaveLength(1);
    expect(res.machines[0]).toMatchObject({
      machineId: "mch_meta",
      latestVersionNumber: 3,
      openAttentionCount: 2,
      instance: {
        instanceId: "ins_meta",
        status: "running",
        phase: "uncertain",
        versionNumber: 2,
      },
    });
  });

  it("skips live sync when fresh, refreshes stale routes in the background, and honors forceSync", async () => {
    const f = await dedupFixture();
    const syncSpy = vi.spyOn(f.runner, "sync");

    // Cold route (completedAt === null) awaits sync deterministically.
    await f.check("ins_fresh");
    expect(syncSpy).toHaveBeenCalledTimes(1);

    // Fresh route (< 3 minutes since completedAt) skips sync entirely.
    f.runner.store.saveSync(baseRoute.id, {
      cursor: null,
      scanStartedAt: new Date(Date.now() - 10_000).toISOString(),
      completedAt: new Date(Date.now() - 5_000).toISOString(),
      retryAt: null,
      error: null,
    });
    await f.check("ins_fresh");
    expect(syncSpy).toHaveBeenCalledTimes(1);

    // Stale route (>= 3 minutes) kicks off background sync without blocking check-issues.
    let releaseSync = () => {};

    const pendingSync = new Promise<{
      candidates: [];
      scanned: number;
      dryRun: boolean;
    }>((resolve) => {
      releaseSync = () => resolve({ candidates: [], scanned: 0, dryRun: false });
    });

    syncSpy.mockReturnValueOnce(pendingSync);
    f.runner.store.saveSync(baseRoute.id, {
      cursor: null,
      scanStartedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      completedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
      retryAt: null,
      error: null,
    });
    const staleResult = await f.check("ins_fresh");
    expect(staleResult.result).toMatchObject({ type: "result" });
    expect(syncSpy).toHaveBeenCalledTimes(2);
    releaseSync();

    // forceSync: true awaits sync even when fresh.
    syncSpy.mockResolvedValueOnce({ candidates: [], scanned: 0, dryRun: false });
    f.runner.store.saveSync(baseRoute.id, {
      cursor: null,
      scanStartedAt: new Date(Date.now() - 10_000).toISOString(),
      completedAt: new Date(Date.now() - 5_000).toISOString(),
      retryAt: null,
      error: null,
    });
    await f.auto.start({
      ...makeInvocation("check-issues", { forceSync: true }, "check_forced"),
      instanceId: "ins_fresh",
    });
    expect(syncSpy).toHaveBeenCalledTimes(3);
  });
});

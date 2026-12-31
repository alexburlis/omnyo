import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_BASELINE_MAX_AGE_MS,
  checkGithub,
  ensureReleaseScan,
} from "./lib/release-codeql.mjs";

const commit = "a".repeat(40);

const baselineCommit = "c".repeat(40);

const languages = ["actions", "c-cpp", "javascript-typescript", "python"];

const makeChecks = (headSha, suiteId, overrides = {}) =>
  languages.map((language) => ({
    name: "Analyze (" + language + ")",
    app: { slug: "github-actions" },
    check_suite: { id: suiteId },
    head_sha: headSha,
    status: "completed",
    conclusion: "success",
    ...overrides[language],
  }));

const scan = {
  head_sha: commit,
  head_branch: "main",
  path: ".github/workflows/codeql.yml",
  event: "push",
  check_suite_id: 42,
  status: "completed",
  conclusion: "success",
};

test("preparation starts a missing scan on main and checks the dispatched SHA", async () => {
  const calls = [];

  const queued = {
    ...scan,
    status: "queued",
    conclusion: null,
    event: "workflow_dispatch",
  };

  const dispatch = async (_, args) => {
    calls.push(args);

    if (args.some((arg) => arg.endsWith("/dispatches")))
      return { workflow_run_id: 7 };

    if (args.at(-1).endsWith("/actions/runs/7")) return queued;

    return { workflow_runs: [] };
  };

  assert.equal(await ensureReleaseScan(".", commit, dispatch), queued);
  assert.equal(calls.length, 3);
  assert.ok(
    calls[0].some((arg) =>
      arg.includes("codeql.yml/runs?branch=main&head_sha=" + commit),
    ),
  );
  assert.ok(calls[1].includes("ref=main"));
  queued.head_sha = "b".repeat(40);
  await assert.rejects(
    ensureReleaseScan(".", commit, dispatch),
    /does not match/,
  );
});

test("retries reuse main scans and never redispatch failures or unknown results", async () => {
  for (const run of [
    scan,
    { ...scan, event: "schedule" },
    { ...scan, event: "push", status: "queued", conclusion: null },
    {
      ...scan,
      status: "in_progress",
      conclusion: null,
      event: "workflow_dispatch",
    },
  ]) {
    const read = async () => ({ workflow_runs: [run] });
    assert.equal(await ensureReleaseScan(".", commit, read), run);
  }

  for (const response of [
    {},
    { workflow_runs: [{ ...scan, conclusion: "failure" }] },
    { workflow_runs: [{ ...scan, head_branch: "other" }] },
    { workflow_runs: [{ ...scan, event: "pull_request" }] },
    { workflow_runs: [{ ...scan, event: "pull_request_target" }] },
    { workflow_runs: [{ ...scan, path: ".github/workflows/other.yml" }] },
  ]) {
    let calls = 0;
    await assert.rejects(
      ensureReleaseScan(".", commit, async () => {
        calls++;

        return response;
      }),
      /CodeQL/u,
    );
    assert.equal(calls, 1);
  }
});

test("promotion only reads and requires a successful workflow with all four jobs from its own suite when requireExact is true", async () => {
  const checks = makeChecks(commit, 42);

  const verify = (runs, state = "success", options = { requireExact: true }) =>
    checkGithub(
      ".",
      commit,
      async (_, args) => {
        assert.ok(!args.includes("-f"));
        const url = args.at(-1);

        if (url.endsWith("/status"))
          return { sha: commit, total_count: 1, state };

        if (url.includes("/check-runs?")) return [{ check_runs: checks }];
        assert.match(url, /codeql\.yml\/runs\?/u);

        return { workflow_runs: runs };
      },
      options,
    );

  const exact = await verify([scan]);
  assert.deepEqual(exact, {
    mode: "exact",
    commit,
    scanId: null,
    checkSuiteId: 42,
  });
  await assert.rejects(verify([]), /missing/u);
  await assert.rejects(
    verify([{ ...scan, status: "queued", conclusion: null }]),
    /pending/u,
  );
  await assert.rejects(
    verify([{ ...scan, check_suite_id: 43 }]),
    /green check/u,
  );
  await assert.rejects(verify([scan], "failure"), /Commit status/u);
});

test("non-blocking default accepts a fresh green main baseline while exact scan is pending or missing", async () => {
  const nowMs = Date.parse("2026-12-18T22:00:00Z");
  const freshAt = "2026-12-18T21:00:00Z";

  const staleAt = new Date(
    nowMs - DEFAULT_BASELINE_MAX_AGE_MS - 60_000,
  ).toISOString();

  const baselineScan = {
    head_sha: baselineCommit,
    head_branch: "main",
    path: ".github/workflows/codeql.yml",
    event: "schedule",
    check_suite_id: 99,
    status: "completed",
    conclusion: "success",
    updated_at: freshAt,
    html_url: "https://github.com/alexburlis/omnyo/actions/runs/99",
  };

  const pendingScan = {
    ...scan,
    check_suite_id: 100,
    status: "in_progress",
    conclusion: null,
    event: "workflow_dispatch",
    html_url: "https://github.com/alexburlis/omnyo/actions/runs/100",
  };

  const runCheck = ({
    exactRuns = [pendingScan],
    commitChecks = makeChecks(commit, 100, {
      "javascript-typescript": { status: "in_progress", conclusion: null },
    }),
    baselineRuns = [baselineScan],
    baselineChecks = makeChecks(baselineCommit, 99),
  } = {}) =>
    checkGithub(
      ".",
      commit,
      async (_, args) => {
        assert.ok(!args.includes("-f"));
        const url = args.at(-1);

        if (url.endsWith("/status"))
          return { sha: commit, total_count: 0, state: "pending" };

        if (url.includes("/commits/" + commit + "/check-runs"))
          return [{ check_runs: commitChecks }];

        if (url.includes("/commits/" + baselineCommit + "/check-runs"))
          return [{ check_runs: baselineChecks }];

        if (url.includes("status=completed"))
          return { workflow_runs: baselineRuns };

        if (url.includes("head_sha=" + commit))
          return { workflow_runs: exactRuns };

        throw new Error("Unexpected URL: " + url);
      },
      { now: () => nowMs },
    );

  await assert.rejects(
    runCheck({ baselineRuns: [{ ...baselineScan, event: "pull_request" }] }),
    /baseline missing/u,
  );
  assert.deepEqual(await runCheck(), {
    mode: "daily-baseline",
    commit,
    baselineCommit,
    baselineCompletedAt: freshAt,
    pendingExactRunUrl: pendingScan.html_url,
  });

  assert.deepEqual(await runCheck({ exactRuns: [], commitChecks: [] }), {
    mode: "daily-baseline",
    commit,
    baselineCommit,
    baselineCompletedAt: freshAt,
    pendingExactRunUrl: null,
  });

  await assert.rejects(
    runCheck({
      commitChecks: makeChecks(commit, 100, {
        "javascript-typescript": { status: "in_progress", conclusion: null },
        python: { status: "completed", conclusion: "failure" },
      }),
    }),
    /Pending or failed check on release commit: Analyze \(python\)/u,
  );

  await assert.rejects(
    runCheck({
      commitChecks: [
        ...makeChecks(commit, 100, {
          "javascript-typescript": { status: "in_progress", conclusion: null },
        }),
        {
          name: "Custom CI",
          app: { slug: "github-actions" },
          check_suite: { id: 101 },
          head_sha: commit,
          status: "in_progress",
          conclusion: null,
        },
      ],
    }),
    /Pending or failed check on release commit: Custom CI/u,
  );

  await assert.rejects(
    runCheck({
      baselineRuns: [
        { ...baselineScan, conclusion: "failure", check_suite_id: 102 },
        baselineScan,
      ],
    }),
    /Latest completed CodeQL baseline on main failed/u,
  );

  await assert.rejects(
    runCheck({
      baselineRuns: [{ ...baselineScan, updated_at: staleAt }],
    }),
    /stale/u,
  );

  await assert.rejects(
    runCheck({
      baselineChecks: makeChecks(baselineCommit, 99).slice(0, 3),
    }),
    /Missing green CodeQL baseline job on main: Analyze \(python\)/u,
  );

  await assert.rejects(
    runCheck({
      baselineRuns: [],
    }),
    /baseline missing/u,
  );
});

test("verified dynamic Dependabot updates are ignored in exact and daily-baseline modes", async () => {
  const freshAt = "2026-12-18T21:00:00Z";
  const nowMs = Date.parse("2026-12-18T22:00:00Z");

  const dependabotSuiteId = 777;

  const dependabotWorkflowRun = {
    head_sha: commit,
    path: "dynamic/dependabot/dependabot-updates",
    event: "dynamic",
    check_suite_id: dependabotSuiteId,
    status: "completed",
    conclusion: "cancelled",
  };

  const baselineScan = {
    head_sha: baselineCommit,
    head_branch: "main",
    path: ".github/workflows/codeql.yml",
    event: "push",
    check_suite_id: 99,
    status: "completed",
    conclusion: "success",
    updated_at: freshAt,
    html_url: "https://github.com/alexburlis/omnyo/actions/runs/99",
  };

  const makeInvoke =
    ({
      exactRuns,
      commitChecks,
      dynamicRuns = [dependabotWorkflowRun],
      baselineRuns = [baselineScan],
    }) =>
    async (_, args) => {
      assert.ok(!args.includes("-f"));
      const url = args.at(-1);

      if (url.endsWith("/status"))
        return { sha: commit, total_count: 0, state: "pending" };

      if (url.includes("/commits/" + commit + "/check-runs"))
        return [{ check_runs: commitChecks }];

      if (url.includes("/commits/" + baselineCommit + "/check-runs"))
        return [{ check_runs: makeChecks(baselineCommit, 99) }];

      if (url.includes("event=dynamic"))
        return [{ workflow_runs: dynamicRuns }];

      if (url.includes("status=completed"))
        return { workflow_runs: baselineRuns };

      if (url.includes("head_sha=" + commit))
        return { workflow_runs: exactRuns };

      throw new Error("Unexpected URL: " + url);
    };

  const cancelledDependabot = {
    name: "Dependabot",
    app: { slug: "github-actions" },
    check_suite: { id: dependabotSuiteId },
    head_sha: commit,
    status: "completed",
    conclusion: "cancelled",
  };

  const inProgressDependabot = {
    ...cancelledDependabot,
    status: "in_progress",
    conclusion: null,
  };

  assert.deepEqual(
    await checkGithub(
      ".",
      commit,
      makeInvoke({
        exactRuns: [{ ...scan, id: 123 }],
        commitChecks: [...makeChecks(commit, 42), cancelledDependabot],
      }),
      { requireExact: true },
    ),
    { mode: "exact", commit, scanId: 123, checkSuiteId: 42 },
  );

  assert.deepEqual(
    await checkGithub(
      ".",
      commit,
      makeInvoke({
        exactRuns: [],
        commitChecks: [inProgressDependabot],
      }),
      { now: () => nowMs },
    ),
    {
      mode: "daily-baseline",
      commit,
      baselineCommit,
      baselineCompletedAt: freshAt,
      pendingExactRunUrl: null,
    },
  );

  for (const unverified of [
    [],
    [{ ...dependabotWorkflowRun, path: ".github/workflows/ci.yml" }],
    [{ ...dependabotWorkflowRun, event: "push" }],
    [{ ...dependabotWorkflowRun, head_sha: "b".repeat(40) }],
    [{ ...dependabotWorkflowRun, check_suite_id: 888 }],
  ]) {
    await assert.rejects(
      checkGithub(
        ".",
        commit,
        makeInvoke({
          exactRuns: [scan],
          commitChecks: [...makeChecks(commit, 42), cancelledDependabot],
          dynamicRuns: unverified,
        }),
        { requireExact: true },
      ),
      /Pending or failed check on release commit: Dependabot/u,
    );
  }
});

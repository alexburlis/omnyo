import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { RELEASES_REPOSITORY } from "../../packages/config/src/public-mac-release.mjs";

const execute = promisify(execFile);

const repo = "repos/" + RELEASES_REPOSITORY;

const workflow = repo + "/actions/workflows/codeql.yml";

const codeql = ["actions", "c-cpp", "javascript-typescript", "python"].map(
  (language) => "Analyze (" + language + ")",
);

const dependabotWorkflowPath = "dynamic/dependabot/dependabot-updates";

export const DEFAULT_BASELINE_MAX_AGE_MS = 36 * 60 * 60 * 1000;

export async function github(root, args) {
  const { stdout } = await execute("gh", args, {
    cwd: root,
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
  });

  return JSON.parse(stdout);
}

function isMainScan(run) {
  return (
    run.head_branch === "main" &&
    run.path === ".github/workflows/codeql.yml" &&
    ["push", "workflow_dispatch", "schedule"].includes(run.event) &&
    Number.isSafeInteger(run.check_suite_id)
  );
}

function requireCandidate(run, commit) {
  if (run.head_sha !== commit || !isMainScan(run))
    throw new Error("CodeQL run does not match the release commit on main");

  if (run.status === "completed" && run.conclusion !== "success")
    throw new Error(
      "Inspect and rerun the failed CodeQL scan: " + run.html_url,
    );

  return run;
}

async function latestScan(root, commit, invoke) {
  if (!/^[0-9a-f]{40}$/u.test(commit))
    throw new Error("Expected a full release SHA");

  const { workflow_runs: runs } = await invoke(root, [
    "api",
    workflow + "/runs?branch=main&head_sha=" + commit + "&per_page=1",
  ]);

  if (!Array.isArray(runs)) throw new Error("Invalid CodeQL workflow response");

  return runs.length ? requireCandidate(runs[0], commit) : null;
}

export async function ensureReleaseScan(root, commit, invoke = github) {
  const existing = await latestScan(root, commit, invoke);

  if (existing) return existing;

  const { workflow_run_id: id } = await invoke(root, [
    "api",
    "-H",
    "X-GitHub-Api-Version: 2026-03-10",
    workflow + "/dispatches",
    "-f",
    "ref=main",
  ]);

  if (!Number.isSafeInteger(id)) throw new Error("Missing CodeQL dispatch ID");

  const run = await invoke(root, ["api", repo + "/actions/runs/" + id]);

  return requireCandidate(run, commit);
}

function isDependabotCheckCandidate(run, commit) {
  return (
    run.head_sha === commit &&
    run.app?.slug === "github-actions" &&
    run.name === "Dependabot" &&
    Number.isSafeInteger(run.check_suite?.id) &&
    (run.status !== "completed" ||
      !["success", "neutral", "skipped"].includes(run.conclusion))
  );
}

function isIgnoredDependabotCheck(run, commit, ignoredDependabotSuites) {
  return (
    isDependabotCheckCandidate(run, commit) &&
    ignoredDependabotSuites.has(run.check_suite.id)
  );
}

async function dynamicDependabotSuites(root, commit, runs, invoke) {
  if (!runs.some((run) => isDependabotCheckCandidate(run, commit)))
    return new Set();

  const pages = await invoke(root, [
    "api",
    "--paginate",
    "--slurp",
    repo + "/actions/runs?head_sha=" + commit + "&event=dynamic&per_page=100",
  ]);

  const workflowRuns = (Array.isArray(pages) ? pages : [pages]).flatMap(
    (page) => (Array.isArray(page?.workflow_runs) ? page.workflow_runs : []),
  );

  const suites = new Set();

  for (const workflowRun of workflowRuns) {
    if (
      workflowRun.head_sha === commit &&
      workflowRun.path === dependabotWorkflowPath &&
      workflowRun.event === "dynamic" &&
      Number.isSafeInteger(workflowRun.check_suite_id)
    ) {
      suites.add(workflowRun.check_suite_id);
    }
  }

  return suites;
}

export function verifyCheckRuns(
  runs,
  commit,
  suite,
  ignoredDependabotSuites = new Set(),
) {
  for (const name of codeql)
    if (
      !runs.some(
        (run) =>
          run.name === name &&
          run.app?.slug === "github-actions" &&
          run.check_suite?.id === suite &&
          run.head_sha === commit &&
          run.conclusion === "success",
      )
    )
      throw new Error("Missing green check for release commit: " + name);

  for (const run of runs) {
    if (isIgnoredDependabotCheck(run, commit, ignoredDependabotSuites))
      continue;

    if (
      run.head_sha !== commit ||
      run.status !== "completed" ||
      !["success", "neutral", "skipped"].includes(run.conclusion)
    )
      throw new Error("Pending or failed check on release commit: " + run.name);
  }
}

function verifyCommitChecksDuringPendingCodeql(
  runs,
  commit,
  pendingScan,
  ignoredDependabotSuites = new Set(),
) {
  for (const run of runs) {
    if (isIgnoredDependabotCheck(run, commit, ignoredDependabotSuites))
      continue;

    if (run.head_sha !== commit)
      throw new Error("Pending or failed check on release commit: " + run.name);

    if (run.status === "completed") {
      if (!["success", "neutral", "skipped"].includes(run.conclusion))
        throw new Error(
          "Pending or failed check on release commit: " + run.name,
        );
      continue;
    }

    const isPendingExactCodeql =
      pendingScan &&
      run.app?.slug === "github-actions" &&
      run.check_suite?.id === pendingScan.check_suite_id &&
      codeql.includes(run.name);

    if (!isPendingExactCodeql)
      throw new Error("Pending or failed check on release commit: " + run.name);
  }
}

async function latestCompletedBaseline(
  root,
  invoke,
  { maxBaselineAgeMs, now },
) {
  const { workflow_runs: runs } = await invoke(root, [
    "api",
    workflow + "/runs?branch=main&status=completed&per_page=10",
  ]);

  if (!Array.isArray(runs)) throw new Error("Invalid CodeQL workflow response");

  const baseline = runs.find(
    (run) => isMainScan(run) && run.status === "completed",
  );

  if (!baseline) throw new Error("CodeQL baseline missing on main");

  if (baseline.conclusion !== "success")
    throw new Error(
      "Latest completed CodeQL baseline on main failed: " +
        (baseline.html_url ?? baseline.head_sha),
    );

  const completedAt =
    baseline.updated_at ?? baseline.run_started_at ?? baseline.created_at;

  const completedAtMs = Date.parse(completedAt ?? "");
  const currentMs = now();

  if (
    !Number.isFinite(completedAtMs) ||
    currentMs - completedAtMs > maxBaselineAgeMs ||
    completedAtMs > currentMs + 5 * 60_000
  )
    throw new Error(
      "Latest green CodeQL baseline on main is stale: " +
        (completedAt ?? "unknown"),
    );

  const baselinePages = await invoke(root, [
    "api",
    "--paginate",
    "--slurp",
    repo +
      "/commits/" +
      baseline.head_sha +
      "/check-runs?filter=latest&per_page=100",
  ]);

  const baselineRuns = baselinePages.flatMap((page) => page.check_runs);

  for (const name of codeql)
    if (
      !baselineRuns.some(
        (run) =>
          run.name === name &&
          run.app?.slug === "github-actions" &&
          run.check_suite?.id === baseline.check_suite_id &&
          run.head_sha === baseline.head_sha &&
          run.status === "completed" &&
          run.conclusion === "success",
      )
    )
      throw new Error("Missing green CodeQL baseline job on main: " + name);

  return baseline;
}

export async function checkGithub(root, commit, invoke = github, options = {}) {
  const {
    requireExact = false,
    maxBaselineAgeMs = DEFAULT_BASELINE_MAX_AGE_MS,
    now = Date.now,
  } = options;

  const prefix = repo + "/commits/" + commit;

  const [scan, pages, legacy] = await Promise.all([
    latestScan(root, commit, invoke),
    invoke(root, [
      "api",
      "--paginate",
      "--slurp",
      prefix + "/check-runs?filter=latest&per_page=100",
    ]),
    invoke(root, ["api", prefix + "/status"]),
  ]);

  if (
    legacy.sha !== commit ||
    (legacy.total_count !== 0 && legacy.state !== "success")
  )
    throw new Error("Commit status is pending or failed");

  const commitRuns = pages.flatMap((page) => page.check_runs);

  const ignoredDependabotSuites = await dynamicDependabotSuites(
    root,
    commit,
    commitRuns,
    invoke,
  );

  if (scan && scan.status === "completed" && scan.conclusion === "success") {
    verifyCheckRuns(
      commitRuns,
      commit,
      scan.check_suite_id,
      ignoredDependabotSuites,
    );

    return {
      mode: "exact",
      commit,
      scanId: scan.id ?? null,
      checkSuiteId: scan.check_suite_id,
    };
  }

  if (requireExact)
    throw new Error("CodeQL scan missing or pending for " + commit);

  verifyCommitChecksDuringPendingCodeql(
    commitRuns,
    commit,
    scan,
    ignoredDependabotSuites,
  );

  const baseline = await latestCompletedBaseline(root, invoke, {
    maxBaselineAgeMs,
    now,
  });

  return {
    mode: "daily-baseline",
    commit,
    baselineCommit: baseline.head_sha,
    baselineCompletedAt: baseline.updated_at ?? baseline.created_at ?? null,
    pendingExactRunUrl: scan?.html_url ?? null,
  };
}

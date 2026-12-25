import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { RELEASES_REPOSITORY } from "../../packages/config/src/public-mac-release.mjs";
import { checkGithub, github } from "./release-codeql.mjs";
import { DEFAULT_CI_APPEAR_GRACE_MS } from "./auto-release-machine.mjs";

const execFileAsync = promisify(execFile);

const REPO = `repos/${RELEASES_REPOSITORY}`;

const DEPENDABOT_WORKFLOW_PATH = "dynamic/dependabot/dependabot-updates";

const PASSING_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

const CODEQL_CHECK_NAMES = new Set(
  ["actions", "c-cpp", "javascript-typescript", "python"].map(
    (language) => `Analyze (${language})`,
  ),
);

export function isCiIgnoredPath(filePath) {
  return (
    filePath === "LICENSE" ||
    filePath.endsWith(".md") ||
    filePath.startsWith("docs/") ||
    filePath.startsWith(".github/ISSUE_TEMPLATE/")
  );
}

export function commitExpectsMainCi({ subject = "", changedFiles = [] }) {
  if (subject.startsWith("Release Omnyo ")) {
    return false;
  }

  if (changedFiles.length > 0 && changedFiles.every(isCiIgnoredPath)) {
    return false;
  }

  return true;
}

async function defaultReadCommitInfo(root, commit) {
  const [subjectResult, filesResult] = await Promise.all([
    execFileAsync("git", ["show", "-s", "--format=%s", commit], {
      cwd: root,
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
    }),
    execFileAsync(
      "git",
      [
        "diff-tree",
        "--no-commit-id",
        "--name-only",
        "-r",
        "-m",
        "--first-parent",
        commit,
      ],
      {
        cwd: root,
        timeout: 15_000,
        maxBuffer: 8 * 1024 * 1024,
      },
    ),
  ]);

  return {
    subject: subjectResult.stdout.trim(),
    changedFiles: filesResult.stdout
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean),
  };
}

function isDependabotCandidate(run, commit) {
  return (
    run.head_sha === commit &&
    run.app?.slug === "github-actions" &&
    run.name === "Dependabot" &&
    Number.isSafeInteger(run.check_suite?.id) &&
    (run.status !== "completed" || !PASSING_CONCLUSIONS.has(run.conclusion))
  );
}

async function dynamicDependabotSuites(root, commit, runs, invokeGithub) {
  if (!runs.some((run) => isDependabotCandidate(run, commit))) {
    return new Set();
  }

  const pages = await invokeGithub(root, [
    "api",
    "--paginate",
    "--slurp",
    `${REPO}/actions/runs?head_sha=${commit}&event=dynamic&per_page=100`,
  ]);

  const workflowRuns = (Array.isArray(pages) ? pages : [pages]).flatMap(
    (page) => (Array.isArray(page?.workflow_runs) ? page.workflow_runs : []),
  );

  const suites = new Set();

  for (const workflowRun of workflowRuns) {
    if (
      workflowRun.head_sha === commit &&
      workflowRun.path === DEPENDABOT_WORKFLOW_PATH &&
      workflowRun.event === "dynamic" &&
      Number.isSafeInteger(workflowRun.check_suite_id)
    ) {
      suites.add(workflowRun.check_suite_id);
    }
  }

  return suites;
}

export async function evaluateMainCi({
  root,
  commit,
  observedAtMs,
  now = Date.now,
  ciAppearGraceMs = DEFAULT_CI_APPEAR_GRACE_MS,
  invokeGithub = github,
  checkCodeql = checkGithub,
  readCommitInfo = defaultReadCommitInfo,
}) {
  if (!/^[a-f0-9]{40}$/u.test(commit ?? "")) {
    return { status: "failed", reason: `Invalid commit SHA: ${commit}` };
  }

  const info = await readCommitInfo(root, commit);
  const prefix = `${REPO}/commits/${commit}`;

  const [ciWorkflow, pages, legacy] = await Promise.all([
    invokeGithub(root, ["api", `${REPO}/actions/workflows/ci.yml`]),
    invokeGithub(root, [
      "api",
      "--paginate",
      "--slurp",
      `${prefix}/check-runs?filter=latest&per_page=100`,
    ]),
    invokeGithub(root, ["api", `${prefix}/status`]),
  ]);

  const ciWorkflowState =
    typeof ciWorkflow?.state === "string" ? ciWorkflow.state : "unknown";

  const ciExpected = ciWorkflowState === "active" && commitExpectsMainCi(info);

  if (legacy?.sha !== commit) {
    return { status: "failed", reason: "Commit status SHA mismatch" };
  }

  if (legacy.total_count !== 0) {
    if (legacy.state === "pending") {
      return { status: "pending", reason: "Legacy commit status pending" };
    }

    if (legacy.state !== "success") {
      return {
        status: "failed",
        reason: `Legacy commit status ${legacy.state}`,
      };
    }
  }

  const commitRuns = (Array.isArray(pages) ? pages : [pages]).flatMap((page) =>
    Array.isArray(page?.check_runs) ? page.check_runs : [],
  );

  const ignoredDependabotSuites = await dynamicDependabotSuites(
    root,
    commit,
    commitRuns,
    invokeGithub,
  );

  const activeRuns = commitRuns.filter(
    (run) =>
      !(
        isDependabotCandidate(run, commit) &&
        ignoredDependabotSuites.has(run.check_suite.id)
      ),
  );

  for (const run of activeRuns) {
    if (
      run.status === "completed" &&
      !PASSING_CONCLUSIONS.has(run.conclusion)
    ) {
      return {
        status: "failed",
        reason: `Check failed: ${run.name} (${run.conclusion})`,
      };
    }
  }

  if (ciExpected) {
    const ciRun = activeRuns.find(
      (run) =>
        run.head_sha === commit &&
        run.app?.slug === "github-actions" &&
        run.name === "CI (Node 22)",
    );

    if (!ciRun) {
      if (now() - observedAtMs < ciAppearGraceMs) {
        return {
          status: "pending",
          reason: "Waiting for CI (Node 22) check-run",
        };
      }

      return {
        status: "failed",
        reason: "CI (Node 22) check-run never appeared",
      };
    }

    if (ciRun.status !== "completed") {
      return {
        status: "pending",
        reason: `CI (Node 22) is ${ciRun.status}`,
      };
    }

    if (ciRun.conclusion !== "success") {
      return {
        status: "failed",
        reason: `CI (Node 22) concluded ${ciRun.conclusion}`,
      };
    }
  }

  for (const run of activeRuns) {
    const isCodeql =
      run.app?.slug === "github-actions" && CODEQL_CHECK_NAMES.has(run.name);

    if (!isCodeql && run.status !== "completed") {
      return {
        status: "pending",
        reason: `Waiting for check: ${run.name}`,
      };
    }
  }

  try {
    const codeqlResult = await checkCodeql(root, commit, invokeGithub);

    return {
      status: "green",
      ciExpected,
      ciWorkflowState,
      codeqlMode: codeqlResult?.mode ?? "unknown",
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    if (/pending/iu.test(message)) {
      return { status: "pending", reason: message };
    }

    return { status: "failed", reason: message };
  }
}

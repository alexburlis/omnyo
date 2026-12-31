import { RELEASES_REPOSITORY } from "../../packages/config/src/public-mac-release.mjs";
import { checkGithub, github } from "./release-codeql.mjs";

const REPO = `repos/${RELEASES_REPOSITORY}`;

const DEPENDABOT_WORKFLOW_PATH = "dynamic/dependabot/dependabot-updates";

const PASSING_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

const CODEQL_CHECK_NAMES = new Set(
  ["actions", "c-cpp", "javascript-typescript", "python"].map(
    (language) => `Analyze (${language})`,
  ),
);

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
  invokeGithub = github,
  checkCodeql = checkGithub,
}) {
  if (!/^[a-f0-9]{40}$/u.test(commit ?? "")) {
    return { status: "failed", reason: `Invalid commit SHA: ${commit}` };
  }

  const prefix = `${REPO}/commits/${commit}`;

  const [pages, legacy] = await Promise.all([
    invokeGithub(root, [
      "api",
      "--paginate",
      "--slurp",
      `${prefix}/check-runs?filter=latest&per_page=100`,
    ]),
    invokeGithub(root, ["api", `${prefix}/status`]),
  ]);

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

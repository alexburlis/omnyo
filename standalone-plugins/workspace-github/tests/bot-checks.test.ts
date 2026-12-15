import { expect, it } from "vitest";
import { readChecks, reconcile, WatchHold, failed } from "../bot-checks.js";

const sha = "a".repeat(40);

const repo = { id: 37, full_name: "acme/web" };

const ref = { repo: repo.full_name, number: 84, repositoryId: 37 };

const head = { sha, ref: "main", repo };

const time = "2026-10-14T01:00:00Z";

const pull = {
  number: 84,
  node_id: "PR_84",
  head,
  base: { repo },
  state: "open",
  draft: false,
  merged: false,
  updated_at: time,
};

const run = {
  id: 104,
  run_number: 14,
  workflow_id: 5,
  run_attempt: 1,
  head_branch: "main",
  head_repository: repo,
  head_sha: sha,
  status: "completed",
  conclusion: "failure",
  check_suite_id: 6,
};

function job(id: number, name: string, attempt = 1, conclusion: string | null = "failure") {
  return {
    id,
    name,
    run_id: run.id,
    run_attempt: attempt,
    head_sha: sha,
    status: conclusion ? "completed" : "queued",
    conclusion,
  };
}

const check = {
  id: 9,
  check_suite: { id: 29 },
  app: { id: 2, slug: "test" },
  name: "lint",
  head_sha: sha,
  started_at: time,
  status: "completed",
  conclusion: "failure",
};

const status = { id: 19, context: "lint", state: "failure", created_at: time };

function fixture() {
  const checkRuns: Array<Omit<typeof check, "conclusion"> & { conclusion: string | null }> = [
    structuredClone(check),
  ];

  const pages = {
    pull: structuredClone(pull),
    runs: { total_count: 1, workflow_runs: [structuredClone(run)] },
    jobs: { total_count: 2, jobs: [job(7, "A"), job(8, "B")] },
    checks: { total_count: 1, check_runs: checkRuns },
    statuses: [structuredClone(status)],
  };

  const get = async (path: string) => {
    if (path === "pulls/84") return pages.pull;

    if (path.startsWith("actions/runs?head_sha=" + sha)) return pages.runs;

    if (path.startsWith("actions/runs/104/jobs?filter=all")) return pages.jobs;

    if (path.startsWith("commits/" + sha + "/check-runs?")) return pages.checks;

    if (path.startsWith("commits/" + sha + "/statuses?")) return pages.statuses;
    throw Error(path);
  };

  return { pages, read: () => readChecks(ref, get) };
}

it("keeps a second job independently actionable across a partial rerun and rejects a delayed failure", async () => {
  const { pages, read } = fixture();
  const first = await read();
  expect(first.checks.map((c) => c.name).sort()).toEqual(["A", "B", "lint", "lint"]);
  pages.runs.workflow_runs[0]!.run_attempt = 2;
  pages.jobs.jobs.push(job(11, "A", 2, null));
  pages.jobs.total_count++;
  const second = reconcile(first, await read());
  expect(second.checks.find((c) => c.name === "A")).toMatchObject({
    attempt: 2,
    conclusion: "queued",
  });
  expect(second.checks.find((c) => c.name === "B")).toEqual(
    first.checks.find((c) => c.name === "B"),
  );
  expect(() => reconcile(second, first)).toThrow(WatchHold);
});

it("does not redate a missing job as fresh evidence when only its sibling reran", async () => {
  const { pages, read } = fixture();
  const first = await read();
  pages.jobs = { total_count: 1, jobs: [job(7, "A")] };
  const missing = await read();
  expect(() => reconcile(first, missing)).toThrow(WatchHold);
  pages.runs.workflow_runs[0]!.run_attempt = 2;
  pages.jobs.jobs = [job(11, "A", 2, "success")];
  const rerun = reconcile(first, await read());
  expect(rerun.checks.find((c) => c.name === "B")).toEqual(
    first.checks.find((c) => c.name === "B"),
  );
});

it("keeps check and status attempts independent through pending, success and failure", async () => {
  const { pages, read } = fixture();
  let current = await read();
  const initial = current;

  for (const [index, result] of ["pending", "success", "failure"].entries()) {
    const at = new Date(Date.parse(time) + (index + 1) * 1000).toISOString();
    pages.checks.check_runs = [
      {
        ...check,
        id: check.id + index + 1,
        started_at: at,
        status: result === "pending" ? "queued" : "completed",
        conclusion: result === "pending" ? null : result,
      },
    ];
    pages.statuses.unshift({ ...status, id: status.id + index + 1, state: result, created_at: at });
    current = reconcile(current, await read());
    const sameName = current.checks.filter((c) => c.name === "lint");
    expect(sameName.map((c) => c.provider)).toEqual(["check", "status"]);
    expect(sameName.map(failed)).toEqual([result === "failure", result === "failure"]);
    expect(sameName.map((c) => c.pending)).toEqual([result === "pending", result === "pending"]);
    expect(() => reconcile(current, initial)).toThrow(WatchHold);
  }
});

it("requires complete, source-bound evidence", async () => {
  const { pages, read } = fixture();
  pages.runs.total_count++;
  await expect(read()).rejects.toThrow(WatchHold);
  pages.runs.total_count--;
  pages.pull.head.repo = { ...repo, id: 38 };
  await expect(read()).rejects.toThrow(WatchHold);
});

it("tracks the current status by provider time and holds a conflicting or older revision", async () => {
  const { pages, read } = fixture();
  const earlier = await read();
  pages.statuses.unshift({
    ...status,
    id: 3,
    state: "pending",
    created_at: "2026-10-14T01:03:00Z",
  });
  const pending = reconcile(earlier, await read());
  expect(pending.checks.find((c) => c.provider === "status")).toMatchObject({
    id: 3,
    conclusion: "pending",
  });
  expect(() => reconcile(pending, earlier)).toThrow(WatchHold);
  pages.statuses.unshift({ ...status, id: 22, created_at: "2026-10-14T01:03:00Z" });
  await expect(read()).rejects.toThrow(WatchHold);
});

it("uses the workflow run number across runs, retains independent duplicate labels and rejects chronology conflicts", async () => {
  const { pages, read } = fixture();
  pages.runs.workflow_runs.unshift({ ...run, id: 430, run_number: 13, run_attempt: 12 });
  pages.runs.total_count++;
  pages.jobs.jobs.push(job(912, "A"));
  pages.jobs.total_count++;
  pages.checks.check_runs.push({ ...check, id: 11, app: { id: 12, slug: "different" } });
  pages.checks.total_count++;
  const { checks } = await read();
  expect(checks.filter((c) => c.name === "A").map((c) => c.id)).toEqual([7, 912]);
  expect(checks.filter((c) => c.provider === "check").map((c) => c.id)).toEqual([9, 11]);
  pages.runs.workflow_runs[0]!.run_number = 14;
  await expect(read()).rejects.toThrow(WatchHold);
});

it.each(["skipped", "neutral", "cancelled", "action_required", "success", "timed_out", "failure"])(
  "retains literal %s and qualifies only failed check revisions",
  async (conclusion) => {
    const { pages, read } = fixture();
    pages.checks.check_runs[0]!.conclusion = conclusion;
    const result = (await read()).checks.find((c) => c.provider === "check")!;
    expect(result.conclusion).toBe(conclusion);
    expect(failed(result)).toBe(conclusion === "failure" || conclusion === "timed_out");
  },
);

it("blocks a queued rerun with no assigned jobs and a merge ref", async () => {
  const { pages, read } = fixture();
  pages.runs.workflow_runs[0]!.run_attempt++;
  await expect(read()).rejects.toThrow(WatchHold);
  pages.pull.head.ref = "refs/pull/84/merge";
  await expect(read()).rejects.toThrow(/unverified/);
});

it("holds a partial rerun when two earlier jobs share its label", async () => {
  const { pages, read } = fixture();
  const first = await read();
  pages.jobs.jobs.push(job(55, "A"));
  pages.jobs.total_count++;
  pages.runs.workflow_runs[0]!.run_attempt++;
  pages.jobs.jobs.push(job(56, "A", 2));
  pages.jobs.total_count++;
  await expect(read()).rejects.toThrow(WatchHold);
  expect(first.checks.some(failed)).toBe(true);
});

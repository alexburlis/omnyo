import assert from "node:assert/strict";
import test from "node:test";
import { checkGithub, ensureReleaseScan } from "./lib/release-codeql.mjs";

const commit = "a".repeat(40);

const scan = {
  head_sha: commit,
  head_branch: "main",
  path: ".github/workflows/codeql.yml",
  event: "schedule",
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

test("retries reuse daily or manual work and never redispatch failures or unknown results", async () => {
  for (const run of [
    scan,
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

test("promotion only reads and requires a successful workflow with all four jobs from its own suite", async () => {
  const checks = ["actions", "c-cpp", "javascript-typescript", "python"].map(
    (language) => ({
      ...scan,
      name: "Analyze (" + language + ")",
      app: { slug: "github-actions" },
      check_suite: { id: 42 },
    }),
  );

  const verify = (runs, state = "success") =>
    checkGithub(".", commit, async (_, args) => {
      assert.ok(!args.includes("-f"));
      const url = args.at(-1);

      if (url.endsWith("/status"))
        return { sha: commit, total_count: 1, state };

      if (url.includes("/check-runs?")) return [{ check_runs: checks }];
      assert.match(url, /codeql\.yml\/runs\?/u);

      return { workflow_runs: runs };
    });

  await verify([scan]);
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

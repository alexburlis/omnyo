import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

const { parse } = createRequire(
  new URL("../apps/desktop/package.json", import.meta.url),
)("yaml");

async function workflow(name) {
  const url = new URL(`../.github/workflows/${name}.yml`, import.meta.url);

  return parse(await readFile(url, "utf8"));
}

test("Node CI only runs for ready, non-owner fork PRs targeting main", async () => {
  const ci = await workflow("ci");
  assert.deepEqual(Object.keys(ci.on), ["pull_request"]);
  assert.deepEqual(ci.on.pull_request.branches, ["main"]);
  assert.deepEqual(ci.on.pull_request.types, [
    "opened",
    "synchronize",
    "reopened",
    "ready_for_review",
  ]);
  assert.deepEqual(Object.keys(ci.jobs), ["ci"]);
  assert.deepEqual(ci.jobs.ci.if.split(/\s*&&\s*/u), [
    "github.event.pull_request.draft == false",
    "github.event.pull_request.head.repo.fork == true",
    "github.event.pull_request.head.repo.full_name != github.repository",
    "github.event.pull_request.user.login != github.repository_owner",
  ]);
  assert.deepEqual(ci.permissions, { contents: "read" });
  assert.equal(ci.jobs.ci.permissions, undefined);
  assert.equal(ci.jobs.ci.steps[0].with["persist-credentials"], false);
  assert.equal(ci.concurrency["cancel-in-progress"], true);
  assert.ok(ci.concurrency.group.includes("github.event.pull_request.number"));
});

test("CodeQL schedules all four analyses daily on main and still allows manual release scans", async () => {
  const codeql = await workflow("codeql");
  assert.deepEqual(codeql.on, {
    schedule: [{ cron: "17 4 * * *", timezone: "Europe/Berlin" }],
    workflow_dispatch: null,
  });
  assert.equal(codeql.jobs.analyze.if, "github.ref == 'refs/heads/main'");
  assert.deepEqual(codeql.jobs.analyze.strategy.matrix.language, [
    "actions",
    "c-cpp",
    "javascript-typescript",
    "python",
  ]);
});

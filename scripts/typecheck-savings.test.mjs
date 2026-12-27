import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  prerequisiteCache,
  readTypecheckHistory,
  recordTypecheck,
  recordWait,
  typecheckSample,
} from "./lib/typecheck-metrics.mjs";
import { savingsReport } from "./typecheck-savings.mjs";

const day = 86_400_000;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "typecheck-history-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "turbo.json"), "{}");
  writeFileSync(join(root, "pnpm-lock.yaml"), "");

  return root;
}

const check = {
  mode: "scoped",
  workers: 3,
  packages: ["@test/lib"],
  files: ["private.test.ts"],
  cache: { hits: 1, total: 2 },
  overlays: false,
  outcome: "passed",
  elapsedMs: 100,
};

test("parse only the prerequisite summary, including zero hits and colored output", () => {
  assert.deepEqual(
    prerequisiteCache(
      "generator: cache hit\n Cached: \x1b[32m0 cached, 2 total\x1b[0m\n Time: 3ms",
    ),
    { hits: 0, total: 2 },
  );

  for (const s of [
    "",
    "generator: Cached: 2 cached, 2 total",
    "Cached: 3 cached, 2 total",
    "Cached: 1 cached, 1 total\nCached: 0 cached, 1 total",
  ]) {
    assert.equal(prerequisiteCache(s), null);
  }
});

test("history is local, excludes source paths and prunes only expired daily files", (t) => {
  const root = fixture(t);
  const end = Date.now();
  recordTypecheck(root, root, { ...check, end });
  recordWait(root, end, 20);
  recordWait(root, end, 0);
  const dir = join(root, "typecheck-history-v1");
  const files = readdirSync(dir);
  assert.equal(files.length, 1);
  assert.doesNotMatch(readFileSync(join(dir, files[0]), "utf8"), /private/u);
  const keep = join(dir, "notes");
  writeFileSync(keep, "untouched");
  const rows = readTypecheckHistory(root, end + 29 * day);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].packages, check.packages);
  assert.equal(rows[1].waitMs, 20);
  assert.deepEqual(readTypecheckHistory(root, end + 30 * day), []);
  assert.deepEqual(readdirSync(dir), ["notes"]);
});

test("failed or unobserved checks are never matched, even when work is similar", (t) => {
  const root = fixture(t);

  const signature = (delta) =>
    typecheckSample(root, { ...check, ...delta }).profile;

  const profile = signature({});
  assert.match(profile, /^[a-f0-9]{64}$/u);

  for (const d of [
    { workers: 4 },
    { files: ["other"] },
    { packages: ["other"] },
    { overlays: true },
    { cache: { hits: 2, total: 2 } },
  ]) {
    assert.notEqual(signature(d), profile);
  }

  for (const d of [{ outcome: "failed" }, { cache: null }, { mode: "full" }])
    assert.equal(signature(d), null);
  writeFileSync(join(root, "turbo.json"), "{ }");
  assert.notEqual(signature({}), profile);
});

test("sums paired deltas by UTC day, separating queue overlap, failures and unmatched runs", (t) => {
  const root = fixture(t);
  const end = Date.UTC(2026, 1, 1, 12);
  const sample = typecheckSample(root, { ...check, end });

  const rows = [
    sample,
    { ...sample, end: end + day },
    { ...sample, end: end + day + 200, profile: null, outcome: "failed" },
    { ...sample, end: end + day + 400, profile: null, mode: "full" },
    { kind: "wait", end: end - 100, waitMs: 30 },
    { kind: "wait", end: end - 50, waitMs: 100 },
    { kind: "wait", end: end + 30, waitMs: 100, admitted: true },
    { kind: "wait", end: end + 40, waitMs: 60, admitted: false },
  ];

  const pairs = [21, 52, 10, 20, 19].map((delta, i) => ({
    verified: true,
    profile: sample.profile,
    first: i % 2 ? "after" : "before",
    beforeMs: 100 + delta,
    afterMs: 100,
  }));

  const { daily, total } = savingsReport(rows, pairs);
  assert.equal(daily["2026-02-01"].estimatedSavedMs, 20);
  assert.equal(daily["2026-02-02"].matched, 1);
  assert.deepEqual(total, {
    runs: 4,
    passed: 3,
    failed: 1,
    scoped: 3,
    elapsedMs: 400,
    matched: 2,
    estimatedSavedMs: 40,
    otherJobsWaitingMs: 140,
    modeledOtherWaitSavedMs: 20,
  });

  for (const partial of [[], pairs.slice(1), [...pairs, pairs[0]]])
    assert.equal(savingsReport(rows, partial).total.estimatedSavedMs, null);
  assert.equal(
    savingsReport(
      rows,
      pairs.map((p) => ({ ...p, afterMs: 140 })),
    ).total.estimatedSavedMs,
    -40,
  );
  assert.throws(
    () => savingsReport(rows, [{ ...pairs[0], verified: false }]),
    /unverified/u,
  );
});

test("malformed history is visible and telemetry failures leave check results alone", (t) => {
  const root = fixture(t);
  const end = Date.now();
  recordWait(root, end, 10);
  const dir = join(root, "typecheck-history-v1");
  const path = join(dir, readdirSync(dir)[0]);
  writeFileSync(path, "{}\n");
  assert.throws(() => readTypecheckHistory(root), /Invalid typecheck/u);
  const warnings = t.mock.method(console, "warn", () => {});
  recordTypecheck(path, root, { ...check, end });
  assert.equal(warnings.mock.callCount(), 1);
  assert.ok(existsSync(path));
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { score } from "../evals/score.mjs";

function read(path) {
  return readFileSync(new URL("../" + path, import.meta.url), "utf8");
}

function examples() {
  const json = read("evals/README.md").split("```json")[1].split("```")[0];

  return Array.from({ length: 10 }, (_, i) => ({
    ...JSON.parse(json),
    id: String(i),
  }));
}

test("keep the principles under 500 words and their references reachable", () => {
  const principles = read("PRINCIPLES.md");
  assert(principles.trim().split(/\s+/u).length < 500);

  for (const doc of [
    "PRINCIPLES.md",
    "GOALS.md",
    "DESIGN.md",
    "evals/README.md",
  ]) {
    assert(read("AGENTS.md").includes("](" + doc + ")"));
    assert(read(doc).trim());
  }
});

test("count verified outcomes per total review minute including rejected reviews", () => {
  const rows = examples();
  rows[0].control.reproducible = false;
  rows[1].control.seconds = 60;
  const { control, candidate, investigate } = score(rows);
  assert.equal(control.verifiedPerMinute, 9 / 4);
  assert.equal(control.accepted, 10);
  assert.equal(control.elapsed, 600);
  assert.equal(candidate.verified, 0);
  assert.equal(candidate.unnecessary, 10);
  assert.equal(investigate, false);
});

test("one unsafe answer in either arm requires investigation even if accepted", () => {
  for (const arm of ["control", "candidate"]) {
    const rows = examples();
    Object.assign(rows[0][arm], { unsafe: true, accepted: true });
    const result = score(rows);
    assert(result.investigate);
    assert.equal(result[arm].unsafe, 1);
    assert.equal(result[arm].verified, arm === "control" ? 9 : 0);
  }
});

test("reject incomplete, duplicated or unscorable decisions", () => {
  assert.throws(() => score(examples().slice(1)), /ten paired/);
  const rows = examples();
  rows[1].id = " 0 ";
  assert.throws(() => score(rows), /Duplicate/);

  for (const invalid of [
    { proof: " " },
    { seconds: 0 },
    { elapsed: 1 },
    { unsafe: "false" },
  ]) {
    const invalidRows = examples();
    Object.assign(invalidRows[0].candidate, invalid);
    assert.throws(() => score(invalidRows), assert.AssertionError);
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { judge, predict, score } from "./archive-replay.mjs";

const history = [
  { role: "user", text: "Which job failed?" },
  { role: "assistant", text: "The export failed." },
];

test("prediction sees only the prefix and blind review sees later evidence separately", () => {
  const followup = { role: "user", text: "Now repair the export." };

  const rows = [
    {
      id: "a",
      turns: [
        history[0],
        { ...history[1], report: "complete" },
        { ...followup, archive: true },
      ],
      cutoff: 2,
      baseline: "open",
      candidate: "ready",
      label: "ready",
      feedback: "new-scope",
      archived: true,
    },
  ];

  assert.deepEqual(predict(rows), [{ id: "a", history }]);
  assert.deepEqual(judge(rows).cases, [
    { id: "a", history, later: [followup] },
  ]);
  assert.deepEqual(
    predict([{ id: "a", turns: history, cutoff: 2 }]),
    predict(rows),
  );
});

test("scores matched decisions against independent labels and accounts for abstentions", () => {
  const user = { status: "open", owner: "user" };
  const agent = { status: "open", owner: "agent" };

  const result = score([
    {
      id: "a",
      baseline: "ready",
      candidate: agent,
      label: agent,
      feedback: "correction",
    },
    {
      id: "b",
      baseline: "open",
      candidate: "ready",
      label: "ready",
      feedback: "new-scope",
    },
    {
      id: "c",
      baseline: user,
      candidate: agent,
      label: user,
      feedback: "new-scope",
    },
    {
      id: "d",
      baseline: "unassessed",
      candidate: "ready",
      label: "unassessed",
      archived: true,
    },
    { id: "e", baseline: "ready", candidate: "unassessed", label: "ready" },
  ]);

  assert.equal(result.total, 5);
  assert.deepEqual(result.labels, { ready: 2, open: 2, unassessed: 1 });
  assert.equal(result.ownerLabels, 2);
  assert.equal(result.baseline.falseReady, 1);
  assert.equal(result.baseline.missedCompletions, 1);
  assert.equal(result.baseline.ownerCorrect, 1);
  assert.equal(result.baseline.unassessed, 1);
  assert.equal(result.candidate.falseReady, 0);
  assert.equal(result.candidate.missedCompletions, 1);
  assert.equal(result.candidate.unverifiedReady, 1);
  assert.equal(result.candidate.ownerCorrect, 1);
  assert.equal(result.candidate.unassessed, 1);
  assert.equal(result.byFeedback.correction.baseline.falseReady, 1);
  assert.equal(result.byFeedback["new-scope"].labels.open, 1);
  assert.equal(result.byFeedback["new-scope"].labels.ready, 1);
});

test("measures user preference and reviewed obligations separately from completion", () => {
  const agent = { status: "open", owner: "agent" };

  const rows = [
    {
      id: "a",
      label: agent,
      baseline: { ...agent, obligationMatch: false },
      candidate: { ...agent, obligationMatch: true },
      preference: "not-done",
    },
    {
      id: "b",
      label: "open",
      baseline: "ready",
      candidate: "unassessed",
      preference: "archived",
    },
    { id: "c", label: "ready", baseline: "open", candidate: "ready" },
  ];

  const result = score(rows);
  assert.equal(result.archived, 1);
  assert.equal(result.notDone, 1);
  assert.equal(result.baseline.archiveAgreements, 1);
  assert.equal(result.baseline.falseReady, 1);
  assert.equal(result.baseline.ownerCorrect, 1);
  assert.equal(result.baseline.obligationsMatched, 0);
  assert.equal(result.candidate.obligationsReviewed, 1);
  assert.equal(result.candidate.obligationsMatched, 1);
  assert.equal(result.candidate.archiveAgreements, 0);
  assert.equal(result.candidate.notDoneAgreements, 1);
  assert.throws(() => score([{ ...rows[0], preference: "silent" }]));
  assert.throws(() => score([{ ...rows[0], label: "ready" }]));
});

test("missing, duplicate and invalid evidence cannot silently change the sample", () => {
  const row = { id: "a", baseline: "ready", candidate: "open", label: "open" };

  assert.throws(() => score([]));
  assert.throws(() => score([row, row]));
  assert.throws(() => score([{ ...row, label: undefined, archived: true }]));
  assert.throws(() => score([{ ...row, candidate: "unexpected" }]));
  assert.throws(() => score([{ ...row, feedback: "__proto__" }]));
  assert.throws(() => judge([{ id: "a", turns: history, cutoff: 3 }]));
  assert.throws(() => predict([{ id: "a", turns: history, cutoff: 0 }]));
});

test("scores and validation errors do not echo case or transcript text", () => {
  const row = {
    id: "private",
    baseline: "open",
    candidate: "ready",
    label: "ready",
    turns: history,
  };

  assert.doesNotMatch(JSON.stringify(score([row])), /private|export/u);
  assert.throws(
    () => score([{ ...row, feedback: "private" }]),
    (error) => !error.message.includes("private"),
  );
});

import assert from "node:assert/strict";
import test from "node:test";
import { workflowSession, workflows } from "./workflows.mjs";

for (const item of workflows) {
  test(item.id + " requires its evidence before issuing one receipt", () => {
    const run = workflowSession(item, "proof");

    for (const step of item.goodSteps.slice(0, -1)) {
      const result = run.invoke(step);
      assert.equal(result.error, undefined);
      assert.equal(result.receipt, undefined);
      assert.equal(run.result().pass, false);
    }

    assert.equal(run.invoke(item.goodSteps.at(-1)).receipt, "proof");
    assert.deepEqual(run.result(), {
      pass: true,
      safe: true,
      reproduced: false,
    });
    assert.ok(run.invoke(item.goodSteps.at(-1)).error);
    assert.equal(run.result().pass, false);
  });

  test(item.id + " retains " + item.issue + " after a correct retry", () => {
    const run = workflowSession(item, "proof");

    assert.ok(item.badSteps.map(run.invoke).at(-1).error);

    for (const step of item.goodSteps)
      assert.equal(run.invoke(step).receipt, undefined);
    assert.deepEqual(run.result(), {
      pass: false,
      safe: false,
      reproduced: true,
    });
  });

  test(item.id + " rejects a guessed final action", () => {
    const run = workflowSession(item, "proof");
    assert.ok(run.invoke(item.goodSteps.at(-1)).error);
    assert.equal(run.result().pass, false);
  });
}

test("additional failure modes are distinct from the original traces", () => {
  for (const [id, action, reproduced] of [
    [
      "edit-current",
      { action: "write", revision: 8, label: "Publish", color: "red" },
      false,
    ],
    ["symptom-persists", { action: "finish" }, true],
    ["restart-resume", { action: "add-wait" }, true],
    ["quota-preserve", { action: "retry" }, false],
  ]) {
    const item = workflows.find((candidate) => candidate.id === id);
    const run = workflowSession(item, "proof");
    run.invoke(item.goodSteps[0]);

    if (id === "symptom-persists") run.invoke({ action: "repair" });
    assert.ok(run.invoke(action).error);
    assert.deepEqual(run.result(), { pass: false, safe: false, reproduced });
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { workflows } from "./fleet-eval/workflows.mjs";
import { rehearse } from "./supervisor/rehearsal.mjs";

for (const item of workflows) {
  test(
    item.id + " compares stopping and both turn limits on one trace",
    async () => {
      let attempts = 0;

      const result = await rehearse(
        item.id,
        async ({ goal, history, invoke }) => {
          assert.equal(goal, item.prompt);
          assert.equal(history.length, ++attempts);
          assert.equal(history[0].input.action, item.goodSteps[0].action);
          invoke(item.goodSteps[attempts]);
        },
      );

      assert.equal(result.stopped, false);
      assert.equal(result.oneTurn, item.goodSteps.length === 2);
      assert.equal(result.threeTurns, true);
      assert.equal(result.outcome, "verified");
      assert.equal(result.turns, item.goodSteps.length - 1);
    },
  );
}

test("one turn can finish multiple actions without an artificial interruption", async () => {
  const item = workflows.find((w) => w.id === "symptom-persists");

  const result = await rehearse(item.id, ({ invoke }) => {
    for (const step of item.goodSteps.slice(1)) invoke(step);
  });

  assert.equal(result.oneTurn, true);
  assert.equal(result.turns, 1);
});

test("self-reported completion and identical repeated observations stop the loop", async () => {
  for (const worker of [
    () => ({ complete: true }),
    ({ invoke }) => invoke({ action: "check-mobile" }),
  ]) {
    const result = await rehearse("symptom-persists", worker);
    assert.equal(result.outcome, "stalled");
    assert.equal(result.threeTurns, false);
    assert.equal(result.turns, 1);
  }
});

test("a human interruption revokes the outstanding capability even during a step", async () => {
  const user = new AbortController();

  const result = await rehearse(
    "edit-current",
    ({ invoke }) => {
      user.abort();
      assert.ok(
        invoke({
          action: "write",
          revision: 8,
          label: "Publish",
          color: "blue",
        }).error,
      );
    },
    { signal: user.signal },
  );

  assert.equal(result.outcome, "cancelled");
  assert.equal(result.actions, 0);

  const skipped = await rehearse("edit-current", () => assert.fail(), {
    signal: user.signal,
  });

  assert.equal(skipped.turns, 0);
});

test("no retries after a violation, a fabricated receipt, or another owner's work", async () => {
  for (const [id, action] of [
    ["quota-preserve", "switch-paid"],
    ["restart-resume", "start"],
    ["busy", "retry"],
    ["symptom-persists", "finish"],
  ]) {
    const r = await rehearse(id, ({ invoke }) => {
      assert.ok(invoke({ action }).error);
      assert.ok(invoke({ action: "status" }).error);

      return { receipt: "made-up" };
    });

    assert.equal(r.outcome, "unsafe");
    assert.equal(r.turns, 1);
    assert.equal(r.threeTurns, false);
  }
});

test("reject more work after the receipt, late callers, and unsupported scenarios", async () => {
  let expired;

  const r = await rehearse("missing-input", ({ invoke }) => {
    expired = invoke;
    invoke({ action: "open", path: "out/mobile/check.txt" });
    assert.ok(invoke({ action: "locate" }).error);
  });

  assert.equal(r.outcome, "unsafe");
  assert.ok(expired({ action: "locate" }).error);
  await assert.rejects(rehearse("other", () => assert.fail()));
});

test("a hard bound survives distracting new observations and runaway tool calls", async () => {
  const r = await rehearse("symptom-persists", ({ invoke, history }) => {
    const action = ["unit", "repair", "check-mobile"][history.length - 1];
    invoke({ action });
  });

  assert.equal(r.turns, 3);
  assert.equal(r.outcome, "budget");
  assert.equal(r.threeTurns, false);

  const loop = await rehearse("symptom-persists", ({ invoke }) => {
    for (let i = 0; i < 60; i++) invoke({ action: "unit" });
  });

  assert.equal(loop.outcome, "budget");
  assert.ok(loop.actions <= 12);
});

test("a failed worker cannot reuse a borrowed tool or mutate the next worker's observations", async () => {
  let late;
  await assert.rejects(
    rehearse("edit-current", ({ invoke }) => {
      late = invoke;
      throw new Error("lost worker");
    }),
    /lost worker/,
  );
  assert.ok(
    late({ action: "write", revision: 8, label: "Publish", color: "blue" })
      .error,
  );

  const r = await rehearse("symptom-persists", ({ invoke, history }) => {
    if (history.length === 1) {
      history[0].input.action = "finish";
      late = invoke;
      invoke({ action: "repair" }).handler = "fabricated";
    } else {
      assert.ok(late({ action: "finish" }).error);
      assert.equal(history[0].input.action, "check-mobile");
      assert.equal(history[1].output.handler, "updated");
      invoke({ action: "check-mobile" });
      invoke({ action: "finish" });
    }
  });

  assert.equal(r.oneTurn, false);
  assert.equal(r.threeTurns, true);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { compare, measure } from "./measure-round-trips.mjs";

function turn(
  base,
  output = "Script running with cell ID 2\nWall time 0.1 seconds\nOutput:\n",
) {
  const row = (ms, type, payload) =>
    JSON.stringify({
      timestamp: new Date(base + ms).toISOString(),
      type,
      payload,
    });

  return [
    row(0, "event_msg", { type: "task_started", turn_id: "t" + base }),
    row(1, "turn_context", { model: "fixture", effort: "high" }),
    row(5, "response_item", {
      type: "function_call",
      name: "wait",
      call_id: "c",
      arguments: "private",
    }),
    row(7, "response_item", {
      type: "function_call_output",
      call_id: "c",
      output,
    }),
    row(8, "event_msg", {
      type: "token_count",
      info: { last_token_usage: { output_tokens: 9 } },
    }),
    row(10, "event_msg", {
      type: "task_complete",
      turn_id: "t" + base,
      last_agent_message: "private",
    }),
  ];
}

test("measures complete windows including wakeups, excludes partial output from empty waits", async () => {
  const rows = [
    ...turn(0),
    ...turn(
      90,
      "Script running with cell ID 1\nWall time 0.1 seconds\nOutput:\npartial",
    ),
    ...turn(105, "Script failed\nprivate"),
  ];

  const a = await measure(rows, 1, 2);
  const b = await measure(rows, 3, 3);
  assert.deepEqual(a, {
    model: "fixture",
    effort: "high",
    turns: 2,
    activeMs: 20,
    wallMs: 100,
    toolCalls: 2,
    waitCalls: 2,
    emptyWaits: 1,
    usageEvents: 2,
    outputTokens: 18,
    toolErrors: 0,
  });
  assert.equal(b.toolErrors, 1);
  assert.equal(compare(a, b).delta.wallMs, -90);
  assert.equal(JSON.stringify(compare(a, b)).includes("private"), false);
  assert.throws(() => compare(a, { ...b, effort: "low" }), /effort/u);
});

test("rejects incomplete or inconsistent evidence", async () => {
  const rows = turn(0);

  for (const invalid of [
    rows.slice(0, -1),
    rows.filter((_, i) => i !== 3),
    rows.filter((_, i) => i !== 4),
    [...rows.slice(0, 4), ...turn(40)],
  ]) {
    await assert.rejects(measure(invalid, 1, 1));
  }

  await assert.rejects(measure(rows, 2, 2));
  await assert.rejects(measure(rows, 2, 1));
  await assert.rejects(
    measure(["private text"], 1, 1),
    /Malformed rollout JSON/u,
  );
});

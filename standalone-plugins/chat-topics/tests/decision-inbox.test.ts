import assert from "node:assert/strict";
import test from "node:test";
import { decisionGroups } from "../lib/decision-inbox.ts";
import { entry, question, snapshot, waiting } from "./inbox-fixtures.ts";

test("keeps decisions across projects in server order, including questions during work and owner waits", () => {
  const ask = entry("ask", { card: question("q") });

  const working = entry("working", {
    projectId: "other",
    state: "working",
    card: question("optional", { questionMode: "optional" }),
  });

  const blocked = entry("blocked", { state: "blocked" });
  const failed = entry("failed", { state: "failed" });
  const done = entry("done");
  const ready = entry("ready", { archiveReady: true });
  const report = waiting("report", { group: "on-you" });
  assert.deepEqual(
    decisionGroups(
      snapshot({
        inbox: [ask, failed, ready, working, done, blocked],
        running: [entry("busy", { view: "running" })],
        waiting: [waiting("event"), report],
        shelf: [entry("parked", { shelved: true })],
      }),
    ),
    { need: [ask, working, blocked, report], failed: [failed], finished: [done], ready: [ready] },
  );
});

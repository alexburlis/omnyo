import { describe, expect, test } from "vitest";

import { analyzeFlow, isExceptionTrigger } from "../../src/ui/graph/flow.js";
import {
  createGithubWatcherDraft,
  createReleaseLoopDraft,
  createSentryAutoSolveDraft,
} from "../../templates/index.js";

function primaryIds(tier: ReadonlyMap<string, string>): string[] {
  return [...tier.entries()].flatMap(([id, value]) => (value === "primary" ? [id] : [])).sort();
}

describe("analyzeFlow", () => {
  test("GitHub watcher keeps the poll and dispatch loop as its main path", () => {
    const draft = createGithubWatcherDraft({ machineId: "mch_flow" });
    const flow = analyzeFlow(draft);

    expect(primaryIds(flow.tier)).toEqual(
      [
        "tr_already_active",
        "tr_dispatched",
        "tr_found",
        "tr_idle",
        "tr_unroutable",
        "tr_wake_manual",
        "tr_wake_timer",
      ].sort(),
    );
    expect([...flow.offPath].sort()).toEqual(["handle-error", "needs-person"]);
    expect(flow.secondaryOut.get("check-events")).toBe(2);
    expect(flow.secondaryOut.get("dispatch-project")).toBe(2);
    expect(flow.tier.size).toBe(draft.transitions.length);
  });

  test("release loop keeps its success loop and promotion lane primary", () => {
    const flow = analyzeFlow(createReleaseLoopDraft({ machineId: "mch_flow" }));
    const primary = primaryIds(flow.tier);

    expect(primary).toEqual(
      expect.arrayContaining(["tr_new_source", "tr_gate_ok", "tr_build_ok", "tr_promote"]),
    );
    expect(primary).not.toContain("tr_gate_red");
    expect(primary).not.toContain("tr_gate_timeout");
    expect(flow.offPath.has("fixer-agent")).toBe(true);
    expect(flow.offPath.has("waiting")).toBe(false);
  });

  test("every secondary Sentry transition is an exception or leaves the main path", () => {
    const draft = createSentryAutoSolveDraft({ machineId: "mch_flow" });
    const flow = analyzeFlow(draft);

    for (const edge of draft.transitions) {
      if (flow.tier.get(edge.id) !== "secondary") continue;

      expect(isExceptionTrigger(edge.trigger) || flow.offPath.has(edge.from)).toBe(true);
    }

    expect(flow.offPath.has("watch")).toBe(false);
    expect(flow.offPath.has("handle-error")).toBe(true);
  });

  test("an unknown initial state classifies nothing as secondary", () => {
    const draft = createGithubWatcherDraft({ machineId: "mch_flow" });
    const flow = analyzeFlow({ ...draft, initialStateId: "missing" });

    expect([...flow.tier.values()].every((value) => value === "primary")).toBe(true);
    expect(flow.offPath.size).toBe(0);
  });

  test("failing result outcomes are exceptions; ordinary ones are not", () => {
    expect(isExceptionTrigger({ kind: "result", outcome: "checks-failed" })).toBe(true);
    expect(isExceptionTrigger({ kind: "result", outcome: "not-reproducible" })).toBe(true);
    expect(isExceptionTrigger({ kind: "result", outcome: "cannot-fix" })).toBe(true);
    expect(isExceptionTrigger({ kind: "result", outcome: "pr-opened" })).toBe(false);
    expect(isExceptionTrigger({ kind: "result", outcome: "event-found" })).toBe(false);
    expect(isExceptionTrigger({ kind: "timed-out" })).toBe(true);
    expect(isExceptionTrigger({ kind: "succeeded" })).toBe(false);
  });
});

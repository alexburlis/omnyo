import { expect, it } from "vitest";
import {
  housekeepingStageBudget,
  hasHousekeepingBudget,
} from "./housekeeping-budget.js";
import type {
  HousekeepingRun,
  HousekeepingStage,
} from "./housekeeping-contract.js";

function receipt(
  name: string,
  items: number | null,
  bytes: number | null,
): HousekeepingStage {
  return { name, items, bytes, state: "complete", reason: null };
}

function run(budgetTurn?: number): HousekeepingRun {
  return {
    id: "fixture",
    mode: "apply",
    state: "completed",
    registrationRevision: 1,
    bindingsDigest: null,
    startedAt: 0,
    finishedAt: null,
    budgetTurn,
    budget: { maxItems: 10, maxBytes: 10, budgetSeconds: 10 },
    stages: [],
    reserved: { items: 0, bytes: 0 },
    reason: null,
  };
}

it("services each saturated stage across three turns even at mismatched indivisible limits", () => {
  const stages = [
    "process-private-temp",
    "local-policy",
    "unused-plugin-artifacts",
  ] as const;

  for (const maxItems of [1, 2, 3, 10]) {
    for (const maxBytes of [1, 2, 3, 11]) {
      for (const budgetSeconds of [1, 2, 3, 12]) {
        const served = new Set<string>();

        for (const turn of [0, 1, 2]) {
          const r = run(turn);
          r.budget = { maxItems, maxBytes, budgetSeconds };
          let now = 0;

          for (const stage of stages) {
            const grant = housekeepingStageBudget(r, stage, now);

            if (!hasHousekeepingBudget(grant)) continue;
            served.add(stage);
            r.stages.push(receipt(stage, grant.maxItems, grant.maxBytes));
            now += grant.budgetSeconds * 1000;
          }

          expect(
            r.stages.reduce((sum, s) => sum + (s.items ?? 0), 0),
          ).toBeLessThanOrEqual(maxItems);
          expect(
            r.stages.reduce((sum, s) => sum + (s.bytes ?? 0), 0),
          ).toBeLessThanOrEqual(maxBytes);
          expect(now).toBeLessThanOrEqual(budgetSeconds * 1000);
        }

        expect(served.size).toBe(stages.length);
      }
    }
  }
});

it("charges unknown local totals once, honors larger measured totals and treats legacy limits conservatively", () => {
  const r = run(0);
  r.stages = [
    receipt("process-private-temp", 1, 1),
    receipt("verified-extracts", 1, null),
    receipt("periodic", null, 2),
  ];
  const cache = () => housekeepingStageBudget(r, "unused-plugin-artifacts", 0);
  expect(cache()).toMatchObject({ maxItems: 3, maxBytes: 3 });
  r.stages.push(receipt("cold-cache", 9, 7));
  expect(cache()).toMatchObject({ maxItems: 0, maxBytes: 0 });
  delete r.budgetTurn;
  r.stages = [receipt("process-private-temp", null, 2)];
  expect(cache()).toMatchObject({ maxItems: 0, maxBytes: 8 });
  expect(hasHousekeepingBudget(cache())).toBe(false);
});

it("preserves the registered policy's long-stage admission and accounts independent native receipts outside the shared cap", () => {
  const r = run(0);
  r.budget.budgetSeconds = 900;
  expect(
    housekeepingStageBudget(r, "process-private-temp", 0).budgetSeconds,
  ).toBe(60);
  expect(housekeepingStageBudget(r, "local-policy", 60_000).budgetSeconds).toBe(
    780,
  );
  r.stages = [
    receipt("process-private-temp", 4, 4),
    receipt("cold-cache", 3, 3),
    receipt("simulators", 900, 900),
    receipt("dev-caches", 900, 900),
    receipt("docker", null, null),
  ];
  expect(
    housekeepingStageBudget(r, "unused-plugin-artifacts", 840_000),
  ).toEqual({ maxItems: 3, maxBytes: 3, budgetSeconds: 60 });
});

import { NATIVE_HOUSEKEEPING_STAGES } from "./housekeeping/types.js";
import type {
  HousekeepingBudget,
  HousekeepingRun,
  HousekeepingStage,
} from "./housekeeping-contract.js";

export const independentAdapterStages = [
  "simulators",
  "devtools",
  "worktrees",
  "trace-retention",
  "docker",
  "docker-kasten",
  "apple-storage",
  "closed-logs",
  "review-inventory",
  "storage-watch",
  "resource-watchdog",
  "runtime-discovery",
];

const independentLocalStages = new Set<string>([
  ...independentAdapterStages,
  ...NATIVE_HOUSEKEEPING_STAGES,
]);

type BudgetStage =
  | "process-private-temp"
  | "local-policy"
  | "unused-plugin-artifacts";

function charged(
  stages: HousekeepingStage[],
  key: "items" | "bytes",
  allowance: number,
) {
  const measured = stages.reduce((sum, stage) => sum + (stage[key] ?? 0), 0);

  return stages.some((stage) => stage[key] === null)
    ? Math.max(allowance, measured)
    : measured;
}

export function housekeepingStageBudget(
  run: HousekeepingRun,
  stage: BudgetStage,
  now: number,
): HousekeepingBudget {
  const registered = run.registrationRevision !== null;
  const count = registered ? 3 : 2;
  const turn = run.budgetTurn ?? 0;

  const index =
    stage === "process-private-temp"
      ? 0
      : stage === "local-policy"
        ? 1
        : count - 1;

  function share(total: number, i: number) {
    const rank = (i + count - turn) % count;

    return Math.floor(total / count) + Number(rank < total % count);
  }

  const temp = run.stages.filter(
    (entry) => entry.name === "process-private-temp",
  );

  const local = run.stages.filter(
    (entry) =>
      ![
        "process-private-temp",
        "managed-scratch",
        "unused-plugin-artifacts",
      ].includes(entry.name) &&
      (run.budgetTurn === undefined || !independentLocalStages.has(entry.name)),
  );

  function remaining(total: number, key: "items" | "bytes") {
    const tempAllowance =
      run.budgetTurn === undefined ? total : share(total, 0);

    if (index === 0) return tempAllowance;
    const afterTemp = total - charged(temp, key, tempAllowance);

    const cacheShare =
      run.budgetTurn === undefined ? 0 : share(total, count - 1);

    const localAllowance = Math.max(0, afterTemp - cacheShare);

    if (stage === "local-policy") return localAllowance;

    return Math.max(0, afterTemp - charged(local, key, localAllowance));
  }

  const seconds = run.budget.budgetSeconds;
  let deadlineSeconds = seconds;

  if (run.budgetTurn !== undefined) {
    if (index === 0) deadlineSeconds = Math.min(60, share(seconds, 0));
    else if (stage === "local-policy")
      deadlineSeconds -= Math.min(60, share(seconds, count - 1));
  }

  const elapsed = Math.max(0, now - run.startedAt);

  return {
    maxItems: remaining(run.budget.maxItems, "items"),
    maxBytes: remaining(run.budget.maxBytes, "bytes"),
    budgetSeconds: Math.max(0, Math.ceil(deadlineSeconds - elapsed / 1000)),
  };
}

export function hasHousekeepingBudget(budget: HousekeepingBudget) {
  return budget.maxItems > 0 && budget.maxBytes > 0 && budget.budgetSeconds > 0;
}

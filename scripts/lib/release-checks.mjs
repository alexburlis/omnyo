export const workerMinutes = 38;

export const checks = [
  ["exec", "oxlint", "--config", ".oxlintrc.json", "."],
  [
    "exec",
    "turbo",
    "run",
    "lint",
    "--filter=@omnyo/relay",
    "--filter=./standalone-plugins/*",
    "--concurrency=4",
    "--output-logs=errors-only",
  ],
  [
    "exec",
    "turbo",
    "run",
    "typecheck",
    "--filter=./apps/*",
    "--filter=./packages/*",
    "--filter=./plugins/*",
    "--filter=./standalone-plugins/*",
    "--output-logs=errors-only",
  ],
  [
    "exec",
    "turbo",
    "run",
    "build",
    "--filter=@omnyo/cli",
    "--output-logs=errors-only",
  ],
  ["test:scripts"],
  ["--filter", "omnyo-app", "test", "test/app-update-npm-revision.test.ts"],
  [
    "--filter",
    "@omnyo/db",
    "exec",
    "vitest",
    "run",
    "test/query-plans.test.ts",
    "test/migration-journal.test.ts",
    "test/data/retained-event-outputs.test.ts",
  ],
  [
    "--filter",
    "@omnyo/server",
    "exec",
    "vitest",
    "run",
    "test/services/retained-output-sweeps.test.ts",
  ],
];

export const workerGroups = {
  packages: [3, 2, 1],
  tests: [0, 5, 6, 7],
};

export function workerChecks(group) {
  if (group === "all") return Object.values(workerGroups).flat();

  if (!Object.hasOwn(workerGroups, group))
    throw new Error("Unknown worker group");

  return workerGroups[group];
}

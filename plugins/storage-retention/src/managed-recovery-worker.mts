import { createManagedHost } from "./managed-host.js";

const [operation, dataDir, homeDirectory, input] = process.argv.slice(2);

if (
  (operation !== "quarantine" && operation !== "allocate") ||
  dataDir === undefined ||
  homeDirectory === undefined ||
  input === undefined
) {
  throw new Error("Missing managed recovery fixture arguments");
}

const keepalive = setInterval(() => {}, 1_000);

try {
  const host = createManagedHost({
    dataDir,
    homeDirectory,
    inspectProcesses: async () => ({ kind: "idle" }),
    fault: async (stage, id) => {
      if (operation === "quarantine" && stage === "after-intent") {
        process.send?.("durable-intent");
      } else if (
        operation === "allocate" &&
        stage === "after-allocation-payload"
      ) {
        process.send?.(id);
      } else {
        return;
      }

      await new Promise(() => {});
    },
  });

  if (operation === "quarantine") {
    await host.managedTransition(JSON.parse(input));
  } else {
    await host.managedAllocate(JSON.parse(input));
  }
} finally {
  clearInterval(keepalive);
}

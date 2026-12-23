import { Worker, type WorkerOptions } from "node:worker_threads";

const SOURCE_WORKER = `
  const { parentPort, workerData } = require("node:worker_threads");
  (async () => {
    const { register } = await import(workerData.api);
    register();
    await import(workerData.entry);
  })().catch((error) => {
    if (workerData.bootError === undefined) throw error;
    parentPort.postMessage(workerData.bootError);
  });
`;

export function createSourceWorker(
  entry: URL,
  options: {
    env: NonNullable<WorkerOptions["env"]>;
    workerData?: Record<string, unknown>;
    bootError?: { type: "boot-error" };
    resourceLimits?: WorkerOptions["resourceLimits"];
  },
): Worker {
  return new Worker(SOURCE_WORKER, {
    eval: true,
    execArgv: ["--conditions=source"],
    env: options.env,
    ...(options.resourceLimits !== undefined
      ? { resourceLimits: options.resourceLimits }
      : {}),
    workerData: {
      ...options.workerData,
      api: import.meta.resolve("tsx/esm/api"),
      entry: entry.href,
      bootError: options.bootError,
    },
  });
}

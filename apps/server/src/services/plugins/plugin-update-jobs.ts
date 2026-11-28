import type {
  PluginApplyUpdateResult,
  PluginUpdateJob,
} from "@omnyo/server-contract";
import { withPluginUpdateProgress } from "./plugin-update-progress.js";
import { createSingleRunnerJobQueue } from "./single-runner-job-queue.js";

interface UpdateJobExtra {
  run: () => Promise<PluginApplyUpdateResult>;
}

export interface PluginUpdateJobs {
  start(args: {
    pluginId: string;
    displayName: string;
    run: () => Promise<PluginApplyUpdateResult>;
  }): PluginUpdateJob;
  settled(id: string): Promise<PluginUpdateJob> | undefined;
  get(id: string): PluginUpdateJob | undefined;
  list(): PluginUpdateJob[];
}

export function createPluginUpdateJobs(deps: {
  notifyChanged: () => void;
  now?: () => number;
}): PluginUpdateJobs {
  const queue = createSingleRunnerJobQueue<PluginUpdateJob, UpdateJobExtra>({
    notifyChanged: deps.notifyChanged,
    now: deps.now,
    isQueued: (job) => job.state === "queued",
    isActive: (job) => job.state === "queued" || job.state === "running",
    execute(entry, update) {
      const { id, pluginId, displayName } = entry.job;
      const base = { id, pluginId, displayName };
      update({ ...base, state: "running", phase: "preparing" });

      return withPluginUpdateProgress(
        (phase) => update({ ...base, state: "running", phase }),
        async () => entry.extra.run(),
      ).then(
        (result) => update({ ...base, state: "completed", result }),
        (error: unknown) =>
          update({
            ...base,
            state: "failed",
            error: error instanceof Error ? error.message : String(error),
          }),
      );
    },
  });

  return {
    start({ pluginId, displayName, run }) {
      return queue.enqueue({
        key: pluginId,
        createJob: (id) => ({ id, pluginId, displayName, state: "queued" }),
        extra: { run },
      });
    },
    settled: (id) => queue.settled(id),
    get: (id) => queue.get(id),
    list: () => queue.list(),
  };
}

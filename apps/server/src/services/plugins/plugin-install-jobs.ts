import type {
  InstalledPlugin,
  PluginInstallJob,
  PluginInstallJobTarget,
} from "@omnyo/server-contract";
import { runCancellableInstall } from "./install-cancellation.js";
import { createSingleRunnerJobQueue } from "./single-runner-job-queue.js";

type ActiveState = "queued" | "running" | "cancelling";

interface InstallJobExtra {
  run: () => Promise<InstalledPlugin>;
  controller: AbortController;
}

export interface PluginInstallJobs {
  start(args: {
    target: PluginInstallJobTarget;
    displayName: string;
    run: () => Promise<InstalledPlugin>;
  }): PluginInstallJob;
  settled(id: string): Promise<PluginInstallJob> | undefined;
  get(id: string): PluginInstallJob | undefined;
  list(): PluginInstallJob[];
  cancel(id: string): PluginInstallJob | undefined;
}

function targetKey(target: PluginInstallJobTarget): string {
  return target.kind === "catalog"
    ? `catalog:${target.marketplace}/${target.entryId}`
    : `source:${target.source}:${JSON.stringify(target.selection)}`;
}

function isActive(
  job: PluginInstallJob,
): job is Extract<PluginInstallJob, { state: ActiveState }> {
  return (
    job.state === "queued" ||
    job.state === "running" ||
    job.state === "cancelling"
  );
}

export function createPluginInstallJobs(deps: {
  notifyChanged: () => void;
  now?: () => number;
}): PluginInstallJobs {
  const queue = createSingleRunnerJobQueue<PluginInstallJob, InstallJobExtra>({
    notifyChanged: deps.notifyChanged,
    now: deps.now,
    isQueued: (job) => job.state === "queued",
    isActive,
    execute(entry, update) {
      const base = {
        id: entry.job.id,
        target: entry.job.target,
        displayName: entry.job.displayName,
      };

      update({ ...base, state: "running" });

      return runCancellableInstall(
        entry.extra.controller.signal,
        entry.extra.run,
      ).then(
        (plugin) => update({ ...base, state: "succeeded", plugin }),
        (error: unknown) =>
          update(
            entry.extra.controller.signal.aborted
              ? { ...base, state: "cancelled" }
              : {
                  ...base,
                  state: "failed",
                  error: error instanceof Error ? error.message : String(error),
                },
          ),
      );
    },
  });

  return {
    start({ target, displayName, run }) {
      return queue.enqueue({
        key: targetKey(target),
        createJob: (id) => ({ id, target, displayName, state: "queued" }),
        extra: { run, controller: new AbortController() },
      });
    },
    settled: (id) => queue.settled(id),
    get: (id) => queue.get(id),
    list: () => queue.list(),
    cancel(id) {
      const entry = queue.getEntry(id);

      if (entry === undefined) return undefined;
      const { job } = entry;

      if (job.state === "queued") {
        entry.extra.controller.abort();
        queue.updateEntry(entry, {
          id: job.id,
          target: job.target,
          displayName: job.displayName,
          state: "cancelled",
        });
      } else if (job.state === "running") {
        entry.extra.controller.abort();
        queue.updateEntry(entry, { ...job, state: "cancelling" });
      }

      return entry.job;
    },
  };
}

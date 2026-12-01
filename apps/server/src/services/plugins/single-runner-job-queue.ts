import { randomUUID } from "node:crypto";

const DEFAULT_FINISHED_JOB_RETENTION_MS = 10 * 60_000;

type JobLifecycle<TJob> =
  | { kind: "active"; settle: (job: TJob) => void }
  | { kind: "finished"; finishedAt: number };

export interface SingleRunnerJobEntry<TJob extends { id: string }, TExtra> {
  job: TJob;
  key: string;
  extra: TExtra;
  settled: Promise<TJob>;
  lifecycle: JobLifecycle<TJob>;
}

export interface SingleRunnerJobQueueOptions<
  TJob extends { id: string },
  TExtra,
> {
  notifyChanged: () => void;
  now?: () => number;
  finishedRetentionMs?: number;
  isQueued?: (job: TJob) => boolean;
  isActive: (job: TJob) => boolean;
  execute: (
    entry: SingleRunnerJobEntry<TJob, TExtra>,
    update: (job: TJob) => void,
  ) => Promise<void>;
}

export function jobErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface SingleRunnerJobQueue<TJob extends { id: string }, TExtra> {
  enqueue(args: {
    key: string;
    createJob: (id: string) => TJob;
    extra: TExtra;
  }): TJob;
  settled(id: string): Promise<TJob> | undefined;
  get(id: string): TJob | undefined;
  getEntry(id: string): SingleRunnerJobEntry<TJob, TExtra> | undefined;
  updateEntry(entry: SingleRunnerJobEntry<TJob, TExtra>, job: TJob): void;
  list(): TJob[];
}

export function createSingleRunnerJobQueue<TJob extends { id: string }, TExtra>(
  options: SingleRunnerJobQueueOptions<TJob, TExtra>,
): SingleRunnerJobQueue<TJob, TExtra> {
  const now = options.now ?? Date.now;

  const retentionMs =
    options.finishedRetentionMs ?? DEFAULT_FINISHED_JOB_RETENTION_MS;

  const entries = new Map<string, SingleRunnerJobEntry<TJob, TExtra>>();
  let current: SingleRunnerJobEntry<TJob, TExtra> | null = null;

  function pruneFinished(): void {
    const cutoff = now() - retentionMs;

    for (const [id, entry] of entries) {
      if (
        entry.lifecycle.kind === "finished" &&
        entry.lifecycle.finishedAt <= cutoff
      ) {
        entries.delete(id);
      }
    }
  }

  function updateEntry(
    entry: SingleRunnerJobEntry<TJob, TExtra>,
    job: TJob,
  ): void {
    entry.job = job;

    if (!options.isActive(job) && entry.lifecycle.kind === "active") {
      const { settle } = entry.lifecycle;
      entry.lifecycle = { kind: "finished", finishedAt: now() };
      settle(job);
    }

    options.notifyChanged();
  }

  function pump(): void {
    if (current !== null) return;

    const isQueued =
      options.isQueued ??
      ((job: TJob) => (job as { state?: string }).state === "queued");

    const next = [...entries.values()].find((entry) => isQueued(entry.job));

    if (next === undefined) return;
    current = next;

    void options
      .execute(next, (job) => updateEntry(next, job))
      .finally(() => {
        current = null;
        pump();
      });
  }

  return {
    enqueue({ key, createJob, extra }) {
      pruneFinished();

      const duplicate = [...entries.values()].find(
        (entry) => entry.key === key && options.isActive(entry.job),
      );

      if (duplicate !== undefined) return duplicate.job;

      let settle: (job: TJob) => void = () => {};

      const settled = new Promise<TJob>((resolve) => {
        settle = resolve;
      });

      const entry: SingleRunnerJobEntry<TJob, TExtra> = {
        job: createJob(randomUUID()),
        key,
        extra,
        settled,
        lifecycle: { kind: "active", settle },
      };

      entries.set(entry.job.id, entry);
      options.notifyChanged();
      pump();

      return entry.job;
    },
    settled(id) {
      return entries.get(id)?.settled;
    },
    get(id) {
      pruneFinished();

      return entries.get(id)?.job;
    },
    getEntry(id) {
      return entries.get(id);
    },
    updateEntry,
    list() {
      pruneFinished();

      return [...entries.values()].map((entry) => entry.job);
    },
  };
}

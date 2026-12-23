import {
  DEFAULT_FREE_PERCENT,
  hasFreePercent,
} from "omnyo-environment-provider-host/storage-percent";
import { z } from "zod";

const size = z.number().int().nonnegative();

export const cacheReportSchema = z.array(
  z.object({
    name: z.string(),
    allocatedBytes: size.nullable(),
    error: z.string().nullable(),
  }),
);

export type CacheReport = z.infer<typeof cacheReportSchema>;

const sampleSchema = z.object({
  at: z.number(),
  free: size,
  minimumFreePercent: z.number().int().min(1).max(99).optional(),
  threads: size.nullable(),
  projects: z.array(z.tuple([z.string(), size])).nullable(),
  caches: cacheReportSchema.nullable(),
});

type Sample = z.infer<typeof sampleSchema>;

export const historySchema = z.object({
  root: z.string(),
  capacity: size,
  samples: z.array(sampleSchema).min(1),
});

type History = z.infer<typeof historySchema>;

const hour = 3600000;

const day = 24 * hour;

export function appendSample(
  old: History | undefined,
  root: string,
  capacity: number,
  current: Sample,
): History {
  const prior =
    old?.root === root && old.capacity === capacity
      ? old.samples.filter(
          (x) => x.at < current.at && current.at - x.at <= 8 * day,
        )
      : [];

  const windows = new Map<number, Sample>();

  const cacheWindows = new Map<string, Sample>();

  for (const sample of prior) {
    const window = Math.floor(sample.at / (6 * hour));
    windows.set(window, sample);

    for (const cache of sample.caches ?? [])
      if (cache.allocatedBytes !== null)
        cacheWindows.set(window + "/" + cache.name, sample);
  }

  const retained = new Set([...windows.values(), ...cacheWindows.values()]);

  return {
    root,
    capacity,
    samples: [...prior.filter((s) => retained.has(s)), current],
  };
}

export const insightsSchema = z.object({
  lowSpace: z.boolean(),
  minimumFreePercent: z.number().int().min(1).max(99).optional(),
  caches: cacheReportSchema.nullable(),
  changes: z.array(
    z.object({
      since: z.number(),
      freeDelta: z.number(),
      threadDelta: z.number().nullable(),
      projects: z.array(
        z.object({ id: z.string(), name: z.string(), delta: z.number() }),
      ),
      cacheGrowth: z.array(z.object({ name: z.string(), delta: z.number() })),
    }),
  ),
});

export function insights(
  history: History,
  names: Map<string, string>,
): z.infer<typeof insightsSchema> {
  const current = history.samples.at(-1)!;

  const previous = history.samples
    .slice(0, -1)
    .filter(
      (sample) =>
        (sample.minimumFreePercent == null) ===
        (current.minimumFreePercent == null),
    );

  const baselines = new Set<Sample>();
  const last = previous.at(-1);

  if (last) baselines.add(last);

  const newestFirst = [...previous].reverse();

  for (const cache of current.caches ?? []) {
    if (cache.allocatedBytes === null) continue;

    const valid = newestFirst.filter((s) =>
      s.caches?.some((c) => c.name === cache.name && c.allocatedBytes !== null),
    );

    if (valid[0]) baselines.add(valid[0]);

    for (const target of [day, 7 * day]) {
      const match = valid.find((s) => current.at - s.at >= target);

      if (match && current.at - match.at <= target + 6 * hour)
        baselines.add(match);
    }
  }

  for (const target of [day, 7 * day]) {
    const baseline = [...previous]
      .reverse()
      .find((item) => current.at - item.at >= target);

    if (baseline && current.at - baseline.at <= target + 6 * hour)
      baselines.add(baseline);
  }

  return {
    lowSpace:
      history.capacity > 0 &&
      !hasFreePercent(
        BigInt(current.free),
        BigInt(history.capacity),
        current.minimumFreePercent,
      ),
    minimumFreePercent: current.minimumFreePercent ?? DEFAULT_FREE_PERCENT,
    caches: current.caches,
    changes: [...baselines]
      .sort((a, b) => b.at - a.at)
      .map((base) => {
        const before = new Map(base.projects);

        const caches = new Map(
          base.caches?.map((c) => [c.name, c.allocatedBytes]),
        );

        return {
          since: base.at,
          freeDelta: current.free - base.free,
          threadDelta:
            base.threads === null || current.threads === null
              ? null
              : current.threads - base.threads,
          projects: (current.projects ?? [])
            .flatMap(([id, bytes]) => {
              const name = names.get(id);

              if (!name || !base.projects) return [];

              const delta = bytes - (before.get(id) ?? 0);

              return delta > 0 ? [{ id, name, delta }] : [];
            })
            .sort((a, b) => b.delta - a.delta)
            .slice(0, 5),
          cacheGrowth: (current.caches ?? [])
            .flatMap((cache) => {
              const prev = caches.get(cache.name);

              if (
                prev == null ||
                cache.allocatedBytes === null ||
                cache.allocatedBytes <= prev
              )
                return [];

              return [{ name: cache.name, delta: cache.allocatedBytes - prev }];
            })
            .sort((a, b) => b.delta - a.delta),
        };
      }),
  };
}
